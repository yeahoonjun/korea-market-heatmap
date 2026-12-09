#!/usr/bin/env python3
"""Design-standard audit of src/screener (조건 검색 스크리너, Phase 2)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/screener/screener.css'), read('src/screener/screener.js')
A = Audit()
css, R, D, KF = parse(CSS)
HEIGHT = {
    '.sc-btn svg': 'icon box 16',
    '.sc-grab::before': 'the sheet grip 36 × 4 (as every sheet)',
}
common(A, 'screener.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus|aria-pressed="true"|\[data-on="1"\]|\.sc-cnt\b', s)),
       height_ok=lambda s, k, v: HEIGHT.get(s))
A.check('screener.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
in_build(A, 'screener', ['.sc-dlg{', '.sc-filt{'])
sys.exit(A.done())
