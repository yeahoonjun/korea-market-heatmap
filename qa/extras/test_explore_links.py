"""Local browser tests for the mobile explore menu and return position."""
import os
from pathlib import Path
import threading
from test_market_states import LocalServer, Handler, screen, launch, sync_playwright


def check_links(browser, srv, size, theme):
    with screen(browser, srv, size) as pg:
        pg.evaluate("""t => {
          localStorage.setItem('khm.theme',JSON.stringify(t));
          dispatchEvent(new StorageEvent('storage',{key:'khm.theme'}));
        }""", theme)
        pg.wait_for_function("t=>KH.theme()===t", arg=theme)
        pg.wait_for_selector('#flowsCard', state='attached')
        pg.wait_for_selector('#news-t-news', state='attached')
        pg.wait_for_timeout(300)
        out = os.environ.get('EXPLORE_SHOTS')

        def shot(k):
            if out:
                Path(out).mkdir(parents=True, exist_ok=True)
                pg.screenshot(path=str(Path(out)/f'explore-{size}-{theme}-{k}.png'), scale='css')

        def open_card(label):
            # A real tap on the visible sticky tab, without Playwright scrolling its non-sticky ancestor first.
            r = pg.locator('#exploreBtn').bounding_box()
            pg.touchscreen.tap(r['x'] + r['width']/2, r['y'] + r['height']/2)
            pg.locator('#headerPicker[open]').wait_for()
            buttons = pg.locator('#headerPicker .header-picker-list button')
            assert buttons.count() == 6, buttons.all_text_contents()
            assert buttons.evaluate_all("bs=>bs.every(b=>b.offsetHeight>=44 && b.scrollWidth<=b.clientWidth+1)")
            if label == '수급':
                shot('menu')
            pg.get_by_role('dialog', name='탐색').get_by_role('button', name=label, exact=True).click()
            pg.wait_for_timeout(440)
            shot(label)
            assert pg.locator('.explore-return').is_visible()
            info = pg.evaluate("""() => {
              const b=document.querySelector('.explore-return'),r=b.getBoundingClientRect();
              return [document.activeElement===b, r.height, r.top, r.bottom, document.elementFromPoint(r.left+15,r.top+r.height/2)===b,
              innerHeight,document.documentElement.scrollWidth-innerWidth, KH.market()];
            }""")
            assert info[0] and info[1]>=44 and info[2]>=0 and info[3]<=info[5] and info[4] and info[6]<=0, (label, info)

        def returned(y):
            pg.wait_for_function("!document.querySelector('.explore-return')")
            pg.wait_for_timeout(300)
            r = pg.evaluate("[scrollY, document.activeElement.id, KH.market()]")
            assert abs(r[0] - y) <= 2 and r[1] == 'exploreBtn', (y, r)
            return r[2]

        pg.locator('.tabs [data-mkt="Q"]').click()
        pg.wait_for_timeout(350)
        pg.evaluate('scrollTo(0,172)')
        pg.wait_for_timeout(250)
        home = pg.evaluate('scrollY')
        open_card('수급')
        pg.locator('#flowsCard .explore-return').click()
        assert returned(home) == 'Q'
        open_card('뉴스')
        assert pg.locator('#news').get_attribute('data-feed') == 'news'
        pg.locator('#news-t-disc').click()
        assert pg.locator('#news .explore-return').is_visible()
        pg.go_back()
        assert returned(home) == 'Q'
        pg.go_forward()
        pg.locator('#news .explore-return').wait_for()
        pg.wait_for_timeout(310)
        pg.go_back()
        assert returned(home) == 'Q'
        open_card('증시 일정')
        assert pg.evaluate('KH.market()') == 'cal'
        pg.go_back()
        assert returned(home) == 'Q'
        # The calendar changes markets. The same industry and distribution
        # filter must still be selected when returning to the domestic map.
        pg.locator('#map .ind button.hd:visible').first.click()
        pg.wait_for_timeout(300)
        pg.locator('#hist button[aria-disabled="false"]').first.click()
        pg.evaluate("scrollTo(0,150)")
        pg.wait_for_timeout(250)
        snapshot = """() => [
            document.querySelector('#crumbs')?.innerText,
            document.querySelector('#hist button[aria-pressed=true]')?.title,
            [...document.querySelectorAll('#map .tile[data-c]:not(.dim,.mdim,.leaving)')].map(e=>e.dataset.c).sort()
        ]"""
        selected = pg.evaluate(snapshot)
        assert selected[0] and selected[1] and selected[2], selected
        y = pg.evaluate('scrollY')
        open_card('증시 일정')
        pg.locator('.explore-return').click()
        assert returned(y) == 'Q'
        assert pg.evaluate(snapshot) == selected
        pg.locator('#exploreBtn').click()
        pg.locator('#headerPicker .header-picker-list button').filter(has_text='해외 지수').click()
        pg.locator('.kw-lr').first.wait_for()
        pg.wait_for_timeout(240)
        y = pg.evaluate('scrollY')
        open_card('수급')
        assert pg.evaluate('KH.market()') == 'Q'
        pg.locator('.explore-return').click()
        assert returned(y) == 'world'
        print('PASS explore', size, theme, '수급 · 뉴스 · 공시 탭 · 뒤로/앞으로 · 일정 · 업종과 필터 복원 · 해외 → 국내 → 해외')


if __name__ == '__main__':
    with LocalServer(('127.0.0.1', 0), Handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        chrome = launch(pw)
        try:
            for theme in ('glass-light', 'glass-dark', 'paper', 'base'):
                check_links(chrome, server, 'm360' if theme in ('paper', 'glass-light') else 'm390', theme)
        finally:
            chrome.close()
            server.shutdown()
