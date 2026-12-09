#!/usr/bin/env python3
"""Design-standard audit of src/consensus (컨센서스 변화 추이 — 초대 전용, Phase 3)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/consensus/consensus.css'), read('src/consensus/consensus.js')
A = Audit()
css, R, D, KF = parse(CSS)
HEIGHT = {
    '.cn-btn svg': 'icon box 16',
    '.cn-grab::before': 'the sheet grip 36 × 4 (as every sheet)',
}
common(A, 'consensus.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus|aria-pressed="true"', s)),
       height_ok=lambda s, k, v: HEIGHT.get(s))
A.check('consensus.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
in_build(A, 'consensus', ['.cn-box{', '.cn-dlg{'])
sys.exit(A.done())
