"""Check comparison editing with a local market and deterministic daily bars."""
import os
import pathlib
import threading
from test_market_states import Handler, LocalServer, launch, screen, sync_playwright


def check(browser, srv, size):
    with screen(browser, srv, size) as pg:
        pg.wait_for_function("KH.quote('005930')?.p === 175900")
        for row in srv.fixtures['/api/quotes']['stocks']:
            srv.fixtures[f"/api/stock/{row['c']}/chart"] = {
                'bars': [{'t': f'2026-12-{day:02d}', 'c': 100 + day} for day in range(1, 5)]}
        pg.evaluate("KH.openStock('005930')")
        pg.locator('#sp-t-cmp').click()
        pg.locator('.cmp-chip.base').wait_for()
        chips = pg.locator('.cmp-name')
        buttons = pg.locator('.cmp-change')
        search = pg.locator('.cmp-in')
        hint = pg.locator('.cmp-hint')
        touch = size in ('m360', 'm390', 'touch768')

        def choose(button):
            button.tap() if touch else button.click()

        def peers():
            return buttons.evaluate_all('els => els.map(el => el.dataset.code)')

        def chart_check():
            pg.wait_for_function("document.querySelectorAll('.cmp-ln').length === 5")
            assert pg.locator('.cmp-go').all_text_contents() == chips.all_text_contents()
            assert pg.locator('.cmp-ri').count() == 5
            assert pg.locator('.cmp-ax').evaluate_all("""els=>els.length>=3 && els.every(e=>
                parseFloat(getComputedStyle(e).fontSize)*e.getScreenCTM().a>=10.95)""")
            assert pg.locator('.cmp-editor').evaluate('e => e.scrollWidth <= e.clientWidth')
            assert pg.locator('#sp-p-cmp').evaluate('e => e.scrollWidth <= e.clientWidth')
            if touch:
                targets = pg.locator('.cmp-wrap button:visible, .cmp-wrap input:visible')
                small = targets.evaluate_all("""els => els.filter(e=>Math.min(e.offsetHeight,e.offsetWidth)<44)
                    .map(e=>[e.className,e.textContent,e.offsetWidth,e.offsetHeight])""")
                assert not small, small

        assert chips.first.inner_text() == '삼성전자'
        assert not pg.locator('.cmp-chip.base button').count()
        spare = pg.evaluate("KH.stocks().map(s=>s.c).filter(c=>c!=='005930')")
        spare = [c for c in spare if c not in peers()]
        while chips.count() < 5:
            search.fill(spare.pop(0))
            search.press('Enter')
        assert '5종목' in hint.inner_text() and not search.count()
        chart_check()
        old = peers()
        color = buttons.nth(1).locator('i').get_attribute('style')
        choose(buttons.nth(1))
        assert search.evaluate('e=>e===document.activeElement')
        search.fill('005930')
        assert '이미' in hint.inner_text()
        search.fill('없는종목예시')
        assert '없어요' in hint.inner_text()
        search.dispatch_event('keydown', {'key': 'Escape', 'isComposing': True, 'bubbles': True})
        assert search.is_visible()
        search.press('Escape')
        assert peers() == old and buttons.nth(1).evaluate('e=>e===document.activeElement')
        print('PASS', size, '기준·중복·미검색·한글 조합·취소·초점 복원')

        choose(buttons.nth(1))
        search.fill('삼')
        search.press('ArrowDown')
        assert search.get_attribute('aria-activedescendant') == 'cmp-opt-0'
        search.press('ArrowUp')
        assert pg.locator('.cmp-sugg [aria-selected=true]').count() == 1
        choose(pg.locator('.cmp-cancel'))
        assert peers() == old
        choose(buttons.nth(1))
        search.fill(spare[0])
        assert peers() == old
        search.press('ArrowDown')
        search.press('Enter')
        assert peers() == [old[0], spare[0], *old[2:]]
        assert buttons.nth(1).locator('i').get_attribute('style') == color
        chart_check()
        print('PASS', size, '순서·선 색·표 일치와 키보드 교체')

        choose(pg.locator('.cmp-rm').nth(1))
        assert '1종목' in hint.inner_text() and search.evaluate('e=>e===document.activeElement')
        search.fill(old[1])
        result = pg.locator('.cmp-sugg button').first
        if touch:
            assert result.evaluate('e=>e.offsetHeight>=44')
        choose(result)
        assert peers() == [old[0], *old[2:], old[1]]
        chart_check()
        choose(buttons.first)
        search.fill('삼')
        if os.environ.get('COMPARE_SHOTS'):
            pg.locator('.cmp-editor').evaluate("e=>e.scrollIntoView({block:'center',behavior:'instant'})")
            pg.screenshot(path=str(pathlib.Path(os.environ['COMPARE_SHOTS']) / f'compare-{size}.png'), scale='css')
        pg.locator('.cmp-segs button[data-m=watch]').click()
        assert not peers() and not search.input_value() and not pg.locator('.cmp-sugg').is_visible()
        assert '4종목' in hint.inner_text()
        print('PASS', size, '빼기·검색·터치·모드 변경')


if __name__ == '__main__':
    with LocalServer(('127.0.0.1', 0), Handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        chrome = launch(pw)
        try:
            for key in ('m360', 'm390', 'touch768', 'd1280', 'd1920'):
                check(chrome, server, key)
        finally:
            chrome.close()
            server.shutdown()
