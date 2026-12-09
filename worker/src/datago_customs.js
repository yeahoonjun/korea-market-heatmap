// 관세청 주요 품목 월별 수출 (Phase 4, 로드맵 2번) — 관세청_품목별 수출입 실적 (apis.data.go.kr/1220000/Itemtrade/getItemtradeList).
//
//   GET /api/customs                   → {asOf, month, source, unit, items:[{key, hs, name, value, prev, yoy, mom, imp, bal, month}], stale?, partial?}
//   GET /api/customs/chart/{key}?tf=1y → {key, name, tf, unit, bars:[{t:'YYYY-MM-01', c}]}
//
// 수출액·수입액·무역수지 원천 단위는 달러(USD) → 백만 달러(소수 1자리)로 환산해요.
// ratio(yoy)는 전년 동월 대비 증감률(%), mom은 전월 대비 증감률(%)이에요.
// 월별 통계라 하루 한 번(12시간)만 갱신하며 KV REPLAY `datago:customs`에 15일간 보관해요.
import { DG_APIS, DgErr, dgSnapshot, dgEdge, dgJson, kstParts, kstIso } from './datago.js';

export const CUSTOMS_KEY = 'datago:customs';
const CUSTOMS_TTL_S = 15 * 86400;
const REFRESH_MS = 12 * 3600e3;

// 한국 증시 주도 섹터와 직결되는 핵심 6대 수출 품목(HS 4단위)
export const CUSTOMS_ITEMS = [
  { key: 'semi', hs: '8542', name: '반도체(집적회로)' },
  { key: 'auto', hs: '8703', name: '승용차' },
  { key: 'ship', hs: '8901', name: '선박' },
  { key: 'batt', hs: '8507', name: '이차전지' },
  { key: 'oil', hs: '2710', name: '석유제품' },
  { key: 'ssd', hs: '8471', name: '컴퓨터·SSD' },
];
const BY_KEY = new Map(CUSTOMS_ITEMS.map(x => [x.key, x]));
const p2 = n => String(n).padStart(2, '0');
const r1 = v => Math.round(v * 10) / 10;
const r2 = v => Math.round(v * 100) / 100;
const num = x => {
  if (x == null || x === '') return null;
  const v = +String(x).replace(/,/g, '').trim();
  return isFinite(v) ? v : null;
};

/** KST 기준 직전 14개월(YYYYMM) 창 — 최근 확정월과 전년 동월을 함께 확보해요 */
export function customsWindow(now) {
  const k = kstParts(now);
  // 관세청 월별 실적은 당월이 진행 중이면 전월까지 확정, 초순에는 전전월까지 확정
  const endDate = new Date(Date.UTC(k.y, k.mo - 1, 1));
  const startDate = new Date(Date.UTC(k.y, k.mo - 15, 1));
  const ym = d => `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}`;
  return { strtYymm: ym(startDate), endYymm: ym(endDate) };
}

/** 관세청 item 목록 → 월별 시계열 [{ym:'YYYY-MM', exp, imp, bal}] (단위: 백만 달러, 오래된 순) */
export function parseCustomsRows(rows) {
  const byYm = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const rawYm = String(row.year || row.yymm || '').trim();
    if (!rawYm || /총계|합계/.test(rawYm)) continue;
    const m = /^(\d{4})[.\-/]?(\d{2})$/.exec(rawYm);
    if (!m) continue;
    const mo = +m[2];
    if (mo < 1 || mo > 12) continue;
    const ym = `${m[1]}-${m[2]}`;
    const expUsd = num(row.expDlr);
    if (expUsd == null || expUsd < 0) continue;
    const impUsd = num(row.impDlr);
    const balUsd = num(row.balPayments);
    byYm.set(ym, {
      ym,
      exp: r1(expUsd / 1e6),
      imp: impUsd != null ? r1(impUsd / 1e6) : null,
      bal: balUsd != null ? r1(balUsd / 1e6) : (impUsd != null ? r1((expUsd - impUsd) / 1e6) : null),
    });
  }
  return [...byYm.values()].sort((a, b) => (a.ym < b.ym ? -1 : 1));
}

export function customsDue(snap, now) {
  if (!snap || !snap.series || !snap.at) return true;
  return now - snap.at >= REFRESH_MS;
}

