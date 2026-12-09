// 가격 알림 & 장전·마감 브리핑 (Phase 4-A, 로드맵 1번):
// 텔레그램 봇 / 디스코드·슬랙·범용 HTTPS 웹훅으로 관심종목 목표가 도달 · 상/하한가 · 3분 ±5% 급변 알림과
// 평일 장전(08:45)·마감(15:40) 시장 브리핑을 발송해요. 초대 토큰(X-Panse-Inv) 전용, 비밀값은 응답/로그에 절대 노출하지 않아요.
//
//   GET    /api/notify/config  → 저장된 알림 규칙 조회(토큰·웹훅 URL은 마스킹)
//   PUT    /api/notify/config  → 채널·목표가·브리핑 규칙 저장 (동일 출처 검증, 180일 TTL)
//   DELETE /api/notify/config  → 알림 규칙·토큰 완전 삭제 (동일 출처 검증)
//   POST   /api/notify/test    → 현재 채널로 테스트 메시지 1건 즉시 발송 (동일 출처 검증, 60초 쿨다운)
//   notifyTick(event, env)     → Worker scheduled()에서 호출 (평일·개장일만 동작, 실패해도 절대 throw 안 함)

import { inviteRecord } from './kis.js';
import { KRX_DAYS } from './calendar.js';

const KST_MS = 9 * 3600e3;
const CFG_TTL_S = 180 * 86400;
const ST_TTL_S = 7 * 86400;
const SUBS_KEY = 'notify:subs';
const MAX_SUBS = 20;
const MAX_TARGETS = 30;
const MAX_WATCH = 50;
const CODE_RE = /^[0-9A-Z]{6}$/;
const TG_TOKEN_RE = /^\d{6,15}:[A-Za-z0-9_-]{20,80}$/;
const TG_CHAT_RE = /^-?\d{5,20}$/;
const ORIGINS = ['https://panse.pages.dev', 'https://korea-market-heatmap.ssslot.workers.dev'];
const DISCLAIMER = '투자 판단의 근거로 쓰지 마세요.';
const MINUS = '−';

let deps = {};
export function configureNotify(d) { deps = Object.assign({}, deps, d || {}); }

const out = (b, s = 200) => new Response(JSON.stringify(b), {
  status: s,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
});

function sameOriginMutation(request, url) {
  const o = request.headers.get('origin');
  const sfs = (request.headers.get('sec-fetch-site') || '').toLowerCase();
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') return false;
  if (!o) return true;
  if (ORIGINS.includes(o)) return true;
  return !!url && (url.hostname === 'localhost' || url.hostname === '127.0.0.1') && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
}

/** SSRF 방어: https:// 만 허용하고 로컬·사설망·메타데이터 호스트를 차단해요 */
export function validateWebhookUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 512) return null;
  let u;
  try { u = new URL(raw.trim()); } catch (e) { return null; }
  if (u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) return null;
  if (host === '[::1]' || host.startsWith('[fc') || host.startsWith('[fd') || host.startsWith('[fe80:')) return null;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) return null;
  }
  return u.href;
}

function maskSecret(s) {
  if (!s || typeof s !== 'string') return '';
  return s.length <= 6 ? '••••' : '••••' + s.slice(-4);
}

