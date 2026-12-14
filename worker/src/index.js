// Cloudflare Worker: serves the heatmap page and proxies Naver Finance so the browser can poll it
// (Naver sends no CORS headers and 403s any foreign Origin, so the page can't call it directly).
//
//   GET /, /index.html                 → web/index.html fetched from env.ASSET_BASE (edge-cached 120 s)
//   GET /api/quotes                    → top stocks of KOSPI + KOSDAQ by market cap, plus both indices
//   GET /api/chart/:code               → today's intraday prices for one stock (heatmap sparkline)
//   GET /api/stock/:code/summary       → quote + key ratios
//   GET /api/stock/:code/chart?tf=…    → candles (1d 5d 3m 1y 3y 10y); ?iv=1m|5m|10m|30m|60m|day|week|month&to=&count=  → bars walking back (10m·30m·60m grouped from 5m); &warm=N → `pre`
//   GET /api/stock/:code/orderbook     → 5-level order book, best price first
//   GET /api/stock/:code/investors     → investor net buying, latest 60 days
//   GET /api/stock/:code/daily?page=N  → daily price table, 60 rows per page
//   GET /api/stock/:code/news          → latest 20 news items
//   GET /api/stock/:code/disclosures   → latest 20 disclosures
//   GET /api/disclosures/today[?after=rcept_no] → the day's OpenDART filings of universe stocks (공시 배지; KV-shared snapshot, ETag/304; AGENTS §3-29)
//   GET /api/quotes?codes=c1,c2,…      → same shape for the given codes (≤ 300)
//   GET /api/quotes?scope=all          → same shape for every listed stock (universe K + Q + X, ~2,700), polled in parallel chunks
//   GET /api/breadth?m=K|Q[&part=N]    → [code, ratio, lim?, nxr?] for the whole market (no part) or one 600-code chunk
//   GET /api/themes                    → theme list with ratio / up / flat / down
//   GET /api/market                    → market strip (indices + spark, USDKRW, US futures, WTI, gold, BTC)
//   GET /api/world?kind=index|commodity, /api/world/chart/:key?tf=3m|1y → world indices / futures / commodities (AGENTS §3-4)
//   GET /api/world?kind=commodity&with=fx,rates → the same + 환율 · 금리 groups (지표 tab, AGENTS §3-28); chart route covers them too
//   GET /api/replay/dates, /api/replay?date=YYYY-MM-DD → intraday replay frames recorded in KV (env.REPLAY, one key per frame)
//   GET /api/replay?date=…&step=1&from=HHMM&to=HHMM → 1-minute frames of that window (≤ 120, both ends included; AGENTS §3-15)
//   GET /api/replay/status             → the recorder's last outcome (KV replay:status) + server time, recent frames (no-store; AGENTS §3-15)
//   GET /api/stock/:code/finance?period=annual|quarter → financial statements (cols oldest→newest)
//   GET /api/stock/:code/research      → broker reports (target / opinion parsed from the preview) + consensus
//   GET /api/stock/:code/lending|corp|dividend → 대차잔고 · 기업 기본 · 배당 내역 (금융위원회, 하루 한 번 — stock_datago.js)
//   GET /data/{themes,periods,flows,names,close,alerts}.json, /data/theme_why/{id}.json, PWA files → static from ASSET_BASE (whitelist)
//   scheduled()                        → cron (every minute): appends a replay frame on weekdays 09:00 → session end (stockExchangeType.endTime) KST;
//                                        never throws — each outcome goes to console + KV replay:status (cron weekdays must be MON-FRI: 1 = Sunday on Cloudflare)
//   GET /api/health                    → {ok:true}
//   GET /api/time                      → {t: server ms} (no-store; the page clock's offset, §3-17)
//   GET /api/policy                    → 정책 자료: KDI 경제정책자료 RSS + 행정안전부 관보 목록 (policy.js; key = secret DATA_GO_KR_KEY)
//   GET /api/koreaexim?kind=fx|rate    → 수출입은행 고시 환율 · 기준금리 · 은행간 금리, 하루 한 번 (koreaexim.js; KV day copies,
//                                        secrets KOREAEXIM_FX_KEY · KOREAEXIM_RATE_KEY); /api/koreaexim/probe = 확인용
//   GET /api/flows/market              → 시장 전체 3주체 장중 수급(네이버 dealTrendInfo, 억원 — 공개, flows.js; AGENTS §3-40)
//   GET /api/flows/live, /api/flows/live/stock/:code → 한국투자 가집계 순위 · 종목별 추정(초대 토큰만, X-Panse-Inv, private no-store)
//   GET /api/inv/me, GET|POST /api/inv, DELETE /api/inv/:id → 가족 보기 초대 확인 · 목록 · 만들기 · 끄기(own만, inv.js)
//   scheduled() also runs flowsTick (flows.js): weekdays after each KIS input round, ① ranks + ② 600 estimates into KV kisflow:<day>
//   GET /api/live (WebSocket), /api/live/state → 실시간 갱신 hub (Durable Object MarketHub, live.js; docs/standards/realtime.md):
//                                        top 300 × 2 every LIVE_POLL_MS in the regular session, budget-guarded to stay inside the $5 plan
// Contract: AGENTS.md §3, sources and pitfalls: data/ENDPOINTS_DETAIL.md.
// The Worker has no build-generated modules: page and stock universe come from ASSET_BASE.

import { MarketHub, liveRoute, configureLive, configureRelay, relayNews } from './live.js';
import { policyRoute } from './policy.js';   // 정책 자료: KDI RSS + 관보 API (docs/standards/policy-feeds.md)
import { datagoRoute } from './datago_routes.js';   // 공공데이터포털: /api/funds*, /api/datago/status (AGENTS §3-32, docs/standards/datago.md)
import { calendarRoute } from './calendar.js';   // 증시 캘린더 /api/calendar (AGENTS §3-33, docs/standards/calendar.md)
import { koreaeximRoute } from './koreaexim.js';   // 수출입은행 고시 /api/koreaexim?kind=fx|rate + 확인용 /probe (AGENTS §3-27 끝 · §3-2)
import { kisRawRoute } from './kis.js';   // 한국투자 Open API — 장중 수급 잠정 (AGENTS §3-40); /api/kis/raw = dev 초대만
import { stockDatagoRoute } from './stock_datago.js';   // 종목 페이지 대차 · 기업 · 배당 /api/stock/{code}/lending|corp|dividend (AGENTS §3 · §3-32)
import { consensusTick, consensusRoute } from './consensus.js';   // 「왕이 될 상」 컨센서스 스냅숏 — 비공개, 초대 토큰만 (AGENTS §3-41)
import { flowsTick, flowsRoute, configureFlows } from './flows.js';   // 장중 수급 순위 — 시장 전체(공개) · 한국투자 가집계(초대만) (AGENTS §3-40)
import { invRoute } from './inv.js';   // 가족 보기 초대 /api/inv* (AGENTS §3-40 계약)
import { syncRoute } from './sync.js'; // E2EE 암호화 동기화 /api/sync/* (Phase 3)
import { notifyRoute, notifyTick, configureNotify } from './notify.js'; // 가격 알림 · 장전/마감 브리핑 /api/notify/* (Phase 4)
export { MarketHub };                // the Durable Object class (wrangler.toml [exports.MarketHub]) must be exported by the main module
// the hub polls the same rows as /api/quotes (quotesCore is a hoisted function declaration below)
configureLive((env, ms) => quotesCore(env, null, false, ms));
// 장중 수급: 네이버는 같은 도우미(naver · UA)로, ② 종목 목록은 /api/quotes와 같은 유니버스 상위 300 × 2로
configureFlows({
  naver: (u, ms) => naver(u, ms),
  codes: async env => { await getUniverse(env); const U = universeMem; return U.codes || (U.codes = [...U.map.keys()]); },
});
configureNotify({
  quotes: env => quotesCore(env, null, false),
  market: () => getMarket(),
  calendar: async (day, env) => {
    const u = new URL(`${ORIGIN}/api/calendar?from=${day}&to=${day}`);
    const r = await calendarRoute(new Request(u), env || {}, null, u);
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    return (j && Array.isArray(j.events) ? j.events : []).filter(e => (e.star || 1) >= 2);
  },
  flows: async env => {
    const u = new URL(`${ORIGIN}/api/flows/market`);
    const r = await flowsRoute(new Request(u), env, null, u);
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    return j && Array.isArray(j.all) ? j : null;
  },
});

const DEFAULT_ASSET_BASE = 'https://raw.githubusercontent.com/yeahoonjun/korea-market-heatmap/main/web/';
const QUOTES_TTL = 8;                // seconds
const CHART_TTL = 30;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const CODE_RE = /^[0-9A-Z]{6}$/;
const ORIGIN = 'https://panse.pages.dev';   // §3-26 판세
const TFS = ['1d', '5d', '3m', '1y', '3y', '10y'];
const CSP_HTML = "default-src 'self'; script-src 'self' 'unsafe-inline' https://unpkg.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net https://fonts.googleapis.com; font-src 'self' data: https://cdn.jsdelivr.net https://fonts.gstatic.com; img-src 'self' data: blob:; connect-src 'self' https://panse.pages.dev https://korea-market-heatmap.ssslot.workers.dev wss://panse.pages.dev wss://korea-market-heatmap.ssslot.workers.dev https://cdn.jsdelivr.net https://unpkg.com; frame-ancestors 'none'; base-uri 'self'; object-src 'none'";
const STOCK_DART_MAX = 2000;   // /api/stock/:code/disclosures 하루 DART 호출 상한 (공시 배지 예산 보호)
let stockDartMem = { day: '', n: 0 };
let pageMem = null;            // GitHub Raw 일시 장애 시 최후 HTML 사본(isolate 메모리, KV 쓰기 0)
let namesMem = null;           // /s/:code 동적 메타용 web/names.json 사본

function withSecHeaders(res, url) {
  if (!res || res.status === 101 || res.webSocket) return res;
  const h = new Headers(res.headers);
  h.set('x-content-type-options', 'nosniff');
  h.set('x-frame-options', 'DENY');
  h.set('referrer-policy', 'strict-origin-when-cross-origin');
  h.set('strict-transport-security', 'max-age=31536000; includeSubDomains');
  h.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (/^text\/html\b/i.test(h.get('content-type') || '') && !h.has('content-security-policy')) h.set('content-security-policy', CSP_HTML);
  if (url && /\.workers\.dev$/i.test(url.hostname)) h.set('x-robots-tag', 'noindex, nofollow');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
const safeNaverUrl = u => {
  if (typeof u !== 'string' || !/^https:\/\//i.test(u)) return null;
  try {
    const h = new URL(u).hostname.toLowerCase();
    return /(^|\.)naver\.com$/i.test(h) ? u : null;
  } catch (e) { return null; }
};
const escHtml = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    return withSecHeaders(await routeFetch(request, env, ctx, url), url);
  },
  async scheduled(event, env, ctx) {
    const run = runRecorder(event, env || {});   // never rejects: errors → console.error + KV replay:status
    const cons = consensusTick(env || {});       // §3-41: weekdays 16:10–16:59 KST, once a day; never rejects, no KV outside that hour
    const flows = flowsTick(event, env || {});   // §3-40: after each KIS input round; never rejects, nothing without the KIS keys / outside 09:34–16:29
    const notf = notifyTick(event, env || {});   // Phase 4: 장전 08:45 · 장중 3분 가격알림 · 마감 15:40; never rejects
    if (ctx && typeof ctx.waitUntil === 'function') { ctx.waitUntil(run); ctx.waitUntil(cons); ctx.waitUntil(flows); ctx.waitUntil(notf); }
    await run;
    await cons;
    await flows;
    await notf;
  },
};

