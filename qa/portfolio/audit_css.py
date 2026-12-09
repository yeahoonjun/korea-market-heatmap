#!/usr/bin/env python3
"""Design-standard audit of src/portfolio (보유 종목 손익 · 내 보유 히트맵, Phase 3)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/portfolio/portfolio.css'), read('src/portfolio/portfolio.js')
A = Audit()
css, R, D, KF = parse(CSS)
HEIGHT = {
    '.pf-btn svg': 'icon box 16',
    '.pf-grab::before': 'the sheet grip 36 × 4 (as every sheet)',
}
common(A, 'portfolio.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus|aria-pressed="true"', s)),
       height_ok=lambda s, k, v: HEIGHT.get(s))
A.check('portfolio.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
in_build(A, 'portfolio', ['.pf-dlg{', '.pf-map{'])
sys.exit(A.done())
