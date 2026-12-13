"""Regression checks for the session clock, price source and mobile controls.

Build the page first. Serves only the local web/ build and offline mock data.
Run with python3 qa/extras/test_market_states.py (Playwright + Chrome).
"""
import datetime as dt
import json
import pathlib
import sys
import threading
from contextlib import contextmanager
from http.server import ThreadingHTTPServer
from urllib.parse import urlsplit

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from common import VIEWPORTS, launch, sync_playwright
import mock_api as mock

SCREENS = {**VIEWPORTS, 'touch768': dict(VIEWPORTS['t768'], has_touch=True)}


class LocalServer(ThreadingHTTPServer):
    request_queue_size = 64


class Handler(mock.H):
    def do_GET(self):
        path = urlsplit(self.path).path
        if path in self.server.fixtures:
            body = self.server.fixtures[path]
            return self.send_json(*body) if isinstance(body, tuple) else self.send_json(body)
        super().do_GET()


@contextmanager
def screen(browser, server, size, today='2026-12-13', now='17:30', date='2026-12-11', trade='20:00',
           session='after', opened=False, stale=False, no_calendar=False, special=False, motion='reduced'):
    clock = dt.datetime.fromisoformat(f'{today}T{now}:05+09:00').timestamp()
    t = f'{date}T{trade}:00+09:00'
    quotes = dict(mock.QUOTES, asOf=t, marketStatus={'KOSPI': 'CLOSE', 'KOSDAQ': 'CLOSE'},
                  afterHours=opened, nxt={'session': session, 'open': opened})
    quotes['stocks'] = [dict(x, t=t) for x in mock.QUOTES['stocks']]
    row = next(x for x in quotes['stocks'] if x['c'] == '005930')
    row.update(p=179500, d=100, nx=dict(p=179500, r=0.01, d=100, v=100, s=session, o=int(opened), t=t))
    days = {'2026-12-25': {'kind': 'closed'}}
    if special:
        days[today] = {'kind': 'special', 'open': '10:00', 'close': '16:30'}
    server.fixtures = {
        '/api/time': {'t': clock * 1000}, '/api/quotes': quotes,
        '/api/calendar': {} if no_calendar else {'days': days, 'events': [], 'sources': {}},
        '/api/market': dict(mock.MARKET, session={'start': '0900', 'end': '1530'}),
        '/data/close.json': {'date': '2026-12-09' if stale else date, 'c': {'005930': [175900, -3500, -1.95]}},
    }
    ctx = browser.new_context(**SCREENS[size], service_workers='block', timezone_id='Asia/Seoul', locale='ko-KR')
    try:
        ctx.add_init_script("""sessionStorage.setItem('khm.intro','1');
          localStorage.setItem('khm.tickerPaused','1');
          for (let [k,v] of Object.entries({market:'K', theme:'glass-light', motion:%s}))
            localStorage.setItem('khm.'+k, JSON.stringify(v));""" % json.dumps(motion))
        pg = ctx.new_page()
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.clock.install(time=clock)
        pg.set_default_timeout(7000)
        pg.goto(f'http://127.0.0.1:{server.server_port}/', wait_until='domcontentloaded')
        pg.wait_for_selector('#map .tile')
        pg.wait_for_function("() => KHCal.dayState(new Date(KH.now()+32400000).toISOString().slice(0,10)) !== 'pending'")
        pg.evaluate("document.fonts.ready")
        yield pg
        assert not errors, errors
        assert pg.evaluate('document.documentElement.scrollWidth <= innerWidth')
    finally:
        ctx.close()


def check_basis(browser, server):
    for size in ('m360', 'm390', 'd1280'):
        for stale in (True, False):
            with screen(browser, server, size, stale=stale) as pg:
                basis = 'int' if stale else 'krx'
                pg.wait_for_function("b => KH.basis() === b", arg=basis)
                title = pg.locator('#mapBasis').inner_text()
                print(size, basis, title, flush=True)
                assert '12/11' in title and ('통합' if stale else 'KRX') in title
                assert ('종가 대기' in title) == stale
                assert pg.evaluate("KH.quote('005930').p") == (179500 if stale else 175900)
                assert pg.locator('#basis [aria-pressed=true]').get_attribute('data-v') == basis
                assert pg.locator('#basis [data-v=krx]').is_disabled() == stale
                if not size.startswith('m'):
                    continue
                chip = pg.locator('#bchip')
                assert title in chip.get_attribute('aria-label')
                chip.click()
                assert pg.locator('#bmenu [aria-checked=true]').get_attribute('data-v') == basis
                pg.keyboard.press('ArrowUp' if stale else 'ArrowDown')
                assert pg.evaluate("document.activeElement.dataset.v") == 'nxt'
                pg.evaluate('() => KH.refresh()')
                assert pg.evaluate("document.activeElement.dataset.v") == 'nxt'
                pg.keyboard.press('Escape')
                pg.wait_for_selector('#bmenu', state='hidden')
                assert pg.evaluate("document.activeElement.id") == 'bchip'
                if stale:
                    server.fixtures['/data/close.json']['date'] = '2026-12-11'
                    chip.click()
                    pg.keyboard.press('ArrowUp')
                    pg.evaluate('() => KH.refresh()')
                    pg.wait_for_function("() => KH.basis() === 'krx'")
                    assert pg.evaluate("KH.quote('005930').p") == 175900
                    assert pg.locator('#mapBasis').inner_text() == 'KRX 12/11 15:30 종가'
                    assert pg.locator('#bmenu [aria-checked=true]').get_attribute('data-v') == 'krx'
                    assert pg.evaluate("document.activeElement.dataset.v") == 'nxt'
                    pg.keyboard.press('Escape')
                    assert pg.evaluate("document.activeElement.id") == 'bchip'


