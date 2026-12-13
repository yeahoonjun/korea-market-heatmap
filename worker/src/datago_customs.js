// 관세청 주요 품목 월별 수출 (Phase 4, 로드맵 2번) — 관세청_품목별 수출입 실적 (apis.data.go.kr/1220000/Itemtrade/getItemtradeList).
//
//   GET /api/customs                   → {asOf, month, source, unit, items:[{key, hs, name, value, prev, yoy, mom, imp, bal, month}], stale?, partial?}
//   GET /api/customs/chart/{key}?tf=1y → {key, name, tf, unit, bars:[{t:'YYYY-MM-01', c}]}
//
// 수출액·수입액·무역수지 원천 단위는 달러(USD) → 백만 달러(소수 1자리)로 환산해요.
// ratio(yoy)는 전년 동월 대비 증감률(%), mom은 전월 대비 증감률(%)이에요.
// 월별 통계라 12시간마다 갱신하며 KV REPLAY `datago:customs`에 15일간 보관해요.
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
  if (x == null || String(x).trim() === '') return null;
  const v = +String(x).replace(/,/g, '').trim();
  return isFinite(v) ? v : null;
};

// YYYYMM in KST, excluding the incomplete current month. UTC math avoids TZ and year boundaries.
function customsMonth(now, offset) {
  const k = kstParts(now);
  const d = new Date(Date.UTC(k.y, k.mo - 1 + offset, 1));
  return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}`;
}

export function customsWindow(now) {
  return { strtYymm: customsMonth(now, -14), endYymm: customsMonth(now, -1) };
}

// Itemtrade rejects requests spanning over one year (resultCode 99). Month 13/14
// supplies the YoY base both before and after the latest release arrives.
export function customsWindows(now) {
  const { strtYymm, endYymm } = customsWindow(now);
  return [
    { strtYymm: customsMonth(now, -12), endYymm },
    { strtYymm, endYymm: customsMonth(now, -13) },
  ];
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
  if (!snap || snap.v !== 2 || !snap.series || !snap.at) return true;
  return now - snap.at >= REFRESH_MS;
}

const inCustomsWindow = (point, win) => {
  const ym = point.ym.replace('-', '');
  return ym >= win.strtYymm && ym <= win.endYymm;
};

async function customsBuild(prev, run, now) {
  const [recent, history] = customsWindows(now);
  const series = {}, partial = new Set();
  const fetchWindow = async (item, win) => {
    const res = await run.call('getItemtradeList', { ...win, hsSgn: item.hs });
    const points = parseCustomsRows(res.items).filter(p => inCustomsWindow(p, win));
    if (!points.length) throw new DgErr('empty', { op: 'getItemtradeList' });
    return points;
  };
  const failed = (key, err) => {
    partial.add(key);
    run.errors.push(err instanceof DgErr ? err : new DgErr('internal', { op: 'getItemtradeList' }));
  };
  let fresh = 0;
  await Promise.all(CUSTOMS_ITEMS.map(async item => {
    const key = item.key;
    const previous = Array.isArray(prev?.series?.[key]) ? prev.series[key] : [];
    const old = previous.filter(p => inCustomsWindow(p, history));
    const held = previous.filter(p => inCustomsWindow(p, recent));
    let latest;
    try {
      latest = await fetchWindow(item, recent);
      if (held.length && latest.at(-1).ym < held.at(-1).ym) throw new DgErr('empty', { op: 'getItemtradeList' });
    } catch (err) {
      // Never let a successful historical query replace newer values after a failure.
      failed(key, err);
      if (previous.length) series[key] = previous;
      return;
    }
    fresh++;
    const byMonth = new Map([...old, ...held, ...latest].map(p => [p.ym, p]));
    if (old.length < 2) {
      try {
        for (const p of await fetchWindow(item, history)) byMonth.set(p.ym, p);
      } catch (err) { failed(key, err); }
    }
    series[key] = [...byMonth.values()].sort((a, b) => a.ym.localeCompare(b.ym));
    if (!byMonth.has(prevYearYm(latest.at(-1).ym))) partial.add(key);
  }));
  if (!fresh) throw run.errors[0] || new DgErr('empty', { op: 'getItemtradeList' });
  const month = Object.values(series).map(a => a.at(-1).ym).sort().at(-1);
  for (const [key, points] of Object.entries(series)) {
    if (points.at(-1).ym !== month) partial.add(key);
  }
  return { v: 2, month, series, ...(partial.size ? { partial: [...partial].sort() } : {}) };
}

export const CUSTOMS_SPEC = {
  api: DG_APIS.customs,
  key: CUSTOMS_KEY,
  ttlS: CUSTOMS_TTL_S,
  due: customsDue,
  build: customsBuild,
  maxCalls: CUSTOMS_ITEMS.length * 2,
};

function prevYearYm(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(ym || '');
  return m ? `${+m[1] - 1}-${m[2]}` : null;
}

function monthDistance(to, from) {
  return (+to.slice(0, 4) - +from.slice(0, 4)) * 12 + +to.slice(5) - +from.slice(5);
}

function summarize(snap, stale) {
  const items = [];
  for (const it of CUSTOMS_ITEMS) {
    const pts = (snap.series && snap.series[it.key]) || [];
    if (!pts.length) continue;
    const cur = pts[pts.length - 1];
    const prev = pts.find(p => monthDistance(cur.ym, p.ym) === 1);
    const py = prevYearYm(cur.ym);
    const lastYr = py ? pts.find(p => p.ym === py) || null : null;
    const yoy = lastYr && lastYr.exp > 0 ? r2(((cur.exp - lastYr.exp) / lastYr.exp) * 100) : null;
    const mom = prev && prev.exp > 0 ? r2(((cur.exp - prev.exp) / prev.exp) * 100) : null;
    items.push({
      key: it.key,
      hs: it.hs,
      name: it.name,
      value: cur.exp,
      prev: lastYr?.exp ?? null,
      prevMonth: lastYr?.ym ?? null,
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
      const slice = pts.filter(p => monthDistance(pts.at(-1).ym, p.ym) <= (tf === '3m' ? 3 : 12));
      if (!slice.length) return { status: 503, body: { error: '품목 시계열이 아직 없어요' }, ttl: 0 };
      return {
        status: 200,
        body: { key: it.key, name: it.name, hs: it.hs, tf, unit: '백만 달러', stale: !!r.stale || !!r.snap.partial?.includes(it.key), bars: slice.map(p => ({ t: p.ym + '-01', c: p.exp })) },
        ttl: r.stale ? 600 : 3600,
      };
    });
  }
  return dgJson({ error: '없는 경로예요' }, 404);
}
