#!/usr/bin/env python3
"""Mock Worker for the 해외 · 원자재 tabs: serves web/ plus /api/world* (AGENTS.md §3-4) and quiet stubs for the other /api calls.

  python3 qa/world/mock_api.py [port=8803]

Routes: /api/world?kind=index|commodity[&with=fx,rates], /api/world/chart/<key>?tf=3m|1y (1d / unknown key → 400 like the Worker),
        /api/funds, /api/funds/chart/<key>?tf=3m|1y (증시 자금, AGENTS §3-32), /api/koreaexim?kind=fx|rate (수출입은행 고시),
        /api/quotes, /api/market, /api/replay/dates, /api/breadth, /api/themes, /data/<name>.json, static files from web/.
Test controls (not part of the contract):
  /__mode?world=ok|fail|empty|closed|slow|html404|drift&chart=ok|none|fail   switch failure modes
         &macro=off|on|eod|norates   환율 · 금리 (AGENTS §3-28): off (default) = an older Worker that ignores `with`; on = the
                                    fixtures/world_macro.json groups (달러/엔 = the computed cross, `calc`); eod = 달러/엔 as the
                                    Worker's fallback, the 레피니티브 daily close; norates = fx only
                                    (drift: every answer moves values a little, deterministically, to test in-place refresh)
         &funds=empty|on|stale|partial|gone|fail|slow   증시 자금: empty (default) = 200 with no items (the group stays absent, the
                                    console quiet — other suites are unaffected); on = fixtures/funds.json; stale = the same with
                                    stale:true; partial = 신용융자 rows a day older; gone = plain 404 (a Worker without the route);
                                    fail = 503 {error, code}; slow = on after 2.5 s
         &kx=empty|on|wait|stale|late|old|nobp|tona|fxfail|fail|gone|slow   수출입은행 고시 /api/koreaexim?kind=fx|rate (AGENTS
                                    §3-27 끝): empty (default) = 200 with no items (both tables stay absent, other suites unaffected);
                                    on = fixtures/koreaexim.json (today, 11:04 고시, exact); wait = Friday's posting + waiting (before
                                    11:00); stale = Friday + stale:true; late = today, first seen 13:20, not exact; old = Friday on a
                                    weekend (neither waiting nor stale); nobp = no prev (no 변화 column); tona = + TONA 익일; fxfail =
                                    fx 503 (rate ok); fail = both 503 {error, code}; gone = plain 404 (an older Worker); slow = on after 2.5 s
  /__stats   request counts per route        /__reset   counts + modes back to default
  /__last?kind=index|commodity   the last /api/world answer sent
"""
import json
import os
import pathlib
import random
import sys
import threading
import time
import urllib.parse
from datetime import date, timedelta
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parents[1]
sys.path.insert(0, str(ROOT / 'qa/live'))
from ws_mock import answer_live   # GET /api/live: {t:'off', reason:'closed'} like the real Worker outside the session
WEB = pathlib.Path(os.environ.get('WORLD_WEB') or ROOT / 'web')      # WORLD_WEB: another build (e.g. main's, for before / after shots)
FIX = HERE / 'fixtures'
WORLD = {k: json.loads((FIX / f'world_{k}.json').read_text(encoding='utf-8')) for k in ('index', 'commodity')}
CHARTS = json.loads((FIX / 'charts.json').read_text(encoding='utf-8'))
MACRO = json.loads((FIX / 'world_macro.json').read_text(encoding='utf-8'))
FUNDS = json.loads((FIX / 'funds.json').read_text(encoding='utf-8'))
KXIM = json.loads((FIX / 'koreaexim.json').read_text(encoding='utf-8'))
FUND_KEYS = {it['key']: it for it in FUNDS['items']}
KEYS = {it['key']: it for d in list(WORLD.values()) + [MACRO] for g in d['groups'] for it in g['items']}
MARKET_P = ROOT / 'qa/extras/fixtures/market.json'
MARKET = json.loads(MARKET_P.read_text(encoding='utf-8')) if MARKET_P.exists() else {'asOf': None, 'items': []}

SNAP = json.loads((ROOT / 'data/snapshot.json').read_text(encoding='utf-8'))
QUOTES = {k: v for k, v in SNAP.items() if k != 'stocks'}
QUOTES['afterHours'] = False
rows = []
for m in ('K', 'Q'):
    rows += sorted((x for x in SNAP['stocks'] if x['m'] == m and x['c'].endswith('0')), key=lambda x: -x['cap'])[:300]
