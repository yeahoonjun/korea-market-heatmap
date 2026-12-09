#!/usr/bin/env python3
"""Design-standard audit of src/notify (가격 알림 · 브리핑, Phase 4-A)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/notify/notify.css'), read('src/notify/notify.js')
A = Audit()
css, R, D, KF = parse(CSS)
HEIGHT = {'.nt-open svg': 'icon box 16'}
common(A, 'notify.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus|aria-pressed="true"|\[data-on="1"\]', s)),
       height_ok=lambda s, k, v: HEIGHT.get(s))
A.check('notify.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
in_build(A, 'notify', ['.nt-dlg{', '.nt-chip{'])
sys.exit(A.done())