async function routeFetch(request, env, ctx, url) {
    const path = url.pathname;
    env = env || {};
    let m;
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
        'access-control-allow-origin': ORIGIN, 'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'X-Panse-Inv, Content-Type', 'access-control-max-age': '86400', vary: 'origin',
      } });
      if (path === '/' || path === '/index.html') return await getPage(request, env, ctx);
      if (path === '/robots.txt') return new Response(`User-agent: *\nAllow: /\nSitemap: ${ORIGIN}/sitemap.xml\n`, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' } });
      if (path === '/sitemap.xml') return new Response(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${ORIGIN}/</loc><changefreq>daily</changefreq><priority>1.0</priority></url></urlset>\n`, { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=86400' } });
      m = path.match(/^\/s\/([0-9A-Z]{6})$/);
      if (m) return await getStockPage(request, env, ctx, m[1]);
      if (path === '/api/health') return json({ ok: true });
      if (path === '/api/live' || path === '/api/live/state') return await liveRoute(request, env, ctx, url);   // 실시간 갱신 (live.js)
      if (path === '/api/time') return json({ t: Date.now() });   // §3-17: server clock (ms) for the page clock's offset — never cached
      if (path === '/api/funds' || path.startsWith('/api/funds/') || path === '/api/customs' || path.startsWith('/api/customs/') || path === '/api/datago/status') return await datagoRoute(request, env, ctx, url);   // 증시 자금 · 관세청 수출 · 상태
      if (path === '/api/quotes') {
        const raw = url.searchParams.get('codes'), scope = url.searchParams.get('scope');
        if (scope != null && scope !== 'all') return fail(400, 'scope는 all만 쓸 수 있어요');
        if (scope === 'all' && raw != null) return fail(400, 'codes와 scope=all은 함께 쓸 수 없어요');
        if (scope === 'all') return await edgeCached(request, ctx, 'quotes-all', QUOTES_TTL, () => getQuotes(env, null, true));
        if (raw == null) return await edgeCached(request, ctx, 'quotes', QUOTES_TTL, () => getQuotes(env));
        const codes = [...new Set(raw.split(',').map(x => x.trim().toUpperCase()))].sort();
        if (!codes.length || codes.length > 300 || !codes.every(c => CODE_RE.test(c))) return fail(400, 'codes는 6자 종목 코드를 쉼표로 이어 300개까지 보낼 수 있어요');
        const known = await knownCodes(env);
        const filtered = known ? codes.filter(c => known.has(c)) : codes;
        if (!filtered.length) return fail(400, '등록된 종목 코드가 없어요');
        return await edgeCached(request, ctx, 'quotes-' + filtered.join(','), QUOTES_TTL, () => getQuotes(env, filtered));
      }
      if (path === '/api/breadth') {
        const mk = url.searchParams.get('m'), pr = url.searchParams.get('part') || '';   // no part → the whole market in one response
        if (mk !== 'K' && mk !== 'Q') return fail(400, 'm은 K 또는 Q여야 해요');
        if (pr && (!/^\d{1,2}$/.test(pr) || +pr < 1)) return fail(400, 'part는 1 이상의 정수여야 해요');
        const k = kstNow(), hhmm = pad(k.getUTCHours()) + pad(k.getUTCMinutes()), wd = k.getUTCDay();
        const live = wd >= 1 && wd <= 5 && hhmm >= '0900' && hhmm < lastEndTime;
        if (!pr) return await edgeCached(request, ctx, `breadth-${mk}-all`, live ? 30 : 600, () => getBreadthAll(env, mk));
        return await edgeCached(request, ctx, `breadth-${mk}-${+pr}`, live ? 30 : 600, () => getBreadth(env, mk, +pr));
      }
      if (path === '/api/world') {
        const kind = url.searchParams.get('kind') || '';
        if (kind !== 'index' && kind !== 'commodity') return fail(400, 'kind는 index 또는 commodity여야 해요');
        // with=fx,rates (§3-28): extra groups after the commodities. Without it the answer is exactly as before (the ticker reads it).
        const w = url.searchParams.get('with');
        let extra = [];
        if (w != null) {
          if (kind !== 'commodity') return fail(400, 'with는 kind=commodity에만 쓸 수 있어요');
          const want = w.split(',').map(s => s.trim()).filter(Boolean);
          if (!want.length || !want.every(x => Object.prototype.hasOwnProperty.call(MACRO_CFG, x))) return fail(400, 'with는 fx, rates 중에서 쉼표로 골라요');
          extra = Object.keys(MACRO_CFG).filter(k => want.includes(k));        // fixed order → one cache key per set
        }
        return await edgeCached(request, ctx, 'world-' + kind + extra.map(k => '+' + k).join(''), 30, () => getWorld(kind, extra));
      }
      m = path.match(/^\/api\/world\/chart\/([^/]+)$/);
      if (m) {
        const item = WORLD_BY_KEY.get(m[1]);
        if (!item) return fail(400, '알 수 없는 항목이에요');
        const tf = url.searchParams.get('tf') || '3m';
        if (tf !== '3m' && tf !== '1y') return fail(400, 'tf는 3m 또는 1y여야 해요 (해외 분봉 원천이 없어요)');
        return await edgeCached(request, ctx, `wch-${item.key}-${tf}`, 600, () => getWorldChart(item, tf));
      }
      if (path === '/api/themes') return await edgeCached(request, ctx, 'themes', 30, () => getThemes());
      if (path === '/api/disclosures/today') return await dtServe(request, env, ctx, url);   // 공시 배지 (AGENTS §3-29): ETag/304, ?after=
      if (path === '/api/market') return await edgeCached(request, ctx, 'market', 30, () => getMarket());
      if (path === '/api/replay/dates') return await edgeCached(request, ctx, 'replay-dates', 60, () => getReplayDates(env));
      if (path === '/api/replay/status') return json(await getReplayStatus(env));   // recorder health, never cached
      if (path === '/api/replay') {
        const d = url.searchParams.get('date') || '';
        if (d && !/^\d{4}-\d{2}-\d{2}$/.test(d)) return fail(400, 'date는 YYYY-MM-DD 형식이어야 해요');
        const past = d && d.replace(/-/g, '') < ymd(kstNow());           // a finished day never changes
        const step = url.searchParams.get('step') || '5';
        if (step !== '1' && step !== '5') return fail(400, 'step은 1 또는 5여야 해요');
        if (step === '5') return await edgeCached(request, ctx, 'replay-' + (d || 'latest'), past ? 3600 : 60, () => getReplay(env, d));
        const from = url.searchParams.get('from') || '', to = url.searchParams.get('to') || '';
        if (!HM_RE.test(from) || !HM_RE.test(to)) return fail(400, 'step=1에는 from과 to를 HHMM 형식으로 함께 보내야 해요');
        if (from > to) return fail(400, 'from이 to보다 늦을 수 없어요');
        if (hmMin(to) - hmMin(from) + 1 > MINUTE_MAX) return fail(400, `1분 프레임은 한 번에 ${MINUTE_MAX}개(from~to 양 끝 포함)까지 받을 수 있어요`);
        return await edgeCached(request, ctx, `replay1-${d || 'latest'}-${from}-${to}`, past ? 3600 : 60, () => getReplayMinutes(env, d, from, to));
      }
      if (path === '/api/news') return await getNewsRoute(request, env, ctx);   // 시장 뉴스 RSS (docs/standards/news.md §2-2)
      if (path === '/api/policy') return await policyRoute(request, env, ctx);   // 정책 자료 (policy.js, AGENTS §3-2)
      if (path === '/api/calendar') return await calendarRoute(request, env, ctx, url);   // 증시 캘린더 (calendar.js)
      if (path === '/api/koreaexim' || path === '/api/koreaexim/probe') return await koreaeximRoute(request, env, ctx, url);   // 수출입은행 고시 · 확인용 (koreaexim.js)
      if (path === '/api/kis/raw') return await kisRawRoute(request, env, url);   // 확인용 — dev 초대 토큰만 (kis.js)
      if (path === '/api/flows/market' || path === '/api/flows/live' || path.startsWith('/api/flows/live/')) return await flowsRoute(request, env, ctx, url);   // §3-40 (flows.js)
      if (path === '/api/inv' || path.startsWith('/api/inv/')) return await invRoute(request, env, url);   // 초대 (inv.js)
      if (path === '/api/sync' || path.startsWith('/api/sync/')) return await syncRoute(request, env, url); // E2EE 동기화 (sync.js)
      if (path === '/api/notify' || path.startsWith('/api/notify/')) return await notifyRoute(request, env, url); // 가격 알림 · 브리핑 (notify.js)
      if (path === '/api/archive/consensus' || path.startsWith('/api/archive/consensus/')) return await consensusRoute(request, env, url);   // 초대 토큰만 (consensus.js)
      if (ASSETS[path]) return await getAsset(request, env, ctx, path);
      m = path.match(THEME_WHY_RE);                                   // 테마 편입 이유 (§3-37 ①): one small file per theme
      if (m) return await getAsset(request, env, ctx, path, { file: `theme_why/${+m[1]}.json`, type: JSON_T, ttl: 600, cors: true });
      m = path.match(/^\/api\/chart\/([^/]+)$/);
      if (m) {
        if (!CODE_RE.test(m[1])) return fail(400, '종목 코드가 올바르지 않아요');
        return await edgeCached(request, ctx, 'chart-' + m[1], CHART_TTL, () => getChart(m[1]));
      }
      m = path.match(/^\/api\/stock\/([^/]+)\/(lending|corp|dividend)$/);   // 공공데이터포털 (stock_datago.js)
      if (m) return await stockDatagoRoute(request, env, ctx, m[1], m[2]);
      m = path.match(/^\/api\/stock\/([^/]+)\/(summary|chart|orderbook|investors|daily|news|disclosures|finance|research)$/);
      if (m) {
        const code = m[1], kind = m[2];
        if (!CODE_RE.test(code)) return fail(400, '종목 코드가 올바르지 않아요');
        if (kind === 'summary') return await edgeCached(request, ctx, `sum-${code}`, 30, () => getSummary(code));
        if (kind === 'orderbook') return await edgeCached(request, ctx, `ob-${code}`, 2, () => getOrderbook(code));
        if (kind === 'research') return await edgeCached(request, ctx, `res-${code}`, 1800, () => getResearch(code));
        if (kind === 'finance') {
          const period = url.searchParams.get('period') || 'annual';
          if (period !== 'annual' && period !== 'quarter') return fail(400, 'period는 annual 또는 quarter여야 해요');
          return await edgeCached(request, ctx, `fin-${code}-${period}`, 21600, () => getFinance(code, period));
        }
        if (kind === 'news') return await edgeCached(request, ctx, `news-${code}`, 300, () => getNews(code));
        if (kind === 'disclosures') return await edgeCached(request, ctx, `dis-${code}`, 300, () => getDisclosures(code, env));
        if (kind === 'investors') return await edgeCached(request, ctx, `inv-${code}`, 600, () => getInvestors(code));
        if (kind === 'chart') {
          // warm=N (0..120): also return `pre`, up to N bars right before the window, for moving averages (AGENTS §3)
          const wr = url.searchParams.get('warm');
          if (wr != null && !/^\d{1,3}$/.test(wr)) return fail(400, 'warm은 0~120의 정수여야 해요');
          const warm = Math.min(120, wr == null ? 0 : parseInt(wr, 10));
          const iv = url.searchParams.get('iv');
          if (iv != null) {   // bars by interval, walking back from `to` (AGENTS §3); the tf= form below is unchanged
            if (!IVS.includes(iv)) return fail(400, 'iv는 ' + IVS.join(', ') + ' 중 하나여야 해요');
            const to = url.searchParams.get('to');
            if (to != null && !/^(\d{8}|\d{12})$/.test(to)) return fail(400, 'to는 YYYYMMDD 또는 YYYYMMDDHHMM이어야 해요');
            const cr = url.searchParams.get('count');
            if (cr != null && !/^\d{1,4}$/.test(cr)) return fail(400, 'count는 1~1500의 정수여야 해요');
            const count = Math.min(1500, Math.max(1, cr == null ? 250 : parseInt(cr, 10)));
            const intra = isMinIv(iv);
            return await edgeCached(request, ctx, `chv-${code}-${iv}-${to || 'now'}-${count}-${warm}`, intra && !to ? 20 : 600, () => getChartIv(code, iv, to, count, warm));
          }
          const tf = url.searchParams.get('tf') || '1d';
          if (!TFS.includes(tf)) return fail(400, 'tf는 ' + TFS.join(', ') + ' 중 하나여야 해요');
          return await edgeCached(request, ctx, `cht-${code}-${tf}` + (warm ? `-w${warm}` : ''), tf === '1d' || tf === '5d' ? 20 : 600, () => getStockChart(code, tf, warm));
        }
        const raw = url.searchParams.get('page') || '1';
        const page = /^\d{1,3}$/.test(raw) ? parseInt(raw, 10) : 0;
        if (page < 1) return fail(400, 'page는 1 이상의 정수여야 해요');
        return await edgeCached(request, ctx, `day-${code}-${page}`, 60, () => getDaily(code, page));
      }
      return new Response('Not found', { status: 404 });
    } catch (err) {
      if (err && err.status) return fail(err.status, err.message);
      return fail(502, String(err && err.message || err));
    }
}

/* ── helpers ─────────────────────────────── */
function json(body, status = 200, maxAge = 0) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
      'access-control-allow-origin': ORIGIN,
    },
  });
}
const fail = (status, message) => json({ error: message }, status);
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }

async function edgeCached(request, ctx, key, ttl, produce) {
  const cache = caches.default;
  const host = /^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(request.url) ? request.url : ORIGIN;
  const cacheKey = new Request(new URL('/__cache/' + key, host).toString());
  const hit = await cache.match(cacheKey);
  if (hit) return hit;
  const body = await produce();          // throws on failure → never cached
  const res = json(body, 200, ttl);
  ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}
// Build fresh headers: Naver answers 403 to any foreign Origin, so the viewer's headers must not be forwarded.
// `ms` (optional): abort after that many ms — the replay recorder uses it so a hung upstream costs one minute, not more.
async function naver(url, ms) {
  const r = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, ...(ms ? { signal: AbortSignal.timeout(ms) } : {}) });
  if (r.status >= 400 && r.status < 500 && r.status !== 429 && r.status !== 403) throw new HttpError(404, '종목을 찾을 수 없어요');
  if (!r.ok) throw new Error(`naver ${r.status} ${shortUrl(url)}`);
  return r.json();
}
// error text without a 600-code list in it
const shortUrl = u => String(u).replace(/([0-9A-Z]{6},){2,}[0-9A-Z]{6}/g, m => `{${m.split(',').length} codes}`);
// legacy: missing → 0 (used by /api/quotes, whose shape is fixed)
const num = v => {
  if (v == null) return 0;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 0;
};
// strict: "1,234", "+858,557", "8.38배", "0.89%" → number; missing / "N/A" → null
const pn = v => {
  if (v == null) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const m = String(v).replace(/,/g, '').match(/[-+]?\d+(\.\d+)?/);
  return m ? parseFloat(m[0]) : null;
};
// "1,092조 6,695억" → 억원
function parseEok(v) {
  if (v == null) return null;
  const s = String(v).replace(/,/g, '');
  const jo = s.match(/(\d+)\s*조/), eok = s.match(/(\d+)\s*억/);
  if (!jo && !eok) return pn(s) == null ? null : Math.round(pn(s) / 1e8);
  return (jo ? +jo[1] * 10000 : 0) + (eok ? +eok[1] : 0);
}
// change string is already signed ("-2,100") but fall back on the direction code (4 하한, 5 하락) if it is not
function signedChange(change, dir) {
  const n = pn(change);
  if (n == null) return null;
  const code = dir && String(dir.code);
  return (code === '4' || code === '5') ? -Math.abs(n) : (code === '1' || code === '2') ? Math.abs(n) : n;
}
const round2 = x => Math.round(x * 100) / 100;
const kstNow = () => new Date(Date.now() + 9 * 3600e3);     // read with getUTC* → KST wall clock
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
const dash = s => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
function kstDaysAgo(days, months = 0, years = 0) {
  const d = kstNow();
  d.setUTCFullYear(d.getUTCFullYear() - years);
  d.setUTCMonth(d.getUTCMonth() - months);
  d.setUTCDate(d.getUTCDate() - days);
  return d;
}

/* ── page (static) ─────────────────────────────── */
const assetBase = env => {
  const b = (env && env.ASSET_BASE) || DEFAULT_ASSET_BASE;
  return b.endsWith('/') ? b : b + '/';
};
async function edgeText(request, ctx, key, ttl, fetchText) {
  const cache = caches.default;
  const host = /^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(request.url) ? request.url : ORIGIN;
  const cacheKey = new Request(new URL('/__cache/' + key, host).toString());
  const hit = await cache.match(cacheKey);
  if (hit) return hit.text();
  const text = await fetchText();
  ctx.waitUntil(cache.put(cacheKey, new Response(text, { headers: { 'cache-control': `public, max-age=${ttl}` } })));
  return text;
}
async function loadPageHtml(request, env, ctx) {
  try {
    const html = await edgeText(request, ctx, 'page', 120, async () => {
      const r = await fetch(assetBase(env) + 'index.html', { signal: AbortSignal.timeout(12e3) });
      if (!r.ok) throw new Error('asset ' + r.status);
      return r.text();
    });
    pageMem = html;
    return html;
  } catch (e) {
    if (pageMem) return pageMem;
    throw e;
  }
}
async function getPage(request, env, ctx) {
  try {
    const html = await loadPageHtml(request, env, ctx);
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' } });
  } catch (e) {
    return new Response('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>잠시 후 다시 열어 주세요</title>' +
      '<body style="font:16px/1.6 sans-serif;background:#131418;color:#eee;padding:48px 24px"><h1 style="font-size:20px">화면을 불러오지 못했어요</h1><p>잠시 후 다시 열어 주세요.</p></body>',
      { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
}
async function getNamesMap(env) {
  const now = Date.now();
  if (namesMem && now - namesMem.at < 3600e3) return namesMem.n;
  try {
    const r = await fetch(assetBase(env) + 'names.json', { signal: AbortSignal.timeout(8e3) });
    if (!r.ok) return namesMem ? namesMem.n : null;
    const j = await r.json();
    if (j && j.n && typeof j.n === 'object') { namesMem = { at: now, n: j.n }; return j.n; }
  } catch (e) { /* optional */ }
  return namesMem ? namesMem.n : null;
}
async function getStockPage(request, env, ctx, code) {
  try {
    const [rawHtml, names] = await Promise.all([loadPageHtml(request, env, ctx), getNamesMap(env)]);
    const rec = names && names[code];
    const name = Array.isArray(rec) ? rec[0] : null;
    const mkt = Array.isArray(rec) ? (rec[1] === 'Q' ? '코스닥' : '코스피') : '국내 증시';
    const title = name ? `${name} (${code}) — 판세` : `${code} — 판세`;
    const desc = name ? `${name}(${code}, ${mkt}) 실시간 시세·차트·호가·투자자 수급·재무·공시를 판세에서 확인하세요.` : `종목 ${code} 실시간 시세·차트·호가·수급 — 판세`;
    const url = `${ORIGIN}/s/${code}`;
    let html = rawHtml
      .replace(/<title>[^<]*<\/title>/, `<title>${escHtml(title)}</title>`)
      .replace(/(<meta\s+name="description"\s+content=")[^"]*(")/i, `$1${escHtml(desc)}$2`)
      .replace(/(<meta\s+property="og:title"\s+content=")[^"]*(")/i, `$1${escHtml(title)}$2`)
      .replace(/(<meta\s+property="og:description"\s+content=")[^"]*(")/i, `$1${escHtml(desc)}$2`)
      .replace(/(<meta\s+property="og:url"\s+content=")[^"]*(")/i, `$1${escHtml(url)}$2`)
      .replace(/(<link\s+rel="canonical"\s+href=")[^"]*(")/i, `$1${escHtml(url)}$2`);
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=60' } });
  } catch (e) {
    return getPage(request, env, ctx);
  }
}
async function knownCodes(env) {
  try {
    await getUniverse(env);
    const U = universeMem;
    if (!U) return null;
    if (!U.known) U.known = new Set([...U.map.keys(), ...U.extra.keys()]);
    return U.known;
  } catch (e) { return null; }
}

/* ── stock universe (ASSET_BASE/universe.json) ─────────────────────────────── */
// {K, Q, I}: K/Q = 8 chars per stock = 6-char code + 2-char base36 index into I ([업종, 섹터]).
let lastEndTime = '1530';               // session end seen in the latest polling data
let universeMem = null;                 // { at, map, extra, codes?, allCodes?, byMkt? }
// universe.json text → {map, extra}; throws on a body that isn't a usable universe (so it is never cached or kept)
function parseUniverse(text) {
  const U = JSON.parse(text);
  if (!U || !Array.isArray(U.I) || typeof U.K !== 'string' || typeof U.Q !== 'string') throw new Error('universe: unexpected shape');
  const ind = k => U.I[parseInt(k, 36)] || ['기타', '기타'];          // a bad index → 기타, not a TypeError for the whole file
  const map = new Map();
  for (const m of ['K', 'Q']) {
    const str = U[m];
    for (let k = 0; k + 8 <= str.length; k += 8) {
      const [i, s] = ind(str.slice(k + 6, k + 8));
      map.set(str.slice(k, k + 6), { m, i, s });
    }
  }
  if (map.size < 100) throw new Error(`universe: only ${map.size} stocks`);
  // X: every other listed stock (not streamed) — 9 chars each: code + base36 index into I + market — so
  // /api/quotes?codes= (watchlist, themes) can still give them a sector instead of 기타.
  const extra = new Map();
  const xs = typeof U.X === 'string' ? U.X : '';
  for (let k = 0; k + 9 <= xs.length; k += 9) {
    const [i, s] = ind(xs.slice(k + 6, k + 8));
    extra.set(xs.slice(k, k + 6), { m: xs[k + 8], i, s });
  }
  return { map, extra };
}
async function getUniverse(env) {
  const now = Date.now();
  if (universeMem && now - universeMem.at < 600e3) return universeMem.map;
  const base = assetBase(env);
  // the live hub (a Durable Object) also lands here: the Cache API is only an optimisation, so a runtime without it — or one
  // whose match() throws — falls through to the fetch below instead of failing the poll
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(base + 'universe.json#edge');
  try {
    let parsed = null;
    let hit = null;
    try { hit = cache ? await cache.match(cacheKey) : null; } catch (_) { hit = null; }
    if (hit) {
      try { parsed = parseUniverse(await hit.text()); }
      catch (e) { try { await cache.delete(cacheKey); } catch (_) { /* no delete here */ } }   // a bad cached copy must not stick for an hour
    }
    if (!parsed) {
      const r = await fetch(base + 'universe.json', { signal: AbortSignal.timeout(15e3) });
      if (!r.ok) throw new Error('universe ' + r.status);
      const text = await r.text();
      parsed = parseUniverse(text);                                   // validate first, then cache
      try { if (cache) await cache.put(cacheKey, new Response(text, { headers: { 'cache-control': 'public, max-age=3600' } })); } catch (_) { /* cache is an optimisation */ }
    }
    universeMem = { at: now, ...parsed };
    return parsed.map;
  } catch (e) {
    if (universeMem) return universeMem.map;      // stale beats nothing (retried on the next call: `at` is not refreshed)
    throw e;
  }
}

/* ── 거래정지 (§3-37 ⓐ, data/ENDPOINTS_EXTRA.md §9) ─────────────────────────────── */
// polling row → true only for a trading halt (거래정지): tradableStatus 'halt' (tradableStatusCode eventHalt01, 102 stocks on
// 2026-11-13). 'stop' (afterMarketOperationHalt / marketOperationHalt … — VI · CB-like pauses Naver labels 거래불가) and
// 'sessionRestricted' are NOT halts. tradeStopType.name is HALTED for both halt and stop, so it decides only when a row has
// no tradableStatus at all (Naver's own client does the same).
function isHalted(s) {
  if (!s) return false;
  if (typeof s.tradableStatus === 'string' && s.tradableStatus) return s.tradableStatus.trim().toLowerCase() === 'halt';
  return !!(s.tradeStopType && s.tradeStopType.name === 'HALTED');
}

/* ── NXT (overMarketPriceInfo) ─────────────────────────────── */
// → {p, d, r, s:'pre'|'reg'|'after', o:1|0, t} | null (no overPrice, unknown session or trading halted). Read-only: no extra calls.
function nxtOf(i) {
  if (!i || i.overPrice == null || i.overPrice === '') return null;
  const st = i.tradingSessionType === 'PRE_MARKET' ? 'pre' : i.tradingSessionType === 'AFTER_MARKET' ? 'after' : i.tradingSessionType === 'REGULAR_MARKET' ? 'reg' : null;
  const ts = i.tradeStopType && i.tradeStopType.name;
  if (!st || (ts && ts !== 'TRADING')) return null;
  const p = pn(i.overPrice);
  if (p == null) return null;
  const x = { p, d: sgn(i.compareToPreviousClosePrice, i.compareToPreviousPrice) ?? 0, r: sgn(i.fluctuationsRatio, i.compareToPreviousPrice) ?? 0, s: st, o: i.overMarketStatus === 'OPEN' ? 1 : 0, t: i.localTradedAt || null, v: pn(i.accumulatedTradingVolumeRaw ?? i.accumulatedTradingVolume), tv: i.accumulatedTradingValueRaw != null && i.accumulatedTradingValueRaw !== '' ? Math.round(num(i.accumulatedTradingValueRaw) / 1e8) : parseEok(i.accumulatedTradingValue) };
  ohlcInto(x, pn(i.openPrice), pn(i.highPrice), pn(i.lowPrice));   // NXT day candle (§3-13)
  return x;
}
// §3-13: today's open/high/low (원) — only when all three are real trades (0/blank before the first trade → omitted)
function ohlcInto(row, op, hi, lo) {
  if (op > 0 && hi > 0 && lo > 0 && lo <= hi) { row.op = op; row.hi = hi; row.lo = lo; }
}

/* ── polling (domestic stocks) ─────────────────────────────── */
// Naver answers ≤ 1000 codes per call (1001 → 400). Longer lists are split into even chunks of ≤ POLL_MAX
// fetched in parallel (2,700 codes → 3 calls; with the index call that stays under the 6 connections
// waiting for headers). A failed chunk is retried once; if it fails again the whole call fails (never cached).
const POLL_MAX = 900;
const NAVER_POLL = 'https://polling.finance.naver.com';
// dev only: `wrangler dev --var NAVER_POLL_BASE:http://127.0.0.1:8912` (workerd cannot reach Naver from the sandbox; the
// prototype's upstream_mock.mjs answers in Naver's shape). Never set in production (the deploy script uploads no vars).
const pollBase = env => (env && env.NAVER_POLL_BASE ? String(env.NAVER_POLL_BASE).replace(/\/+$/, '') : NAVER_POLL);
async function pollStocks(codes, ms, base = NAVER_POLL) {
  const n = Math.max(1, Math.ceil(codes.length / POLL_MAX)), size = Math.ceil(codes.length / n);
  const one = cs => {
    const u = `${base}/api/realtime/domestic/stock/${cs.join(',')}`;
    return naver(u, ms).catch(e => { if (e && e.status) throw e; return naver(u, ms); });
  };
  const res = await Promise.all(Array.from({ length: n }, (_, k) => one(codes.slice(k * size, (k + 1) * size))));
  return res.flatMap(r => (r && r.datas) || []);
}

/* ── /api/quotes ─────────────────────────────── */
// Default: the top 300 per market (from ASSET_BASE/universe.json) in one polling call.
// `only` (array of codes) → those codes instead of the universe; stocks outside the universe get s/i '기타'.
// `all` → every listed stock of the universe (K + Q top 300, then X), same row shape (AGENTS §3-15).
async function getQuotes(env, only, all) { return (await quotesCore(env, only, all)).body; }
// `ms` (optional): per-upstream-call timeout (the replay recorder passes one; page requests don't)
async function quotesCore(env, only, all, ms) {
  const STOCKS = only ? await getUniverse(env).catch(() => new Map()) : await getUniverse(env);
  const U = universeMem;
  const codes = only || (all
    ? (U.allCodes || (U.allCodes = [...new Set([...STOCKS.keys(), ...U.extra.keys()])]))
    : (U.codes || (U.codes = [...STOCKS.keys()])));
  const base = pollBase(env);
  const [datas, idx] = await Promise.all([
    pollStocks(codes, ms, base),
    naver(`${base}/api/realtime/domestic/index/KOSPI,KOSDAQ`, ms).catch(() => null),
  ]);
  const stocks = [];
  let asOf = '', stockOpen = false, endTime = '', startTime = '', nxOpen = '', nxSess = '';
  for (const s of datas) {
    let meta = STOCKS.get(s.itemCode) || ((only || all) && U && U.extra && U.extra.get(s.itemCode));
    if (!meta) {
      if (!only) continue;
      const ex = s.stockExchangeType && s.stockExchangeType.code;
      meta = { m: ex === 'KQ' ? 'Q' : 'K', s: '기타', i: '기타' };
    }
    if (s.marketStatus === 'OPEN') stockOpen = true;
    if (!endTime && s.stockExchangeType && s.stockExchangeType.endTime) endTime = String(s.stockExchangeType.endTime);
    if (!startTime && s.stockExchangeType && s.stockExchangeType.startTime) startTime = String(s.stockExchangeType.startTime);   // 1000 on 수능 · the year's first day
    if (s.localTradedAt && s.localTradedAt > asOf) asOf = s.localTradedAt;
    const limName = s.compareToPreviousPrice && s.compareToPreviousPrice.name;
    const row = {
      c: s.itemCode,
      n: s.stockName,
      m: meta.m,
      s: meta.s,
      i: meta.i,
      cap: Math.round(num(s.marketValueFullRaw) / 1e8),          // 원 → 억원
      p: num(s.closePriceRaw),
      d: num(s.compareToPreviousClosePriceRaw),
      r: num(s.fluctuationsRatioRaw),
      tv: Math.round(num(s.accumulatedTradingValueRaw) / 1e8),  // 원 → 억원
      v: num(s.accumulatedTradingVolumeRaw),
    };
    if (s.localTradedAt) row.t = s.localTradedAt;             // KRX 개별 체결시각(통합 비교용)
    ohlcInto(row, num(s.openPriceRaw), num(s.highPriceRaw), num(s.lowPriceRaw));   // KRX day candle (§3-13)
    if (limName === 'UPPER_LIMIT') row.lim = 1;
    else if (limName === 'LOWER_LIMIT') row.lim = -1;
    if (isHalted(s)) row.hx = 1;                               // 거래정지 (§3-37 ⓐ) — only when halted, like lim
    if (s.overMarketPriceInfo) {
      const nx = nxtOf(s.overMarketPriceInfo);
      if (nx) { row.nx = nx; if (nx.o) nxOpen = nx.s; else if (!nxSess) nxSess = nx.s; }
    }
    stocks.push(row);
  }
  const index = {}, marketStatus = {};
  for (const x of (idx && idx.datas) || []) {
    index[x.itemCode] = { value: num(x.closePriceRaw), change: num(x.compareToPreviousClosePriceRaw), ratio: num(x.fluctuationsRatioRaw) };
    marketStatus[x.itemCode] = x.marketStatus;               // regular-session status
  }
  if (!Object.keys(marketStatus).length) {                  // index call failed → judge the regular session by the KST clock
    const k = kstNow(), hhmm = pad(k.getUTCHours()) + pad(k.getUTCMinutes()), wd = k.getUTCDay();
    const st = stockOpen && wd >= 1 && wd <= 5 && hhmm >= '0900' && hhmm < (endTime || '1530') ? 'OPEN' : 'CLOSE';
    marketStatus.KOSPI = marketStatus.KOSDAQ = st;
  }
  const regularOpen = Object.values(marketStatus).includes('OPEN');
  return {
    endTime: /^\d{4}$/.test(endTime) ? (lastEndTime = endTime) : '1530',
    startTime: /^\d{4}$/.test(startTime) ? startTime : null,       // the live hub's session window (live.js); the recorder ignores it
    body: {
      asOf,
      source: '네이버 증권 (polling.finance.naver.com)',
      marketStatus,
      afterHours: !regularOpen && stockOpen,                 // NXT/시간외 prices are moving after the regular session
      nxt: { session: nxOpen || nxSess || null, open: !!nxOpen },
      index,
      stocks,
    },
  };
}

/* ── /api/breadth ─────────────────────────────── */
// All stocks of one market (universe K/Q top 300 + every X entry of that market, preferreds included), sorted by code.
// part=N → the N-th chunk of 600 (one polling call); no part → the whole market (pollStocks: ≤ 2 parallel calls).
// Rows are tiny: [code, ratio, lim?, nxr?].
const BREADTH_CHUNK = 600;
async function marketCodes(env, m) {
  await getUniverse(env);
  const U = universeMem;
  if (!U.byMkt) {
    U.byMkt = { K: [], Q: [] };
    for (const [c, v] of U.map) U.byMkt[v.m].push(c);
    for (const [c, v] of U.extra) if (U.byMkt[v.m]) U.byMkt[v.m].push(c);
    for (const k of ['K', 'Q']) U.byMkt[k] = [...new Set(U.byMkt[k])].sort();
  }
  return U.byMkt[m];
}
function breadthRows(datas) {
  let asOf = '', seenEnd = false;
  const rows = [];
  for (const s of datas) {
    if (s.localTradedAt && s.localTradedAt > asOf) asOf = s.localTradedAt;
    if (isHalted(s)) continue;                               // 거래정지 종목은 보합(0.00%) 집계에서 제외
    const row = [s.itemCode, num(s.fluctuationsRatioRaw)];
    const ln = s.compareToPreviousPrice && s.compareToPreviousPrice.name;
    if (ln === 'UPPER_LIMIT') row.push(1); else if (ln === 'LOWER_LIMIT') row.push(-1);
    const nx = s.overMarketPriceInfo && nxtOf(s.overMarketPriceInfo);
    if (nx) { if (row.length < 3) row.push(0); row.push(nx.r); }
    rows.push(row);
    if (!seenEnd && s.stockExchangeType && /^\d{4}$/.test(s.stockExchangeType.endTime)) { seenEnd = true; lastEndTime = s.stockExchangeType.endTime; }
  }
  return { asOf, rows };
}
async function getBreadth(env, m, part) {
  const all = await marketCodes(env, m), parts = Math.max(1, Math.ceil(all.length / BREADTH_CHUNK));
  if (part > parts) throw new HttpError(400, `part는 1~${parts} 범위여야 해요`);
  const codes = all.slice((part - 1) * BREADTH_CHUNK, part * BREADTH_CHUNK);
  const live = await naver(`https://polling.finance.naver.com/api/realtime/domestic/stock/${codes.join(',')}`);
  const { asOf, rows } = breadthRows(live.datas || []);
  return { m, part, parts, asOf, rows };
}
// → {m, all:true, asOf, rows} — rows sorted by code like the parts
async function getBreadthAll(env, m) {
  const { asOf, rows } = breadthRows(await pollStocks(await marketCodes(env, m)));
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return { m, all: true, asOf, rows };
}

/* ── /api/world, /api/world/chart ─────────────────────────────── */
// Only codes Naver actually answers (probed 2026-11-09). One polling call per source → ≤ 3 subrequests per kind.
// src: polling path after /realtime/. Index codes keep Reuters form; item key = code without the leading dot.
const POLL = 'https://polling.finance.naver.com/api/realtime/';
const WORLD_CFG = {
  index: [
    { key: 'us', name: '미국', src: 'worldstock/index', items: [['.DJI', '다우존스'], ['.INX', 'S&P 500'], ['.IXIC', '나스닥 종합'], ['.NDX', '나스닥 100'], ['.SOX', '필라델피아 반도체'], ['.DJT', '다우운송']] },
    { key: 'usf', name: '미국 선물', src: 'worldstock/futures', items: [['EScv1', 'S&P 500 선물'], ['NQcv1', '나스닥 100 선물'], ['YMcv1', '다우 선물'], ['RTYcv1', '러셀 2000 선물']] },
    { key: 'eu', name: '유럽', src: 'worldstock/index', items: [['.STOXX50E', '유로스톡스 50'], ['.GDAXI', '독일 DAX'], ['.FTSE', '영국 FTSE 100'], ['.FCHI', '프랑스 CAC 40'], ['.AEX', '네덜란드 AEX'], ['.IBEX', '스페인 IBEX 35'], ['.FTMIB', '이탈리아 FTSE MIB'], ['.OMXS30', '스웨덴 OMXS 30'], ['.BFX', '벨기에 BEL 20'], ['.PSI20', '포르투갈 PSI 20'], ['.ISEQ', '아일랜드 ISEQ'], ['.BUX', '헝가리 BUX']] },
    { key: 'asia', name: '아시아·태평양', src: 'worldstock/index', items: [['.N225', '니케이 225'], ['.TOPX', '토픽스'], ['.SSEC', '상해종합'], ['.SZSC', '심천종합'], ['.CSI300', 'CSI 300'], ['.HSI', '항셍'], ['.HSCE', '홍콩H'], ['.TWII', '대만 가권'], ['.BSESN', '인도 SENSEX'], ['.VNI', '호치민 VN'], ['.HNXI', '하노이 HNX'], ['.AXJO', '호주 ASX 200'], ['.JKSE', '인도네시아 IDX'], ['.KLSE', '말레이시아 KLCI']] },
    { key: 'am', name: '중남미', src: 'worldstock/index', items: [['.BVSP', '브라질 BOVESPA'], ['.MXX', '멕시코 IPC']] },
    { key: 'kr', name: '한국 (비교용)', src: 'domestic/index', items: [['KOSPI', '코스피'], ['KOSDAQ', '코스닥']] },
    { key: 'ref', name: '참고', src: 'worldstock/index', items: [['.VIX', 'VIX 변동성', { ref: true }]] },
  ],
  commodity: [
    { key: 'energy', name: '에너지', src: 'marketindex/energy', items: [['CLcv1', 'WTI'], ['LCOcv1', '브렌트유'], ['NGcv1', '천연가스'], ['RBcv1', 'RBOB 가솔린'], ['HOcv1', '난방유']] },
    { key: 'metals', name: '금속', src: 'marketindex/metals', items: [['GCcv1', '금'], ['SIcv1', '은'], ['HGcv1', '구리'], ['PLcv1', '백금'], ['PAcv1', '팔라듐']] },
    { key: 'agri', name: '농산물', src: 'marketindex/agricultural', items: [['Ccv1', '옥수수'], ['Scv1', '대두'], ['Wcv1', '소맥'], ['KCcv1', '커피'], ['SBcv1', '설탕'], ['CCcv1', '코코아'], ['CTcv1', '면화']] },
  ],
};
const WORLD_BY_KEY = new Map();
for (const kind of Object.keys(WORLD_CFG)) for (const g of WORLD_CFG[kind]) for (const [code, name, extra] of g.items) WORLD_BY_KEY.set(code.replace(/^\./, ''), { key: code.replace(/^\./, ''), code, name, src: g.src, ref: !!(extra && extra.ref) });

/* 지표 tab: 환율 · 금리 groups (AGENTS §3-28), added to kind=commodity by `with=fx,rates`. Probed 2026-11-13:
   - exchange list `api.stock.naver.com/marketindex/exchange` (one call): FX_USDKRW · FX_JPYKRW (100엔) · FX_EURKRW · FX_CNYKRW
     (하나은행 고시, 실시간) and .DXY (ICE, 10분 지연). The polling host has no `exchange` category (404).
   - 달러/엔: FX_USDJPY and JPY= do not exist. Headline = 원/달러 ÷ (원/엔 ÷ 100) of the same 하나은행 round, marked `calc`
     (fresh; the coordinator's choice 2026-11-13). Only when that cannot be computed: `exchangeWorld/USDJPY` through polling
     (레피니티브, 하루 한 번 종가 — `eod`). The chart route always reads exchangeWorld/USDJPY daily closes.
   - bonds `api.stock.naver.com/marketindex/bond/{code}` one call each (no list / polling route): 레피니티브, value %, change %p,
     JP10YT 2시간 지연. No exchange time zone in the answer → `tz` from the config.
   Item key = code without the leading dot and the "=RR" suffix. Charts: …/marketindex/{exchange|exchangeWorld|bond}/{code}/prices. */
const MACRO_CFG = {
  fx: { key: 'fx', name: '환율', items: [
    // 원/달러 바로 다음에 달러인덱스 — 사용자 2026-11-14 02:14
    ['FX_USDKRW', '원/달러', 'exchange'], ['.DXY', '달러인덱스', 'exchange'], ['FX_JPYKRW', '원/엔(100엔)', 'exchange'], ['FX_EURKRW', '원/유로', 'exchange'],
    ['FX_CNYKRW', '원/위안', 'exchange'], ['USDJPY', '달러/엔', 'exchangeWorld'],
  ] },
  rates: { key: 'rates', name: '금리', items: [   // 미국 국채 먼저, 국고채 그다음 — 사용자 2026-11-14 08:10
    ['US2YT=RR', '미국 국채 2년', 'bond', 'America/New_York'], ['US10YT=RR', '미국 국채 10년', 'bond', 'America/New_York'], ['US30YT=RR', '미국 국채 30년', 'bond', 'America/New_York'],
    ['KR1YT=RR', '한국 국고채 1년', 'bond', 'Asia/Seoul'], ['KR3YT=RR', '한국 국고채 3년', 'bond', 'Asia/Seoul'], ['KR10YT=RR', '한국 국고채 10년', 'bond', 'Asia/Seoul'],
    ['JP10YT=RR', '일본 국채 10년', 'bond', 'Asia/Tokyo'],
  ] },
};
const macroKey = code => code.replace(/^\./, '').replace(/=RR$/, '');
for (const g of Object.values(MACRO_CFG)) for (const [code, name, cat] of g.items) WORLD_BY_KEY.set(macroKey(code), { key: macroKey(code), code, name, src: 'marketindex/' + cat });
// one Naver marketindex record (exchange list row, bond detail, polling row) → an /api/world item; null when it has no price
function macroItem(key, name, x, tz) {
  if (!x) return null;
  const value = pn(x.closePriceRaw != null && x.closePriceRaw !== '' ? x.closePriceRaw : x.closePrice);
  if (value == null) return null;
  const dir = x.fluctuationsType || x.compareToPreviousPrice;
  const ex = x.stockExchangeType || {};
  const it = {
    key, name, value,
    change: sgn(x.fluctuations, dir) ?? 0,
    ratio: sgn(x.fluctuationsRatio, dir) ?? 0,
    status: x.marketStatus === 'OPEN' ? 'OPEN' : 'CLOSE',
    tradedAt: x.localTradedAt || null,
  };
  const delay = ex.delayTime > 0 ? ex.delayTime : x.delayTime > 0 ? x.delayTime : 0;
  if (delay) it.delayed = delay;
  if (x.unit) it.unit = x.unit;
  if (ex.zoneId || tz) it.tz = ex.zoneId || tz;
  if (x.priceDataType === 'CLOSING_PRICE') it.eod = true;           // a daily close, not a live quote
  const via = ex.code === 'HANA' ? '하나은행 고시' : ex.nameKor || (x.statementSource ? String(x.statementSource).replace(/\s*기준$/, '') : null);
  if (via) it.via = via;
  return it;
}
async function getMacro(which) {
  const out = [];
  const jobs = [];
  if (which.includes('fx')) jobs.push((async () => {
    const list = await naver('https://api.stock.naver.com/marketindex/exchange').catch(() => null);
    const rows = new Map();
    for (const x of (list && [].concat(list.majorList || [], list.normalList || [])) || []) if (x && x.reutersCode && !rows.has(x.reutersCode)) rows.set(x.reutersCode, x);
    const items = [];
    for (const [code, name] of MACRO_CFG.fx.items) {
      let it;
      if (code === 'USDJPY') {
        // the live cross of the same 하나은행 round first (coordinator 2026-11-13); the 레피니티브 daily close only when it cannot be had
        it = crossUsdJpy(rows.get('FX_USDKRW'), rows.get('FX_JPYKRW'), name);
        if (!it) {
          const wd = await naver(`${POLL}marketindex/exchangeWorld/USDJPY`).catch(() => null);
          it = macroItem('USDJPY', name, ((wd && wd.datas) || []).find(x => x && x.reutersCode === 'USDJPY'));
          if (it) { it.eod = true; it.via = '레피니티브'; }               // the polling row carries neither priceDataType nor the source
        }
      } else it = macroItem(macroKey(code), name, rows.get(code));
      if (it) items.push(it);
    }
    return { g: MACRO_CFG.fx, items };
  })());
  if (which.includes('rates')) jobs.push((async () => {
    const got = await Promise.all(MACRO_CFG.rates.items.map(([code]) => naver(`https://api.stock.naver.com/marketindex/bond/${encodeURIComponent(code)}`).catch(() => null)));
    const items = [];
    MACRO_CFG.rates.items.forEach(([code, name, , tz], i) => {
      const it = macroItem(macroKey(code), name, got[i], tz);
      if (!it) return;
      it.unit = '%';
      it.bp = Math.round(it.change * 10000) / 100;                    // %p → bp (0.01%p), 2 decimals
      // Naver keeps Korean bonds "OPEN" long after the last quote (16:13 still OPEN at 23:30): a quote more than 2 hours older
      // than its stated delay is a closed market, whatever the flag says
      const at = Date.parse(it.tradedAt || '');
      if (it.status === 'OPEN' && Number.isFinite(at) && Date.now() - at > ((it.delayed || 0) + 120) * 60000) it.status = 'CLOSE';
      items.push(it);
    });
    return { g: MACRO_CFG.rates, items };
  })());
  for (const r of await Promise.all(jobs)) if (r.items.length) out.push({ key: r.g.key, name: r.g.name, items: r.items });
  return out;
}
// 달러/엔 = 원/달러 ÷ (원/엔 ÷ 100), both 하나은행 고시 of the same round; the change against the same cross of the previous rates
function crossUsdJpy(usd, jpy, name) {
  const a = macroItem('FX_USDKRW', '', usd), b = macroItem('FX_JPYKRW', '', jpy);
  if (!a || !b || !(a.value > 0) || !(b.value > 0)) return null;
  const value = a.value / (b.value / 100), pa = a.value - a.change, pb = b.value - b.change;
  const prev = pa > 0 && pb > 0 ? pa / (pb / 100) : null;
  const r2 = x => Math.round(x * 100) / 100;
  const it = {
    key: 'USDJPY', name, value: r2(value),
    change: prev ? r2(value - prev) : 0, ratio: prev ? r2((value / prev - 1) * 100) : 0,
    status: a.status === 'OPEN' && b.status === 'OPEN' ? 'OPEN' : 'CLOSE',
    tradedAt: (a.tradedAt || '') > (b.tradedAt || '') ? a.tradedAt : b.tradedAt || a.tradedAt,
    unit: 'JPY', calc: true, via: '하나은행 고시로 계산',
  };
  if (a.tz) it.tz = a.tz;
  return it;
}
async function getWorld(kind, extra) {
  if (extra && extra.length) {
    // commodities and 환율 · 금리 side by side: a failing side is dropped, the rest is returned
    const [base, macro] = await Promise.all([getWorld(kind).catch(() => null), getMacro(extra).catch(() => [])]);
    const groups = ((base && base.groups) || []).concat(macro);
    if (!groups.length) throw new Error('world: every source failed');
    return { asOf: new Date().toISOString(), kind, groups };
  }
  const groups = WORLD_CFG[kind];
  const bySrc = new Map();
  for (const g of groups) { const a = bySrc.get(g.src) || bySrc.set(g.src, []).get(g.src); for (const it of g.items) if (!a.includes(it[0])) a.push(it[0]); }
  const got = new Map();                                              // src → Map(code → raw)
  await Promise.all([...bySrc].map(async ([src, codes]) => {
    try {
      const r = await naver(`${POLL}${src}/${codes.join(',')}`);
      const mm = new Map();
      for (const x of r.datas || []) mm.set(x.reutersCode || x.itemCode, x);
      got.set(src, mm);
    } catch (_) { /* this source is dropped, the rest is returned */ }
  }));
  const out = [];
  for (const g of groups) {
    const mm = got.get(g.src);
    if (!mm) continue;
    const items = [];
    for (const [code, name, extra] of g.items) {
      const x = mm.get(code);
      if (!x) continue;
      const value = pn(x.closePriceRaw != null && x.closePriceRaw !== '' ? x.closePriceRaw : x.closePrice);
      if (value == null) continue;
      const dir = x.compareToPreviousPrice || x.fluctuationsType;
      const ex = x.stockExchangeType || {};
      const it = {
        key: code.replace(/^\./, ''), name, value,
        change: sgn(x.compareToPreviousClosePriceRaw != null && x.compareToPreviousClosePriceRaw !== '' ? x.compareToPreviousClosePriceRaw : (x.compareToPreviousClosePrice != null ? x.compareToPreviousClosePrice : x.fluctuations), dir) ?? 0,
        ratio: sgn(x.fluctuationsRatioRaw != null && x.fluctuationsRatioRaw !== '' ? x.fluctuationsRatioRaw : x.fluctuationsRatio, dir) ?? 0,
        status: x.marketStatus === 'OPEN' ? 'OPEN' : 'CLOSE',
        tradedAt: x.localTradedAt || null,
      };
      if (ex.delayTime > 0) it.delayed = ex.delayTime;
      if (x.unit) it.unit = x.unit;
      if (ex.zoneId) it.tz = ex.zoneId;
      if (extra && extra.ref) it.ref = true;
      items.push(it);
    }
    if (items.length) out.push({ key: g.key, name: g.name, items });
  }
  if (!out.length) throw new Error('world: every source failed');
  return { asOf: new Date().toISOString(), kind, groups: out };
}
// Daily closes only: Naver has no intraday source for foreign indices / commodities (chart/foreign/*/minute* answer []).
async function getWorldChart(item, tf) {
  const from = tf === '3m' ? kstDaysAgo(0, 3) : kstDaysAgo(0, 0, 1);
  const cutoff = ymd(from);
  let rows;
  if (item.src.startsWith('marketindex/')) {
    const cat = item.src.split('/')[1];
    const pages = await Promise.all(Array.from({ length: tf === '3m' ? 2 : 5 }, (_, i) => naver(`https://api.stock.naver.com/marketindex/${cat}/${encodeURIComponent(item.code)}/prices?page=${i + 1}&pageSize=60`).catch(e => { if (i === 0) throw e; return []; })));
    rows = pages.flat().map(r => ({ d: String(r.localTradedAt || '').slice(0, 10).replace(/-/g, ''), c: pn(r.closePrice) }));
  } else {
    const kindPath = item.src === 'worldstock/futures' ? 'foreign/futures' : item.src === 'domestic/index' ? 'domestic/index' : 'foreign/index';
    const raw = await naver(`https://api.stock.naver.com/chart/${kindPath}/${item.code}/day?startDateTime=${cutoff}000000&endDateTime=${ymd(kstNow())}235959`);
    rows = (Array.isArray(raw) ? raw : []).map(r => ({ d: String(r.localDate), c: pn(r.closePrice) }));
  }
  const seen = new Set(), bars = [];
  for (const r of rows.sort((a, b) => a.d.localeCompare(b.d))) {
    if (r.d < cutoff || r.c == null || seen.has(r.d) || !/^\d{8}$/.test(r.d)) continue;
    seen.add(r.d);
    bars.push({ t: dash(r.d), c: r.c });
  }
  return { key: item.key, tf, bars };
}

/* ── /api/chart/:code ─────────────────────────────── */
// 5-minute bars of the latest trading day, regular session only (09:00–15:30).
async function getChart(code) {
  const raw = await naver(`https://api.stock.naver.com/chart/domestic/item/${code}/minute5`);
  const rows = Array.isArray(raw) ? raw : (raw && raw.priceInfos) || [];
  if (!rows.length) return { day: null, points: [] };
  const day = String(rows[rows.length - 1].localDateTime).slice(0, 8);
  const endCut = /^\d{4}$/.test(lastEndTime) ? lastEndTime : '1530';
  const points = rows
    .filter(r => String(r.localDateTime).startsWith(day) && String(r.localDateTime).slice(8, 12) <= endCut)
    .map(r => [String(r.localDateTime).slice(8, 12), num(r.currentPrice)]);
  return { day, points };
}

/* ── /api/stock/:code/summary ─────────────────────────────── */
// basic (price, status) + integration (ratios) fetched in parallel.
async function getSummary(code) {
  // The daily chart is split-adjusted whatever Naver's /integration answers to this egress → 52-week range comes from it.
  const [b, g, days, poll] = await Promise.all([
    naver(`https://m.stock.naver.com/api/stock/${code}/basic`),
    naver(`https://m.stock.naver.com/api/stock/${code}/integration`),
    naver(`https://api.stock.naver.com/chart/domestic/item/${code}/day?startDateTime=${ymd(kstDaysAgo(7, 0, 1))}000000&endDateTime=${ymd(kstNow())}235959`).catch(() => null),
    naver(`https://polling.finance.naver.com/api/realtime/domestic/stock/${code}`).catch(() => null),   // /basic's overMarketPriceInfo has no volume
  ]);
  let hi = null, lo = null;
  const cut = ymd(kstDaysAgo(364));
  for (const r of Array.isArray(days) ? days : []) {
    if (String(r.localDate) < cut) continue;
    const h = pn(r.highPrice), l = pn(r.lowPrice);
    if (h != null && (hi == null || h > hi)) hi = h;
    if (l != null && l > 0 && (lo == null || l < lo)) lo = l;
  }
  const fromChart = hi != null && lo != null;
  const t = {};
  for (const x of g.totalInfos || []) t[x.code] = x.value;
  const ex = b.stockExchangeType || {};
  // Regular-session status only: Naver reports OPEN also during NXT after-market, so gate it on KST 09:00–15:30.
  const k = kstNow(), hhmm = pad(k.getUTCHours()) + pad(k.getUTCMinutes());
  const regular = b.marketStatus === 'OPEN' && hhmm >= (ex.startTime || '0900') && hhmm < (ex.endTime || '1530');
  return {
    code: b.itemCode || code,
    name: b.stockName || g.stockName || null,
    market: b.sosok === '1' ? 'Q' : 'K',
    price: pn(b.closePrice),
    change: signedChange(b.compareToPreviousClosePrice, b.compareToPreviousPrice),
    ratio: pn(b.fluctuationsRatio),
    marketStatus: regular ? 'OPEN' : 'CLOSE',
    per: pn(t.per),
    eps: pn(t.eps),
    pbr: pn(t.pbr),
    bps: pn(t.bps),
    dividendYield: pn(t.dividendYieldRatio),
    high52: fromChart ? hi : pn(t.highPriceOf52WeeksAdjusted ?? t.highPriceOf52Weeks),     // fallback: integration values (adjusted when Naver provides them)
    low52: fromChart ? lo : pn(t.lowPriceOf52WeeksAdjusted ?? t.lowPriceOf52Weeks),
    range52: fromChart ? 'chart' : 'naver',
    marketCap: parseEok(t.marketValue),
    foreignRate: pn(t.foreignRate),
    asOf: b.localTradedAt || null,
    open: pn(t.openPrice),
    high: pn(t.highPrice),
    low: pn(t.lowPrice),
    prevClose: pn(t.lastClosePrice),
    volume: pn(t.accumulatedTradingVolume),
    tradingValue: parseEok(t.accumulatedTradingValue),
    cnsPer: pn(t.cnsPer),
    cnsEps: pn(t.cnsEps),
    dps: pn(t.dividend),
    peers: peersOf(g, b.itemCode || code),
    nxt: nxtOf((poll && poll.datas && poll.datas[0] && poll.datas[0].overMarketPriceInfo) || b.overMarketPriceInfo),
  };
}

// 같은 업종 비교: marketValue is in 백만원 (SK하이닉스 "814,498,986" = 814조 → 억원 = ÷100)
function peersOf(g, self) {
  const out = [];
  for (const x of g.industryCompareInfo || []) {
    if (!x || x.itemCode === self || !x.itemCode) continue;
    const mv = pn(x.marketValue);
    out.push({
      code: x.itemCode,
      name: x.stockName || null,
      market: x.sosok === '1' ? 'Q' : 'K',
      price: pn(x.closePrice),
      ratio: sgn(x.fluctuationsRatio, x.compareToPreviousPrice),
      cap: mv == null ? null : Math.round(mv / 100),
    });
    if (out.length >= 6) break;
  }
  return out;
}

/* ── /api/stock/:code/chart ─────────────────────────────── */
// tf → [naver interval, range start]. prevClose = close of the bar just before the first bar shown.
const kstSec = s => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +(s.slice(12, 14) || 0)) / 1000 - 9 * 3600;
const IVS = ['1m', '5m', '10m', '30m', '60m', 'day', 'week', 'month'];
const IV_GROUP = { '10m': 10, '30m': 30, '60m': 60 };   // grouped here from Naver's 5-minute bars (사용자 2026-11-14 08:10 "분봉으로 통합 … 10분봉 30분봉 60분봉")
const isMinIv = iv => iv === '1m' || iv === '5m' || Object.prototype.hasOwnProperty.call(IV_GROUP, iv);
const barOf = r => ({ t: kstSec(String(r.localDateTime)), o: pn(r.openPrice), h: pn(r.highPrice), l: pn(r.lowPrice), c: pn(r.currentPrice), v: pn(r.accumulatedTradingVolume) });
/* 5-minute bars → n-minute bars (n = 10 | 30 | 60). Naver stamps a minute bar with its FIRST minute (the 09:05 bar = 09:05:00–09:09:59;
 * checked 2026-11-15 against its 1-minute bars, and Naver's own minute10/30/60 are exactly these sums on the plain clock grid).
 * Buckets sit on the clock grid from 09:00 KST: first open, highest high, lowest low, last close, summed volume. One change from
 * Naver's grid: the closing-auction print (stamped at the session end, 15:30 — 16:30 on a late day, seen as trades at 15:20–15:29)
 * closes the last regular bucket (60m and 30m 15:00, 10m 15:20), so that bar's close is the KRX close; the after-hours bars
 * (15:40–20:00) then fill buckets that start at the session end (60m: 15:30, 16:00, 17:00 …). `bars`: {t: unix s, o, h, l, c, v}, oldest
 * first. The same function is in src/stock/stock.js (groupBars) for a Worker that does not know these intervals yet. */
function groupBars(bars, n) {
  const late = new Set(), out = [];
  bars = bars.filter(b => b && b.c != null && Number.isFinite(b.t)).sort((a, b) => a.t - b.t);
  for (const b of bars) { const k = b.t + 32400, m = Math.floor((k % 86400) / 60); if (m === 920 || m === 925) late.add(Math.floor(k / 86400)); }
  let cur = null;
  for (const b of bars) {
    const k = b.t + 32400, day = Math.floor(k / 86400), m = Math.floor((k % 86400) / 60), end = late.has(day) ? 990 : 930;
    const s = m < end ? m - (m % n) : m === end ? (end - 1) - ((end - 1) % n) : Math.max(end, m - (m % n));
    const t = day * 86400 + s * 60 - 32400;
    const o = b.o != null ? b.o : b.c, h = Math.max(b.h != null ? b.h : b.c, o, b.c), l = Math.min(b.l != null ? b.l : b.c, o, b.c);
    if (cur && cur.t === t) { cur.h = Math.max(cur.h, h); cur.l = Math.min(cur.l, l); cur.c = b.c; cur.v += b.v || 0; }
    else { cur = { t, o, h, l, c: b.c, v: b.v || 0 }; out.push(cur); }
  }
  return out;
}
async function getStockChart(code, tf, warm = 0) {
  const base = `https://api.stock.naver.com/chart/domestic/item/${code}/`;
  const end = ymd(kstNow()) + '235959';
  const q = (from) => `?startDateTime=${ymd(from)}000000&endDateTime=${end}`;
  if (tf === '1d' || tf === '5d') {
    const interval = tf === '1d' ? 'minute' : 'minute5';
    const [rows, days] = await Promise.all([
      naver(base + interval + q(kstDaysAgo(tf === '1d' ? 9 : 12))),
      naver(base + 'day' + q(kstDaysAgo(20))),
    ]);
    const all = Array.isArray(rows) ? rows : [];
    const dayKeys = [...new Set(all.map(r => String(r.localDateTime).slice(0, 8)))].sort().slice(tf === '1d' ? -1 : -5);
    const keep = new Set(dayKeys);
    const bars = all.filter(r => keep.has(String(r.localDateTime).slice(0, 8))).map(r => ({
      t: kstSec(String(r.localDateTime)), o: pn(r.openPrice), h: pn(r.highPrice), l: pn(r.lowPrice), c: pn(r.currentPrice), v: pn(r.accumulatedTradingVolume),
    }));
    const prior = (Array.isArray(days) ? days : []).filter(d => dayKeys.length && String(d.localDate) < dayKeys[0]);
    const out = { tf, interval: tf === '1d' ? '1m' : '5m', prevClose: prior.length ? pn(prior[prior.length - 1].closePrice) : null, bars };
    // warm-up: the bars of the earlier days Naver also sent, same shape
    if (warm) out.pre = dayKeys.length ? all.filter(r => String(r.localDateTime).slice(0, 8) < dayKeys[0]).slice(-warm).map(barOf) : [];
    return out;
  }
  const [interval, from] = {
    '3m': ['day', kstDaysAgo(10, 3)],
    '1y': ['day', kstDaysAgo(10, 0, 1)],
    '3y': ['week', kstDaysAgo(10, 0, 3)],
    '10y': ['month', kstDaysAgo(35, 0, 10)],
  }[tf];
  // warm-up: look further back by about `warm` bars (calendar days per bar: day 1.6, week 7.5, month 31)
  const ext = warm ? Math.ceil(warm * { day: 1.6, week: 7.5, month: 31 }[interval]) + 14 : 0;
  const rows = await naver(base + interval + q(ext ? new Date(from.getTime() - ext * 864e5) : from));
  const list = Array.isArray(rows) ? rows : [];
  const cutoff = ymd({ '3m': kstDaysAgo(0, 3), '1y': kstDaysAgo(0, 0, 1), '3y': kstDaysAgo(0, 0, 3), '10y': kstDaysAgo(0, 0, 10) }[tf]);
  let first = list.findIndex(r => String(r.localDate) >= cutoff);
  if (first < 0) first = list.length;
  const bars = list.slice(first).map(r => ({
    t: weekStart(String(r.localDate), interval), o: pn(r.openPrice), h: pn(r.highPrice), l: pn(r.lowPrice), c: pn(r.closePrice), v: pn(r.accumulatedTradingVolume),
  }));
  const out = { tf, interval: { day: '1d', week: '1w', month: '1mo' }[interval], prevClose: first > 0 ? pn(list[first - 1].closePrice) : null, bars };
  if (warm) out.pre = list.slice(Math.max(0, first - warm), first).map(r => periodBar(r, interval));
  return out;
}
const periodBar = (r, interval) => ({ t: weekStart(String(r.localDate), interval), o: pn(r.openPrice), h: pn(r.highPrice), l: pn(r.lowPrice), c: pn(r.closePrice), v: pn(r.accumulatedTradingVolume) });

// /api/stock/:code/chart?iv=1m|5m|10m|30m|60m|day|week|month[&to=YYYYMMDD|YYYYMMDDHHMM][&count=N][&warm=N]
// → {iv, interval, prevClose, bars, pre?, more}: the `count` bars that end before `to` (default: now), oldest first.
// `pre` (when warm>0) = up to `warm` bars right before `bars`; `more` = Naver may hold even older bars (false at the end of what it serves).
// Naver keeps only about 6 trading days of 1-minute and 5-minute bars, whatever range is asked. 10m · 30m · 60m are grouped from the
// 5-minute bars (groupBars) before `to`, `count` and `warm` are applied, so those count grouped bars and `to` keeps whole buckets
// (the bars whose bucket starts before `to`).
async function getChartIv(code, iv, to, count, warm) {
  const base = `https://api.stock.naver.com/chart/domestic/item/${code}/`;
  const need = count + warm;
  const end = (to ? to.slice(0, 8) : ymd(kstNow())) + '235959';
  const q = from => `?startDateTime=${ymd(from)}000000&endDateTime=${end}`;
  let list, bar;
  const group = isMinIv(iv) ? IV_GROUP[iv] : undefined;
  if (group) {
    const rows = await naver(base + 'minute5' + q(kstDaysAgo(12)));
    const lim = to ? kstSec(to.length === 12 ? to + '00' : to + '000000') : null;
    list = groupBars((Array.isArray(rows) ? rows : []).map(barOf), group).filter(b => lim == null || b.t < lim);
    bar = b => b;
  } else if (iv === '1m' || iv === '5m') {
    const rows = await naver(base + (iv === '1m' ? 'minute' : 'minute5') + q(kstDaysAgo(12)));
    const lim = to ? (to.length === 12 ? to + '00' : to + '000000') : null;   // KST wall-clock, YYYYMMDDHHMMSS
    list = (Array.isArray(rows) ? rows : []).filter(r => !lim || String(r.localDateTime) < lim);
    bar = barOf;
  } else {
    const per = { day: 1.6, week: 7.5, month: 31 }[iv];
    const at = to ? new Date(Date.UTC(+to.slice(0, 4), +to.slice(4, 6) - 1, +to.slice(6, 8))) : kstNow();
    const rows = await naver(base + iv + q(new Date(at.getTime() - (need * per + 14) * 864e5)));
    bar = r => periodBar(r, iv);
    const cut = to ? dash(to.slice(0, 8)) : null;
    list = (Array.isArray(rows) ? rows : []).filter(r => !cut || bar(r).t < cut);   // weekly bars carry their Monday (weekStart)
  }
  const more = list.length > need || (!isMinIv(iv) && list.length === need);
  const bars = list.slice(Math.max(0, list.length - count)).map(bar);
  const rest = list.slice(0, Math.max(0, list.length - count));
  const out = { iv, interval: { day: '1d', week: '1w', month: '1mo' }[iv] || iv, prevClose: rest.length ? bar(rest[rest.length - 1]).c : null, bars, more };
  if (warm) out.pre = rest.slice(-warm).map(bar);
  return out;
}
// Naver stamps weekly bars with the Sunday that starts the week; show the Monday (first trading day) instead.
function weekStart(s, interval) {
  if (interval !== 'week') return dash(s);
  const d = new Date(Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)));
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return dash(ymd(d));
}