export function sanitizeConfig(raw, prev) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { err: '올바른 설정 형식이 아니에요' };
  const channel = raw.channel === 'webhook' ? 'webhook' : raw.channel === 'telegram' ? 'telegram' : null;
  if (!channel) return { err: '채널은 telegram 또는 webhook이어야 해요' };

  const enabled = raw.enabled !== false;
  const limitAlert = !!raw.limitAlert;
  const surgeAlert = !!raw.surgeAlert;
  const briefPre = !!raw.briefPre;
  const briefClose = !!raw.briefClose;

  let botToken = '', chatId = '', webhookUrl = '';
  if (channel === 'telegram') {
    const tokIn = typeof raw.botToken === 'string' ? raw.botToken.trim() : '';
    botToken = tokIn || (prev && prev.channel === 'telegram' ? prev.botToken : '');
    chatId = typeof raw.chatId === 'string' ? raw.chatId.trim() : String(raw.chatId || '').trim();
    if (!TG_TOKEN_RE.test(botToken)) return { err: '텔레그램 봇 토큰 형식이 올바르지 않아요' };
    if (!TG_CHAT_RE.test(chatId)) return { err: '텔레그램 채팅 ID 형식이 올바르지 않아요' };
  } else {
    const urlIn = typeof raw.webhookUrl === 'string' ? raw.webhookUrl.trim() : '';
    const candidate = urlIn || (prev && prev.channel === 'webhook' ? prev.webhookUrl : '');
    webhookUrl = validateWebhookUrl(candidate) || '';
    if (!webhookUrl) return { err: '웹훅은 외부 https:// 주소만 등록할 수 있어요' };
  }

  const targets = [];
  const seenT = new Set();
  for (const t of Array.isArray(raw.targets) ? raw.targets : []) {
    if (!t || typeof t !== 'object') continue;
    const code = String(t.code || '').trim().toUpperCase();
    const dir = t.dir === 'below' ? 'below' : t.dir === 'above' ? 'above' : null;
    const price = Math.round(+t.price);
    if (!CODE_RE.test(code) || !dir || !(price > 0) || !isFinite(price)) continue;
    const k = `${code}|${dir}|${price}`;
    if (seenT.has(k)) continue;
    seenT.add(k);
    targets.push({ code, name: String(t.name || code).slice(0, 24), dir, price });
    if (targets.length >= MAX_TARGETS) break;
  }

  const watchCodes = [];
  const seenW = new Set();
  for (const c of Array.isArray(raw.watchCodes) ? raw.watchCodes : []) {
    const code = String(c || '').trim().toUpperCase();
    if (!CODE_RE.test(code) || seenW.has(code)) continue;
    seenW.add(code);
    watchCodes.push(code);
    if (watchCodes.length >= MAX_WATCH) break;
  }

  return {
    cfg: {
      v: 1,
      channel,
      enabled,
      botToken,
      chatId,
      webhookUrl,
      targets,
      watchCodes,
      limitAlert,
      surgeAlert,
      briefPre,
      briefClose,
      updatedAt: new Date().toISOString(),
    },
  };
}

function publicView(cfg) {
  if (!cfg) return null;
  return {
    channel: cfg.channel,
    enabled: !!cfg.enabled,
    chatId: cfg.channel === 'telegram' ? cfg.chatId : '',
    hasSecret: cfg.channel === 'telegram' ? !!cfg.botToken : !!cfg.webhookUrl,
    secretHint: cfg.channel === 'telegram' ? maskSecret(cfg.botToken) : maskSecret(cfg.webhookUrl),
    targets: cfg.targets || [],
    watchCodes: cfg.watchCodes || [],
    limitAlert: !!cfg.limitAlert,
    surgeAlert: !!cfg.surgeAlert,
    briefPre: !!cfg.briefPre,
    briefClose: !!cfg.briefClose,
    updatedAt: cfg.updatedAt || null,
  };
}

const p2 = n => String(n).padStart(2, '0');
export function kstInfo(ms) {
  const k = new Date(ms + KST_MS);
  const y = k.getUTCFullYear(), mo = k.getUTCMonth() + 1, d = k.getUTCDate();
  const hh = k.getUTCHours(), mm = k.getUTCMinutes();
  return {
    day: `${y}-${p2(mo)}-${p2(d)}`,
    md: `${mo}/${d}`,
    wd: k.getUTCDay(),
    hm: hh * 100 + mm,
    hhmm: `${p2(hh)}:${p2(mm)}`,
  };
}
const isTradingWeekday = day => {
  const wd = new Date(day + 'T00:00:00Z').getUTCDay();
  if (wd === 0 || wd === 6) return false;
  const sp = KRX_DAYS[day];
  return !(sp && sp.kind === 'closed');
};

const fmtPct = v => (v == null || !isFinite(+v) ? '—' : (+v > 0 ? '+' : +v < 0 ? MINUS : '') + Math.abs(+v).toFixed(2) + '%');
const fmtNum = v => Math.round(+v).toLocaleString('ko-KR');
const fmtEok = v => {
  const n = +v || 0, a = Math.abs(n);
  if (a < 0.5) return '0억';
  return (n > 0 ? '+' : MINUS) + (a >= 10000 ? (a / 10000).toFixed(1) + '조' : Math.round(a).toLocaleString('ko-KR') + '억');
};

