// 실시간 갱신 (로드맵 2번, AGENTS §3-23b · docs/standards/realtime.md): Durable Object 허브 `MarketHub` 하나가 정규장 동안
// 상위 600종목(코스피 300 + 코스닥 300 — /api/quotes와 같은 줄기)을 LIVE_POLL_MS마다 받아 바뀐 칸만 WebSocket으로 밀어 줘요.
// 페이지가 연결하지 못하거나 거절되면 지금의 10초 폴링이 그대로 대신해요.
//
//   GET /api/live[?ch=top][&epoch=…&ver=…]  WebSocket only. Refusals ({t:'off', reason, retryAt} then close 4003) come from the
//                                            Worker when it can (clock, kill switch, a refusal the hub gave recently in this data
//                                            center) so they cost no Durable Object request.
//   GET /api/live/state                      hub counters + budget guard (JSON, edge-cached 60 s in the session, 10 min otherwise)
//
// Budget (user 2026-11-14: nothing beyond the $5 Workers Paid base): see live_core.js LIMITS and realtime.md §12. The hub keeps
// its counters in its own storage (no KV writes); the Worker remembers refusals in the Cache API (free); the only KV access is a
// read of the kill-switch key `live:off`.
//
// No `import … from 'cloudflare:workers'`: a plain class keeps index.js importable by the Node test harnesses (qa/worker/*).
//
// The same class also answers one internal route for the 시장 뉴스 relay (docs/standards/news.md §2-6): a SEPARATE instance
// `idFromName('news-relay')` (locationHint 'enam') shares the allowed RSS feeds between readers and data centres.
// One internal request can carry both outlet keys. That instance never accepts sockets, never
// sets an alarm, never polls and never touches the hub's budget counters (`guard`): its own day cap lives under its own
// storage key `relay`. The 'top' hub is not involved at all.
import { LIVE_POLL_MS, GATE_TTL, RING, SLOW_EVERY, HB_MS, UNIT, IDLE_RESET_MS, HOLIDAY_LATCH_MS, limitsFrom, kst, nextKstMidnight, openAt, sessionState, isHoliday, validBody, newGuard, roll, charge, overBudget, diffRow, applyPatch, cloneRow, sameJson } from './live_core.js';

const PROTO = 1;
const ORIGINS = ['https://panse.pages.dev', 'https://korea-market-heatmap.ssslot.workers.dev'];
const KILL_KEY = 'live:off';                       // REPLAY KV: any value = realtime off (pages poll); delete the key to turn it back on
let SOURCE = null;                                 // (env, ms) → {endTime, startTime, body}: quotesCore of index.js (same rows as /api/quotes)
export function configureLive(source) { SOURCE = source; }

