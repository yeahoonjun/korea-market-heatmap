#!/usr/bin/env python3
"""Design-standard audit of src/nxt (프리·애프터마켓 NXT 장외 흐름 카드, Phase 2)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/nxt/nxt.css'), read('src/nxt/nxt.js')
A = Audit()
css, R, D, KF = parse(CSS)
common(A, 'nxt.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus|aria-pressed="true"', s)))
A.check('nxt.css: live dot uses --live', '.nx-pill.live::before{' in CSS and 'background:var(--live)' in CSS)
A.check('nxt.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
in_build(A, 'nxt', ['.nxt-card{', '.nx-pill.live{'])
sys.exit(A.done())
