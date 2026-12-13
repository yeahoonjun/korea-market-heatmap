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

await t('세부 HS를 달러로 먼저 합산하고 중복·상위 소계·다른 품목을 구분해요', () => {
  const detail = [
    { year: '2026.11', hsCode: '8703.21-1000', expDlr: '6,541,000', impDlr: '1,960,000' },
    { year: '2026.11', hsCode: '8703212000', expDlr: '2,041,000', impDlr: '341,000' },
    { year: '2026.11', hsCode: '8703212000', expDlr: '2,041,000', impDlr: '341,000' },
    { year: '2026.11', hsCd: '8703220000', expDlr: '0', impDlr: '0' },
    { year: '2026.11', hsCode: '8542101000', expDlr: '90000000' },
    { year: '총계', hsCode: '-', expDlr: '8582000' },
  ];
  const [p] = parseCustomsRows(detail, '8703');
  assert.deepEqual([p.parts, p.checked, p.exp, p.imp, p.bal], [3, true, 8.6, 2.3, 6.3]);
  assert.deepEqual(parseCustomsRows([...detail].reverse(), '8703'), [p]);
  const subtotal = { year: '202611', hsCode: '870321', expDlr: '8582000' };
  const [sub] = parseCustomsRows([...detail, subtotal], '8703');
  assert.deepEqual([sub.parts, sub.exp, sub.imp, sub.bal], [2, 8.6, null, null]);
  assert.equal(parseCustomsRows([...detail, { ...subtotal, hsCode: '8703' }], '8703')[0].parts, 1);
  assert.throws(() => parseCustomsRows([...detail, { ...detail[0], expDlr: '30000' }], '8703'), { code: 'shape' });
  assert.throws(() => parseCustomsRows(detail.slice(1), '8703'), { code: 'shape' });
});

const SAMPLE_XML = (hs) => {
  const mul = hs === '8542' ? 10 : 5;
  return `<?xml version="1.0" encoding="UTF-8"?><response><header><resultCode>00</resultCode><resultMsg>NORMAL SERVICE.</resultMsg></header><body><items>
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
  let xml = SAMPLE_XML(hs).replace(/<item><year>(\d{4})\.(\d\d)<\/year>.*?<\/item>/g, (s, y, m) => {
    if (y + m < start || y + m > end || (MODE === 'gap' && m === '10')) return '';
    if (MODE !== 'detail') return s;
    return s.replace('<year>', `<hsCode>${hs}110000</hsCode><year>`) +
      `<item><year>${y}.${m}</year><hsCode>${hs}120000</hsCode><expDlr>2000000000</expDlr><impDlr>10000000</impDlr></item>` +
      `<item><year>${y}.${m}</year><hsCode>${hs}990000</hsCode><expDlr>0</expDlr><impDlr>0</impDlr></item>`;
  });
  const sum = [...xml.matchAll(/<expDlr>(\d+)<\/expDlr>/g)].reduce((a, m) => a + Number(m[1]), 0);
  const total = MODE === 'incomplete' ? sum + 1 : sum;
  xml = xml.replace('<items>', `<items><item><year>총계</year><hsCode>-</hsCode><expDlr>${total}</expDlr></item>`)
    .replace('<totalCount>4', '<totalCount>' + (1 + (xml.match(/<item>/g) || []).length));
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

await t('옛 캐시 격리 · 마지막 행 0인 품목도 합계와 전년·전월·차트 일치', async () => {
  const env = setup('detail');
  await env.REPLAY.put('datago:customs', JSON.stringify({ v: 2, at: now, series: { semi: [{ ym: '2026-11', exp: 0 }] } }));
  const result = await requestItems(env);
  assert.equal(requests.length, 12);
  assert.equal(result.items.length, 6);
  const semi = result.items[0];
  assert.deepEqual([semi.value, semi.prev, semi.yoy, semi.mom, semi.imp, semi.bal], [14500, 12000, 20.83, 11.54, 460, 14040]);
  const u = new URL('https://panse.pages.dev/api/customs/chart/semi?tf=1y');
  const chart = await (await customsRoute(new Request(u), env, null, u)).json();
  assert.deepEqual(chart.bars.map(p => p.c), [12000, 13000, 14500]);
  assert.ok((await env.REPLAY.get(CUSTOMS_KEY, 'json')).series.semi.every(p => p.checked && p.parts === 3));
});

await t('원천 총계와 다르면 잘못된 값을 공개하지 않고 검증된 이전 자료만 유지', async () => {
  const env = setup('ok');
  const good = await requestItems(env);
  now += 13 * 3600e3;
  MODE = 'incomplete';
  const saved = await requestItems(env);
  assert.equal(saved.stale, true);
  assert.deepEqual(saved.items, good.items);
  assert.equal((await dgApiStatus(env, DG_APIS.customs)).lastError.code, 'shape');
  assert.equal((await requestItems(setup('incomplete'))).status, 503);
});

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