/* ── /api/stock/:code/orderbook ─────────────────────────────── */
async function getOrderbook(code) {
  const o = await naver(`https://m.stock.naver.com/api/stock/${code}/askingPrice`);
  const lvl = x => ({ price: pn(x.price), qty: pn(x.count) });
  return {
    asks: (o.sellInfo || []).map(lvl).reverse(),       // Naver lists the highest ask first → best (lowest) ask first
    bids: (o.buyInfos || []).map(lvl),                 // already best (highest) bid first
    totalAsk: pn(o.totalSell),
    totalBid: pn(o.totalBuy),
    prevClose: pn(o.lastClosePrice),
    asOf: new Date().toISOString(),                    // Naver gives no timestamp: this is the fetch time
  };
}

/* ── /api/stock/:code/investors ─────────────────────────────── */
async function getInvestors(code) {
  const rows = await naver(`https://m.stock.naver.com/api/stock/${code}/trend?pageSize=60`);
  return {
    rows: (Array.isArray(rows) ? rows : []).map(r => {
      const close = pn(r.closePrice), ch = signedChange(r.compareToPreviousClosePrice, r.compareToPreviousPrice);
      const prev = close != null && ch != null ? close - ch : null;
      return {
        date: dash(String(r.bizdate)),
        close,
        ratio: prev ? round2(ch / prev * 100) : null,   // derived: change / previous close
        individual: pn(r.individualPureBuyQuant),
        foreign: pn(r.foreignerPureBuyQuant),
        institution: pn(r.organPureBuyQuant),
        foreignHoldRatio: pn(r.foreignerHoldRatio),
      };
    }),
  };
}