/** 순수 가격·급변·상하한가 알림 규칙 평가기 (하루 중복 · 30분 쿨다운 제어) */
export function evaluateNotifyRules(cfg, quoteMap, state, nowMs) {
  const events = [];
  if (!cfg || !cfg.enabled) return { events, nextState: state || {} };
  const k = kstInfo(nowMs);
  const st = state && state.day === k.day
    ? { day: k.day, fired: Object.assign({}, state.fired), prevR: Object.assign({}, state.prevR), cool: Object.assign({}, state.cool), brief: Object.assign({}, state.brief) }
    : { day: k.day, fired: {}, prevR: {}, cool: {}, brief: {} };
  const get = quoteMap instanceof Map ? (c => quoteMap.get(c)) : (c => quoteMap && quoteMap[c]);
  const COOL_MS = 30 * 60e3;

  // 1) 지정 목표가 도달 (하루 1회)
  for (const t of cfg.targets || []) {
    const q = get(t.code);
    if (!q || !(q.p > 0)) continue;
    const hit = t.dir === 'above' ? q.p >= t.price : q.p <= t.price;
    const fk = `tgt:${t.code}:${t.dir}:${t.price}`;
    if (hit && !st.fired[fk]) {
      st.fired[fk] = k.hhmm;
      events.push({
        kind: 'target',
        code: t.code,
        text: `[목표가] ${q.n || t.name} ${fmtNum(q.p)}원 (${fmtPct(q.r)}) — 설정가 ${fmtNum(t.price)}원 ${t.dir === 'above' ? '이상' : '이하'} 도달 (${k.hhmm} 기준)`,
      });
    }
  }

  // 2) 관심종목 상·하한가 & 3분 급변
  for (const code of cfg.watchCodes || []) {
    const q = get(code);
    if (!q || !(q.p > 0) || !isFinite(+q.r)) continue;
    if (cfg.limitAlert && (q.lim === 1 || q.lim === -1)) {
      const ck = `lim:${code}:${q.lim}`;
      if (!st.cool[ck] || nowMs - st.cool[ck] >= COOL_MS) {
        st.cool[ck] = nowMs;
        events.push({
          kind: 'limit',
          code,
          text: `[${q.lim === 1 ? '상한가' : '하한가'}] ${q.n || code} ${fmtNum(q.p)}원 (${fmtPct(q.r)}) (${k.hhmm} 기준)`,
        });
      }
    }
    const prev = st.prevR[code];
    st.prevR[code] = +q.r;
    if (cfg.surgeAlert && k.hm >= 903 && prev != null && Math.abs(+q.r - prev) >= 5.0) {
      const diff = +q.r - prev;
      const ck = `srg:${code}`;
      if (!st.cool[ck] || nowMs - st.cool[ck] >= COOL_MS) {
        st.cool[ck] = nowMs;
        events.push({
          kind: 'surge',
          code,
          text: `[급변] ${q.n || code} 단기 ${diff > 0 ? '+' : MINUS}${Math.abs(diff).toFixed(1)}%p 변동 · 현재 ${fmtNum(q.p)}원 (${fmtPct(q.r)}, ${k.hhmm} 기준)`,
        });
      }
    }
  }

  return { events, nextState: st };
}

/** 순수 장전 브리핑 메시지 생성기 (08:45 KST) */
export function buildPreBriefing({ md, us, fx, calEvents }) {
  const lines = [`[판세 장전 브리핑 · ${md} 08:45]`];
  if (Array.isArray(us) && us.length) {
    lines.push('• 미국: ' + us.slice(0, 3).map(x => `${x.name} ${fmtPct(x.r)}`).join(' · '));
  }
  if (fx && isFinite(+fx.value)) {
    lines.push(`• 원/달러: ${(+fx.value).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}원 (${fmtPct(fx.r)})`);
  }
  if (Array.isArray(calEvents) && calEvents.length) {
    lines.push('• 오늘 주요 일정:');
    for (const e of calEvents.slice(0, 3)) {
      lines.push(`  - ${e.t ? e.t + ' ' : ''}${e.title}`);
    }
  }
  lines.push(DISCLAIMER);
  return lines.join('\n');
}

