"""Actual UI paths with local, synthetic account data and no outbound messages.

Run after scripts/build_page.py with python3 qa/extras/test_feature_paths.py.
"""
import threading
from test_market_states import Handler, LocalServer, launch, screen, sync_playwright


def check_personal(browser, srv, size):
    with screen(browser, srv, size) as pg:
        pg.wait_for_function("KH.quote('005930')?.p === 175900")
        srv.fixtures['/data/names.json'] = {'n': {'005930': ['삼성전자', 'K'], '000660': ['SK하이닉스', 'K']}}
        pg.evaluate('KHPortfolio.open()')
        q = pg.locator('#pf-q')
        qty = pg.locator('#pf-qty')
        avg = pg.locator('#pf-avg')
        note = pg.locator('#pf-note')
        save = pg.locator('.pf-form .pf-act')
        q.fill('005930')
        pg.locator('.pf-sugg button').first.click()
        assert avg.input_value() == '175900'
        avg.fill('150000')
        qty.fill('3')
        note.fill('연습')
        save.click()
        def holding():
            return pg.evaluate("""() => {
              const row=KHPortfolio.holding('005930');
              return [row?.qty,row?.avg,KHPortfolio.note('005930'),KHPortfolio.summary().rows[0]?.pnl];
            }""")
        assert holding() == [3, 150000, '연습', 77700]
        pg.locator('.pf-row .pf-sm').first.click()
        for amount, cost in [('', '150000'), ('0', '150000'), ('-1', '150000'), ('3', '0')]:
            qty.fill(amount)
            avg.fill(cost)
            note.fill('저장하면 안 되는 메모')
            save.click()
            assert pg.locator('.pf-error').is_visible() and holding() == [3, 150000, '연습', 77700]
        q.fill('000000')
        avg.fill('1000')
        qty.fill('4')
        save.click()
        pg.locator('.pf-error').wait_for()
        assert not pg.evaluate("KHPortfolio.holding('000000')")
        pg.locator('.pf-x').click()
        pg.evaluate('KHNotify.open()')
        lookup = pg.locator('[aria-label="알림 종목 검색"]')
        price = pg.locator('.nt-frow input')
        add = pg.locator('.nt-frow .nt-btn')
        lookup.fill('005930')
        pg.locator('.nt-srow').first.click()
        assert price.input_value() == '175900'
        lookup.fill('000660')
        assert price.input_value() == ''
        assert add.evaluate("""e=>{const r=e.getBoundingClientRect();
          return e.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))}""")
        price.fill('1')
        add.press('Enter')
        assert pg.evaluate("KHNotify.targets().map(t => t.code)") == ['000660']
        assert pg.evaluate("KHNotify.log().length === 0 && !KH.priceLive()")
        assert pg.evaluate("document.activeElement.matches('.nt-row')")
        lookup.fill('005930')
        pg.locator('.nt-srow').first.click()
        lookup.fill('')
        price.fill('500')
        add.click()
        assert pg.evaluate('KHNotify.targets().length') == 1
        assert pg.locator('.nt-form + [role=alert]').is_visible()
        pg.reload(wait_until='domcontentloaded')
        pg.wait_for_function("KH.quote('005930')?.p === 175900")
        assert holding() == [3, 150000, '연습', 77700]
        assert pg.evaluate("KHNotify.targets().map(t => t.code)") == ['000660']
        pg.evaluate("KHPortfolio.open(null,'005930')")
        pg.locator('.pf-sm').filter(has_text='삭제').click()
        assert not pg.evaluate("KHPortfolio.holding('005930')")
        assert pg.evaluate("KHPortfolio.note('005930')") == '연습'
        print('PASS', size, '보유·메모 보호와 목표가 등록·초점·새로고침')


def check_filter(browser, srv, size):
    with screen(browser, srv, size) as pg:
        pg.evaluate("KH.filterCodes(['005930','000000'], '선택 종목', e => e.dataset.seen='1')")
        assert pg.locator('.tile.code-hit').count() == 1
        assert '1개 표시' in pg.locator('#fltBar').inner_text()
        pg.locator('.viewseg button[data-v=table]').click()
        assert pg.locator('.list tbody tr').count() == 1
        pg.locator('.viewseg button[data-v=map]').click()
        pg.locator('.tabs [data-mkt=Q]').click()
        pg.wait_for_function("document.querySelector('#fltBar').innerText.includes('현재 지도에 없음')")
        assert not pg.locator('.tile.mdim').count()
        pg.locator('.fl-results').click()
        assert pg.locator('.fl-results').get_attribute('data-seen') == '1'
        pg.evaluate('KHNotify.open()')
        pg.keyboard.press('Escape')
        pg.locator('.nt-dlg').wait_for(state='hidden')
        assert pg.evaluate('!!KH.filteredCodes()')
        pg.keyboard.press('Escape')
        assert not pg.evaluate('KH.filteredCodes()')
        assert not pg.locator('#fltBar').is_visible()
        print('PASS', size, '필터 개수·표·0건·결과 복귀·Esc')


