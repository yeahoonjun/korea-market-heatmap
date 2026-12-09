#!/usr/bin/env python3
"""Design-standard audit of src/alerts (④ 화면 안 알림, AGENTS §3-37 ④)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/alerts/alerts.css'), read('src/alerts/alerts.js')
A = Audit()
css, R, D, KF = parse(CSS)
common(A, 'alerts.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus', s)))
A.check('alerts.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
in_build(A, 'alerts', ['.ka-host{', '.ka-toast{'])
sys.exit(A.done())