// test-only switches (wrangler dev --var …) work only for requests to localhost / 127.0.0.1, and LIVE_LIMITS can only tighten
// (live_core.limitsFrom), so a stray production variable can never open the clock, widen the origins or loosen a cap
const isLocal = host => host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
const devOpen = (env, url) => !!(env && env.LIVE_DEV_OPEN === '1' && url && isLocal(url.hostname));
const originOk = (o, env, url) => ORIGINS.includes(o) || (!!url && isLocal(url.hostname) && String((env && env.LIVE_ORIGINS) || '').split(',').map(s => s.trim()).filter(Boolean).includes(o));
const hubOf = env => env.MARKET.get(env.MARKET.idFromName('top'), { locationHint: 'apac' });
const jsonRes = (body, status = 200, maxAge = 0) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store', 'access-control-allow-origin': 'https://panse.pages.dev' } });
const newEpoch = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* ── Worker side ─────────────────────────────── */
export async function liveRoute(request, env, ctx, url) {
  const ch = url.searchParams.get('ch') || 'top';
  if (ch !== 'top') return jsonRes({ error: 'ch는 top만 있어요' }, 400);           // one hub, one name: no stray Durable Objects
  if (!env.MARKET) return jsonRes({ error: '이 배포에는 실시간 허브가 없어요' }, 503);
  if (url.pathname === '/api/live/state') return stateRoute(request, env, ctx, url);
  if (request.method !== 'GET') return jsonRes({ error: 'GET만 받아요' }, 405);
  if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return jsonRes({ error: 'WebSocket 연결만 받아요' }, 426);
  const origin = request.headers.get('origin');
  if ((!origin && !isLocal(url.hostname)) || (origin && !originOk(origin, env, url))) return jsonRes({ error: '허용되지 않은 출처예요' }, 403);
  const now = Date.now();
  if (!devOpen(env, url) && sessionState(now, null, null) !== 'open') return offSocket('closed', openAt(now, null));   // weekends, nights: no DO request
  const gate = await gateGet(request);
  if (gate) return offSocket(gate.reason, gate.retryAt);
  if (await killed(env)) {                                   // remembered like a refusal: repeat connects cost no KV read for 60 s
    const retryAt = now + GATE_TTL.paused * 1000;
    ctx.waitUntil(gatePut(request, 'paused', retryAt));
    return offSocket('paused', retryAt);
  }
  let res;
  try { res = await hubOf(env).fetch(request); }
  catch (e) { ctx.waitUntil(gatePut(request, 'error', now + GATE_TTL.error * 1000)); return offSocket('error', now + GATE_TTL.error * 1000); }
  if (res.status === 101) return res;
  let j = null;
  try { j = await res.json(); } catch (e) { /* not JSON */ }
  const reason = (j && j.reason) || 'error', retryAt = (j && Number(j.retryAt)) || now + GATE_TTL.error * 1000;
  ctx.waitUntil(gatePut(request, reason, retryAt));
  return offSocket(reason, retryAt);
}
async function killed(env) {
  if (!env.REPLAY) return false;
  try { return !!(await env.REPLAY.get(KILL_KEY, { cacheTtl: 60 })); } catch (e) { return false; }
}
// accept, say why, close — the page reads the reason (an HTTP error status would reach it only as a bare 1006)
function offSocket(reason, retryAt) {
  const body = { t: 'off', reason, retryAt, at: Date.now() };
  if (typeof WebSocketPair === 'undefined') return jsonRes(body, 503);
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  server.send(JSON.stringify(body));
  server.close(4003, reason);
  return new Response(null, { status: 101, webSocket: client });
}
// refusals remembered per data center (Cache API: free, no KV)
const gateKey = request => new Request(new URL('/__cache/live-gate', request.url).toString());
async function gateGet(request) {
  try {
    if (typeof caches === 'undefined') return null;
    const hit = await caches.default.match(gateKey(request));
    if (!hit) return null;
    const j = await hit.json();
    return j && j.retryAt > Date.now() ? j : null;
  } catch (e) { return null; }
}
async function gatePut(request, reason, retryAt) {
  const ttl = Math.max(5, Math.min(GATE_TTL[reason] || GATE_TTL.error, Math.ceil((retryAt - Date.now()) / 1000)));
  try {
    if (typeof caches === 'undefined') return;
    await caches.default.put(gateKey(request), new Response(JSON.stringify({ reason, retryAt }), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${ttl}` } }));
  } catch (e) { /* the gate is an optimisation; the hub still counts and refuses */ }
}
async function stateRoute(request, env, ctx, url) {
  const key = new Request(new URL('/__cache/live-state', request.url).toString());
  const cache = typeof caches !== 'undefined' && !devOpen(env, url) ? caches.default : null;   // tests read it fresh
  if (cache) { try { const hit = await cache.match(key); if (hit) return hit; } catch (e) { /* miss */ } }
  let body;
  try {
    const r = await hubOf(env).fetch(new Request(new URL('/__state', request.url).toString()));
    body = await r.json();
  } catch (e) { return jsonRes({ error: '허브 상태를 읽지 못했어요' }, 502); }
  body.killSwitch = await killed(env);
  // each miss is a DO request: once a minute per data center in the session, every 10 minutes outside it or while tripped
  const quiet = (body.guard && body.guard.trip) || body.session !== 'open';
  const res = jsonRes(body, 200, quiet ? GATE_TTL.budget : 60);
  if (cache) ctx.waitUntil(cache.put(key, res.clone()).catch(() => {}));
  return res;
}

/* ── 시장 뉴스 relay (docs/standards/news.md §2-6) ─────────────────────────────── */
// Worker side: relayNews(env, keys, waitMs, base) → {answers: {key: result}} or {infra:true, error:'relay …'}.
// DO side: MarketHub.fetch → relay() for RELAY_PATH only. Budget: RELAY_DAY_MAX requests per KST day, counted by the relay
// instance in its own storage; over it the relay answers 503 'relay budget' and the Worker remembers that per data centre in
// the Cache API until the next KST midnight, so a tripped relay costs no further Durable Object requests there.
export const RELAY_NAME = 'news-relay', RELAY_HINT = 'enam', RELAY_PATH = '/__relay/news';
export const RELAY_DAY_MAX = 1500;            // DO requests per KST day (normal use 100–300; one data centre at most 480)
export const RELAY_MEMO_MS = 180e3;           // match the edge TTL even when KV replicas have not caught up
let RELAY = null;                             // {has(src) → bool, fetch(src) → Promise<result>}: the news code of index.js
export function configureRelay(r) { RELAY = r; }
const relayRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const relayGateKey = base => new Request(new URL('/__cache/news-relay-gate', base).toString());

export async function relayNews(env, keys, waitMs, base) {
  if (!env || !env.MARKET) return { ok: false, infra: true, error: 'relay off' };
  const cache = typeof caches !== 'undefined' && base ? caches.default : null;
  if (cache) {
    try { const hit = await cache.match(relayGateKey(base)); if (hit) { const j = await hit.json(); if (j && j.retryAt > Date.now()) return { ok: false, infra: true, error: 'relay budget', gate: true }; } }
    catch (e) { /* the gate is an optimisation: the relay still counts and refuses */ }
  }
  let timer;
  const late = new Promise(res => { timer = setTimeout(() => res(null), waitMs); });
  try {
    const stub = env.MARKET.get(env.MARKET.idFromName(RELAY_NAME), { locationHint: RELAY_HINT });
    const params = new URLSearchParams(keys.map(key => ['src', key]));
    const r = await Promise.race([stub.fetch(new Request(`https://news-relay.internal${RELAY_PATH}?${params}`)), late]);
    if (!r) return { ok: false, infra: true, error: 'relay timeout' };
    let j = null;
    try { j = await r.json(); } catch (e) { /* not JSON */ }
    if (r.status === 503 && j && j.error === 'relay budget') {
      const retryAt = Number(j.retryAt) || Date.now() + 600e3;
      if (cache) {
        const ttl = Math.max(60, Math.min(86400, Math.ceil((retryAt - Date.now()) / 1000)));
        try { await cache.put(relayGateKey(base), new Response(JSON.stringify({ retryAt }), { headers: { 'content-type': 'application/json', 'cache-control': `public, max-age=${ttl}` } })); } catch (e) { /* see above */ }
      }
      return { ok: false, infra: true, error: 'relay budget' };
    }
    if (r.status !== 200 || !j || typeof j !== 'object') return { ok: false, infra: true, error: 'relay http ' + r.status };
    // Preserve the original single-key response on the internal route.
    return keys.length === 1 ? { answers: { [keys[0]]: j } } : j;
  } catch (e) {
    return { ok: false, infra: true, error: 'relay unreachable' };
  } finally { clearTimeout(timer); }
}

/* ── the hub ─────────────────────────────── */
export class MarketHub {
  constructor(state, env) {
    this.state = state;
    this.env = env || {};
    this.lim = limitsFrom(this.env.LIVE_LIMITS);
    this.rows = null;             // Map code → row exactly as every connected page holds it (/api/quotes row shape)
    this.order = [];
    this.meta = null;             // {asOf, source, marketStatus, afterHours, nxt, index}
    this.ver = 0;
    this.epoch = newEpoch();
    this.ring = [];               // [{v, text}]
    this.snap = null;             // {v, epoch, text}: one serialisation per version
    this.tick = 0;
    this.lastSent = 0;
    this.lastPollAt = 0;
    this.lastAwakeAt = 0;
    this.backoff = 0;
    this.polling = false;         // an alarm is running: a connect must not schedule another one on top of it
    this.devHost = false;         // requests reach this hub through localhost (wrangler dev) — gates the test-only clock
    this.stats = { polls: 0, fails: 0, upstreamMs: 0, lastErr: null, lastBytes: 0, lastRows: 0, sent: 0, snaps: 0, refused: 0, saveErrors: 0, startedAt: Date.now() };
    this.g = null;
    try { state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong')); } catch (e) { /* older runtime */ }
    state.blockConcurrencyWhile(async () => {
      this.g = (await state.storage.get('guard')) || newGuard(Date.now());
      this.devHost = !!(await state.storage.get('devHost'));
    });
  }

  devOpen() { return this.env.LIVE_DEV_OPEN === '1' && this.devHost; }
  today(now) { const day = kst(now).day; return { day, start: this.g.startDay === day ? this.g.startTime : null, end: this.g.endDay === day ? this.g.endTime : null }; }

  // every handler: roll the day, charge what Cloudflare bills for this event, persist once at the end
  begin(units) { const t = Date.now(); roll(this.g, t); charge(this.g, units); return t; }
  async finish(t0) {
    const now = Date.now();
    // 3초 알람은 Cloudflare Hibernation 유예(~10초)보다 짧아 소켓이 열린 동안 벽시계 전체가 과금됩니다.
    const wall = this.lastAwakeAt && now - this.lastAwakeAt <= 10500 && this.state.getWebSockets().length > 0
      ? Math.max(now - t0, now - this.lastAwakeAt)
      : Math.max(1, now - t0);
    this.lastAwakeAt = now;
    charge(this.g, 0, wall);
    this.tripped(now);                                 // a limit reached by this event shuts the hub now, not on the next one
    // one SQLite row per event; a failed write must not lose the 101 of an accepted socket (it would hold a slot unseen)
    try { await this.state.storage.put('guard', this.g); }
    catch (e) { this.stats.saveErrors++; console.error('live: could not save the budget counters:', String((e && e.message) || e)); }
  }
  refuse(reason, retryAt) { this.stats.refused++; return new Response(JSON.stringify({ reason, retryAt }), { status: 503, headers: { 'content-type': 'application/json' } }); }

  // an active trip, or a new one when a limit has just been reached (then every socket is told and closed, polling stops)
  tripped(now) {
    if (this.g.trip && now < this.g.trip.until) return this.g.trip;
    const o = overBudget(this.g, this.lim, now);
    if (!o) return null;
    this.g.trip = { why: o.why, until: o.until, at: now };
    this.g.trips = (this.g.trips || 0) + 1;
    console.error(`live: budget guard tripped (${o.why}) until ${new Date(o.until).toISOString()}`);
    this.shutdown('budget', o.until);
    return this.g.trip;
  }
  // → null while the session is open, else when to come back (today's start on a 10:00 day, the holiday re-check, next weekday)
  closedUntil(now) {
    if (this.devOpen()) return null;
    if (this.g.closedUntil && now < this.g.closedUntil) return this.g.closedUntil;
    const t = this.today(now);
    return sessionState(now, t.end, t.start) === 'open' ? null : openAt(now, t.start);
  }
  shutdown(reason, retryAt) {
    const text = JSON.stringify({ t: 'off', reason, retryAt, at: Date.now() });
    for (const ws of this.state.getWebSockets()) { try { ws.send(text); ws.close(4003, reason); } catch (e) { /* gone */ } }
    Promise.resolve(this.state.storage.deleteAlarm()).catch(() => {});
  }

  async fetch(request) {
    const url = new URL(request.url);
    // the news relay: answered before anything of the hub runs (no begin/finish → no guard charge, no storage write of
    // `guard`, no socket, no alarm). Only the Worker can reach this path — public /api/live requests reach the 'top' hub
    // with their own pathname.
    if (url.pathname === RELAY_PATH) return this.relay(request, url);
    const t0 = this.begin(UNIT);
    try {
      if (isLocal(url.hostname) && !this.devHost) { this.devHost = true; try { await this.state.storage.put('devHost', true); } catch (e) { } }
      if (url.pathname === '/__state') return jsonRes(this.status(t0));
      if (this.tripped(t0)) return this.refuse('budget', this.g.trip.until);
      const closed = this.closedUntil(t0);
      if (closed) return this.refuse('closed', closed);
      if (this.state.getWebSockets().length >= this.lim.maxSockets) return this.refuse('full', t0 + 5 * 60e3);
      if ((request.headers.get('upgrade') || '').toLowerCase() !== 'websocket') return this.refuse('error', t0 + 15e3);
      this.g.dConn++;
      if (this.tripped(t0)) return this.refuse('budget', this.g.trip.until);
      // idle hub (no poll for 10 min): drop the old rows and their epoch — the hello below already carries the new epoch,
      // the next poll sends everyone a snapshot under it, and no page can resume old versions against new rows
      if (this.rows && !this.polling && t0 - this.lastPollAt > IDLE_RESET_MS) this.dropRows();
      const [client, server] = Object.values(new WebSocketPair());
      this.state.acceptWebSocket(server);
      server.serializeAttachment({ at: t0, n: 0 });
      server.send(JSON.stringify(this.hello(t0)));
      if (this.rows) {
        const ep = url.searchParams.get('epoch'), since = Number(url.searchParams.get('ver'));
        const missed = ep === this.epoch && since > 0 ? this.since(since) : null;
        if (missed) for (const t of missed) server.send(t); else this.sendSnap(server);
      }
      // a running alarm reschedules itself; only an idle hub needs waking
      if (!this.polling && (await this.state.storage.getAlarm()) == null) await this.state.storage.setAlarm(Date.now());
      return new Response(null, { status: 101, webSocket: client });
    } finally { await this.finish(t0); }
  }

  async webSocketMessage(ws, message) {
    const t0 = this.begin(1);                              // incoming messages bill 20 : 1
    try {
      this.g.dMsgs++;
      let a = null;
      try { a = ws.deserializeAttachment() || { n: 0 }; } catch (e) { a = { n: 0 }; }
      a.n = (a.n || 0) + 1;
      try { ws.serializeAttachment(a); } catch (e) { /* closing */ }
      if (a.n > this.lim.socketMsgs) { try { ws.close(4008, 'too many messages'); } catch (e) { } return; }
      let m = null;
      try { m = JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message)); } catch (e) { return; }
      if (!m || !this.rows) return;
      if (m.t === 'resume') {
        const missed = m.epoch === this.epoch && m.v > 0 ? this.since(m.v) : null;
        if (missed) for (const t of missed) ws.send(t); else this.sendSnap(ws);
      } else if (m.t === 'snap') this.sendSnap(ws);
    } finally { await this.finish(t0); }
  }
  async webSocketClose() { const t0 = this.begin(1); await this.finish(t0); }    // counted like a message (conservative)
  async webSocketError() { const t0 = this.begin(1); await this.finish(t0); }

  async alarm() {
    const t0 = this.begin(UNIT);
    this.polling = true;
    try {
      if (this.tripped(t0)) return;
      if (!this.state.getWebSockets().length) return;               // nobody listening: stop (the next page wakes the hub)
      let closed = this.closedUntil(t0);
      if (closed) { this.shutdown('closed', closed); return; }
      if (this.tick % 20 === 0 && await killed(this.env)) { this.shutdown('paused', t0 + GATE_TTL.paused * 1000); return; }
      let ok = true;
      try {
        if (!SOURCE) throw new Error('live source not configured');
        const { endTime, startTime, body } = await SOURCE(this.env, 8000);
        this.stats.polls++; this.stats.upstreamMs = Date.now() - t0; this.lastPollAt = Date.now();
        this.g.dPolls++; this.g.mPolls++;
        const day = kst(t0).day;
        if (/^\d{4}$/.test(endTime || '')) { this.g.endTime = endTime; this.g.endDay = day; }
        if (/^\d{4}$/.test(startTime || '')) { this.g.startTime = startTime; this.g.startDay = day; }
        if (!validBody(body)) throw new Error(`thin answer: ${((body && body.stocks) || []).filter(r => r && r.p > 0).length} priced rows`);
        if (!this.devOpen() && isHoliday(body, t0, this.today(t0).start)) {
          this.g.closedUntil = t0 + HOLIDAY_LATCH_MS;                // re-checked after 30 minutes, never latched for the whole day
          this.shutdown('closed', this.g.closedUntil);
          return;
        }
        this.ingest(body);
        this.backoff = 0;
      } catch (e) {
        ok = false;
        this.stats.fails++;
        this.stats.lastErr = String((e && e.message) || e).replace(/([0-9A-Z]{6},){2,}[0-9A-Z]{6}/g, m => `{${m.split(',').length} codes}`).slice(0, 200);
        this.backoff = Math.min(30000, Math.max(LIVE_POLL_MS * 2, this.backoff * 2));
        this.broadcast(JSON.stringify({ t: 'st', ok: false, msg: '시세를 받지 못했어요', retryMs: this.backoff, at: Date.now() }));
      }
      closed = this.closedUntil(Date.now());                          // today's start / end may have just been learned
      if (closed) { this.shutdown('closed', closed); return; }
      await this.state.storage.setAlarm(Math.max(t0 + (ok ? LIVE_POLL_MS : this.backoff), Date.now() + 250));
    } finally { this.polling = false; await this.finish(t0); }
  }

  // Batch the two feeds under one daily charge. Neither a URL nor a user-provided source is forwarded.
  async relay(request, url) {
    if (request.method !== 'GET') return relayRes({ ok: false, error: 'GET만 받아요' }, 405);
    const name = this.state && this.state.id && this.state.id.name;            // where the runtime tells us, only the relay instance answers
    if (typeof name === 'string' && name !== RELAY_NAME) return relayRes({ ok: false, error: 'not the relay instance' }, 404);
    const keys = url.searchParams.getAll('src');
    if (!RELAY || !keys.length || new Set(keys).size !== keys.length || keys.some(k => !/^[a-z]{1,16}$/.test(k) || !RELAY.has(k))
        || [...url.searchParams.keys()].some(k => k !== 'src')) return relayRes({ ok: false, error: 'unknown outlet' }, 400);
    if (!this.rc) {
      // Concurrent first requests must not both initialise the counter from the same old value.
      try {
        this.rcLoad ||= this.state.storage.get('relay');
        const saved = await this.rcLoad;
        this.rc ||= saved || {};
      } catch (e) {
        this.rcLoad = null;
        return relayRes({ ok: false, error: 'relay state' }, 503);
      }
    }
    const now = Date.now(), day = kst(now).day;
    if (this.rc.day !== day) { this.rc.day = day; this.rc.n = 0; }  // carry an outlet's wait across KST midnight
    if (this.rc.n >= RELAY_DAY_MAX) return relayRes({ ok: false, error: 'relay budget', retryAt: nextKstMidnight(now) }, 503);
    this.rc.n++;
    try { await this.state.storage.put('relay', this.rc); } catch (e) { /* counted in memory; the Worker's edge cache still spaces the calls */ }
    const results = await Promise.all(keys.map(k => this.relayFeed(k)));
    return relayRes(keys.length === 1 ? results[0] : { answers: Object.fromEntries(keys.map((k, i) => [k, results[i]])) });
  }

  async relayFeed(src) {
    const now = Date.now(), until = this.rc.cool?.[src];
    if (until > now) return { ok: false, error: 'cool-down', retryAt: until };
    const memo = this.relayMemo?.[src];
    if (memo && now - memo.fetchedAt < RELAY_MEMO_MS) return memo;
    // Share parsed values, never a Response body or an I/O handle across requests.
    this.relayPending ||= {};
    if (this.relayPending[src]) return this.relayPending[src];
    const job = async () => {
      let res;
      try { res = await RELAY.fetch(src); } catch (e) { /* only this outlet failed */ }
      if (!res) return { ok: false, error: 'network' };
      if (res.ok) {
        this.relayMemo ||= {};
        this.relayMemo[src] = { ...res, fetchedAt: now };
        return this.relayMemo[src];
      }
      if (res.retryAt > now) {
        // A new reader may still see an old KV replica, even after this instance has gone to sleep.
        this.rc.cool ||= {};
        this.rc.cool[src] = res.retryAt;
        try { await this.state.storage.put('relay', this.rc); } catch (e) { /* KV also records this wait */ }
      }
      return res;
    };
    try { return await (this.relayPending[src] = job()); }
    finally { delete this.relayPending[src]; }
  }

  dropRows() { this.rows = null; this.ring = []; this.snap = null; this.ver = 0; this.epoch = newEpoch(); }
  ingest(body) {
    const slow = this.tick++ % SLOW_EVERY === 0;
    const now = Date.now();
    if (!this.rows) {                                      // first data of this instance or after an idle reset
      if (this.ver > 0) this.epoch = newEpoch();           // an epoch already used for versions is never reused (belt: dropRows renews it)
      this.rows = new Map(body.stocks.map(r => [r.c, cloneRow(r)]));
      this.order = body.stocks.map(r => r.c);
      this.meta = metaOf(body);
      this.ver = 1;
      this.ring = [];
      this.snap = null;
      for (const ws of this.state.getWebSockets()) this.sendSnap(ws);
      return;
    }
    const rows = [];
    for (const n of body.stocks) {
      const o = this.rows.get(n.c);
      if (!o) { const c = cloneRow(n); this.rows.set(n.c, c); this.order.push(n.c); rows.push(c); continue; }
      const p = diffRow(o, n, slow);
      if (p) { applyPatch(o, p); rows.push(p); }
    }
    const m = metaOf(body), extra = {};
    if (!sameJson(m.index, this.meta.index)) extra.ix = m.index;
    if (!sameJson(m.marketStatus, this.meta.marketStatus)) extra.ms = m.marketStatus;
    if (m.afterHours !== this.meta.afterHours) extra.ah = m.afterHours;
    if (!sameJson(m.nxt, this.meta.nxt)) extra.nxt = m.nxt;
    this.meta = m;
    if (!rows.length && !Object.keys(extra).length) {
      if (now - this.lastSent >= HB_MS) this.broadcast(JSON.stringify({ t: 'hb', v: this.ver, at: now, asOf: m.asOf }));
      return;
    }
    const text = JSON.stringify({ t: 'd', v: this.ver + 1, b: this.ver, at: now, asOf: m.asOf, rows, ...extra });
    this.ver++;
    this.ring.push({ v: this.ver, text });
    if (this.ring.length > RING) this.ring.shift();
    this.stats.lastBytes = text.length;
    this.stats.lastRows = rows.length;
    this.broadcast(text);
  }
  since(v) {
    if (v === this.ver) return [];
    const i = this.ring.findIndex(x => x.v === v + 1);
    return i < 0 ? null : this.ring.slice(i).map(x => x.text);
  }
  hello(now) { return { t: 'hello', proto: PROTO, ch: 'top', epoch: this.epoch, v: this.ver, poll: LIVE_POLL_MS, now }; }
  sendSnap(ws) {
    if (!this.snap || this.snap.v !== this.ver || this.snap.epoch !== this.epoch) {
      this.snap = { v: this.ver, epoch: this.epoch, text: JSON.stringify({ t: 'snap', ch: 'top', epoch: this.epoch, v: this.ver, at: Date.now(), body: { ...this.meta, stocks: this.order.map(c => this.rows.get(c)) } }) };
    }
    this.stats.snaps++;
    try { ws.send(this.snap.text); } catch (e) { try { ws.close(1011, 'send failed'); } catch (_) { } }
  }
  broadcast(text) {
    for (const ws of this.state.getWebSockets()) {
      try { ws.send(text); this.stats.sent++; } catch (e) { try { ws.close(1011, 'send failed'); } catch (_) { } }
    }
    this.lastSent = Date.now();
  }
  status(now) {
    const g = this.g, L = this.lim, t = this.today(now);
    return {
      ch: 'top', epoch: this.epoch, v: this.ver, sockets: this.state.getWebSockets().length, rows: this.rows ? this.rows.size : 0,
      pollMs: LIVE_POLL_MS, session: this.closedUntil(now) ? 'closed' : 'open', sessionToday: { start: t.start, end: t.end }, closedUntil: g.closedUntil || null, ...this.stats,
      guard: {
        day: g.day, month: g.month, trip: g.trip, trips: g.trips || 0,
        doRequests: { today: Math.ceil(g.dU / UNIT), dayLimit: L.dayDoReq, month: Math.ceil(g.mU / UNIT), monthLimit: L.monthDoReq },
        connects: { today: g.dConn, dayLimit: L.dayConnects }, maxSockets: L.maxSockets,
        awakeMs: { today: g.dAwake, dayLimit: L.dayAwakeMs, month: g.mAwake, monthLimit: L.monthAwakeMs },
        upstreamPolls: { today: g.dPolls, month: g.mPolls }, messagesToday: g.dMsgs,
      },
    };
  }
}

const metaOf = b => ({ asOf: b.asOf, source: b.source, marketStatus: b.marketStatus, afterHours: b.afterHours, nxt: b.nxt, index: b.index });
