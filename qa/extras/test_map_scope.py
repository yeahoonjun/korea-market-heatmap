"""Distribution counts, stock focus, tiny tiles and the matching table on the offline build."""
import os
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'qa'))
from common import launch, sync_playwright, VIEWPORTS


def check(b, key):
    ctx = b.new_context(**VIEWPORTS[key], timezone_id='Asia/Seoul', locale='ko-KR')
    ctx.add_init_script("""try{
      sessionStorage.setItem('khm.intro','1');
      for (const [k,v] of Object.entries({market:'K',motion:'reduced',theme:'glass-dark',topN:300,tickerPaused:true}))
        localStorage.setItem('khm.'+k,JSON.stringify(v));
    }catch(e){}""")
    pg = ctx.new_page()
    pg.set_default_timeout(5000)
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('console', lambda e: errors.append(e.text[:140]) if e.type == 'error' else None)

    def shot(part, name):
        d = os.environ.get('MAP_SCOPE_SHOTS')
        if not d:
            return
        Path(d).mkdir(parents=True, exist_ok=True)
        pg.locator(part).first.screenshot(path=str(Path(d) / f'scope-{key}-{name}.png'), scale='css')

    def toggle(next_view):
        pg.locator(f'.viewseg [data-v={next_view}]').click()
        pg.wait_for_function('v=>KH.view()===v', arg=next_view)

    def scope():
        return pg.locator('#hist button').evaluate_all("""bs=>bs.map(b=>[
          +b.querySelector('.cnt').textContent,+b.querySelector('.local').textContent,b.getAttribute('aria-label'),
          b.offsetHeight,b.offsetWidth,b.scrollWidth-b.clientWidth])""")

    def codes():
        return sorted(pg.locator('#map .tile[data-c]:not(.dim,.mdim,.leaving)').evaluate_all('a=>a.map(b=>b.dataset.c)'))

    def table_codes():
        return sorted(pg.locator('#tablewrap tbody tr[data-c]').evaluate_all('a=>a.map(b=>b.dataset.c)'))

    try:
        pg.goto((ROOT/'dist/index.html').as_uri())
        pg.wait_for_selector('#map .tile')
        pg.evaluate('document.fonts.ready')
        pg.wait_for_timeout(420)
        shot('section.card:has(#hist)', 'hist')
        shot('.stage', 'map')
        counts = scope()
        print(key, '범위', len(codes()), [(x[0], x[1]) for x in counts], pg.locator('#viewLink').inner_text(), flush=True)
        assert sum(x[1] for x in counts) == len(codes())
        assert sum(x[0] for x in counts) > len(codes())
        assert all('지도' in x[2] and '전체' in x[2] and x[5] <= 1 for x in counts), counts
        if key in ('m360','m390'):
            assert min(min(x[3:5]) for x in counts) >= 44
            assert pg.locator('#viewLink').is_visible()
        code = pg.locator('.tile[data-c]').nth(6).get_attribute('data-c')
        pg.locator(f'.tile[data-c="{code}"]').focus()
        all_codes = codes()
        if pg.locator('#viewLink').is_visible():
            pg.locator('#viewLink').click()
        else:
            toggle('table')
        assert all_codes == table_codes()
        assert pg.evaluate("document.activeElement.dataset.c") == code
        pg.locator('#viewLink').click()
        assert pg.evaluate("document.activeElement.dataset.c") == code
        # Filters shown on the map and in the table must also apply to the pre-selection counts.
        subset = codes()[:9]
        pg.evaluate("list=>KH.filterCodes(list,'선택 종목')", subset)
        counts = scope()
        assert sum(x[1] for x in counts) == 9
        n = max(range(9), key=lambda i: counts[i][1])
        chosen = counts[n][1]
        pg.locator('#hist button').nth(n).click()
        assert len(codes()) == chosen
        before = codes()
        toggle('table')
        assert table_codes() == before
        assert f'표에 {chosen}개' in pg.locator('#fltBar').inner_text()
        toggle('map')
        assert pg.locator('#hist button').nth(n).get_attribute('aria-pressed') == 'true'
        pg.locator('#fltBar .fl-x').last.click()
        pg.locator('#q').fill('005930')
        assert sum(x[1] for x in scope()) == 1
        pg.locator('#q').fill('')
        pg.locator('#q').press('Escape')
        pg.locator('.ind button.hd:visible').first.click()
        pg.wait_for_timeout(360)
        industry = codes()
        toggle('table')
        assert industry and industry == table_codes()
        toggle('map')
        assert codes() == industry
        if key in ('m360','m390'):
            pg.locator('#exploreBtn').click()
            pg.locator('#headerPicker .header-picker-list button').filter(has_text='테마').click()
        else:
            pg.locator('.tabs [data-mkt=THEME]').click()
        pg.locator('#map .tile.th').first.click()
        pg.wait_for_selector('.tile[data-c]')
        themed = codes()
        toggle('table')
        assert themed and themed == table_codes()
        toggle('map')
        assert codes() == themed
        assert not pg.evaluate('document.documentElement.scrollWidth>innerWidth')
        assert not errors, errors
        print('PASS scope', key, '분포 · 표 · 선택 · 검색 · 업종 · 테마', flush=True)
    finally:
        ctx.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        chrome = launch(pw)
        try:
            for size in VIEWPORTS:
                check(chrome, size)
        finally:
            chrome.close()