/* ── /api/stock/:code/daily ─────────────────────────────── */
async function getDaily(code, page) {
  const rows = await naver(`https://m.stock.naver.com/api/stock/${code}/price?pageSize=60&page=${page}`);
  const list = Array.isArray(rows) ? rows : [];
  return {
    page,
    rows: list.map(r => ({
      date: String(r.localTradedAt).slice(0, 10),
      close: pn(r.closePrice),
      change: signedChange(r.compareToPreviousClosePrice, r.compareToPreviousPrice),
      ratio: pn(r.fluctuationsRatio),
      open: pn(r.openPrice),
      high: pn(r.highPrice),
      low: pn(r.lowPrice),
      volume: pn(r.accumulatedTradingVolume),
    })),
    hasMore: list.length >= 60,
  };
}



/* ── shared parsing ─────────────────────────────── */
// signed change / ratio: trust the sign in the string, fall back on the direction object (code 4/5 = down, 1/2 = up)
const sgn = (v, dir) => {
  const n = pn(v);
  if (n == null) return null;
  const code = dir && String(dir.code != null ? dir.code : '');
  return (code === '4' || code === '5') ? -Math.abs(n) : (code === '1' || code === '2') ? Math.abs(n) : n;
};
const ENTITIES = { quot: '"', amp: '&', lt: '<', gt: '>', apos: "'", nbsp: ' ', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…', middot: '·' };
function decodeEntities(str) {
  return String(str == null ? '' : str).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch (_) { return all; }
    }
    const v = ENTITIES[e.toLowerCase()];
    return v == null ? all : v;
  });
}

