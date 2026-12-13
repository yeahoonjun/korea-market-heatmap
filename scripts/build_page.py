#!/usr/bin/env python3
"""Build the heatmap pages from src/template.html + data/snapshot.json.

Outputs
  dist/index.html        snapshot mode (no network calls) — what gets published as the artifact
  web/index.html         live mode page — the Worker serves it from GitHub (raw.githubusercontent.com)
  web/vendor/d3.min.js   self-hosted D3 (no external cdnjs dependency)
  web/fonts/NotoSerifKR-head-subset.woff2  on-demand serif subset (live mode paper theme)
  web/universe.json      top 300 stocks per market + 업종/섹터, read by the Worker's /api/quotes
  web/names.json         every stock's name + market (live search beyond the streamed 600)
  web/close.json         KRX 15:30 closes for every stock (only when the snapshot is pinned to the close)

Flags
  --data-only            update dist/index.html and web/*.json only; keep web/index.html untouched
                         (used by daily.yml so automated data updates never conflict with frontend edits)
"""
import base64, hashlib, json, pathlib, re, shutil, sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
args = [a for a in sys.argv[1:] if a != "--data-only"]
DATA_ONLY = "--data-only" in sys.argv[1:]
tpl = (ROOT / "src/template.html").read_text(encoding="utf-8")
SNAP_PATH = pathlib.Path(args[0]) if args else ROOT / "data/snapshot.json"
snap = json.loads((SNAP_PATH).read_text(encoding="utf-8"))

