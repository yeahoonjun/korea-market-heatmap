#!/usr/bin/env python3
"""Design-standard audit of src/why (① 같은 날 소식 · ⑤-ⓒ 관심종목 소식 모아보기, AGENTS §3-37)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/why/why.css'), read('src/why/why.js')
A = Audit()
css, R, D, KF = parse(CSS)
common(A, 'why.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus', s)))
A.check('why.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
A.check('why.js: no forbidden causal wording in UI strings',
        not re.search(r'["\'][^"\']*(급등|급락|때문에)[^"\']*["\']', JS))
in_build(A, 'why', ['.wy-box{', '.wn-pane{'])
sys.exit(A.done())
