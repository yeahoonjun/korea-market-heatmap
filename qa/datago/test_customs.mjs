// 관세청 주요 품목 월별 수출 Worker 점검 — node qa/datago/test_customs.mjs
import assert from 'node:assert/strict';
import { customsWindow, parseCustomsRows, customsRoute, CUSTOMS_ITEMS } from '../../worker/src/datago_customs.js';
import { dgResetMemory } from '../../worker/src/datago.js';

const SECRET = 'CUSTOMS_SECRET_KEY_12345';
let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('PASS', name); }
  catch (e) { fail++; console.log('FAIL', name, '\n   ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e); }
}

class FakeKV {
  constructor() { this.m = new Map(); }
  async get(k, type) { const v = this.m.get(k); if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; }
  async put(k, v) { this.m.set(k, String(v)); }
}

await t('customsWindow: 14개월 창(YYYYMM) 계산', () => {
  const w = customsWindow(Date.parse('2026-12-09T10:00:00+09:00'));
  assert.equal(w.strtYymm, '202510');
  assert.equal(w.endYymm, '202612');
});

await t('parseCustomsRows: 총계 제외 · 백만 달러 환산 · 월순 정렬', () => {
  const rows = [
    { year: '총계', expDlr: '99999999999', impDlr: '50000000000' },
    { year: '2026.11', expDlr: '12500000000', impDlr: '5200000000', balPayments: '7300000000' },
    { year: '2025.11', expDlr: '10000000000', impDlr: '4800000000', balPayments: '5200000000' },
    { year: '2026.10', expDlr: '11000000000', impDlr: '4900000000', balPayments: '6100000000' },
  ];
  const pts = parseCustomsRows(rows);
  assert.deepEqual(pts.map(p => p.ym), ['2025-11', '2026-10', '2026-11']);
  assert.equal(pts[2].exp, 12500);
  assert.equal(pts[2].bal, 7300);
});

const SAMPLE_XML = (hs) => {
  const mul = hs === '8542' ? 10 : 5;
  return `<?xml version="1.0" encoding="UTF-8"?><response><header><resultCode>00</resultCode><resultMsg>NORMAL SERVICE.</resultMsg></header><body><items>
    <item><year>총계</year><expDlr>${mul * 5000000000}</expDlr><impDlr>1000000000</impDlr></item>
    <item><year>2025.11</year><expDlr>${mul * 1000000000}</expDlr><impDlr>400000000</impDlr><balPayments>${mul * 1000000000 - 400000000}</balPayments></item>
    <item><year>2026.10</year><expDlr>${mul * 1100000000}</expDlr><impDlr>420000000</impDlr><balPayments>${mul * 1100000000 - 420000000}</balPayments></item>
    <item><year>2026.11</year><expDlr>${mul * 1250000000}</expDlr><impDlr>450000000</impDlr><balPayments>${mul * 1250000000 - 450000000}</balPayments></item>
  </items><totalCount>4</totalCount></body></response>`;
};

let MODE = 'ok';
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  if (MODE === '403') return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
  const hs = u.searchParams.get('hsSgn');
  return new Response(SAMPLE_XML(hs), { status: 200, headers: { 'content-type': 'application/xml' } });
};

await t('customsRoute: GET /api/customs XML 파싱 · YoY(+25%) · 차트 엔드포인트', async () => {
  dgResetMemory();
  MODE = 'ok';
  const env = { REPLAY: new FakeKV(), DATA_GO_KR_KEY: SECRET };
  const u1 = new URL('https://panse.pages.dev/api/customs');
  const r1 = await customsRoute(new Request(u1), env, null, u1);
  assert.equal(r1.status, 200);
  const b1 = await r1.json();
  assert.equal(b1.items.length, CUSTOMS_ITEMS.length);
  const semi = b1.items.find(x => x.key === 'semi');
  assert.equal(semi.value, 12500);
  assert.equal(semi.yoy, 25);
  assert.equal(semi.month, '2026-11');
  assert.ok(!JSON.stringify(b1).includes(SECRET), 'secret never leaked');

  const u2 = new URL('https://panse.pages.dev/api/customs/chart/semi?tf=1y');
  const r2 = await customsRoute(new Request(u2), env, null, u2);
  assert.equal(r2.status, 200);
  const b2 = await r2.json();
  assert.equal(b2.bars.length, 3);
  assert.equal(b2.bars[2].t, '2026-11-01');

  const uBad = new URL('https://panse.pages.dev/api/customs/chart/nope?tf=1y');
  const rBad = await customsRoute(new Request(uBad), env, null, uBad);
  assert.equal(rBad.status, 400);
});

await t('customsRoute: 미활용신청(403) · 키 없음 시 안전 503 + 비밀값 미노출', async () => {
  dgResetMemory();
  MODE = '403';
  const env = { REPLAY: new FakeKV(), DATA_GO_KR_KEY: SECRET };
  const u = new URL('https://panse.pages.dev/api/customs');
  const r = await customsRoute(new Request(u), env, null, u);
  assert.equal(r.status, 503);
  const txt = await r.text();
  assert.ok(!txt.includes(SECRET));
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