/* ── /api/themes ─────────────────────────────── */
// Naver's theme list is sorted by the live change rate, so rows can slip across page boundaries between calls.
// Fetch the 3 pages in parallel, union by id, and re-walk (at most twice) until totalCount unique themes are in.
async function getThemes() {
  const byNo = new Map();
  let total = 0;
  const walk = async (pages) => {
    const res = await Promise.all(pages.map(pg => naver(`https://m.stock.naver.com/api/stocks/theme?page=${pg}&pageSize=100`)));
    for (const r of res) {
      total = Math.max(total, r.totalCount || 0);
      for (const g of r.groups || []) byNo.set(g.no, g);
    }
  };
  await walk([1, 2, 3]);
  for (let k = 0; k < 2 && byNo.size < total; k++) await walk([1, 2, 3]);
  const themes = [...byNo.values()].map(g => ({
    id: g.no,
    name: g.name,
    ratio: pn(g.changeRate),
    up: g.riseCount == null ? null : +g.riseCount,
    flat: g.steadyCount == null ? null : +g.steadyCount,
    down: g.fallCount == null ? null : +g.fallCount,
  }));
  if (!themes.length) throw new Error('themes empty');
  return { asOf: new Date().toISOString(), themes };
}

/* ── /api/market ─────────────────────────────── */
// 9 upstream calls. Every item is independent: a failing one is dropped, the rest is returned.
async function getMarket() {
  const j = u => naver(u);
  const idxP = j('https://polling.finance.naver.com/api/realtime/domestic/index/KOSPI,KOSDAQ');
  const sparkP = code => j(`https://api.stock.naver.com/chart/domestic/index/${code}/minute5`).then(rows => {
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length) return null;
    const day = String(list[list.length - 1].localDateTime).slice(0, 8);
    const endCut = /^\d{4}$/.test(lastEndTime) ? lastEndTime : '1530';
    return list.filter(r => String(r.localDateTime).startsWith(day) && String(r.localDateTime).slice(8, 12) <= endCut)
      .map(r => [kstSec(String(r.localDateTime)), pn(r.currentPrice)]);
  }).catch(() => null);
  const kosS = sparkP('KOSPI'), kqS = sparkP('KOSDAQ');
  const fxP = j('https://api.stock.naver.com/marketindex/exchange/FX_USDKRW');
  const futP = j('https://polling.finance.naver.com/api/realtime/worldstock/futures/EScv1,NQcv1');
  const enP = j('https://polling.finance.naver.com/api/realtime/marketindex/energy/CLcv1');
  const meP = j('https://polling.finance.naver.com/api/realtime/marketindex/metals/GCcv1');
  const btcP = j('https://m.stock.naver.com/front-api/cryptoEnd/detail?nfTicker=BTC&exchangeType=UPBIT');
  const delay = x => { const d = x && x.stockExchangeType && x.stockExchangeType.delayTime; return d > 0 ? d : undefined; };
  const out = {};
  let session = null;
  const put = (key, name, value, change, ratio, extra) => {
    if (value == null || !Number.isFinite(value)) return;
    out[key] = Object.assign({ key, name, value, change: change == null ? 0 : change, ratio: ratio == null ? 0 : ratio }, extra || {});
  };
  const settle = async (p, fn) => { try { fn(await p); } catch (_) { /* drop this item */ } };
  await Promise.all([
    settle(Promise.all([idxP, kosS, kqS]), ([idx, a, b]) => {
      const sp = { KOSPI: a, KOSDAQ: b };
      for (const x of idx.datas || []) {
        const se = x.stockExchangeType;
        if (!session && se && /^\d{4}$/.test(se.startTime) && /^\d{4}$/.test(se.endTime)) session = { start: se.startTime, end: se.endTime };
        if (x.itemCode !== 'KOSPI' && x.itemCode !== 'KOSDAQ') continue;
        const ex = sp[x.itemCode] && sp[x.itemCode].length ? { spark: sp[x.itemCode] } : {};
        put(x.itemCode, x.stockName, pn(x.closePriceRaw), sgn(x.compareToPreviousClosePriceRaw, x.compareToPreviousPrice), sgn(x.fluctuationsRatioRaw, x.compareToPreviousPrice), ex);
      }
    }),
    settle(fxP, r => { const x = r.exchangeInfo; put('USDKRW', '원/달러', pn(x.closePrice), sgn(x.fluctuations, x.fluctuationsType), sgn(x.fluctuationsRatio, x.fluctuationsType)); }),
    settle(futP, r => {
      const names = { EScv1: ['SPX_F', 'S&P 500 선물'], NQcv1: ['NDX_F', '나스닥 100 선물'] };
      for (const x of r.datas || []) {
        const k = names[x.reutersCode];
        if (k) put(k[0], k[1], pn(x.closePriceRaw), sgn(x.compareToPreviousClosePriceRaw, x.compareToPreviousPrice), sgn(x.fluctuationsRatioRaw, x.compareToPreviousPrice), { delayed: delay(x) || 10 });
      }
    }),
    settle(enP, r => { const x = (r.datas || [])[0]; put('WTI', 'WTI', pn(x.closePriceRaw || x.closePrice), sgn(x.fluctuations, x.fluctuationsType), sgn(x.fluctuationsRatio, x.fluctuationsType), { delayed: delay(x) }); }),
    settle(meP, r => { const x = (r.datas || [])[0]; put('GOLD', '국제 금', pn(x.closePriceRaw || x.closePrice), sgn(x.fluctuations, x.fluctuationsType), sgn(x.fluctuationsRatio, x.fluctuationsType), { delayed: delay(x) }); }),
    settle(btcP, r => { const x = r.result; put('BTC', '비트코인', pn(x.currentPrice), sgn(x.fluctuations, { code: x.fluctuationsType === 'FALLING' ? 5 : x.fluctuationsType === 'RISING' ? 2 : '' }), sgn(x.fluctuationsRatio, { code: x.fluctuationsType === 'FALLING' ? 5 : x.fluctuationsType === 'RISING' ? 2 : '' })); }),
  ]);
  const items = ['KOSPI', 'KOSDAQ', 'USDKRW', 'SPX_F', 'NDX_F', 'WTI', 'GOLD', 'BTC'].filter(k => out[k]).map(k => out[k]);
  if (!items.length) throw new Error('market: every source failed');
  return session ? { asOf: new Date().toISOString(), items, session } : { asOf: new Date().toISOString(), items };
}