QUOTES['stocks'] = rows

DEFAULT = {'world': 'ok', 'chart': 'ok', 'macro': 'off', 'funds': 'empty', 'kx': 'empty'}
MODE = dict(DEFAULT)
STATS = {}
LOCK = threading.Lock()
DRIFT = {'n': 0}
LAST = {}


def synth_chart(key, days):
    """Deterministic random walk ending at the item's current value (keys without a recorded chart)."""
    it = KEYS[key]
    rnd = random.Random(key)
    end = date.today()
    out, v = [], it['value']
    d = end
    while len(out) < days:
        if d.weekday() < 5:
            out.append([d.isoformat(), round(v, 4)])
            v = v / (1 + rnd.gauss(0.0004, 0.011))
        d -= timedelta(days=1)
    return out[::-1]


def funds_body():
    mode = MODE['funds']
    d = json.loads(json.dumps(FUNDS))
    if mode == 'stale':
        d['stale'] = True
    if mode == 'partial':
        d['partial'] = ['credit']
        for it in d['items']:
            if it['key'].startswith('credit'):
                it['basDt'], it['prevDt'] = '2026-11-12', '2026-11-11'
    return d


def kxim_body(kind):
    """/api/koreaexim?kind=fx|rate in the Worker's shape (fixtures/koreaexim.json + the mode)"""
    mode = MODE['kx']
    d = json.loads(json.dumps(KXIM[kind]))
    d['asOf'] = time.strftime('%Y-%m-%dT%H:%M:%S+09:00', time.gmtime(time.time() + 9 * 3600))
    if mode in ('wait', 'stale', 'old'):
        # Friday's posting is what is shown; its own prev = Thursday (the same offsets again, enough for a fixture)
        bp = {it['key']: it.get('bp') for it in d['items']} if kind == 'rate' else {}
        d['items'] = d['prev']['items'] if kind == 'fx' else [dict(it, bp=round(bp[it['key']] * 0.5, 2)) for it in d['prev']['items']]
        d.update(date='2026-11-13', today=False, firstSeen=None, exact=False)
        d['prev'] = dict(d['prev'], date='2026-11-12')
        if mode == 'wait':
            d['waiting'] = True
        if mode == 'stale':
            d['stale'] = True
    if mode == 'late':
        d.update(firstSeen='13:20', exact=False)
    if mode == 'nobp':
        d['prev'] = None
        for it in d['items']:
            it.pop('bp', None); it.pop('change', None)
    if mode == 'tona' and kind == 'rate':
        d['items'].insert(2, {'key': 'TONAON', 'family': 'TONA', 'cur': 'JPY', 'tenor': '익일', 'months': 0, 'name': 'TONA 익일물', 'value': 0.477, 'raw': '0.477', 'bp': 0.1})
    return d


def funds_chart(key, tf):
    """business days ending at the fixture value on its basDt (deterministic walk back)"""
    it = FUND_KEYS[key]
    rnd = random.Random('fd' + key)
    end = date.fromisoformat(it['basDt'])
    days = 64 if tf == '3m' else 250
    out, v, d = [], it['value'], end
    while len(out) < days:
        if d.weekday() < 5:
            out.append({'t': d.isoformat(), 'c': round(v, 2)})
            v = max(0.01, v / (1 + rnd.gauss(0.0005, 0.004 if it['unit'] == '억원' else 0.08)))
        d -= timedelta(days=1)
    return {'key': key, 'name': it['name'], 'tf': tf, 'unit': it['unit'], 'bars': out[::-1]}


def chart(key, tf):
    rows = CHARTS.get(key) or synth_chart(key, 252)
    cut = (date.today() - timedelta(days=92 if tf == '3m' else 366)).isoformat()
    return {'key': key, 'tf': tf, 'bars': [{'t': t, 'c': c} for t, c in rows if t >= cut]}


