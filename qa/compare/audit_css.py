#!/usr/bin/env python3
"""Design-standard audit of src/compare (종목 페이지 멀티 비교 탭, Phase 2)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/compare/compare.css'), read('src/compare/compare.js')
A = Audit()
css, R, D, KF = parse(CSS)
common(A, 'compare.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus|aria-pressed="true"', s)))
A.check('compare.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
in_build(A, 'compare', ['.cmp-wrap{', '.cmp-tbl{'])
sys.exit(A.done())