/* ── /api/stock/:code/news, /disclosures ─────────────────────────────── */
async function getNews(code) {
  const raw = await naver(`https://m.stock.naver.com/api/news/stock/${code}?pageSize=20`);
  const arts = (Array.isArray(raw) ? raw : []).flatMap(c => (c && c.items) || []);
  const rows = arts.map(a => {
    const d = String(a.datetime || '');
    return {
      title: decodeEntities(a.title || a.titleFull),
      press: a.officeName || null,
      datetime: /^\d{12}/.test(d) ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}T${d.slice(8, 10)}:${d.slice(10, 12)}:00+09:00` : null,
      url: safeNaverUrl(a.mobileNewsUrl) || (a.officeId && a.articleId && /^[0-9A-Za-z_-]+$/.test(String(a.officeId)) && /^[0-9A-Za-z_-]+$/.test(String(a.articleId)) ? `https://n.news.naver.com/mnews/article/${a.officeId}/${a.articleId}` : null),
    };
  });
  rows.sort((x, y) => (y.datetime || '').localeCompare(x.datetime || ''));
  return { rows: rows.slice(0, 20) };
}
// 공시: OpenDART when the DART_KEY secret is set and the stock has a corp_code (web/dart_corp.json),
// respecting the shared DART cool-down (`dart:cool`) and daily cap (`STOCK_DART_MAX`) so abuse cannot drain DART_KEY;
// otherwise — or when DART fails — Naver's feed (which also carries KRX market notices).
async function canCallStockDart(env) {
  const now = Date.now();
  if (dtCoolMem > now) return false;
  const day = ymd(kstNow());
  if (stockDartMem.day !== day) stockDartMem = { day, n: 0 };
  if (stockDartMem.n >= STOCK_DART_MAX) return false;
  if (env && env.REPLAY) {
    try {
      const cool = await env.REPLAY.get(DT_COOL, 'json');
      if (cool && cool.until > now) { dtCoolMem = cool.until; return false; }
      const snap = await env.REPLAY.get(DT_KEY, 'json');
      if (snap && snap.day === day && (snap.calls || 0) >= DT_HARD) return false;
    } catch (e) { /* KV optional */ }
  }
  stockDartMem.n++;
  return true;
}
async function getDisclosures(code, env) {
  if (env && env.DART_KEY && await canCallStockDart(env)) {
    try {
      const corp = (await getDartCorp(env)).get(code);
      if (corp) return await getDartList(corp, env.DART_KEY);
    } catch (e) { /* fall back to Naver */ }
  }
  const raw = await naver(`https://m.stock.naver.com/api/stock/${code}/disclosure?pageSize=20`);
  const rows = (Array.isArray(raw) ? raw : []).map(r => {
    const d = String(r.datetime || '');
    const id = r.disclosureId != null && /^[0-9A-Za-z_-]+$/.test(String(r.disclosureId)) ? encodeURIComponent(String(r.disclosureId)) : null;
    return {
      title: decodeEntities(r.title),
      datetime: d ? (/[zZ]|[+-]\d\d:?\d\d$/.test(d) ? d : d + '+09:00') : null,
      url: id ? `https://m.stock.naver.com/domestic/stock/${code}/notice/${id}` : null,
    };
  });
  rows.sort((x, y) => (y.datetime || '').localeCompare(x.datetime || ''));
  return { source: 'naver', rows: rows.slice(0, 20) };
}
let dartCorpMem = null;
async function getDartCorp(env) {
  if (dartCorpMem && Date.now() - dartCorpMem.at < 6 * 3600e3) return dartCorpMem.map;
  const r = await fetch(assetBase(env) + 'dart_corp.json', { signal: AbortSignal.timeout(12e3) });
  if (!r.ok) throw new Error('dart_corp ' + r.status);
  const j = await r.json();                                   // {"005930":"00126380", …}
  dartCorpMem = { at: Date.now(), map: new Map(Object.entries(j.map || j)) };
  return dartCorpMem.map;
}
// 공시 종류 (report_nm 기준): 정기 · 실적 · 주요 · 지분 · 기타
function dartKind(name) {
  const n = String(name || '');
  if (/사업보고서|반기보고서|분기보고서/.test(n)) return '정기';
  if (/실적|손익구조|매출액/.test(n)) return '실적';
  if (/소유상황보고서|대량보유|최대주주등소유주식|특정증권등/.test(n)) return '지분';
  if (/주요사항|단일판매|공급계약|유상증자|무상증자|감자|자기주식|합병|분할|전환사채|신주인수권|교환사채|배당|최대주주변경|소송|영업정지|타법인주식|유형자산|투자판단|조회공시|상장/.test(n)) return '주요';
  return '기타';
}
// DART remarks (rm): 유=유가증권시장본부 소관, 코=코스닥, 채=채권상장, 넥=코넥스, 공=공정위, 연=연결, 정=정정, 철=철회
async function getDartList(corp, key) {
  const from = ymd(kstDaysAgo(0, 6));
  const u = `https://opendart.fss.or.kr/api/list.json?crtfc_key=${encodeURIComponent(key)}&corp_code=${corp}&bgn_de=${from}&page_count=40&sort=date&sort_mth=desc`;
  const r = await fetch(u, { headers: { 'user-agent': UA, accept: 'application/json' } });
  if (!r.ok) throw new Error('dart ' + r.status);
  const j = await r.json();
  if (j.status === '013') return { source: 'dart', rows: [] };          // no filings in range
  if (j.status !== '000') throw new Error('dart status ' + j.status);
  const rows = (j.list || []).map(x => ({
    title: String(x.report_nm || '').replace(/\s+/g, ' ').trim(),
    kind: dartKind(x.report_nm),
    datetime: null,
    date: /^\d{8}$/.test(x.rcept_dt) ? dash(x.rcept_dt) : null,
    filer: x.flr_nm || null,
    note: x.rm || '',
    url: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${x.rcept_no}`,
  }));
  return { source: 'dart', rows };
}

/* ── /api/disclosures/today — 공시 배지 (AGENTS §3-29) ─────────────────────────────── */
// The day's OpenDART filings (list.json, corp_cls Y = KOSPI, K = KOSDAQ) of stocks in the universe, newest first.
// One KV snapshot (REPLAY `dart:today`) is shared by every colo and isolate. It is refreshed when older than 60 s
// (weekdays 07:00–19:00 KST) or 5 min (otherwise), incrementally: page 1 of each market, then more pages only while
// DART's total_count says rows are still missing. A colo that did not write the snapshot waits 2 min longer (KV takes
// up to ~60 s to reach other colos), so in steady state one colo does the polling. Failures serve the last snapshot
// with stale:true and back off (`dart:cool`: 020 → 10 min, key errors → 30 min, others → one refresh interval).
// First seen: `dart:seen:YYYYMMDD` → {rcept_no: 'HH:MM'} (DART gives only the date); rows present at a check that
// starts a watch (first check of the day, or after a pause > 15 min) get that check's time, and `since` says when.
// The key (env.DART_KEY) goes only into the upstream URL — never into errors, KV or responses.
const DT_KEY = 'dart:today', DT_COOL = 'dart:cool', DT_KEEP = 8 * 86400;
const DT_PAGE = 100, DT_MAX_PAGES = 30, DT_PAR = 3, DT_TIMEOUT = 6000;
const DT_SOFT = 4000, DT_HARD = 8000;      // upstream calls per KST day, counted in the snapshot (approximate across colos)
const DT_GAP = 15 * 60e3;                  // a longer pause between successful checks restarts `since`
const DT_UA = 'Mozilla/5.0 (compatible; panse/1.0; +https://panse.pages.dev)';
const DT_ISO = Math.random().toString(36).slice(2, 10);   // stands for this isolate when request.cf.colo is unknown
let dtMem = null, dtFlight = null, dtCoolMem = 0;
class DtErr extends Error { constructor(kind) { super('dart ' + kind); this.kind = kind; } }
const dtK = ms => new Date(ms + 9 * 3600e3);                         // KST wall clock via getUTC*
const dtHm = k => pad(k.getUTCHours()) + ':' + pad(k.getUTCMinutes());
const dtIso = ms => { const k = dtK(ms); return `${dash(ymd(k))}T${dtHm(k)}:${pad(k.getUTCSeconds())}+09:00`; };
const dtHard = e => e instanceof DtErr && (e.kind === 'rate' || e.kind === 'key');   // stop everything, cool down

async function getDisclosuresToday(request, env) {
  if (!env.REPLAY) throw new HttpError(503, '공시 저장소가 연결되지 않았어요');
  const colo = (request.cf && request.cf.colo) || DT_ISO;
  if (dtMem && dtFresh(dtMem, colo, Date.now())) return dtBody(dtMem, Date.now());
  if (!dtFlight) dtFlight = dtLoad(env, colo).finally(() => { dtFlight = null; });
  return dtBody(await dtFlight, Date.now());
}
// seconds a snapshot stays fresh
function dtTtl(snap, now) {
  const k = dtK(now), wd = k.getUTCDay(), min = k.getUTCHours() * 60 + k.getUTCMinutes(), today = ymd(k);
  if (snap && snap.callsDay === today && snap.calls >= DT_SOFT) return 600;
  const quiet = !!snap && snap.date !== today;                        // no filing today yet: after 10:00 that is a holiday
  return wd >= 1 && wd <= 5 && min >= 420 && min < 1140 && !(quiet && min >= 600) ? 60 : 300;
}
function dtFresh(snap, colo, now) {
  if (!snap) return false;
  const last = Math.max(snap.at || 0, snap.try || 0);
  return now - last < dtTtl(snap, now) * 1000 + (snap.by === colo ? 0 : 120e3);
}
async function dtLoad(env, colo) {
  const now = Date.now();
  const got = await kvMany(env.REPLAY, [DT_KEY, DT_COOL]);
  const kv = got.get(DT_KEY), cool = got.get(DT_COOL);
  let snap = dtMem;
  const last = s => Math.max(s.at || 0, s.try || 0);
  if (kv && kv.v === 1 && Array.isArray(kv.rows) && (!snap || last(kv) > last(snap))) snap = kv;
  dtMem = snap;
  if (dtFresh(snap, colo, now)) return snap;
  let why = '';
  if ((cool && cool.until > now) || dtCoolMem > now) why = (cool && cool.until > now && cool.why) || 'cool';
  else if (!env.DART_KEY) why = 'nokey';
  else if (snap && snap.callsDay === ymd(dtK(now)) && snap.calls >= DT_HARD) why = 'budget';
  if (why) {
    if (snap) return { ...snap, err: snap.err || why };
    throw new HttpError(503, why === 'nokey' ? '공시 원천(OpenDART)이 연결되지 않았어요' : '공시 목록을 잠시 불러올 수 없어요');
  }
  return dtRefresh(env, snap, colo, now);
}
async function dtRefresh(env, prev, colo, now) {
  const today = ymd(dtK(now));
  const run = { key: env.DART_KEY, calls: 0 };
  const counted = () => ({ calls: (prev && prev.callsDay === today ? prev.calls || 0 : 0) + run.calls, callsDay: today });
  let next;
  try {
    await getUniverse(env);
    const U = universeMem;
    const mktOf = c => { const a = CODE_RE.test(c) && (U.map.get(c) || (U.extra && U.extra.get(c))); return a ? a.m : null; };
    next = await dtBuild(env, run, prev, now, mktOf);
  } catch (e) {
    const why = e instanceof DtErr ? e.kind : 'error';
    const secs = why === 'rate' ? 600 : why === 'key' ? 1800 : dtTtl(prev, now);
    dtCoolMem = now + secs * 1000;
    const writes = [env.REPLAY.put(DT_COOL, JSON.stringify({ until: dtCoolMem, why }), { expirationTtl: Math.max(60, secs) })];
    if (prev) {
      dtMem = { ...prev, try: now, by: colo, err: why, ...counted() };
      writes.push(env.REPLAY.put(DT_KEY, JSON.stringify(dtMem), { expirationTtl: DT_KEEP }));
    }
    await Promise.all(writes).catch(() => {});
    if (prev) return dtMem;
    throw new HttpError(502, '공시 목록을 불러오지 못했어요');
  }
  dtMem = Object.assign(next, { v: 1, at: now, try: now, by: colo }, counted());
  dtCoolMem = 0;
  await env.REPLAY.put(DT_KEY, JSON.stringify(dtMem), { expirationTtl: DT_KEEP }).catch(() => {});
  return dtMem;
}
// today first; when today has nothing yet (night, weekend, holiday) the latest weekday with filings, ≤ 4 days back
async function dtBuild(env, run, prev, now, mktOf) {
  const k = dtK(now), today = ymd(k), hm = dtHm(k);
  const t = await dtSyncDay(run, today, prev && prev.date === today ? prev : null, mktOf);
  const w = prev && prev.watch;
  const watch = w && w.d === today && prev.at && now - prev.at <= DT_GAP ? w : { d: today, t: hm };
  const back = dtBackDays(now);
  const empty = ((prev && prev.empty) || []).filter(d => back.includes(d));
  let day = today, got = t;
  if (!t.any) {
    if (t.err) throw new DtErr('partial');                           // a failed market might have had filings
    day = '';
    for (const d of back) {
      if (prev && prev.date === d && prev.final) { day = d; got = prev; break; }
      if (empty.includes(d)) continue;
      const r = await dtSyncDay(run, d, prev && prev.date === d ? prev : null, mktOf);
      if (r.err) throw new DtErr('partial');
      if (r.any) { day = d; got = r; break; }
      empty.push(d);
    }
    if (!day) { day = today; got = t; }
  }
  const rows = got.rows.slice().sort((a, b) => (a.r < b.r ? 1 : a.r > b.r ? -1 : 0));
  if (got !== prev && rows.some(r => !r.s)) await dtStamp(env, day, rows, day === today ? hm : '');
  return { date: day, final: day < today, err: day === today ? t.err : '', watch, empty, mk: got.mk, rows };
}
function dtBackDays(now) {
  const out = [];
  for (let i = 1; i <= 4; i++) { const k = dtK(now - i * 86400e3), wd = k.getUTCDay(); if (wd >= 1 && wd <= 5) out.push(ymd(k)); }
  return out;
}
// both markets of one day merged onto `base` (the same day's snapshot) → {mk:{Y,K}, rows, any, err}
async function dtSyncDay(run, day, base, mktOf) {
  const CLS = ['Y', 'K'];
  const settled = await Promise.allSettled(CLS.map(cls => dtSyncMarket(run, day, cls, base)));
  for (const s of settled) if (s.status === 'rejected' && dtHard(s.reason)) throw s.reason;
  if (settled.every(s => s.status === 'rejected')) throw settled[0].reason;
  const byR = new Map(base ? base.rows.map(r => [r.r, r]) : []);
  const mk = {};
  let err = '';
  CLS.forEach((cls, i) => {
    const old = (base && base.mk && base.mk[cls]) || { tot: 0, x: [], gap: 0 };
    const s = settled[i];
    if (s.status === 'rejected') { mk[cls] = old; err = 'partial'; return; }
    const { tot, gap, items, partial } = s.value;
    if (partial) err = 'partial';
    const x = new Set(old.x || []);                                   // filings of stocks outside the universe (counted, not served)
    for (const it of items) {
      const r = String(it.rcept_no || '');
      if (!/^\d{14}$/.test(r)) continue;
      const code = String(it.stock_code || '').trim(), m = mktOf(code);
      if (!m) { x.add(r); continue; }
      const row = dtRow(it, code, m, cls), was = byR.get(r);
      if (was && was.s) row.s = was.s;
      byR.set(r, row);
    }
    mk[cls] = { tot, x: [...x], gap };
  });
  const rows = [...byR.values()];
  return { mk, rows, any: rows.length > 0 || mk.Y.tot > 0 || mk.K.tot > 0, err };
}
// one market: page 1, then pages until known + fetched ≥ total_count (newest first, so new filings sit on page 1)
async function dtSyncMarket(run, day, cls, base) {
  const old = base && base.mk && base.mk[cls];
  const known = new Set(base ? base.rows.filter(r => r.y === cls).map(r => r.r) : []);
  for (const r of (old && old.x) || []) known.add(r);
  const first = await dtPage(run, day, cls, 1);
  if (first.status === '013') {
    if (old && old.tot > 0) throw new DtErr('gone');                // a day's list doesn't shrink to nothing: a failure
    return { tot: 0, gap: 0, items: [] };
  }
  const tot = Math.max(0, parseInt(first.total_count, 10) || 0);
  const last = Math.min(DT_MAX_PAGES, Math.max(1, parseInt(first.total_page, 10) || 1));
  const items = new Map();
  const add = list => { for (const it of Array.isArray(list) ? list : []) if (it && it.rcept_no) items.set(String(it.rcept_no), it); };
  add(first.list);
  let gap = (old && old.gap) || 0;                                    // rows total_count promised but a full pass never found
  const missing = () => {
    let n = known.size;
    for (const r of items.keys()) if (!known.has(r)) n++;
    return Math.min(tot, DT_MAX_PAGES * DT_PAGE) - gap - n;
  };
  let page = 2, partial = false;
  while (page <= last && missing() > 0) {
    const want = Math.min(DT_PAR, Math.ceil(missing() / DT_PAGE), last - page + 1);
    const pages = Array.from({ length: want }, (_, i) => page + i);
    page += want;
    const got = await Promise.allSettled(pages.map(p => dtPage(run, day, cls, p)));
    for (const g of got) {
      if (g.status === 'fulfilled') add(g.value.list);
      else if (dtHard(g.reason)) throw g.reason;
      else partial = true;
    }
    if (partial) break;
  }
  if (!partial && page > last && missing() > 0) gap += missing();     // walked every page: don't page for them again
  return { tot, gap, items: [...items.values()], partial };
}
async function dtPage(run, day, cls, page) {
  run.calls++;
  const u = `https://opendart.fss.or.kr/api/list.json?crtfc_key=${encodeURIComponent(run.key)}&bgn_de=${day}&end_de=${day}&corp_cls=${cls}&sort=date&sort_mth=desc&page_no=${page}&page_count=${DT_PAGE}`;
  let j;
  try {
    const r = await fetch(u, { headers: { accept: 'application/json', 'user-agent': DT_UA }, signal: AbortSignal.timeout(DT_TIMEOUT) });
    if (r.status === 429) throw new DtErr('rate');
    if (!r.ok) throw new DtErr('http');
    j = await r.json();
  } catch (e) {
    if (e instanceof DtErr) throw e;
    throw new DtErr(e && (e.name === 'TimeoutError' || e.name === 'AbortError') ? 'timeout' : e instanceof SyntaxError ? 'json' : 'network');
  }
  const st = String((j && j.status) || '');
  if (st === '000' || st === '013') return j;
  if (st === '020') throw new DtErr('rate');                          // 요청 제한 초과
  if (st === '010' || st === '011' || st === '012' || st === '901') throw new DtErr('key');   // 미등록·사용 불가 키, 접근 불가 IP, 기간 만료
  throw new DtErr('status');
}
// report_nm → t (leading [기재정정]-style tags moved to n), DART rm → n (철=철회, 정=정정본 있음), filer when not the company
function dtRow(it, code, m, cls) {
  const raw = String(it.report_nm || '').replace(/\s+/g, ' ').trim();
  let t = raw, g;
  const tags = [];
  while ((g = /^\[([^\]]{1,20})\]\s*/.exec(t))) { tags.push(g[1].trim()); t = t.slice(g[0].length); }
  const rm = String(it.rm || '');
  if (rm.includes('철')) tags.push('철회');
  if (rm.includes('정')) tags.push('정정본 있음');
  const row = { c: code, t: t || raw, k: dartKind(t || raw), r: String(it.rcept_no), m, y: cls };
  if (tags.length) row.n = [...new Set(tags)].join(' · ');
  const f = String(it.flr_nm || '').trim();
  if (f && f !== String(it.corp_name || '').trim()) row.f = f;
  return row;
}
// first-seen stamps: kept ones first, then this check's time (today only); written back when something new was stamped
async function dtStamp(env, day, rows, hm) {
  const key = 'dart:seen:' + day;
  let seen = null;
  try { seen = await env.REPLAY.get(key, 'json'); } catch (e) { /* stamp without it */ }
  if (!seen || typeof seen !== 'object') seen = {};
  let added = false;
  for (const r of rows) {
    if (r.s) continue;
    if (typeof seen[r.r] === 'string') r.s = seen[r.r];
    else if (hm) { r.s = hm; added = true; }
  }
  if (!added) return;
  const out = { ...seen };
  for (const r of rows) if (r.s) out[r.r] = r.s;
  await env.REPLAY.put(key, JSON.stringify(out), { expirationTtl: DT_KEEP }).catch(() => {});
}
const DT_KINDS = ['실적', '주요', '지분', '정기', '기타'];
function dtBody(snap, now) {
  const today = ymd(dtK(now));
  const zero = () => Object.fromEntries(DT_KINDS.map(k => [k, 0]));
  const counts = { K: 0, Q: 0, total: 0, byKind: zero(), byKindMarket: { K: zero(), Q: zero() } };
  const rows = snap.rows.map(x => {
    const mk = x.m === 'Q' ? 'Q' : 'K', kd = DT_KINDS.includes(x.k) ? x.k : '기타';
    counts[mk]++;
    counts.total++;
    counts.byKind[kd]++;
    counts.byKindMarket[mk][kd]++;
    const o = { c: x.c, t: x.t, k: x.k };
    if (x.n) o.n = x.n;
    o.r = x.r;
    if (x.s) o.s = x.s;
    if (x.f) o.f = x.f;
    return o;
  });
  const body = { date: dash(snap.date), asOf: dtIso(snap.at || snap.try), rows, counts };
  if (snap.date === today && snap.watch && snap.watch.d === today) body.since = snap.watch.t;
  if (snap.err) body.stale = true;
  return body;
}
// The route: the full day is edge-cached 30 s (key dis-today) together with a weak ETag over everything but asOf, so a
// refresh that found nothing new keeps the ETag and If-None-Match gets a bodiless 304 (asOf travels in `x-as-of`).
// ?after=<rcept_no>: only rows newer than it, cut per request from the cached day (`after` echoed = this is a delta);
// when after belongs to another date than `date`, the whole day comes back (no `after` field).
async function dtServe(request, env, ctx, url) {
  const after = url.searchParams.get('after');
  if (after != null && !/^\d{14}$/.test(after)) return fail(400, 'after는 14자리 접수번호(rcept_no)여야 해요');
  const cacheKey = new Request(new URL('/__cache/dis-today', request.url).toString());
  let res = await caches.default.match(cacheKey), body = null;
  if (!res) {
    body = await getDisclosuresToday(request, env);                   // throws on failure → never cached
    res = dtResponse(JSON.stringify(body), await dtTag(body), body.asOf);
    ctx.waitUntil(caches.default.put(cacheKey, res.clone()));
  }
  const etag = res.headers.get('etag');                              // null on an entry cached before ETags existed
  if (etag && dtMatch(request.headers.get('if-none-match'), etag)) return dtResponse(null, etag, res.headers.get('x-as-of'));
  if (after == null) return res;
  const full = body || await res.json();
  const out = after.slice(0, 8) === full.date.replace(/-/g, '') ? { ...full, rows: full.rows.filter(x => x.r > after), after } : full;
  return dtResponse(JSON.stringify(out), etag, full.asOf);
}
async function dtTag(body) {
  const { asOf, ...rest } = body;
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', new TextEncoder().encode(JSON.stringify(rest))));
  const hex = [...h.slice(0, 6)].map(b => b.toString(16).padStart(2, '0')).join('');
  return `W/"${(body.rows[0] && body.rows[0].r) || body.date.replace(/-/g, '')}.${body.rows.length}.${hex}"`;
}
function dtMatch(inm, etag) {
  if (!inm) return false;
  if (inm.trim() === '*') return true;
  const op = s => s.trim().replace(/^W\//, '');                       // weak comparison (RFC 9110 §13.1.2)
  return inm.split(',').some(x => op(x) === op(etag));
}
function dtResponse(text, etag, asOf) {
  const headers = { 'cache-control': 'public, max-age=30', 'access-control-allow-origin': ORIGIN, 'access-control-expose-headers': 'etag, x-as-of' };
  if (text != null) headers['content-type'] = 'application/json; charset=utf-8';
  if (etag) headers.etag = etag;
  if (asOf) headers['x-as-of'] = asOf;
  return new Response(text, { status: text == null ? 304 : 200, headers });
}

/* ── /api/stock/:code/finance, /research ─────────────────────────────── */
const FIN_UNIT = {
  '매출액': '억원', '영업이익': '억원', '당기순이익': '억원', '지배주주순이익': '억원', '비지배주주순이익': '억원',
  '영업이익률': '%', '순이익률': '%', 'ROE': '%', '부채비율': '%', '당좌비율': '%', '유보율': '%',
  'EPS': '원', 'BPS': '원', '주당배당금': '원', 'PER': '배', 'PBR': '배',
};
async function getFinance(code, period) {
  const raw = await naver(`https://m.stock.naver.com/api/stock/${code}/finance/${period}`);
  const fi = (raw && raw.financeInfo) || {};
  const cols = (fi.trTitleList || []).map(c => ({ key: String(c.key), label: String(c.title || c.key).replace(/\.$/, ''), estimate: c.isConsensus === 'Y' }));
  cols.sort((a, b) => a.key.localeCompare(b.key));              // oldest → newest
  const rows = (fi.rowList || []).map(r => ({
    title: r.title,
    unit: FIN_UNIT[r.title] || null,
    values: cols.map(c => { const x = r.columns && r.columns[c.key]; return x ? pn(x.value) : null; }),
  }));
  if (!cols.length && !rows.length) throw new HttpError(404, '종목을 찾을 수 없어요');   // unknown code answers 200 with empty lists
  return { period, cols, rows };
}

// "목표주가 37만원", "목표주가를 40만원으로", "TP 40만원", "목표가 472,000원", "목표주가를 35만원에서 40만원으로 상향" (→ the new one)
const TARGET_RE = /(?:목표\s*주가|목표\s*가|목표\s*주가\s*는|\bTP\b|\bTarget\s*Price\b)\s*[:：]?\s*(?:[을를은는]\s*)?(?:약\s*)?(\d[\d,]*(?:\.\d+)?)\s*(만\s*원|원)/gi;
const MONEY_RE = /^\s*에서\s*(?:약\s*)?(\d[\d,]*(?:\.\d+)?)\s*(만\s*원|원)/;
function toWon(num, unit) {
  const n = parseFloat(String(num).replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const won = /만/.test(unit) ? Math.round(n * 10000) : Math.round(n);
  return won >= 100 && won <= 10000000 ? won : null;            // 동전주(100원~)까지 허용
}
function parseTarget(text) {
  const t = String(text || '');
  TARGET_RE.lastIndex = 0;
  let m;
  while ((m = TARGET_RE.exec(t))) {
    let w = toWon(m[1], m[2]);
    const next = MONEY_RE.exec(t.slice(m.index + m[0].length));
    if (next) w = toWon(next[1], next[2]) ?? w;
    if (w != null) return w;
  }
  return null;
}
const OPINION_TOK = 'Strong\\s*Buy|Trading\\s*Buy|Market\\s*perform|Outperform|Underperform|Buy|Hold|Neutral|Sell|매수|매도|중립';
const OPINION_CTX = new RegExp('(?:투자\\s*의견|의견|Rating)\\s*[:：]?\\s*(?:은|는|을|를)?\\s*[\'"‘“]?\\s*(' + OPINION_TOK + ')', 'i');
const OPINION_ANY = new RegExp('(?<![A-Za-z순])(' + OPINION_TOK + ')(?![A-Za-z])', 'i');
function parseOpinion(text) {
  const t = String(text || '');
  const m = OPINION_CTX.exec(t) || OPINION_ANY.exec(t);
  return m ? m[1].replace(/\s+/g, ' ').trim() : null;
}
async function getResearch(code) {
  const [list, g] = await Promise.all([
    naver(`https://m.stock.naver.com/api/research/stock/${code}?pageSize=20`),
    naver(`https://m.stock.naver.com/api/stock/${code}/integration`).catch(e => { if (e && e.status === 404) throw e; return null; }),
  ]);
  const ci = g && g.consensusInfo;
  const tm = ci ? pn(ci.priceTargetMean) : null, om = ci ? pn(ci.recommMean) : null;
  const consensus = ci && (tm != null || om != null) ? { targetMean: tm, opinionMean: om, date: ci.createDate || null } : null;
  const rows = (Array.isArray(list) ? list : []).map(r => {
    const id = r.researchId != null && /^[0-9A-Za-z_-]+$/.test(String(r.researchId)) ? encodeURIComponent(String(r.researchId)) : null;
    return {
      date: r.writeDate || null,
      broker: r.brokerName || null,
      title: decodeEntities(r.title),
      target: parseTarget(r.previewContent),
      opinion: parseOpinion(r.previewContent),
      url: id ? `https://m.stock.naver.com/research/company/${id}` : null,
    };
  });
  return { consensus, rows };
}

/* ── /api/news: 시장 뉴스 (docs/standards/news.md §2-2 · §2-3, AGENTS §3-27) ─────────────────────────────── */
// GET /api/news → {asOf, items:[{src, title, url, t}], sources:{einfomax|hankyung|mk: {ok, n, at, error?, stale?, retryAt?, via?}}}
//   items: up to 30 per outlet, merged, deduped by url, newest first (ties in NEWS_SRC order); t = KST ISO (+09:00).
//   Only headline · link · time leave the Worker — never the body, description, images, author or category.
//   An outlet that fails this time: its last good copy (KV REPLAY news:last:<src>, 24 h) rides along as {ok:false, stale:true,
//   n, at:<when that copy was fetched>}; without one {ok:false, n:0, at:null}. No item at all → 502 {error, sources}.
// Fetching: an honest User-Agent (not the Naver one, no browser imitation), 6 s per outlet, all three in parallel
// (Promise.allSettled). A 403 / 429 pauses the outlet for at least 15 min (news:cool:<src>), across all paths.
// Edge cache 180 s (+ stale-while-revalidate 120): one fetch per outlet per data centre every 3 minutes at most.
// One 'news-relay' request (MarketHub, locationHint 'enam') for all due relay feeds. HK uses only that collector when
// bound. MK retains its direct fallback for ordinary failures. A rate limit never triggers a second route.
// Diagnostics: a failure leaves KV news:err:<src> {at, colo, path, error, status?, egress?, …} for 3 days, at most once per 30 min.
const NEWS_UA = 'PanseNewsBot/1.0 (+https://panse.pages.dev)';
const NEWS_ACCEPT = 'application/rss+xml, application/xml;q=0.9, */*;q=0.5';
const NEWS_SRC = [
  { key: 'einfomax', url: 'https://news.einfomax.co.kr/rss/allArticle.xml', host: 'news.einfomax.co.kr' },
  { key: 'hankyung', url: 'https://www.hankyung.com/feed/finance', host: 'www.hankyung.com', via: 'relay' },
  { key: 'mk', url: 'https://www.mk.co.kr/rss/50200011/', host: 'www.mk.co.kr', via: 'relay', directFallback: true },
];
const NEWS_TTL = 180, NEWS_SWR = 120, NEWS_TIMEOUT_MS = 6000, NEWS_PER_SRC = 30;
const NEWS_COOL_S = 900, NEWS_LAST_S = 24 * 3600, NEWS_TITLE_MAX = 200;
// relay: how long the Worker waits for the DO, and the whole relay → direct chain (the page gives up at 12 s)
const NEWS_RELAY_WAIT_MS = 7000, NEWS_CHAIN_MS = 10500, NEWS_DIRECT_MIN_MS = 2000;
const NEWS_ERR_S = 3 * 86400, NEWS_ERR_EVERY_MS = 30 * 60e3;
const NEWS_ITEM_T = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\+09:00$/;
// the relay instance runs this same bundle: it may fetch only these keys (never a URL from the request)
configureRelay({
  has: k => NEWS_SRC.some(s => s.key === k && s.via === 'relay'),
  fetch: k => newsFetchFeed(NEWS_SRC.find(s => s.key === k && s.via === 'relay'), Date.now(), NEWS_TIMEOUT_MS),
});

// Concurrent cache misses in one isolate can share the entire public read, including the relay
// batch and KV writes. Keep only the promise for plain data, scoped to the same bindings.
const pendingNews = new WeakMap();
function sharedNews(env, ctx, where) {
  const scope = env || NEWS_SRC;
  if (!pendingNews.has(scope)) {
    const job = newsCore(env, ctx, where).finally(() => pendingNews.delete(scope));
    pendingNews.set(scope, job);
  }
  return pendingNews.get(scope);
}

async function getNewsRoute(request, env, ctx) {
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(new URL('/__cache/news-v1', request.url).toString());
  const hit = cache && await cache.match(cacheKey);
  if (hit) return hit;
  const body = await sharedNews(env, ctx, { colo: request.cf?.colo || null, base: request.url });
  const ok = body.items.length > 0;
  // Bound reused copies by their original refresh window. A new edge must not start a new
  // 180-second window for a copy that is already almost three minutes old.
  const bounds = Object.values(body.sources).flatMap(s => [
    ...(s.retryAt ? [Date.parse(s.retryAt)] : []),
    ...(s.stale ? [Date.parse(s.at) + NEWS_LAST_S * 1000] : []),
    ...(s.ok && s.at < body.asOf ? [Date.parse(s.at) + NEWS_TTL * 1000] : []),
  ]);
  const ttl = Math.min(NEWS_TTL, Math.floor((Math.min(...bounds) - Date.now()) / 1000));
  const cacheable = ok && ttl > 0;
  const res = new Response(JSON.stringify(ok ? body : { error: '세 언론사 모두 뉴스를 불러오지 못했어요', sources: body.sources }), {
    status: ok ? 200 : 502,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': cacheable ? `public, s-maxage=${ttl}, stale-while-revalidate=${bounds.length ? 0 : NEWS_SWR}` : 'no-store',
      'access-control-allow-origin': ORIGIN,
    },
  });
  if (cacheable && cache) {
    const put = cache.put(cacheKey, res.clone()).catch(() => {});
    if (ctx && ctx.waitUntil) ctx.waitUntil(put);
  }
  return res;
}

async function newsCore(env, ctx, where = {}) {
  const kv = env && env.REPLAY && typeof env.REPLAY.get === 'function' ? env.REPLAY : null;
  const now = Date.now();
  const states = await Promise.all(NEWS_SRC.map(s => newsState(s, kv, now)));
  const keys = states.filter(d => d.s.via === 'relay' && !d.wait && !d.fresh).map(d => d.s.key);
  const relay = env?.MARKET && keys.length ? relayNews(env, keys, NEWS_RELAY_WAIT_MS, where.base) : null;
  const settled = await Promise.allSettled(states.map(d => newsOne(d, kv, ctx, now, relay, where)));
  const sources = {}, merged = [];
  settled.forEach((r, i) => {
    const s = NEWS_SRC[i];
    const v = r.status === 'fulfilled' ? r.value : { ok: false, error: String((r.reason && r.reason.message) || r.reason || 'error').slice(0, 80), items: [] };
    const meta = { ok: !!v.ok, n: v.items.length, at: v.at || null };
    if (!v.ok) meta.error = v.error || 'error';
    if (v.stale) meta.stale = true;
    if (v.retryAt > now) meta.retryAt = newsKstIso(v.retryAt);
    if (v.ok && v.via === 'relay') meta.via = 'relay';          // this copy came through the relay (§2-6)
    sources[s.key] = meta;
    for (const it of v.items) merged.push({ src: s.key, title: it.title, url: it.url, t: it.t, o: i });
  });
  const seen = new Set(), items = [];
  for (const it of merged) { if (seen.has(it.url)) continue; seen.add(it.url); items.push(it); }
  items.sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : a.o - b.o));
  return { asOf: newsKstIso(now), items: items.map(({ src, title, url, t }) => ({ src, title, url, t })), sources };
}

async function newsKvGet(kv, key, type) {
  if (!kv) return null;
  try { return await kv.get(key, type); } catch (e) { return null; }
}
function newsKvPut(kv, ctx, key, value, ttl) {
  if (!kv) return;
  let p;
  try { p = Promise.resolve(kv.put(key, value, { expirationTtl: ttl })).catch(() => {}); } catch (e) { return; }
  if (ctx && ctx.waitUntil) ctx.waitUntil(p);
}

// Read each key once, before choosing the relay batch. Legacy cool keys held the start time in milliseconds.
async function newsState(s, kv, now) {
  const [cool, copy] = await Promise.all([newsKvGet(kv, 'news:cool:' + s.key, 'json'), newsKvGet(kv, 'news:last:' + s.key, 'json')]);
  const until = typeof cool === 'number' ? cool + NEWS_COOL_S * 1000 : cool?.until;
  const age = now - Date.parse(copy?.at);
  const items = age >= 0 && age < NEWS_LAST_S * 1000 ? newsCleanItems(copy.items, s.host) : [];
  const last = items.length ? { at: copy.at, via: copy.via, items } : null;
  return { s, last, wait: Number.isFinite(until) && until > now ? until : 0, fresh: !!last && age < NEWS_TTL * 1000 };
}

// Retry-After can be delay-seconds or an HTTP date. Never shorten the 15-minute rest for an explicit refusal.
function newsRetryAt(status, header, now) {
  const limited = status === 403 || status === 429;
  if (!limited && status !== 503) return 0;
  const text = (header || '').trim();
  const date = /^\d+$/.test(text) ? now + Number(text) * 1000 : /GMT$/i.test(text) ? Date.parse(text) : NaN;
  const valid = Number.isFinite(date) && date > now && date < Date.UTC(9999, 0);
  return limited || valid ? Math.max(now + (limited ? NEWS_COOL_S : 60) * 1000, valid ? date : 0) : 0;
}

async function newsOne({ s, last, wait, fresh }, kv, ctx, now, relay, where) {
  const fallback = (error, retryAt) => (last
    ? { ok: false, error, retryAt, stale: true, at: last.at, items: last.items }
    : { ok: false, error, retryAt, items: [] });
  if (wait) return fallback('cool-down', wait);
  if (fresh) return { ok: true, ...last };
  const t0 = Date.now();
  let res = null, relayFail = null;
  if (s.via === 'relay' && relay) {
    const reply = await relay;
    const r = reply.infra ? reply : reply.answers?.[s.key] || { error: 'relay error' };
    const egress = newsColo(r.egress);
    if (r.ok) {
      const items = newsCleanItems(r.items, s.host);
      res = { ok: !!items.length, status: r.status, items, egress, path: 'relay', fetchedAt: r.fetchedAt };
      if (!items.length) res.error = 'empty rss';
    } else {
      const error = String(r.error || 'relay error').slice(0, 60);
      const failed = { error, ...(r.status ? { status: r.status } : {}), ...(egress ? { egress } : {}) };
      const retryAt = r.retryAt || newsRetryAt(r.status, null, Date.now());
      if (retryAt || !s.directFallback) res = { ok: false, ...failed, retryAt, path: 'relay' };
      else relayFail = failed;
    }
  }
  if (!res) {
    const left = relayFail ? Math.max(NEWS_DIRECT_MIN_MS, Math.min(NEWS_TIMEOUT_MS, NEWS_CHAIN_MS - (Date.now() - t0))) : NEWS_TIMEOUT_MS;
    res = { ...(await newsFetchFeed(s, now, left)), path: 'direct' };
  }
  const note = (path, r) => ({ at: newsKstIso(now), colo: where.colo || null, path, error: r.error, ...(r.status ? { status: r.status } : {}), ...(r.egress ? { egress: r.egress } : {}) });
  if (!res.ok) {
    if (res.error === 'cool-down') return fallback(res.error, res.retryAt);
    if (res.retryAt > now) {
      const ttl = Math.max(60, Math.ceil((res.retryAt - Date.now()) / 1000));
      newsKvPut(kv, ctx, 'news:cool:' + s.key, JSON.stringify({ until: res.retryAt }), ttl);
    }
    newsErrNote(kv, ctx, s.key, { ...note(res.path, res), ...(relayFail ? { relay: relayFail } : {}) }, now);
    return fallback(res.error, res.retryAt);
  }
  if (relayFail) newsErrNote(kv, ctx, s.key, { ...note('relay', relayFail), fallback: 'direct ok' }, now);
  // A successful revalidation extends the last copy even if no headline changed. A memo hit never advances its time.
  const items = res.items, at = newsKstIso(res.fetchedAt || now);
  if (!last || last.at < at) {
    const how = s.via ? { via: res.path, ...(res.egress ? { egress: res.egress } : {}) } : {};
    newsKvPut(kv, ctx, 'news:last:' + s.key, JSON.stringify({ at, items, ...how }), NEWS_LAST_S);
  }
  return { ok: true, at, items, via: res.path };
}
// one GET of one outlet's feed (no retry) → {ok, status?, items?, error?, egress?}. Used by the Worker (direct) and by the
// relay instance (live.js). egress = the data centre the outlet's own CDN saw (its cf-ray suffix), when it is on Cloudflare.
async function newsFetchFeed(s, now, timeoutMs) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs || NEWS_TIMEOUT_MS);
  let text, status = 0, egress = null;
  try {
    const r = await fetch(s.url, { headers: { 'user-agent': NEWS_UA, accept: NEWS_ACCEPT }, redirect: 'follow', signal: ac.signal });
    status = r.status;
    egress = newsColo(((r.headers && r.headers.get('cf-ray')) || '').split('-').pop());
    if (!r.ok) {
      try { await r.body?.cancel(); } catch (e) { /* nothing to drain */ }
      return { ok: false, status, error: 'http ' + status, egress, retryAt: newsRetryAt(status, r.headers.get('retry-after'), Date.now()) };
    }
    text = await r.text();
  } catch (e) {
    return { ok: false, error: e && e.name === 'AbortError' ? 'timeout' : 'network', egress };
  } finally { clearTimeout(timer); }
  if (!/<rss\b|<channel\b|<feed\b/i.test(text.slice(0, 2000))) return { ok: false, status, error: 'not rss', egress };
  const items = parseNewsFeed(text, s.host, now);
  return items.length ? { ok: true, status, items, egress } : { ok: false, status, error: 'empty rss', egress };
}
const newsColo = v => (typeof v === 'string' && /^[A-Z]{3}$/.test(v) ? v : null);
// items that came back from the relay: same shape and the same host rule as a direct parse (defence in depth)
function newsCleanItems(list, host) {
  const out = [], seen = new Set();
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x.title !== 'string' || !x.title || typeof x.t !== 'string' || !NEWS_ITEM_T.test(x.t)) continue;
    const url = newsUrl(x.url, host);
    if (!url || url !== x.url || seen.has(url)) continue;
    seen.add(url);
    out.push({ title: x.title.slice(0, 400), url, t: x.t });
    if (out.length >= NEWS_PER_SRC) break;
  }
  return out;
}
// diagnostics (§2-6): KV news:err:<src>, 3 days; read before write so an outlet writes at most once per 30 minutes
function newsErrNote(kv, ctx, key, rec, now) {
  if (!kv || typeof kv.put !== 'function') return;
  const p = (async () => {
    const old = await newsKvGet(kv, 'news:err:' + key, 'json');
    if (old && now - Date.parse(old.at) < NEWS_ERR_EVERY_MS) return;
    await kv.put('news:err:' + key, JSON.stringify(rec), { expirationTtl: NEWS_ERR_S });
  })().catch(() => {});
  if (ctx && ctx.waitUntil) ctx.waitUntil(p);
}
// RSS 2.0 (and Atom <entry>, just in case) → [{title, url, t}] for one outlet, newest first, ≤ 30
function parseNewsFeed(xml, host, now) {
  const out = [], seen = new Set();
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) || xml.match(/<entry\b[\s\S]*?<\/entry>/gi) || [];
  for (const b of blocks) {
    const title = newsCleanTitle(newsTag(b, 'title'));
    let link = newsTag(b, 'link');
    if (!link) { const m = /<link\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(b); if (m) link = newsXmlUnescape(m[1]); }
    const url = newsUrl(link, host);
    const t = newsDate(newsTag(b, 'pubDate') || newsTag(b, 'dc:date') || newsTag(b, 'published') || newsTag(b, 'updated'), now);
    if (!title || !url || !t || seen.has(url)) continue;
    seen.add(url);
    out.push({ title, url, t });
  }
  out.sort((a, b) => (a.t < b.t ? 1 : a.t > b.t ? -1 : 0));
  return out.slice(0, NEWS_PER_SRC);
}
// the text of the first <name>…</name> in an item: CDATA sections kept as they are, the rest XML-unescaped
function newsTag(block, name) {
  const m = new RegExp('<' + name.replace(':', '\\:') + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name.replace(':', '\\:') + '\\s*>', 'i').exec(block);
  if (!m) return '';
  const raw = m[1], re = /<!\[CDATA\[([\s\S]*?)\]\]>/g;
  let out = '', i = 0, c;
  while ((c = re.exec(raw))) { out += newsXmlUnescape(raw.slice(i, c.index)) + c[1]; i = re.lastIndex; }
  return out + newsXmlUnescape(raw.slice(i));
}
const NEWS_XML_ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
function newsXmlUnescape(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|lt|gt|amp|quot|apos);/gi, (all, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch (_) { return all; }
    }
    return NEWS_XML_ENT[e.toLowerCase()];
  });
}
// HTML entities (the shared table + a few more that headlines use) — one pass after the XML level, so a feed that escapes
// twice (연합인포맥스: &amp;quot;) reads right
const NEWS_HTML_ENT = { ndash: '–', mdash: '—', bull: '•', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', sbquo: '‚', bdquo: '„', prime: '′', times: '×', trade: '™', reg: '®', copy: '©', deg: '°', percnt: '%', amp: '&' };
function newsHtmlDecode(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') {
      const cp = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(cp); } catch (_) { return all; }
    }
    const k = e.toLowerCase(), v = ENTITIES[k] != null ? ENTITIES[k] : NEWS_HTML_ENT[k];
    return v == null ? all : v;
  });
}
// §2-2: entities → tags to text → invisible characters out (a 한국경제 title began with a BOM) → one space → trimmed → ≤ 200 characters
function newsCleanTitle(raw) {
  let t = newsHtmlDecode(raw);
  t = t.replace(/<\/?[A-Za-z][^>]*>/g, '');
  t = t.replace(/[﻿​-‍⁠]/g, '').replace(/\s+/g, ' ').trim();
  const cps = Array.from(t);
  return cps.length > NEWS_TITLE_MAX ? cps.slice(0, NEWS_TITLE_MAX).join('').trim() : t;
}
// §2-2: https only, and only that outlet's host — anything else drops the item
function newsUrl(raw, host) {
  const s = String(raw || '').replace(/[﻿​-‍⁠]/g, '').trim();
  if (!s) return null;
  let u;
  try { u = new URL(s); } catch (e) { return null; }
  if (u.protocol !== 'https:' || u.hostname.toLowerCase() !== host || u.port || u.username || u.password) return null;
  u.hash = '';
  return u.href;
}
// pubDate → 'YYYY-MM-DDTHH:MM:SS+09:00' (KST). RFC 822 ('Fri, 13 Nov 2026 22:00:04 +0900' · '+09:00' · GMT · KST …),
// ISO 8601, or 연합인포맥스's 'YYYY-MM-DD HH:MM:SS' without a zone (read as KST). Unreadable → null (the item is dropped);
// a time more than a day ahead is a broken zone, also dropped.
const NEWS_MON = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const NEWS_TZ = { gmt: 0, ut: 0, utc: 0, z: 0, kst: 540, jst: 540, est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420 };
function newsDate(raw, now) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  let ms = NaN, m;
  const off = z => {
    if (!z) return 540;
    const n = /^([+-])(\d{2}):?(\d{2})$/.exec(z);
    if (n) return (n[1] === '-' ? -1 : 1) * (+n[2] * 60 + +n[3]);
    const v = NEWS_TZ[z.toLowerCase()];
    return v == null ? null : v;
  };
  if ((m = /^(?:[A-Za-z]{3},? )?(\d{1,2}) ([A-Za-z]{3})[a-z]* (\d{2}|\d{4}) (\d{1,2}):(\d{2})(?::(\d{2}))?(?: ?([+-]\d{2}:?\d{2}|[A-Za-z]{1,4}))?$/.exec(s))) {
    const mon = NEWS_MON[m[2].toLowerCase()], o = off(m[7]);
    let y = +m[3]; if (y < 100) y += 2000;
    if (mon != null && o != null) ms = Date.UTC(y, mon, +m[1], +m[4], +m[5], +(m[6] || 0)) - o * 60e3;
  } else if ((m = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?: ?(Z|[+-]\d{2}:?\d{2}))?$/i.exec(s))) {
    const o = off(m[7]);
    if (o != null) ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - o * 60e3;
  }
  if (!Number.isFinite(ms) || ms > now + 86400e3) return null;
  return newsKstIso(ms);
}
function newsKstIso(ms) {
  const k = new Date(ms + 9 * 3600e3);
  return `${k.getUTCFullYear()}-${pad(k.getUTCMonth() + 1)}-${pad(k.getUTCDate())}T${pad(k.getUTCHours())}:${pad(k.getUTCMinutes())}:${pad(k.getUTCSeconds())}+09:00`;
}

