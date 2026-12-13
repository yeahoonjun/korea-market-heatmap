"""Verify the actual one-page PNG and canvas text bounds on the offline build."""
from pathlib import Path
import struct
import sys

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'qa'))
from common import launch, sync_playwright


def check_image(browser):
    ctx = browser.new_context(viewport={'width': 360, 'height': 780}, has_touch=True, locale='ko-KR')
    pg = ctx.new_page()
    errors = []
    pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto((ROOT / 'dist/index.html').as_uri())
    pg.locator('#summary .sm-tog').click()
    pg.wait_for_function("""() => {
       const m = KHSummary.model();
       return m.idx.length === 2 && m.br?.n && m.flows && m.tvTop?.length;
    }""")
    pg.evaluate("""() => {
      window.original = KHSummary.model();
      const orig = CanvasRenderingContext2D.prototype.fillText;
      CanvasRenderingContext2D.prototype.fillText = function(t, x, y, ...args) {
        if (this.canvas.width === 1080 && this.canvas.height === 1350) {
          const m = this.measureText(t);
          window.lines.push([t, x-m.actualBoundingBoxLeft, y-m.actualBoundingBoxAscent,
            x+m.actualBoundingBoxRight, y+m.actualBoundingBoxDescent]);
        }
        return orig.call(this, t, x, y, ...args);
      };
    }""")
    for mode in ('snapshot', 'long', 'partial'):
        pg.evaluate("""mode => {
          const m = structuredClone(original);
          window.lines = [];
          if (mode === 'long') {
            m.live = true;
            m.basis = 'int';
            m.priceTime = '10:23';
            m.mflows = {only:'K', date:'2026-12-11', at:'10:10', stale:true, all:[123, -34, -89]};
            const n = '긴 종목명과 테마 이름'.repeat(12);
            m.indUp = m.thUp = [{name:n, r: 18.9}, {name:n, r: 2.9}];
            m.indDn = m.thDn = [{name:n, r:-21.99}, {name:n, r:-1.33}];
            m.tvTop = [{n, r:-19.85, tv:10291}, {n, r:29.88, tv:7521}];
          }
          KHSummary.model = () => mode === 'partial' ? {date:m.date, idx:m.idx, br:m.br} : m;
        }""", mode)
        with pg.expect_download(timeout=10000) as event:
            assert pg.evaluate("KHSummary.saveSummaryImage()")
        dl = event.value
        content = dl.path().read_bytes()
        assert struct.unpack('>II', content[16:24]) == (1080, 1350)
        assert dl.suggested_filename == 'panse-summary-' + pg.evaluate("original.date").replace('-', '') + '.png'
        dl.delete()
        lines = pg.evaluate("lines")
        labels = [row[0] for row in lines]
        if mode == 'snapshot':
            assert all(s in labels for s in ('코스피', '코스닥', '투자자 순매수', '업종 등락', '주요 종목')), labels
            assert all(s in labels for s in pg.evaluate("""['K','Q'].map(k=>
                '보합 ' + original.br[k].fl.toLocaleString('ko-KR'))"""))
        elif mode == 'long':
            assert any('10:23' in s for s in labels)
            assert any('코스피만' in s and '이전 자료' in s for s in labels)
        else:
            assert any('자료를 확인할 수 없어요' in s for s in labels)
        assert lines[-1][0] == '투자 판단의 근거로 쓰지 마세요.'
        assert 'NaN' not in str(lines) and 'undefined' not in str(lines)
        for i, (t, x1, y1, x2, y2) in enumerate(lines):
            assert 0 <= x1 < x2 <= 1080 and 0 <= y1 < y2 <= 1350, t
            for other, a, b, c, d in lines[:i]:
                assert x1 >= c or a >= x2 or y1 >= d or b >= y2, (t, other)
        assert not errors, errors
        print('PASS summary PNG', mode, len(lines), 'text bounds')
    ctx.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        chrome = launch(pw)
        try:
            check_image(chrome)
        finally:
            chrome.close()
