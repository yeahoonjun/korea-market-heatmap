"""Local Chrome checks for open cash markets, region changes and unavailable data."""
from copy import deepcopy
from datetime import datetime, timedelta, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path
import os
import threading

import mock_api
from test_world import FIX, WIDTHS, route_atlas, launch, sync_playwright

CASH = '[data-kw="scope"] [data-v="cash"]'
ALL = '[data-kw="scope"] [data-v="all"]'
CHIP = '.kw-zoom-chip'
SHOTS = os.environ.get('CASH_MAP_SHOTS')


def quotes(regions, stale=False, late=False):
    data = deepcopy(FIX['index'])
    at = datetime.now(timezone.utc) - timedelta(minutes=30 if stale else 0)
    data['asOf'] = at.isoformat()
    for g in data['groups']:
        for it in g['items']:
            # Futures and VIX are always open in this fixture, even with no open cash market.
            it['status'] = 'OPEN' if g['key'] in regions or g['key'] in ('usf', 'ref') else 'CLOSE'
            delay = it.get('delayed', 0) + (90 if late else 0)
            it['tradedAt'] = (at - timedelta(minutes=delay)).isoformat()
    return data


def check_map(b, url, width, height):
    ctx = b.new_context(viewport={'width': width, 'height': height}, timezone_id='Asia/Seoul',
                        locale='ko-KR', has_touch=width <= 768, is_mobile=width < 760, service_workers='block')
    route_atlas(ctx, 'local')
    data = quotes(['asia', 'kr'])
    ctx.route('**/api/world?kind=index', lambda route: route.fulfill(json=data))
    ctx.add_init_script("""localStorage.setItem('khm.worldView','map');
      sessionStorage.setItem('khm.intro','1');localStorage.setItem('khm.tickerPaused','true');
      localStorage.setItem('khm.motion','"reduced"');localStorage.setItem('khm.theme','"glass-light"');""")
    pg = ctx.new_page()
    pg.set_default_timeout(6500)
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda e: errors.append(e.text[:120]) if e.type == 'error' else None)

    def refresh(newdata):
        nonlocal data
        data = newdata
        with pg.expect_response(lambda r: r.url.endswith('/api/world?kind=index')):
            pg.evaluate("document.dispatchEvent(new Event('kh:refresh'))")
        pg.wait_for_timeout(260)

    def check(case, expected):
        pg.wait_for_timeout(220)
        note = pg.locator('.kw-zoom-status').inner_text()
        if SHOTS:
            Path(SHOTS).mkdir(parents=True, exist_ok=True)
            pg.locator('.kw-stage').screenshot(path=str(Path(SHOTS) / f'cash-{width}-{case}.png'), scale='css')
        dims = pg.evaluate("""() => {
          const map = document.querySelector('.kw-gmap').getBoundingClientRect();
          const labels = [...document.querySelectorAll('.kw-zoom-chip')], failures = [];
          const all = [...labels, ...document.querySelectorAll('.kw-zoom-tools button, .kw-tools button')];
          const boxes = [];
          for(const b of all) {
            if(!b.offsetWidth)continue;
            const a=b.getBoundingClientRect(), name=b.innerText;
            if((b.matches('.kw-zoom-chip') || matchMedia('(pointer: coarse)').matches) && Math.min(a.height,a.width)<43.95) failures.push('hit '+name);
            if(b.matches('.kw-zoom-chip')) {
              if(a.left<map.left || a.right>map.right || a.top<map.top || a.bottom>map.bottom)failures.push('edge '+name);
              if([...b.children].some(c=>c.scrollWidth>c.clientWidth+1))failures.push('clip '+name);
              if(boxes.some(z=>z.left<a.right&&a.left<z.right&&z.top<a.bottom&&z.bottom>a.top))failures.push('overlap '+name);
              boxes.push(a);
            }
          }
          if([...document.querySelectorAll('.kw-gsvg path')].some(p=>/NaN|undefined/.test(p.getAttribute('d'))))failures.push('path');
          if(document.documentElement.scrollWidth>innerWidth)failures.push('overflow');
          return [labels.length,failures,document.querySelectorAll('.kw-gb[tabindex="0"]').length];
        }""")
        print(width, case, dims, note, flush=True)
        assert dims == [expected, [], 1], (case, dims, errors)
        assert not errors, errors

    try:
        pg.goto(url + '#world', wait_until='domcontentloaded')
        pg.locator('.kw-gsvg').wait_for()
        pg.evaluate('document.fonts.ready')
        assert pg.locator(ALL).get_attribute('aria-pressed') == 'true'
        pg.locator(CASH).click()
        check('asia', 10)
        assert '지수 16개' in pg.locator('.kw-sum').inner_text()
        assert 'VIX' not in pg.locator('.kw-legend').inner_text()
        assert pg.locator('.kw-goff').count() == 0
        assert not pg.locator('.kw-zoom-in').count()
        pg.locator(CHIP + '[data-c="410"]').click()
        pg.locator('.kw-sheet').wait_for()
        assert '코스피' in pg.locator('.kw-sheet').inner_text()
        pg.keyboard.press('Escape')
        pg.wait_for_function("document.activeElement.dataset.c==='410'")
        pg.keyboard.press('Home')
        assert pg.evaluate("document.activeElement === document.querySelector('.kw-zoom-chip')")
        refresh(quotes(['eu', 'us', 'am']))
        check('closed-region', 0)
        pg.locator('[data-kw=region] [data-v=eu]').click()
        check('europe', 12)
        pg.locator('[data-kw=region] [data-v=am]').click()
        check('americas', 3)
        assert '선물' not in pg.locator('.kw-geo').inner_text()
        refresh(quotes(['asia', 'kr', 'us', 'am']))
        check('keep-americas', 3)
        assert pg.locator('[data-kw=region] [data-v=am]').get_attribute('aria-pressed') == 'true'
        refresh(quotes(['us']))
        check('single', 1)
        refresh(quotes([]))
        check('closed', 0)
        assert '장중인 현물 시장이 없어' in pg.locator('.kw-zoom-status').inner_text()
        assert pg.locator('.kw-zoom-status').inner_text().count(':') == 1
        refresh(quotes(['us'], stale=True))
        check('stale', 0)
        assert '확인할 수 없어' in pg.locator('.kw-zoom-status').inner_text()
        assert '상태 미확인' in pg.locator('.kw-sum').inner_text()
        assert pg.locator('.kw-gopen path').count() == 0
        refresh(quotes(['am'], late=True))
        check('late', 0)
        pg.locator(ALL).click()
        assert pg.locator('.kw-goff').is_visible() and pg.locator('.kw-zoom-tools').is_hidden()
        assert not errors, errors
        print('PASS cash map', width, flush=True)
    finally:
        ctx.close()


class Server(ThreadingHTTPServer):
    request_queue_size = 64


if __name__ == '__main__':
    with Server(('127.0.0.1', 0), mock_api.H) as srv, sync_playwright() as pw:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        chrome = launch(pw)
        try:
            for w, h in WIDTHS.items():
                check_map(chrome, f'http://127.0.0.1:{srv.server_port}/', w, h)
        finally:
            chrome.close()
            srv.shutdown()