/** 순수 마감 브리핑 메시지 생성기 (15:40 KST) */
export function buildCloseBriefing({ md, indices, breadth, flows, topSectors, watchQuotes }) {
  const lines = [`[판세 마감 브리핑 · ${md} 15:40]`];
  if (Array.isArray(indices) && indices.length) {
    lines.push('• 지수: ' + indices.map(x => `${x.name} ${(+x.v).toFixed(2)} (${fmtPct(x.r)})`).join(' · '));
  }
  if (breadth && breadth.up != null) {
    lines.push(`• 등락: 상승 ${breadth.up} · 보합 ${breadth.flat || 0} · 하락 ${breadth.dn}`);
  }
  if (flows && Array.isArray(flows.all)) {
    lines.push(`• 수급: 외국인 ${fmtEok(flows.all[0])} · 기관 ${fmtEok(flows.all[1])} · 개인 ${fmtEok(flows.all[2])}`);
  }
  if (Array.isArray(topSectors) && topSectors.length) {
    lines.push('• 주도 섹터: ' + topSectors.slice(0, 3).map(s => `${s.name} ${fmtPct(s.r)}`).join(' · '));
  }
  if (Array.isArray(watchQuotes) && watchQuotes.length) {
    lines.push('• 관심종목: ' + watchQuotes.slice(0, 5).map(q => `${q.n} ${fmtPct(q.r)}`).join(' · '));
  }
  lines.push(DISCLAIMER);
  return lines.join('\n');
}