def check_sessions(browser, server):
    for phase, live, args in [
        ('holiday', False, {}),
        ('holiday', False, dict(today='2026-12-25', date='2026-12-25', trade='17:30', opened=True)),
        ('pre', False, dict(today='2026-12-14', now='08:25', opened=True)),
        ('unknown', False, dict(today='2026-12-11', trade='17:30', opened=True, no_calendar=True)),
        ('nxt', True, dict(today='2026-12-11', trade='17:30', opened=True)),
        ('krx-end', False, dict(today='2026-12-11', trade='17:30')),
        ('regular', False, dict(today='2026-12-11', now='15:55', trade='15:54', special=True, opened=True)),
        ('closed', False, dict(today='2026-12-11', now='20:00', trade='19:59', opened=True)),
        ('nxt-pre', True, dict(today='2026-12-11', now='08:25', trade='08:25', opened=True, session='pre')),
        ('pre', False, dict(today='2026-12-11', now='08:50', trade='08:49', opened=True, session='pre')),
    ]:
        with screen(browser, server, 'm390', **args) as pg:
            pg.wait_for_selector(f'.sb-status[data-phase="{phase}"]')
            print(phase, pg.locator('.nx-pill').inner_text(), flush=True)
            assert pg.locator('.nx-pill.live').count() == int(live)
            if phase in ('holiday', 'unknown', 'closed'):
                assert not pg.locator('#status.live').count()
            if phase == 'holiday':
                pg.wait_for_function("() => document.querySelector('#summary')?.innerText.includes('휴장')")
            assert pg.locator('.nx-body').is_visible() == live
            assert pg.locator('.nx-sum').inner_text().count('거래대금 미제공') == 1
            if not live:
                pg.locator('#nxt-flow button[aria-expanded]').click()
            content = pg.locator('#nxt-flow').inner_text()
            assert all(word not in content for word in ('null', 'undefined', 'NaN')), content


def check_touch_controls(browser, server):
    for size in ('m360', 'm390', 'touch768'):
        with screen(browser, server, size, stale=True) as pg:
            assert pg.evaluate("matchMedia('(pointer:coarse)').matches")
            pg.locator('#q').fill('ㅅㅅㅈㅈ')
            pg.wait_for_selector('#sugg button')
            assert pg.locator('#sugg button').evaluate_all('es => es.every(e => e.offsetHeight >= 44)')
            pg.keyboard.press('Escape')
            pg.locator('.viewseg [data-v=table]').click()
            pg.wait_for_selector('#tablewrap tbody .wbtn')
            hit = pg.evaluate("""() => {
              const rows = [...document.querySelectorAll('#tablewrap tr[data-c]')];
              const tr = rows[0], r = tr.getBoundingClientRect(), star = tr.querySelector('.wbtn').getBoundingClientRect();
              const x = Math.round(star.left + star.width/2), y = Math.floor(r.bottom-2);
              return {x,y, wanted:tr.dataset.c, hit:document.elementFromPoint(x,y).closest('button')?.dataset.w,
                contained:rows.every(e => {
                  const b = e.querySelector('.wbtn').getBoundingClientRect(), t=e.getBoundingClientRect();
                  return b.height >= 44 && b.width >= 44 && b.top >= t.top && b.bottom <= t.bottom;
                })};
            }""")
            assert hit['contained'] and hit['hit'] == hit['wanted'], hit
            pg.touchscreen.tap(hit['x'], hit['y'])
            assert pg.evaluate('KH.watch.list()') == [hit['wanted']]
            if size == 'touch768':
                print(size, 'search and watchlist hit targets OK', flush=True)
                continue
            pg.locator('.viewseg [data-v=map]').click()
            # An older file can still supply the correct Dec 4 comparison, via the rolling columns.
            base = dict(w1='2026-12-02', m1='2026-11-09', m3='2026-09-09', ytd='2025-12-30', y1='2025-12-09')
            old = dict(asOf='2026-12-09', base=base, c={'005930': [192000, None, None, None, None]})
            assert pg.evaluate('f => KH.periodsFor(f)', old) is None
            old['roll'] = {'base': {'2026-12-11': dict(base, w1='2026-12-04')},
                           'dates': ['2026-12-04'], 'c': {'005930': [190900]}}
            server.fixtures['/data/periods.json'] = old
            pg.locator('#setBtn').click()
            buttons = pg.locator('#ctls [data-key=colorBy] button')
            assert buttons.evaluate_all('es => es.length > 0 && es.every(e => e.offsetHeight >= 44)')
            pg.locator('#ctls [data-key=colorBy] button[data-v=w1]').click()
            pg.keyboard.press('Escape')
            pg.wait_for_function("() => document.querySelector('#legend').innerText.includes('12월 4일')")
            assert '−5.97%' in pg.locator('.tile[data-c="005930"]').inner_text()
            for width in (320, 360, 390):
                pg.set_viewport_size({'width': width, 'height': 844})
                pg.wait_for_function("""() => {
                  const rect = s => document.querySelector('#legend ' + s).getBoundingClientRect();
                  const l=rect('[data-sw=lo]'), r=rect('[data-sw=hi]'), g=rect('.grad');
                  return Math.abs(l.y-r.y) < 1 && l.right <= g.left && g.right <= r.left && r.right <= innerWidth;
                }""")
            print(size, 'touch, periods and legend OK', flush=True)