class H(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(WEB), **kw)

    def log_message(self, *a):
        pass

    def send_body(self, body, status=200, ctype='application/json; charset=utf-8'):
        self.send_response(status)
        self.send_header('content-type', ctype)
        self.send_header('cache-control', 'no-store')
        self.send_header('content-length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_json(self, obj, status=200):
        self.send_body(json.dumps(obj, ensure_ascii=False).encode(), status)

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = dict(urllib.parse.parse_qsl(u.query))
        path = u.path
        with LOCK:
            k = path if not path.startswith('/api/world/chart/') and not path.startswith('/api/funds/chart/') else path.rsplit('/', 1)[0]
            STATS[k] = STATS.get(k, 0) + 1
            if path == '/api/world':
                STATS['world:' + q.get('kind', '')] = STATS.get('world:' + q.get('kind', ''), 0) + 1
        if path == '/api/live':
            return answer_live(self)
        if path == '/__mode':
            MODE.update({k: v for k, v in q.items() if k in MODE})
            return self.send_json(MODE)
        if path == '/__stats':
            return self.send_json(STATS)
        if path == '/__reset':
            STATS.clear(); MODE.clear(); MODE.update(DEFAULT); DRIFT['n'] = 0
            return self.send_json({'ok': True})
        if path == '/api/world':
            kind = q.get('kind')
            if kind not in WORLD:
                return self.send_json({'error': 'kind는 index 또는 commodity여야 해요'}, 400)
            want = [x for x in (q.get('with') or '').split(',') if x] if MODE['macro'] != 'off' and 'with' in q else []
            if want and kind != 'commodity':
                return self.send_json({'error': 'with는 kind=commodity에만 쓸 수 있어요'}, 400)
            if want and not all(x in ('fx', 'rates') for x in want):
                return self.send_json({'error': 'with는 fx, rates 중에서 쉼표로 골라요'}, 400)
            mode = MODE['world']
            if mode == 'fail':
                return self.send_json({'error': '해외 시세를 불러오지 못했어요'}, 502)
            if mode == 'html404':
                return self.send_body(b'Not found', 404, 'text/plain')
            if mode == 'slow':
                time.sleep(2.5)
            d = json.loads(json.dumps(WORLD[kind]))
            for g in json.loads(json.dumps(MACRO['groups'])):
                if g['key'] in want and not (g['key'] == 'rates' and MODE['macro'] == 'norates'):
                    if g['key'] == 'fx' and MODE['macro'] == 'eod':
                        for it in g['items']:
                            if it['key'] == 'USDJPY':          # exchangeWorld/USDJPY as seen 2026-11-13 23:15 KST
                                it.clear(); it.update(key='USDJPY', name='달러/엔', value=159.83, change=0.07, ratio=0.04, status='CLOSE',
                                                      tradedAt='2026-11-12T00:00:00+09:00', unit='JPY', eod=True, via='레피니티브')
                    d['groups'].append(g)
            d['asOf'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
            if mode == 'empty':
                d['groups'] = []
            if mode == 'drift':
                DRIFT['n'] += 1
                n = DRIFT['n']
                for g in d['groups']:
                    for i, it in enumerate(g['items']):
                        step = ((i * 7 + len(it['key']) + n) % 5) - 2          # −2 … +2
                        prev = it['value'] - (it.get('change') or 0)
                        it['value'] = round(it['value'] * (1 + 0.004 * step * n), 4)
                        it['change'] = round(it['value'] - prev, 4)
                        it['ratio'] = round((it['value'] / prev - 1) * 100, 2) if prev else it.get('ratio')
                        if 'bp' in it:
                            it['bp'] = round(it['change'] * 100, 2)
            if mode == 'closed':
                for g in d['groups']:
                    for it in g['items']:
                        it['status'] = 'CLOSE'
            LAST[kind] = d
            return self.send_json(d)
        if path == '/__last':
            return self.send_json(LAST.get(q.get('kind', 'index')) or {})
        if path.startswith('/api/world/chart/'):
            key = urllib.parse.unquote(path.rsplit('/', 1)[1])
            if MODE['chart'] == 'none':
                return self.send_body(b'Not found', 404, 'text/plain')
            if MODE['chart'] == 'fail':
                return self.send_json({'error': '차트를 불러오지 못했어요'}, 502)
            if key not in KEYS:
                return self.send_json({'error': '알 수 없는 항목이에요'}, 400)
            tf = q.get('tf') or '3m'
            if tf not in ('3m', '1y'):
                return self.send_json({'error': 'tf는 3m 또는 1y여야 해요 (해외 분봉 원천이 없어요)'}, 400)
            return self.send_json(chart(key, tf))
        if path == '/api/funds' or path.startswith('/api/funds/'):
            mode = MODE['funds']
            if mode == 'gone':
                return self.send_body(b'Not found', 404, 'text/plain')
            if mode == 'fail':
                return self.send_json({'error': '증시 자금 자료를 아직 받지 못했어요', 'code': 'upstream'}, 503)
            if mode == 'slow':
                time.sleep(2.5)
            if path == '/api/funds':
                if mode == 'empty':
                    return self.send_json({'asOf': None, 'basDt': None, 'source': '금융투자협회', 'items': []})
                return self.send_json(funds_body())
            key = urllib.parse.unquote(path.rsplit('/', 1)[1])
            if not path.startswith('/api/funds/chart/') or key not in FUND_KEYS:
                return self.send_json({'error': '알 수 없는 항목이에요'}, 400)
            tf = q.get('tf') or '3m'
            if tf not in ('3m', '1y'):
                return self.send_json({'error': 'tf는 3m 또는 1y여야 해요'}, 400)
            return self.send_json(funds_chart(key, tf))
        if path == '/api/koreaexim':                   # 수출입은행 고시 (AGENTS §3-27 끝)
            kind, mode = q.get('kind'), MODE['kx']
            with LOCK:
                STATS['kx:' + str(kind)] = STATS.get('kx:' + str(kind), 0) + 1
            if kind not in ('fx', 'rate'):
                return self.send_json({'error': 'kind는 fx 또는 rate여야 해요'}, 400)
            if mode == 'gone':
                return self.send_body(b'Not found', 404, 'text/plain')
            if mode == 'fail' or (mode == 'fxfail' and kind == 'fx'):
                return self.send_json({'error': '수출입은행 고시를 아직 받지 못했어요', 'code': 'network'}, 503)
            if mode == 'empty':
                return self.send_json({'asOf': None, 'kind': kind, 'date': None, 'items': [], 'prev': None})
            if mode == 'slow':
                time.sleep(2.5)
            return self.send_json(kxim_body(kind))
        if path == '/api/quotes':
            return self.send_json(QUOTES)
        if path == '/api/market':
            return self.send_json(MARKET)
        if path == '/api/replay/dates':
            return self.send_json({'dates': []})
        if path == '/api/themes':
            return self.send_json({'asOf': None, 'themes': []})
        if path == '/api/calendar':
            return self.send_json({'days': {}, 'events': [], 'sources': {}})
        if path == '/api/customs':
            # Keep the commodity fixtures stable. Outage and retry paths run in test_market_states.py.
            return self.send_json({'items': []})
        if path == '/api/disclosures/today':        # 공시 (§3-29/§3-30): an empty, healthy day keeps the console quiet (qa/disclosure has the real cases)
            kst = time.gmtime(time.time() + 9 * 3600)
            z = {k: 0 for k in ('실적', '주요', '지분', '정기', '기타')}
            return self.send_json({'date': time.strftime('%Y-%m-%d', kst), 'asOf': time.strftime('%Y-%m-%dT%H:%M:%S+09:00', kst), 'rows': [],
                                   'counts': {'K': 0, 'Q': 0, 'total': 0, 'byKind': z, 'byKindMarket': {'K': dict(z), 'Q': dict(z)}}, 'since': '07:00'})
        if path == '/api/news':                       # news panel (§3-27): an empty, healthy answer keeps the console quiet
            return self.send_json({'asOf': None, 'items': [], 'sources': {}})
        if path == '/api/flows/market':   # 투자자별 순매수 (AGENTS §3-40): a quiet "before the open" day (all 0) — qa/flows has the real cases
            return self.send_json({'asOf': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()), 'date': time.strftime('%Y-%m-%d', time.gmtime(time.time() + 9 * 3600)),
                                   'K': {'personal': 0, 'foreign': 0, 'institutional': 0}, 'Q': {'personal': 0, 'foreign': 0, 'institutional': 0}})
        if path == '/api/time':                       # the clock's server time (§3-17): a 404 here was a console error on every page
            return self.send_json({'t': int(time.time() * 1000)})
        if path == '/api/breadth':
            return self.send_json({'m': q.get('m'), 'part': 1, 'parts': 1, 'asOf': None, 'rows': []})
        if path.startswith('/data/'):
            f = WEB / path[len('/data/'):]
            if f.suffix == '.json' and f.exists():
                return self.send_body(f.read_bytes())
            return self.send_json({'error': '아직 만들어지지 않은 파일이에요'}, 404)
        if path.startswith('/api/'):
            return self.send_json({'error': 'not mocked'}, 404)
        return super().do_GET()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8803
    srv = ThreadingHTTPServer(('127.0.0.1', port), H)
    print(f'world mock on http://127.0.0.1:{port}/', file=sys.stderr)
    srv.serve_forever()