# keep only the fields the page reads, compact separators, and make it safe inside <script>
keep = ("c", "n", "m", "s", "i", "cap", "p", "d", "r", "tv", "v", "lim", "op", "hi", "lo")
snap["stocks"] = [{k: s[k] for k in keep if k in s} for s in snap["stocks"]]
blob = json.dumps(snap, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")

FONT_INLINE = (
    "<style>@font-face{font-family:'Pretendard Variable';font-weight:45 920;font-style:normal;font-display:swap;"
    "src:url(data:font/woff2;base64,"
    + base64.b64encode((ROOT / "src/fonts/PretendardVariable-subset.woff2").read_bytes()).decode()
    + ") format('woff2-variations')}</style>"
)
# 명조 제목 (themes.md §5, paper only, off by default): snapshot carries the subset inline; live loads /fonts/NotoSerifKR-head-subset.woff2 on demand
SERIF_INLINE = ('<script type="application/octet-stream" id="kh-serif">'
                + base64.b64encode((ROOT / "src/fonts/NotoSerifKR-head-subset.woff2").read_bytes()).decode() + '</script>')
FONT_CDN = ('<link rel="stylesheet" crossorigin href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/'
            'dist/web/variable/pretendardvariable-dynamic-subset.min.css">')
ICON_SVG = (ROOT / "src/pwa/icon.svg").read_bytes()
ICON_VERSION = hashlib.sha256(ICON_SVG).hexdigest()[:10]
PWA_HEAD = ('<link rel="manifest" href="/manifest.webmanifest">\n'
            '<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">\n'
            f'<link rel="icon" type="image/x-icon" sizes="16x16 32x32 48x48" href="/favicon.ico?v={ICON_VERSION}">')
ICON_INLINE = "data:image/svg+xml;base64," + base64.b64encode(ICON_SVG).decode()

LIVE_BOOT = json.dumps({"asOf": None, "source": "네이버 증권", "marketStatus": {}, "index": {}, "stocks": []}, ensure_ascii=False)

D3_INLINE = "<script>\n" + (ROOT / "src/vendor/d3-7.9.0.min.js").read_text(encoding="utf-8").replace("</script", "<\\/script") + "\n</script>"
D3_LIVE = '<script src="/vendor/d3.min.js"></script>'


def compact_css(css: str) -> str:
    """Strip non-marker CSS comments and leading whitespace while keeping rule spacing intact for QA audits."""
    def keep_or_drop(m):
        txt = m.group(0)
        return txt if "Extras: market strip, tools" in txt else ""
    css = re.sub(r"/\*.*?\*/", keep_or_drop, css, flags=re.S)
    lines = [ln.strip() for ln in css.splitlines() if ln.strip()]
    return "\n".join(lines)


def compact_js(js: str) -> str:
    """Safely strip standalone full-line comments and leading indentation without risking string/regex literals."""
    out = []
    in_block = False
    for raw in js.splitlines():
        s = raw.strip()
        if not s:
            continue
        if in_block:
            if "*/" in s:
                after = s.split("*/", 1)[1].strip()
                in_block = False
                if after:
                    out.append(after)
            continue
        if s.startswith("//"):
            continue
        if s.startswith("/*"):
            if "*/" in s[2:]:
                after = s[2:].split("*/", 1)[1].strip()
                if after:
                    out.append(after)
            else:
                in_block = True
            continue
        out.append(s)
    return "\n".join(out)


def compact_template(html: str) -> str:
    """Compact <style> and the main <script> blocks inside template.html safely."""
    html = re.sub(r"(<style>)(.*?)(</style>)", lambda m: m.group(1) + "\n" + compact_css(m.group(2)) + "\n" + m.group(3), html, flags=re.S)
    def comp_script(m):
        attrs, body = m.group(1), m.group(2)
        if 'application/json' in attrs or 'application/octet-stream' in attrs or 'src=' in attrs:
            return m.group(0)
        return f"<script{attrs}>\n{compact_js(body)}\n</script>"
    return re.sub(r"<script([^>]*)>(.*?)</script>", comp_script, html, flags=re.S)


TPL_COMPACT = compact_template(tpl)


def page(mode: str) -> str:
    assert "__SNAPSHOT__" in tpl and "__MODE__" in tpl and "<!--__FONT__-->" in tpl and "<!--__D3__-->" in tpl
    # the artifact's content-security policy blocks jsDelivr, so the snapshot page carries a font subset and d3 inline
    font = FONT_INLINE if mode == "snapshot" else FONT_CDN
    serif = SERIF_INLINE if mode == "snapshot" else ""
    pwa = "" if mode == "snapshot" else PWA_HEAD
    d3_tag = D3_INLINE if mode == "snapshot" else D3_LIVE
    data = blob if mode == "snapshot" else LIVE_BOOT
    extra = embedded_data() if mode == "snapshot" else ""
    return (TPL_COMPACT
            .replace("<!--__PWA_HEAD__-->", pwa)
            .replace("__ICON_URL__", ICON_INLINE if mode == "snapshot" else f"/icon.svg?v={ICON_VERSION}")
            .replace("<!--__D3__-->", d3_tag)
            .replace("<!--__FONT__-->", font)
            .replace("<!--__SERIF__-->", serif)
            .replace("<!--__STOCK__-->", extra + stock_module())
            .replace("__MODE__", mode)
            .replace("__SNAPSHOT__", data))


def module(folder: str, name: str) -> str:
    """Inline src/<folder>/<name>.css and .js (missing files → nothing)."""
    css_p, js_p = ROOT / f"src/{folder}/{name}.css", ROOT / f"src/{folder}/{name}.js"
    out = ""
    if css_p.exists():
        out += "<style>\n" + compact_css(css_p.read_text(encoding="utf-8")) + "\n</style>\n"
    if js_p.exists():
        out += "<script>\n" + compact_js(js_p.read_text(encoding="utf-8")).replace("</script", "<\\/script") + "\n</script>\n"
    return out


def stock_module() -> str:
    """The stock page (src/stock/), the extras (src/extras/), world (src/world/), news (src/news/), disclosure (src/disclosure/),
    policy (src/policy/) and live (src/live/) are inlined after the heatmap script."""
    return (module("ui", "spring") + module("compare", "compare") + module("stock", "stock") + module("extras", "extras") + module("world", "world") + module("news", "match") + module("news", "news")
            + module("disclosure", "disc") + module("policy", "policy") + module("live", "live")
            + module("calendar", "calendar")   # 일정 tab (AGENTS §3-33 · §3-37 ② · ⑤-ⓑ)
            + module("why", "why")             # 같은 날 소식 · 관심종목 소식 모아보기 (AGENTS §3-37 ① · ⑤-ⓒ)
            + module("alerts", "alerts")       # 화면 안 알림 (AGENTS §3-37 ④)
            + module("screener", "screener")   # 조건 검색 스크리너 (Phase 2)
            + module("sync", "sync")           # E2EE 암호화 동기화 · 백업 (Phase 3)
            + module("portfolio", "portfolio") # 보유 종목 손익 · 메모 · 내 보유 히트맵 (Phase 3)
            + module("consensus", "consensus") # 컨센서스 변화 추이 — 초대 전용 (Phase 3)
            + module("groups", "groups")       # 핵심 기업집단(그룹) 보기 (Phase 4, §3-36)
            + module("rotation", "rotation")   # 장중 섹터 회전 타임라인 (Phase 4)
            + module("notify", "notify")       # 가격 알림 · 장전/마감 브리핑 (Phase 4)
            + module("flows", "flows")         # 투자자별 순매수 카드 (AGENTS §3-40): before summary, which shares its /api/flows/market (KHFlows.market)
            # 오늘의 시장 요약 카드 (docs/standards/market-summary.md, AGENTS §3-34): last — it reads what the others already hold (KH.disclosures …)
            + module("summary", "summary")
            + module("summary", "image")       # 공유용 시장 요약 한 장
            + module("nxt", "nxt"))            # 프리·애프터마켓 NXT 장외 흐름 카드 (Phase 2, #summary 바로 뒤)


DATA_FILES = ("themes", "periods", "flows", "market", "alerts", "marks", "groups")   # alerts: 시장 경보 (AGENTS §3-37 ⓐ); market: /api/market after the close; marks: 지도 배지 (§3-41); groups: 핵심 기업집단 (§3-36)


def embedded_data() -> str:
    """Snapshot mode can't fetch, so the daily data files ride along as JSON blocks: <script id="kh-data-themes">."""
    out = ""
    for name in DATA_FILES:
        f = ROOT / "web" / f"{name}.json"
        if f.exists():
            txt = json.dumps(json.loads(f.read_text(encoding="utf-8")), ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
            out += f'<script id="kh-data-{name}" type="application/json">{txt}</script>\n'
    return out


(ROOT / "web").mkdir(exist_ok=True)
if (ROOT / "data/groups.json").exists():
    shutil.copyfile(ROOT / "data/groups.json", ROOT / "web/groups.json")
live_kb = None
if not DATA_ONLY:
    live_html = page("live")
    (ROOT / "web/index.html").write_text(live_html, encoding="utf-8")
    live_kb = len(live_html.encode("utf-8")) // 1024
    for f in (ROOT / "src/pwa").iterdir():          # manifest, service worker, icons for "add to home screen"
        shutil.copyfile(f, ROOT / "web" / f.name)
    (ROOT / "web/vendor").mkdir(exist_ok=True)
    shutil.copyfile(ROOT / "src/vendor/d3-7.9.0.min.js", ROOT / "web/vendor/d3.min.js")
    (ROOT / "web/fonts").mkdir(exist_ok=True)
    shutil.copyfile(ROOT / "src/fonts/NotoSerifKR-head-subset.woff2", ROOT / "web/fonts/NotoSerifKR-head-subset.woff2")

(ROOT / "dist").mkdir(exist_ok=True)
snap_html = page("snapshot")
(ROOT / "dist/index.html").write_text(snap_html, encoding="utf-8")

LIVE_PER_MARKET = 300
B36 = "0123456789abcdefghijklmnopqrstuvwxyz"
pairs, pair_ix = [], {}
uni = {}
for m in ("K", "Q"):
    rows = sorted((x for x in snap["stocks"] if x.get("m") == m and x["c"].endswith("0")), key=lambda x: -x.get("cap", 0))[:LIVE_PER_MARKET]
    enc = []
    for x in rows:
        key = (x.get("i") or "기타", x.get("s") or "기타")
        if key not in pair_ix:
            pair_ix[key] = len(pairs); pairs.append(list(key))
        ix = pair_ix[key]
        enc.append(x["c"] + B36[ix // 36] + B36[ix % 36])
    uni[m] = "".join(enc)
streamed = set(uni["K"][k:k + 6] for k in range(0, len(uni["K"]), 8)) | set(uni["Q"][k:k + 6] for k in range(0, len(uni["Q"]), 8))
xs = []
for x in snap["stocks"]:                       # everything else: sector lookup only (not streamed)
    if x["c"] in streamed:
        continue
    key = (x.get("i") or "기타", x.get("s") or "기타")
    if key not in pair_ix:
        pair_ix[key] = len(pairs); pairs.append(list(key))
    ix = pair_ix[key]
    xs.append(x["c"] + B36[ix // 36] + B36[ix % 36] + x.get("m", "K"))
uni["X"] = "".join(xs)
uni["I"] = pairs
(ROOT / "web/universe.json").write_text(json.dumps(uni, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def dump(name, obj):
    (ROOT / "web" / name).write_text(json.dumps(obj, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


# names for live search: every stock incl. preferred shares
dump("names.json", {"asOf": snap.get("asOf"), "n": {x["c"]: [x["n"], x.get("m", "K")] for x in snap["stocks"]}})

# KRX regular-session closes: only when the snapshot was pinned to the close (build_snapshot.py --close krx|auto)
as_of = snap.get("asOf") or ""
pinned = snap.get("close") == "krx" or (snap.get("close") is None and as_of[11:16] in ("15:30", "16:30")
                                         and all(v != "OPEN" for v in (snap.get("marketStatus") or {}).values()))
close_p = ROOT / "web/close.json"
if pinned:
    # rows [종가, 전일대비, 등락률, lim?] — the 4th is 1 (상한가) / −1 (하한가) only when set; "lim": true says the rows carry it
    # (an older file without the key: readers fall back to the ±29.5 % guess). AGENTS §3-3 · §3-34 ⑤
    lim_of = lambda x: [x["lim"]] if x.get("lim") in (1, -1) else []
    dump("close.json", {"date": as_of[:10], "asOf": as_of, "lim": True,
                        "c": {x["c"]: [x.get("p"), x.get("d"), x.get("r")] + lim_of(x) for x in snap["stocks"] if x.get("p")}})
elif close_p.exists():
    close_p.unlink()                            # never leave a stale close file next to unpinned prices
live_info = f"  web/index.html={live_kb}KB" if live_kb is not None else "  (--data-only)"
print(f"stocks={len(snap['stocks'])}{live_info}  dist/index.html={len(snap_html.encode('utf-8'))//1024}KB  close.json={'yes' if pinned else 'no'}", file=sys.stderr)
