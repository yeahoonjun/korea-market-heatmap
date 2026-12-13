// 관세청 주요 품목 월별 수출 Worker 점검 — node qa/datago/test_customs.mjs
import assert from 'node:assert/strict';
import { customsWindow, customsWindows, parseCustomsRows, customsRoute, CUSTOMS_ITEMS, CUSTOMS_KEY } from '../../worker/src/datago_customs.js';
import { dgResetMemory, dgApiStatus, DG_APIS } from '../../worker/src/datago.js';

const SECRET = 'CUSTOMS_SECRET_KEY_12345';
const realNow = Date.now;
let now = Date.parse('2026-12-13T11:00:00+09:00');
Date.now = () => now;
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
  assert.equal(w.endYymm, '202611');
  assert.deepEqual(customsWindows(now), [
    { strtYymm: '202512', endYymm: '202611' },
    { strtYymm: '202510', endYymm: '202511' },
  ]);
  assert.deepEqual(customsWindows(Date.parse('2026-12-31T15:00:00Z')), [
    { strtYymm: '202601', endYymm: '202612' },
    { strtYymm: '202511', endYymm: '202512' },
  ]);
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
const requests = [];
const month = s => Number(s.slice(0, 4)) * 12 + Number(s.slice(4));
globalThis.fetch = async (url) => {
  const u = new URL(String(url));
  const start = u.searchParams.get('strtYymm'), end = u.searchParams.get('endYymm');
  const hs = u.searchParams.get('hsSgn');
  requests.push({ start, end, hs, path: u.pathname, params: [...u.searchParams.keys()].sort() });
  if (MODE === '99' || month(end) - month(start) >= 12) {
    return new Response('<response><header><resultCode>99</resultCode><resultMsg>시작과 종료의 조회기간은 1년이내 기간만 가능합니다.</resultMsg></header></response>');
  }
  if (MODE === '403') return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
  if (MODE === 'partial' && hs === '8542' && end === '202611') return new Response('Unavailable', { status: 503 });
  if (MODE === 'missing' && end === '202511') return new Response('Unavailable', { status: 503 });
  const xml = SAMPLE_XML(hs).replace(/<item><year>(\d{4})\.(\d\d)<\/year>.*?<\/item>/g, (s, y, m) =>
    y + m >= start && y + m <= end && !(MODE === 'gap' && m === '10') ? s : '');
  return new Response(xml, { status: 200, headers: { 'content-type': 'application/xml' } });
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
  assert.equal(requests.length, 12);
  for (const p of requests) {
    assert.equal(p.path, '/1220000/Itemtrade/getItemtradeList');
    assert.deepEqual(p.params, ['endYymm', 'hsSgn', 'serviceKey', 'strtYymm']);
    assert.ok(month(p.end) - month(p.start) < 12 && p.end < '202612');
  }
  const semi = b1.items.find(x => x.key === 'semi');
  assert.equal(semi.value, 12500);
  assert.equal(semi.yoy, 25);
  assert.equal(semi.mom, 13.64);
  assert.equal(semi.month, '2026-11');
  assert.ok(!JSON.stringify(b1).includes(SECRET), 'secret never leaked');

  const u2 = new URL('https://panse.pages.dev/api/customs/chart/semi?tf=1y');
  const r2 = await customsRoute(new Request(u2), env, null, u2);
  assert.equal(r2.status, 200);
  const b2 = await r2.json();
  assert.equal(b2.bars.length, 3);
  assert.equal(b2.bars[2].t, '2026-11-01');
  assert.equal(requests.length, 12);

  const uBad = new URL('https://panse.pages.dev/api/customs/chart/nope?tf=1y');
  const rBad = await customsRoute(new Request(uBad), env, null, uBad);
  assert.equal(rBad.status, 400);
});

const requestItems = async env => {
  const u = new URL('https://panse.pages.dev/api/customs');
  const res = await customsRoute(new Request(u), env, null, u);
  return { status: res.status, ...await res.json() };
};
const setup = mode => {
  dgResetMemory();
  requests.length = 0;
  MODE = mode;
  return { REPLAY: new FakeKV(), DATA_GO_KR_KEY: SECRET };
};

await t('코드 99 기간 오류를 요청 오류로 구분하고 이전 정상 자료 유지', async () => {
  const env = setup('ok');
  const good = await requestItems(env);
  now += 13 * 3600e3;
  MODE = '99';
  const saved = await requestItems(env);
  assert.equal(saved.stale, true);
  assert.deepEqual(saved.items, good.items);
  const status = await dgApiStatus(env, DG_APIS.customs);
  assert.equal(status.lastError.code, 'param');
  assert.equal(status.lastError.resultCode, '99');
  assert.ok(!JSON.stringify(status).includes(SECRET));
});

await t('일부 품목 누락 시 저장된 품목을 유지하고 실패 표시', async () => {
  const env = setup('ok');
  const good = await requestItems(env);
  now += 13 * 3600e3;
  MODE = 'partial';
  const part = await requestItems(env);
  assert.deepEqual(part.partial, ['semi']);
  assert.deepEqual(part.items[0], good.items[0]);
  assert.ok(await env.REPLAY.get(CUSTOMS_KEY, 'json'));
  const fresh = await requestItems(setup('partial'));
  assert.equal(fresh.items.length, 5);
  assert.deepEqual(fresh.partial, ['semi']);
});

await t('전년 동월이 없을 때 전월을 전년으로 표시하지 않고 누락한 달은 건너뛰지 않음', async () => {
  const part = await requestItems(setup('missing'));
  assert.equal(part.partial.length, 6);
  assert.equal(part.items[0].prev, null);
  assert.equal(part.items[0].yoy, null);
  assert.equal(part.items[0].mom, 13.64);
  const gap = await requestItems(setup('gap'));
  assert.equal(gap.items[0].mom, null);
  assert.equal(gap.items[0].yoy, 25);
});

await t('동시 호출도 설정 한도를 지키고 키가 없으면 원천에 요청하지 않음', async () => {
  const env = setup('ok');
  env.DATAGO_CAP = '2';
  const result = await requestItems(env);
  assert.equal(requests.length, 2);
  assert.equal(result.items.length, 2);
  const empty = setup('ok');
  delete empty.DATA_GO_KR_KEY;
  const unavailable = await requestItems(empty);
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.error, 'nokey');
  assert.equal(requests.length, 0);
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

Date.now = realNow;
console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
