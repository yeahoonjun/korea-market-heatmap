#!/usr/bin/env python3
"""Design-standard audit of src/groups (핵심 기업집단 보기, Phase 4, §3-36)."""
import pathlib
import re
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))
from stdaudit import Audit, common, in_build, parse, read  # noqa: E402

CSS, JS = read('src/groups/groups.css'), read('src/groups/groups.js')
A = Audit()
css, R, D, KF = parse(CSS)
HEIGHT = {'.gr-open svg': 'icon box 16'}
common(A, 'groups.css', css, R, D, KF,
       amber_ok=lambda s: bool(re.search(r':focus|aria-pressed="true"|\[data-on="1"\]', s)),
       height_ok=lambda s, k, v: HEIGHT.get(s))
A.check('groups.js: no hand-written bezier / ease-* / literal WAAPI durations',
        not re.search(r'cubic-bezier|["\']ease(-in|-out|-in-out)?["\']|duration:\s*\d', JS))
in_build(A, 'groups', ['.gr-dlg{', '.gr-tbar{'])
sys.exit(A.done())