async function customsBuild(prev, run, now) {
  const { strtYymm, endYymm } = customsWindow(now);
  const series = {}, partial = [];
  let firstErr = null, gotAny = false;
  const res = await Promise.allSettled(
    CUSTOMS_ITEMS.map(it => run.call('getItemtradeList', { strtYymm, endYymm, hsSgn: it.hs }, { numOfRows: 100 }))
  );
  res.forEach((g, i) => {
    const it = CUSTOMS_ITEMS[i];
    if (g.status === 'fulfilled') {
      const pts = parseCustomsRows(g.value.items);
      if (pts.length) { series[it.key] = pts; gotAny = true; return; }
      if (!firstErr) firstErr = new DgErr('empty', { op: 'getItemtradeList' });
    } else if (!firstErr) {
      firstErr = g.reason instanceof DgErr ? g.reason : new DgErr('internal', { op: 'getItemtradeList' });
    }
    if (prev && prev.series && prev.series[it.key]) { series[it.key] = prev.series[it.key]; partial.push(it.key); }
  });
  if (!gotAny) throw firstErr || new DgErr('empty', { op: 'getItemtradeList' });
  const months = Object.values(series).map(a => a.length ? a[a.length - 1].ym : '').filter(Boolean).sort();
  const month = months[months.length - 1] || null;
  return { v: 1, month, series, ...(partial.length ? { partial } : {}) };
}

export const CUSTOMS_SPEC = {
  api: DG_APIS.customs,
  key: CUSTOMS_KEY,
  ttlS: CUSTOMS_TTL_S,
  due: customsDue,
  build: customsBuild,
  runOpt: { maxCalls: 10 },
};

function prevYearYm(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(ym || '');
  return m ? `${+m[1] - 1}-${m[2]}` : null;
}

function summarize(snap, stale) {
  const items = [];
  for (const it of CUSTOMS_ITEMS) {
    const pts = (snap.series && snap.series[it.key]) || [];
    if (!pts.length) continue;
    const cur = pts[pts.length - 1];
    const prev = pts.length >= 2 ? pts[pts.length - 2] : null;
    const py = prevYearYm(cur.ym);
    const lastYr = py ? pts.find(p => p.ym === py) || null : null;
    const yoy = lastYr && lastYr.exp > 0 ? r2(((cur.exp - lastYr.exp) / lastYr.exp) * 100) : null;
    const mom = prev && prev.exp > 0 ? r2(((cur.exp - prev.exp) / prev.exp) * 100) : null;
    items.push({
      key: it.key,
      hs: it.hs,
      name: it.name,
      value: cur.exp,
      prev: lastYr ? lastYr.exp : (prev ? prev.exp : null),
      prevMonth: lastYr ? lastYr.ym : (prev ? prev.ym : null),
      yoy,
      mom,
      imp: cur.imp,
      bal: cur.bal,
      month: cur.ym,
    });
  }
  return {
    asOf: snap.at ? kstIso(snap.at) : null,
    month: snap.month || null,
    source: '관세청',
    unit: '백만 달러',
    items,
    ...(stale ? { stale: true } : {}),
    ...(snap.partial ? { partial: snap.partial } : {}),
  };
}

export async function customsRoute(request, env, ctx, url) {
  const path = url.pathname;
  if (path === '/api/customs') {
    return await dgEdge(request, ctx, 'customs', async () => {
      const r = await dgSnapshot(env, ctx, CUSTOMS_SPEC);
      if (!r.snap) return { status: 503, body: { error: r.error || '관세청 수출 자료를 불러오지 못했어요' }, ttl: 0 };
      const body = summarize(r.snap, r.stale);
      if (!body.items.length) return { status: 503, body: { error: '관세청 수출 자료가 비어 있어요' }, ttl: 0 };
      return { status: 200, body, ttl: r.stale ? 600 : 3600 };
    });
  }
  const m = path.match(/^\/api\/customs\/chart\/([a-z]+)$/);
  if (m) {
    const it = BY_KEY.get(m[1]);
    if (!it) return dgJson({ error: '알 수 없는 품목이에요' }, 400);
    const tf = url.searchParams.get('tf') || '1y';
    if (tf !== '3m' && tf !== '1y') return dgJson({ error: 'tf는 3m 또는 1y여야 해요' }, 400);
    return await dgEdge(request, ctx, `customs-ch-${it.key}-${tf}`, async () => {
      const r = await dgSnapshot(env, ctx, CUSTOMS_SPEC);
      if (!r.snap) return { status: 503, body: { error: r.error || '관세청 수출 자료를 불러오지 못했어요' }, ttl: 0 };
      const pts = (r.snap.series && r.snap.series[it.key]) || [];
      const slice = tf === '3m' ? pts.slice(-6) : pts.slice(-14);
      if (!slice.length) return { status: 503, body: { error: '품목 시계열이 아직 없어요' }, ttl: 0 };
      return {
        status: 200,
        body: { key: it.key, name: it.name, hs: it.hs, tf, unit: '백만 달러', bars: slice.map(p => ({ t: p.ym + '-01', c: p.exp })) },
        ttl: r.stale ? 600 : 3600,
      };
    });
  }
  return dgJson({ error: '없는 경로예요' }, 404);
}