/* ── static assets (whitelist, binary-safe) ─────────────────────────────── */
const JSON_T = 'application/json; charset=utf-8';
// Version only the app artwork and manifest. Both the edge key and the upstream URL use this
// revision, so a cached old icon cannot be paired with the new manifest during deployment.
const appAsset = (file, type) => ({ file: file + '?icons=2', type, ttl: 3600 });
const ASSETS = {
  '/data/themes.json': { file: 'themes.json', type: JSON_T, ttl: 600, cors: true },
  '/data/periods.json': { file: 'periods.json', type: JSON_T, ttl: 600, cors: true },
  '/data/flows.json': { file: 'flows.json', type: JSON_T, ttl: 600, cors: true },
  '/data/names.json': { file: 'names.json', type: JSON_T, ttl: 600, cors: true },
  '/data/close.json': { file: 'close.json', type: JSON_T, ttl: 600, cors: true },
  '/data/alerts.json': { file: 'alerts.json', type: JSON_T, ttl: 600, cors: true },   // 시장 경보 (§3-37 ⓐ, daily job 07:50 · 16:40)
  '/data/marks.json': { file: 'marks.json', type: JSON_T, ttl: 600, cors: true },     // 거래 급증 · 신고가 기준 (§3-2, daily job 16:40)
  '/data/groups.json': { file: 'groups.json', type: JSON_T, ttl: 3600, cors: true },  // 핵심 기업집단(그룹) 상장 계열사 (§3-36, Phase 4)
  '/manifest.webmanifest': appAsset('manifest.webmanifest', 'application/manifest+json'),
  '/sw.js': { file: 'sw.js', type: 'text/javascript; charset=utf-8', ttl: 0, extra: { 'service-worker-allowed': '/', 'cache-control': 'no-cache' } },
  '/vendor/d3.min.js': { file: 'vendor/d3.min.js', type: 'text/javascript; charset=utf-8', ttl: 86400 },
  '/fonts/NotoSerifKR-head-subset.woff2': { file: 'fonts/NotoSerifKR-head-subset.woff2', type: 'font/woff2', ttl: 86400 },
  '/favicon.ico': appAsset('favicon.ico', 'image/x-icon'),
  '/icon.svg': appAsset('icon.svg', 'image/svg+xml'),
  '/icon-192.png': appAsset('icon-192.png', 'image/png'),
  '/icon-512.png': appAsset('icon-512.png', 'image/png'),
  '/icon-maskable-512.png': appAsset('icon-maskable-512.png', 'image/png'),
  '/apple-touch-icon.png': appAsset('apple-touch-icon.png', 'image/png'),
};
// /data/theme_why/<theme id>.json → web/theme_why/<id>.json (ids are Naver theme numbers; 1–5 digits, no leading zero)
const THEME_WHY_RE = /^\/data\/theme_why\/([1-9]\d{0,4})\.json$/;
async function getAsset(request, env, ctx, path, spec = ASSETS[path]) {
  const cache = caches.default;
  const host = /^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(request.url) ? request.url : ORIGIN;
  const cacheKey = new Request(new URL('/__cache/asset-' + spec.file, host).toString());
  if (spec.ttl > 0) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }
  const r = await fetch(assetBase(env) + spec.file, { signal: AbortSignal.timeout(12e3) });
  if (!r.ok) return fail(r.status === 404 ? 404 : 502, r.status === 404 ? '아직 만들어지지 않은 파일이에요' : '원본을 불러오지 못했어요');
  const headers = { 'content-type': spec.type, 'cache-control': spec.ttl ? `public, max-age=${spec.ttl}` : 'no-cache', ...(spec.cors ? { 'access-control-allow-origin': ORIGIN } : {}), ...(spec.extra || {}) };
  const res = new Response(await r.arrayBuffer(), { headers });
  if (spec.ttl > 0) ctx.waitUntil(cache.put(cacheKey, res.clone()));
  return res;
}