/** 텔레그램 / 웹훅 채널 전송 (토큰·URL은 예외 메시지에 절대 포함하지 않아요) */
export async function deliverMessage(cfg, text) {
  if (!cfg || !text) return { ok: false, err: 'empty' };
  try {
    if (cfg.channel === 'telegram') {
      const r = await fetch(`https://api.telegram.org/bot${cfg.botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: cfg.chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(7000),
      });
      return r.ok ? { ok: true } : { ok: false, err: 'http ' + r.status };
    }
    if (cfg.channel === 'webhook') {
      const valid = validateWebhookUrl(cfg.webhookUrl);
      if (!valid) return { ok: false, err: 'bad_url' };
      // Discord(content) · Slack/범용(text) 모두 호환되는 JSON 본문
      const r = await fetch(valid, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, content: text }),
        signal: AbortSignal.timeout(7000),
      });
      return r.ok ? { ok: true } : { ok: false, err: 'http ' + r.status };
    }
  } catch (e) {
    return { ok: false, err: e && e.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
  return { ok: false, err: 'channel' };
}

let subsMem = { kv: null, at: 0, list: null };
async function getSubs(env, now) {
  if (subsMem.kv === env.REPLAY && subsMem.list && now - subsMem.at < 10 * 60e3) return subsMem.list;
  const x = await env.REPLAY.get(SUBS_KEY, 'json');
  const list = Array.isArray(x) ? x.filter(s => typeof s === 'string') : [];
  subsMem = { kv: env.REPLAY, at: now, list };
  return list;
}
async function registerSub(env, hash, add) {
  let subs = [];
  try { const x = await env.REPLAY.get(SUBS_KEY, 'json'); if (Array.isArray(x)) subs = x.filter(s => typeof s === 'string'); } catch (e) {}
  const set = new Set(subs);
  if (add) {
    if (!set.has(hash) && set.size >= MAX_SUBS) return false;
    set.add(hash);
  } else set.delete(hash);
  const next = [...set];
  await env.REPLAY.put(SUBS_KEY, JSON.stringify(next), { expirationTtl: CFG_TTL_S });
  subsMem = { kv: env.REPLAY, at: Date.now(), list: next };
  return true;
}

const testCool = new Map();

export async function notifyRoute(request, env, url) {
  env = env || {};
  if (!env.REPLAY) return out({ error: '저장소를 사용할 수 없어요' }, 503);
  const me = await inviteRecord(request, env);
  if (!me) return out({ error: 'forbidden' }, 403);

  const path = url.pathname, method = request.method;
  const cfgKey = 'notify:cfg:' + me.h;
  const stKey = 'notify:st:' + me.h;

  if (path === '/api/notify/config') {
    if (method === 'GET') {
      const cfg = await env.REPLAY.get(cfgKey, 'json');
      return out({ config: publicView(cfg) });
    }
    if (method === 'PUT') {
      if (!sameOriginMutation(request, url)) return out({ error: 'forbidden' }, 403);
      let raw;
      try { raw = await request.json(); } catch (e) { return out({ error: '올바른 JSON 형식이 아니에요' }, 400); }
      const prev = await env.REPLAY.get(cfgKey, 'json');
      const res = sanitizeConfig(raw, prev);
      if (res.err) return out({ error: res.err }, 400);
      const okSub = await registerSub(env, me.h, true);
      if (!okSub) return out({ error: '구독 슬롯 한도(20명)에 도달했어요' }, 429);
      await env.REPLAY.put(cfgKey, JSON.stringify(res.cfg), { expirationTtl: CFG_TTL_S });
      return out({ ok: true, config: publicView(res.cfg) });
    }
    if (method === 'DELETE') {
      if (!sameOriginMutation(request, url)) return out({ error: 'forbidden' }, 403);
      await Promise.all([env.REPLAY.delete(cfgKey), env.REPLAY.delete(stKey), registerSub(env, me.h, false)]);
      return out({ ok: true });
    }
    return out({ error: 'GET · PUT · DELETE만 돼요' }, 405);
  }

  if (path === '/api/notify/test') {
    if (method !== 'POST') return out({ error: 'POST만 돼요' }, 405);
    if (!sameOriginMutation(request, url)) return out({ error: 'forbidden' }, 403);
    const now = Date.now();
    if (testCool.has(me.h) && now - testCool.get(me.h) < 60e3) return out({ error: '테스트 발송은 1분에 한 번만 보낼 수 있어요' }, 429);
    const cfg = await env.REPLAY.get(cfgKey, 'json');
    if (!cfg) return out({ error: '먼저 알림 채널을 저장해 주세요' }, 400);
    testCool.set(me.h, now);
    const k = kstInfo(now);
    const sent = await deliverMessage(cfg, `[판세 알림 테스트] 연결이 정상이에요 (${k.day} ${k.hhmm} KST).\n${DISCLAIMER}`);
    if (!sent.ok) return out({ error: `전송에 실패했어요 (${sent.err})` }, 502);
    return out({ ok: true });
  }

  return out({ error: '없는 경로예요' }, 404);
}

/** Worker scheduled() 틱 — 평일·개장일 장전(08:45) · 장중(매 3분) · 마감(15:40)만 동작하며 절대 throw하지 않아요 */
export async function notifyTick(event, env) {
  try {
    if (!env || !env.REPLAY) return { skipped: 'nokv' };
    const now = (event && event.scheduledTime) || Date.now();
    const k = kstInfo(now);
    if (!isTradingWeekday(k.day)) return { skipped: 'holiday' };
    const isPre = k.hm === 845;
    const isClose = k.hm === 1540;
    // 장중 5분마다(:03, :08, :13, … — 5분 리플레이 격자와 어긋나게 분산해 부하 최소화)
    const isLiveCheck = k.hm >= 903 && k.hm <= 1528 && ((k.hm % 100) % 5 === 3);
    if (!isPre && !isClose && !isLiveCheck) return { skipped: 'window' };

    const subs = await getSubs(env, now);
    if (!subs.length) return { skipped: 'nosubs' };

    const cfgs = (await Promise.all(subs.map(async h => ({ h, cfg: await env.REPLAY.get('notify:cfg:' + h, 'json') }))))
      .filter(x => x.cfg && x.cfg.enabled);
    if (!cfgs.length) return { skipped: 'disabled' };

    let sent = 0;

    if (isPre && cfgs.some(x => x.cfg.briefPre)) {
      const mkt = deps.market ? await deps.market().catch(() => null) : null;
      const cal = deps.calendar ? await deps.calendar(k.day, env).catch(() => []) : [];
      const items = (mkt && Array.isArray(mkt.items)) ? mkt.items : [];
      const us = items.filter(x => x.key === 'SPX_F' || x.key === 'NDX_F').map(x => ({ name: x.name || x.key, r: x.ratio }));
      const fx = items.find(x => x.key === 'USDKRW');
      const msg = buildPreBriefing({ md: k.md, us, fx: fx ? { value: fx.value, r: fx.ratio } : null, calEvents: cal });
      for (const { h, cfg } of cfgs) {
        if (!cfg.briefPre) continue;
        const st = (await env.REPLAY.get('notify:st:' + h, 'json')) || { day: k.day, brief: {} };
        if (st.day === k.day && st.brief && st.brief.pre) continue;
        const r = await deliverMessage(cfg, msg);
        if (r.ok) {
          sent++;
          const next = st.day === k.day ? st : { day: k.day, fired: {}, prevR: {}, cool: {}, brief: {} };
          next.brief = Object.assign({}, next.brief, { pre: k.hhmm });
          await env.REPLAY.put('notify:st:' + h, JSON.stringify(next), { expirationTtl: ST_TTL_S });
        }
      }
      return { ok: true, mode: 'pre', sent };
    }

    if (isClose && cfgs.some(x => x.cfg.briefClose)) {
      const qData = deps.quotes ? await deps.quotes(env).catch(() => null) : null;
      const flData = deps.flows ? await deps.flows(env).catch(() => null) : null;
      const stocks = (qData && Array.isArray(qData.stocks)) ? qData.stocks : [];
      const idxObj = (qData && qData.index) || {};
      const indices = ['KOSPI', 'KOSDAQ'].filter(k2 => idxObj[k2]).map(k2 => ({ name: k2 === 'KOSPI' ? '코스피' : '코스닥', v: idxObj[k2].v, r: idxObj[k2].r }));
      let up = 0, flat = 0, dn = 0;
      const secAcc = new Map();
      const qMap = new Map();
      for (const s of stocks) {
        qMap.set(s.c, s);
        if (s.r > 0.005) up++; else if (s.r < -0.005) dn++; else flat++;
        if (s.s && s.s !== '기타' && s.cap > 0) {
          const a = secAcc.get(s.s) || [0, 0];
          a[0] += s.cap * s.r; a[1] += s.cap;
          secAcc.set(s.s, a);
        }
      }
      const topSectors = [...secAcc.entries()].map(([name, [w, c]]) => ({ name, r: w / c })).sort((a, b) => b.r - a.r).slice(0, 3);
      for (const { h, cfg } of cfgs) {
        if (!cfg.briefClose) continue;
        const st = (await env.REPLAY.get('notify:st:' + h, 'json')) || { day: k.day, brief: {} };
        if (st.day === k.day && st.brief && st.brief.close) continue;
        const watchQuotes = (cfg.watchCodes || []).map(c => qMap.get(c)).filter(Boolean);
        const msg = buildCloseBriefing({ md: k.md, indices, breadth: { up, flat, dn }, flows: flData, topSectors, watchQuotes });
        const r = await deliverMessage(cfg, msg);
        if (r.ok) {
          sent++;
          const next = st.day === k.day ? st : { day: k.day, fired: {}, prevR: {}, cool: {}, brief: {} };
          next.brief = Object.assign({}, next.brief, { close: k.hhmm });
          await env.REPLAY.put('notify:st:' + h, JSON.stringify(next), { expirationTtl: ST_TTL_S });
        }
      }
      return { ok: true, mode: 'close', sent };
    }

    if (isLiveCheck) {
      const active = cfgs.filter(x => (x.cfg.targets && x.cfg.targets.length) || ((x.cfg.limitAlert || x.cfg.surgeAlert) && x.cfg.watchCodes && x.cfg.watchCodes.length));
      if (!active.length) return { skipped: 'norules' };
      const qData = deps.quotes ? await deps.quotes(env).catch(() => null) : null;
      const stocks = (qData && Array.isArray(qData.stocks)) ? qData.stocks : [];
      if (!stocks.length) return { skipped: 'noquotes' };
      const qMap = new Map(stocks.map(s => [s.c, s]));
      for (const { h, cfg } of active) {
        const st = (await env.REPLAY.get('notify:st:' + h, 'json')) || null;
        const { events, nextState } = evaluateNotifyRules(cfg, qMap, st, now);
        if (events.length) {
          const msg = events.map(e => e.text).join('\n') + '\n' + DISCLAIMER;
          const r = await deliverMessage(cfg, msg);
          if (r.ok) sent++;
        }
        await env.REPLAY.put('notify:st:' + h, JSON.stringify(nextState), { expirationTtl: ST_TTL_S });
      }
      return { ok: true, mode: 'live', sent };
    }
    return { skipped: 'none' };
  } catch (e) {
    console.log('notifyTick error');
    return { ok: false };
  }
}