def check_calendar_rollover(browser, server):
    with screen(browser, server, 'm390', today='2027-01-04', date='2027-01-04') as pg:
        base = dict(w1='2026-12-21', m1='2026-11-27', m3='2026-09-28', ytd='2025-12-30', y1='2025-12-26')
        file = dict(asOf='2026-12-28', base=base, c={'005930': [177000, 1, 1, 1, 1]})
        file['roll'] = {'base': {'2027-01-04': dict(base, w1='2026-12-28', ytd='2026-12-28')},
                        'dates': ['2026-12-28'], 'c': {'005930': [190900]}}
        # A confirmed Dec 29 session still follows the base file. Only YTD has to wait.
        result = pg.evaluate('f => KH.periodsFor(f)', file)
        assert result['base']['ytd'] is None and result['c']['005930'][3] is None
        assert result['c']['005930'][0] == 190900
        print('New Year: unresolved December close withheld, week unaffected', flush=True)


def check_customs(browser, server):
    summary = {'month': '2026-11', 'items': [
        {'name': '반도체(집적회로)', 'hs': '8542', 'key': 'semi', 'value': 12500, 'yoy': 25, 'mom': 13.64},
    ]}
    for mode, response in [
        ('retry', ({'error': 'upstream'}, 503)),
        ('missing', ({'error': 'nokey'}, 503)),
        ('partial', dict(summary, partial=['auto'])),
        ('stale', dict(summary, stale=True)),
        ('empty', {'items': []}),
    ]:
        with screen(browser, server, 'm390') as pg:
            server.fixtures['/api/world'] = {
                'kind': 'commodity', 'asOf': '2026-12-11T20:00:00+09:00',
                'groups': [{'key': 'fx', 'name': '환율', 'items': [
                    {'key': 'USD', 'name': '달러/원', 'value': 1400, 'ratio': 1, 'status': 'CLOSE'}]}],
            }
            server.fixtures['/api/customs'] = response
            server.fixtures['/api/customs/chart/semi'] = {
                'bars': [{'t': '2026-10-01', 'c': 11000}, {'t': '2026-11-01', 'c': 12500}]}
            pg.locator('#exploreBtn').click()
            pg.locator('.header-picker-list button').filter(has_text='지표').click()
            note = pg.locator('.kw-customs-status')
            note.wait_for()
            print(mode, note.inner_text().splitlines()[0], flush=True)
            assert pg.locator('[data-g=fx] .kw-lr').is_visible()
            button = note.locator('button')
            assert button.is_visible() == (mode in ('empty', 'retry'))
            if mode == 'retry':
                server.fixtures['/api/customs'] = summary
                button.focus()
                pg.keyboard.press('Enter')
                note.wait_for(state='hidden')
                item = pg.locator('[data-g=customs] .kw-lr')
                assert item.evaluate('e => document.activeElement === e')
                assert '25' in item.inner_text()
                item.click()
                pg.wait_for_selector('.kw-chart svg')
                assert '2026년 11월' in pg.locator('.kw-dh').inner_text()
                assert '월별 수출액' in pg.locator('.kw-cnote').inner_text()
                assert '2026.11' in pg.locator('.kw-chart svg').get_attribute('aria-label')
                assert '억$' in pg.locator('.kw-yl').first.text_content()
            elif mode in ('partial', 'stale'):
                assert pg.locator('[data-g=customs] .kw-lr').is_visible()
                assert ('저장' if mode == 'stale' else '일부') in note.inner_text()


if __name__ == '__main__':
    with LocalServer(('127.0.0.1', 0), Handler) as srv, sync_playwright() as pw:
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        chrome = launch(pw)
        try:
            check_calendar_rollover(chrome, srv)
            check_customs(chrome, srv)
            check_touch_controls(chrome, srv)
            check_basis(chrome, srv)
            check_sessions(chrome, srv)
        finally:
            chrome.close()
            srv.shutdown()
    print('PASS market states')
