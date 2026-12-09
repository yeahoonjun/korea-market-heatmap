#!/usr/bin/env python3
"""Design-standard audit of src/rotation (장중 섹터 회전 타임라인, Phase 4-C)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/rotation/rotation.css'), read('src/rotation/rotation.js')
A = Audit()
css, R, D, KF = parse(CSS)
HEIGHT = {'.rt-open svg': 'icon box 16'}
common(A, 'rotation.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus|aria-pressed="true"', s)),
       height_ok=lambda s, k, v: HEIGHT.get(s))
A.check('rotation.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
in_build(A, 'rotation', ['.rt-dlg{', '.rt-svg{'])
sys.exit(A.done())
