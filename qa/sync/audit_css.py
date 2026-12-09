#!/usr/bin/env python3
"""Design-standard audit of src/sync (E2EE 암호화 동기화, Phase 3)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/sync/sync.css'), read('src/sync/sync.js')
A = Audit()
css, R, D, KF = parse(CSS)
HEIGHT = {'.sy-grab::before': 'the sheet grip 36 × 4 (as every sheet)'}
common(A, 'sync.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus|aria-pressed="true"|\[data-st="done"\]', s)),
       height_ok=lambda s, k, v: HEIGHT.get(s))
A.check('sync.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
in_build(A, 'sync', ['.sy-dlg{', '.sy-code{'])
sys.exit(A.done())