def check_watch(browser, srv, size):
    with screen(browser, srv, size) as pg:
        pg.evaluate("() => {KH.watch.add('005930'); KH.watch.add('000660')}")
        pg.locator('.tabs [data-mkt=WATCH]').click()
        pg.locator('.viewseg [data-v=table]').first.click()
        stars = pg.locator('#tablewrap .wbtn')
        assert stars.count() == 2
        stars.first.focus()
        pg.keyboard.press('Enter')
        # The quote refresh may replace the whole table between two Playwright calls.
        # Read both the current row and the focused button in one DOM snapshot.
        state = pg.evaluate("""() => {
          const buttons = document.querySelectorAll('#tablewrap .wbtn');
          return [buttons.length, buttons[0] === document.activeElement,
                  document.activeElement.dataset.w, KH.watch.list()];
        }""")
        assert state[:2] == [1, True] and [state[2]] == state[3], state
        pg.keyboard.press('Enter')
        empty = pg.locator('#tablewrap .map-empty')
        assert '관심종목이 아직 없어요' in empty.inner_text() and '표로 가기' in empty.inner_text()
        assert pg.evaluate("document.activeElement.matches('#tablewrap .map-empty button')")
        pg.keyboard.press('Enter')
        assert pg.evaluate("KH.market()==='K' && document.activeElement.matches('#tablewrap .wbtn')")
        print('PASS', size, '관심 표 마지막 별표 해제와 다음 동작')
        pg.locator('#news-t-watch').click()
        assert 'null' not in pg.locator('#news').inner_text()
        pg.keyboard.press('ArrowRight')
        assert pg.evaluate("document.activeElement.id==='news-t-news'")
        if size in ('m360','m390'):
            assert pg.locator('#news-h button').evaluate_all("""tabs=>tabs.length>=3 && tabs.every(e=>
                e.offsetWidth>=44 && e.offsetHeight>=44 && e.firstChild.clientWidth>=e.firstChild.scrollWidth)""")
        print('PASS', size, '뉴스 탭 이동·버튼 크기와 빈 관심 소식')


def check_touch_strip(browser, srv, size):
    with screen(browser, srv, size, motion='standard') as pg:
        pg.locator('#strip .xs-item').first.wait_for()
        pg.locator('#strip .xs-pp').wait_for()
        pg.locator('#news-t-disc').click()
        pg.locator('.dc-ktabs > button').first.wait_for()
        for selector in ('#strip .xs-item', '#strip .xs-pp', '.dc-ktabs > button'):
            sizes = pg.locator(selector).evaluate_all("""els=>els.filter(e=>e.offsetWidth)
                .map(e=>[e.offsetWidth,e.offsetHeight])""")
            assert sizes and min(min(pair) for pair in sizes) >= 44, (selector, sizes[:5])
        print('PASS', size, '시세 띠·일시 정지·공시 종류의 터치 영역')


def check_alerts(browser, srv):
    with screen(browser, srv, 'm390', today='2026-12-11', now='10:00', trade='10:00', session='reg') as pg:
        market = srv.fixtures['/api/quotes']
        market['marketStatus'] = {'KOSPI': 'OPEN', 'KOSDAQ': 'OPEN'}
        next(row for row in market['stocks'] if row['c'] == '005930').pop('nx', None)
        pg.evaluate("""localStorage.setItem('khm.targets', JSON.stringify([
          {code:'005930',dir:'above',price:1},{code:'005930',dir:'below',price:1}
        ]))""")
        pg.reload()
        pg.wait_for_function("KH.priceLive() && KH.marketStatus().KOSPI === 'OPEN'")
        tick = "document.dispatchEvent(new CustomEvent('kh:data'))"
        pg.evaluate(tick)
        pg.evaluate(tick)
        assert pg.evaluate("KHNotify.log().map(x=>x.code)") == ['005930']
        assert pg.evaluate("JSON.parse(localStorage.getItem('khm.targetsFired'))") == {'005930|above|1': '2026-12-11'}
        pg.reload()
        pg.wait_for_function("KH.priceLive() && KH.marketStatus().KOSPI === 'OPEN'")
        pg.evaluate(tick)
        assert pg.evaluate("KHNotify.log().length") == 0
        print('PASS 장중 목표가 도달과 같은 날 새로고침 중복 방지')
        pg.evaluate("""() => {
          KH.setReplay({date:'2026-12-10', t:'1000', prices:{'005930': {p:1, r:0}}});
          KHNotify.open('005930');
        }""")
        pg.locator('.nt-frow input').fill('2')
        pg.locator('.nt-frow .nt-btn').click()
        assert pg.evaluate("!KH.priceLive() && KHNotify.targets().length === 3")
        pg.evaluate(tick)
        assert pg.evaluate("KHNotify.log().length") == 0
        pg.evaluate("KH.setReplay(null)")
        pg.evaluate(tick)
        assert pg.evaluate("KHNotify.log().length") == 1
        print('PASS 리플레이 중 알림 보류와 실시간 복귀')


def check_storage(browser, srv):
    with screen(browser, srv, 'm390') as pg:
        pg.evaluate("""() => {
          const setItem=Storage.prototype.setItem;
          Storage.prototype.setItem=function(k,v) {
            if (['khm.portfolio','khm.notes','khm.targets'].includes(k)) throw new DOMException('quota');
            return setItem.call(this,k,v);
          };
          KHPortfolio.open(null, '005930');
        }""")
        pg.locator('#pf-qty').fill('2')
        pg.locator('.pf-form .pf-act').click()
        assert '저장하지 못했어요' in pg.locator('.pf-dlg [role=status]').first.inner_text()
        pg.locator('.pf-x').click()
        pg.evaluate("KHNotify.open('005930')")
        pg.locator('.nt-frow .nt-btn').click()
        assert '저장하지 못했어요' in pg.locator('.nt-form + [role=alert]').inner_text()
        print('PASS 기기 저장 실패 고지')


if __name__ == '__main__':
    with LocalServer(('127.0.0.1', 0), Handler) as server, sync_playwright() as pw:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        chrome = launch(pw)
        try:
            for key in ['m360', 'm390', 't768', 'd1280', 'd1920']:
                check_personal(chrome, server, key)
                check_filter(chrome, server, key)
                check_watch(chrome, server, key)
            for key in ('m360', 'm390', 'touch768'):
                check_touch_strip(chrome, server, key)
            check_storage(chrome, server)
            check_alerts(chrome, server)
        finally:
            chrome.close()
            server.shutdown()