/* ── intraday replay (KV env.REPLAY) ─────────────────────────────── */
// No list() anywhere: every key is built from the date and the minute.
// replay:days           → ["20261109", …] newest first, ≤ 40 (no TTL)
// replay:minute         → ["20261110", …] days that have 1-minute frames (set by the day's first frame off the 5-minute grid), newest first, ≤ 40 (no TTL)
// replay:YYYYMMDD:codes → ["005930",…] (written with the day's first frame)
// replay:YYYYMMDD:HHMM  → {p:[int|null,…], r:[2-decimals|null,…], i:[KOSPI, KOSDAQ], b:[prev closes], e:'1530'}   (~10 KB each, TTL 40 days)
// The cron runs every minute (AGENTS §3-15): 09:00 → endTime is 391 frames on a normal day. /api/replay serves only the
// 5-minute keys among them (as before); /api/replay?step=1 serves a window of ≤ 120 minutes.
const REPLAY_TTL = 40 * 86400;
const REPLAY_DAYS = 40;
const DAYS_KEY = 'replay:days';
const MINUTE_KEY = 'replay:minute';
const MINUTE_MAX = 120;                                               // 1-minute frames per /api/replay?step=1 call
const FIRST_MIN = 540, LAST_MIN = 990;                               // 09:00 … 16:30 (the longest session end)
const HM_RE = /^([01]\d|2[0-3])[0-5]\d$/;
const hmMin = s => +s.slice(0, 2) * 60 + +s.slice(2, 4);
const minHm = m => pad(Math.floor(m / 60)) + pad(m % 60);

// KV bulk read: ≤ 100 keys per call — one operation, not held by the 6-connection limit (billed per key) → Map(key → value|null).
// A binding without the bulk form (the local dev mock answers null) gets parallel single reads instead.
let kvBulk = null;                                                    // null = not known yet, false = no bulk get on this binding
async function kvMany(kv, keys, type = 'json') {
  const out = new Map();
  const chunks = [];
  for (let i = 0; i < keys.length; i += 100) chunks.push(keys.slice(i, i + 100));
  await Promise.all(chunks.map(async ks => {
    if (kvBulk !== false) {
      let got = null, threw = false;
      try { got = await kv.get(ks, type); } catch (e) { threw = true; }   // a failed bulk read falls back to single reads this time only
      if (got instanceof Map) {
        kvBulk = true;
        for (const k of ks) out.set(k, got.has(k) ? got.get(k) : null);
        return;
      }
      if (!threw) kvBulk = false;
    }
    const vals = await Promise.all(ks.map(k => kv.get(k, type)));
    ks.forEach((k, i) => out.set(k, vals[i]));
  }));
  return out;
}

// frames live 40 days: older dates are (partly) gone, so they are no longer offered
const oldestDay = () => ymd(kstDaysAgo(REPLAY_DAYS - 1));
async function getReplayDates(env) {
  if (!env.REPLAY) throw new HttpError(503, '리플레이 저장소가 연결되지 않았어요');
  const got = await kvMany(env.REPLAY, [DAYS_KEY, MINUTE_KEY]);
  const cut = oldestDay();
  const clean = v => (Array.isArray(v) ? v : []).filter(d => /^\d{8}$/.test(d) && d >= cut).sort().reverse();
  const dates = clean(got.get(DAYS_KEY)), has = new Set(dates);
  return { dates: dates.map(dash), minute: clean(got.get(MINUTE_KEY)).filter(d => has.has(d)).map(dash) };
}
// every 5-minute key of a day: 09:00 → 16:30 (the longest session end); keys past the real end simply don't exist
const FRAME_TS = (() => { const a = []; for (let m = FIRST_MIN; m <= LAST_MIN; m += 5) a.push(minHm(m)); return a; })();
// today: the last minute that can have a frame yet (keys of later minutes are not read at all)
function lastFrameMin(day) {
  const k = kstNow();
  return day === ymd(k) ? k.getUTCHours() * 60 + k.getUTCMinutes() : LAST_MIN;
}
// date ('' = latest recorded) → {date, day, codes}; 404 before any frame read when the day can't have a record
async function replayDay(env, date) {
  if (!env.REPLAY) throw new HttpError(503, '리플레이 저장소가 연결되지 않았어요');
  if (!date) {
    date = (await getReplayDates(env)).dates[0];
    if (!date) throw new HttpError(404, '기록된 날이 아직 없어요');
  }
  const day = date.replace(/-/g, '');
  if (day < oldestDay() || day > ymd(kstNow())) throw new HttpError(404, '그날 기록이 없어요');
  const codes = await env.REPLAY.get(`replay:${day}:codes`, 'json');
  if (!codes) throw new HttpError(404, '그날 기록이 없어요');
  return { date, day, codes };
}
// → {frames:[{t,p,r}], index:{KOSPI:[…],KOSDAQ:[…]}, base} for the minutes ts that have a frame
async function replayFrames(env, day, ts) {
  const key = t => `replay:${day}:${t}`;
  const got = await kvMany(env.REPLAY, ts.map(key));
  const frames = [], index = { KOSPI: [], KOSDAQ: [] };
  let base = null;                                                     // previous close of each index (from the first frame that has it)
  for (const t of ts) {
    const f = got.get(key(t));
    if (!f) continue;
    frames.push({ t, p: f.p, r: f.r });
    index.KOSPI.push(f.i ? f.i[0] : null);
    index.KOSDAQ.push(f.i ? f.i[1] : null);
    if (!base && f.b) base = { KOSPI: f.b[0], KOSDAQ: f.b[1] };
  }
  return { frames, index, base };
}
// 5-minute frames only (09:00, 09:05 …), also on days recorded every minute
async function getReplay(env, date) {
  const r = await replayDay(env, date);
  const cut = lastFrameMin(r.day);
  const { frames, index, base } = await replayFrames(env, r.day, FRAME_TS.filter(t => hmMin(t) <= cut));
  return { date: r.date, codes: r.codes, frames, index, base };
}
// 1-minute frames from → to (both included, ≤ MINUTE_MAX, checked by the router); minutes without a frame are left out
async function getReplayMinutes(env, date, from, to) {
  const r = await replayDay(env, date);
  const a = Math.max(hmMin(from), FIRST_MIN), b = Math.min(hmMin(to), LAST_MIN, lastFrameMin(r.day));
  const ts = [];
  for (let m = a; m <= b; m++) ts.push(minHm(m));
  const { frames, index, base } = await replayFrames(env, r.day, ts);
  return { date: r.date, step: 1, from, to, codes: r.codes, frames, index, base };
}

// Cron entry, every minute. event.scheduledTime (ms) is the cron's nominal time; the dev harness passes a fake one.
// Outside 09:00–16:30 KST or on weekends it returns before touching KV or the network.
// KV reads can be ~60 s stale (edge cache), so the day's codes and list updates are also remembered per isolate.
// Every minute stands alone (2026-11-14): a failed upstream / KV call, a timeout or a bad polling answer loses that minute
// only — recordFrame throws, runRecorder logs it (Workers Logs) and keeps it in replay:status. Per-isolate memory holds
// only values already written for the same day, and a bad universe.json is never cached.
// The cron itself lives in wrangler.toml: Cloudflare numbers days of the week 1 = Sunday … 7 = Saturday, so weekdays
// are MON-FRI (= 2-6); "1-5" runs Sunday–Thursday and never fires on a Friday (2026-11-13 recorded nothing).
const STATUS_KEY = 'replay:status';
const STATUS_EVERY = 5 * 60e3;          // an unchanged outcome is re-written at most every 5 minutes (heartbeat)
const RECORD_TIMEOUT = 40e3;            // per upstream call in the recorder (env.REPLAY_TIMEOUT_MS overrides it — tests only)
const MIN_PRICED = 0.5;                 // a polling answer pricing fewer than half the codes is not a frame (minute lost, not a frame of nulls)
let recMem = { day: '', codes: null, days: false, minute: false, lastWrote: '' };
let statusMem = null;                   // the last replay:status this isolate wrote

// scheduled event → KST slot {day:'YYYYMMDD', t:'HHMM', mins, wd}
function slotOf(event) {
  const k = new Date(((event && event.scheduledTime) || Date.now()) + 9 * 3600e3);   // KST wall clock via getUTC*
  const mins = k.getUTCHours() * 60 + k.getUTCMinutes();
  return { day: ymd(k), t: minHm(mins), mins, wd: k.getUTCDay() };
}
const errText = e => shortUrl(String((e && (e.message || e)) || 'error')).slice(0, 300);
const validCodes = c => Array.isArray(c) && c.length > 0 && c.every(x => typeof x === 'string' && CODE_RE.test(x));
const kstText = ms => new Date(ms + 9 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');

// → {result:'wrote'|'skipped:<why>', day, t, rows?}; throws when the minute can't be recorded (runRecorder makes it 'error').
// io.prev receives replay:status from the same KV batch read (null = none yet), so writing the status costs no extra read.
async function recordFrame(event, env, io = {}) {
  const { day, t, mins, wd } = slotOf(event);
  if (!env.REPLAY) return { result: 'skipped:no-kv', day, t };
  if (wd < 1 || wd > 5 || mins < FIRST_MIN || mins > LAST_MIN) return { result: 'skipped:outside-hours', day, t };
  const offGrid = mins % 5 !== 0;
  const fkey = `replay:${day}:${t}`, ckey = `replay:${day}:codes`, endKey = `replay:${day}:1530`;
  if (recMem.day !== day) recMem = { day, codes: null, days: false, minute: false, lastWrote: '' };
  let got = null, readErr = null;
  try { got = await kvMany(env.REPLAY, [fkey, ckey, DAYS_KEY, MINUTE_KEY, STATUS_KEY, ...(t > '1530' ? [endKey] : [])]); }
  catch (e) { readErr = e; }
  if (got) {
    io.prev = got.get(STATUS_KEY) || null;
    if (got.get(fkey)) return { result: 'skipped:duplicate', day, t };
    if (t > '1530') {                                                  // a normal day ended at 15:30: its frame says so → no fetch needed
      const f = got.get(endKey);
      if (f && (f.e || '1530') <= '1530') return { result: 'skipped:after-end', day, t };
    }
  } else if (!validCodes(recMem.codes)) {
    throw new Error('KV read failed: ' + errText(readErr));           // the day's code list is unknown → no frame can be aligned
  }
  const { body: q, endTime: et } = await quotesCore(env, null, false, +env.REPLAY_TIMEOUT_MS || RECORD_TIMEOUT);
  const endTime = et >= '1500' && et <= minHm(LAST_MIN) ? et : '1530';  // an odd endTime must not skip a whole day
  if (t > endTime) return { result: 'skipped:after-end', day, t };
  // Holiday guard: both indices CLOSE and no trade stamped today within the last 10 minutes. So an index status stuck
  // at CLOSE on a trading day can't skip the day; the last frame (endTime) is allowed whenever the data is stamped today.
  const closed = q.marketStatus.KOSPI !== 'OPEN' && q.marketStatus.KOSDAQ !== 'OPEN';
  const asOf = q.asOf || '', today = asOf.slice(0, 10) === dash(day);
  const asOfMin = today ? hmMin(asOf.slice(11, 13) + asOf.slice(14, 16)) : -1;
  const fresh = today && asOfMin >= mins - 10 && asOfMin <= mins + 2;
  if (closed && !fresh && !(t === endTime && today)) return { result: 'skipped:closed', day, t };
  // the day's code order: what this isolate wrote, else KV, else the universe (fixed for the day)
  let codes = validCodes(recMem.codes) ? recMem.codes : got && got.get(ckey);
  const newCodes = !validCodes(codes);
  if (newCodes) codes = universeMem && universeMem.codes;
  if (!validCodes(codes)) throw new Error('no code list for the day');
  const by = new Map();
  for (const s of q.stocks) if (s.p > 0 && Number.isFinite(s.r)) by.set(s.c, s);
  const priced = codes.reduce((n, c) => n + (by.has(c) ? 1 : 0), 0);
  if (priced < codes.length * MIN_PRICED) throw new Error(`upstream: ${priced}/${codes.length} codes priced`);
  // writes — only after every check above passed, so a failing minute writes nothing
  const writes = [];
  const put = (key, val, ttl) => writes.push({ key, p: env.REPLAY.put(key, JSON.stringify(val), ttl ? { expirationTtl: ttl } : undefined) });
  if (newCodes) put(ckey, codes, REPLAY_TTL);
  const withDay = list => [...new Set([day, ...(Array.isArray(list) ? list : [])])].sort().reverse().slice(0, REPLAY_DAYS);
  if (got) {                                                           // lists only from a fresh read (a blind write would drop history)
    const days = got.get(DAYS_KEY), mdays = got.get(MINUTE_KEY);
    if (!recMem.days && !(Array.isArray(days) && days.includes(day))) put(DAYS_KEY, withDay(days));
    if (offGrid && !recMem.minute && !(Array.isArray(mdays) && mdays.includes(day))) put(MINUTE_KEY, withDay(mdays));
  }
  const ix = x => (q.index[x] && q.index[x].value > 0 ? round2(q.index[x].value) : null);
  const bx = x => (q.index[x] && q.index[x].value > 0 ? round2(q.index[x].value - q.index[x].change) : null);
  put(fkey, {
    p: codes.map(c => (by.has(c) ? Math.round(by.get(c).p) : null)),
    r: codes.map(c => (by.has(c) ? round2(by.get(c).r) : null)),
    i: [ix('KOSPI'), ix('KOSDAQ')],
    b: [bx('KOSPI'), bx('KOSDAQ')],
    e: endTime,
  }, REPLAY_TTL);
  const res = await Promise.allSettled(writes.map(w => w.p));
  const ok = key => { const i = writes.findIndex(w => w.key === key); return i < 0 || res[i].status === 'fulfilled'; };
  if (ok(ckey)) recMem.codes = codes;                                  // remember only what is really stored
  if (got && ok(DAYS_KEY)) recMem.days = true;
  if (got && offGrid && ok(MINUTE_KEY)) recMem.minute = true;
  if (ok(fkey)) recMem.lastWrote = t;
  const bad = writes.map((w, i) => (res[i].status === 'rejected' ? `${w.key.replace(`replay:${day}:`, '')}: ${errText(res[i].reason)}` : '')).filter(Boolean);
  if (bad.length) throw new Error('KV put failed: ' + bad.join('; '));
  return { result: 'wrote', day, t, rows: priced };
}

// scheduled() body: never throws. Errors go to console.error (Workers Logs / tail) and to replay:status.
async function runRecorder(event, env) {
  const io = {};
  let res;
  try { res = await recordFrame(event, env, io); }
  catch (e) {
    const { day, t } = slotOf(event);
    res = { result: 'error', day, t, error: errText(e) };
    console.error(`replay recorder ${day} ${t}: ${res.error}`);
  }
  try { await saveStatus(env, res, io.prev, event); }
  catch (e) { console.error(`replay status ${res.day} ${res.t}: ${errText(e)}`); }
  return res;
}

// replay:status = {v, at(ms), day:'YYYY-MM-DD', t:'HHMM', result:'wrote'|'skipped:<why>'|'error', error?, rows?, since(ms, this
// result kind began), lastWrote:'HHMM'|null (today's last frame known here), errors (today, approximate), lastError?:{t,error}, cron}
// Written when the result kind changes, on every error, else at most every STATUS_EVERY. Not written for outside-hours,
// duplicate or no-kv minutes (outside-hours touches no KV at all).
const STATUS_QUIET = new Set(['skipped:outside-hours', 'skipped:duplicate', 'skipped:no-kv']);
async function saveStatus(env, res, prev, event) {
  if (!env.REPLAY || STATUS_QUIET.has(res.result)) return null;
  if (prev === undefined && !statusMem) prev = await env.REPLAY.get(STATUS_KEY, 'json').catch(() => null);   // the batch read didn't happen
  if (statusMem && (!prev || statusMem.at > (prev.at || 0))) prev = statusMem;   // a KV read can lag this isolate's own write
  const now = Date.now(), day = dash(res.day), same = !!prev && prev.day === day, err = res.result === 'error';
  const changed = !same || prev.result !== res.result;
  if (!changed && !err && now - (prev.at || 0) < STATUS_EVERY) return null;
  const lastWrote = [res.result === 'wrote' ? res.t : '', same ? prev.lastWrote : '', recMem.day === res.day ? recMem.lastWrote : '']
    .filter(Boolean).sort().pop() || null;
  const st = {
    v: 1, at: now, day, t: res.t, result: res.result,
    ...(err ? { error: res.error } : {}),
    ...(res.rows != null ? { rows: res.rows } : {}),
    since: changed ? now : prev.since || prev.at,
    lastWrote,
    errors: (same ? prev.errors || 0 : 0) + (err ? 1 : 0),
    ...(err ? { lastError: { t: res.t, error: res.error } } : same && prev.lastError ? { lastError: prev.lastError } : {}),
    cron: (event && event.cron) || null,
  };
  await env.REPLAY.put(STATUS_KEY, JSON.stringify(st));
  statusMem = st;
  replayStatusMem = null;
  if (changed && !err) console.log(`replay recorder ${day} ${res.t}: ${res.result}`);
  return st;
}

// GET /api/replay/status → replay:status + {now, nowKst, atKst, ageSec, due, recent, stale} (no-store).
// due = a weekday 09:06 → session end (KST), when the last minutes should have frames; recent = which of the last
// 5 minutes have a frame key (KV may answer ~60 s late); stale = due and none of them has one.
let replayStatusMem = null;
async function getReplayStatus(env) {
  if (!env.REPLAY) throw new HttpError(503, '리플레이 저장소가 연결되지 않았어요');
  const now = Date.now();
  if (replayStatusMem && replayStatusMem.kv === env.REPLAY && Math.abs(now - replayStatusMem.at) < 15e3) return replayStatusMem.body;
  const k = kstNow(), day = ymd(k), wd = k.getUTCDay(), mins = k.getUTCHours() * 60 + k.getUTCMinutes();
  const due = wd >= 1 && wd <= 5 && mins >= FIRST_MIN + 6 && mins <= hmMin(lastEndTime) + 1;
  const ts = due ? [1, 2, 3, 4, 5].map(i => minHm(mins - i)) : [];
  const got = await kvMany(env.REPLAY, [STATUS_KEY, ...ts.map(t => `replay:${day}:${t}`)], 'text');
  let st = null;
  try { st = JSON.parse(got.get(STATUS_KEY) || 'null'); } catch (e) { st = null; }
  const recent = due ? Object.fromEntries(ts.map(t => [t, got.get(`replay:${day}:${t}`) != null])) : null;
  const body = {
    ...(st && typeof st === 'object' ? st : { result: null }),
    now, nowKst: kstText(now),
    atKst: st && Number.isFinite(st.at) ? kstText(st.at) : null,
    ageSec: st && Number.isFinite(st.at) ? Math.round((now - st.at) / 1000) : null,
    due, recent, stale: due && !Object.values(recent).some(Boolean),
  };
  replayStatusMem = { kv: env.REPLAY, at: now, body };
  return body;
}
