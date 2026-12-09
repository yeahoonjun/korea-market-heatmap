/* ④ 화면 안 알림 (AGENTS §3-37 ④ B안): 관심종목(기본) · 지도 종목(설정)의 상 · 하한가 도달 / 풀림 / 근접(2% 안) +
   관심종목 3분 안 ±5% 급변("3분 사이 +6.2%", 사실만). 순수 규칙 평가기(createEvaluator)를 분리해 추후 알림 채널(로드맵 5번)과 공유해요.
   VI는 공개 실시간 원천이 없어 보류(§3-37 ④). */
((root) => {
'use strict';

const KST = 9 * 3600e3;
const NEAR_PCT = 0.02;         // 상 · 하한가 2% 근접
const SURGE_WIN_MS = 180e3;    // 3분 창
const SURGE_MIN_AGE = 15e3;    // 최소 15초 이상 지난 표본과 비교
const SURGE_PCT = 5.0;         // 3분 내 ±5%p 이상
const COOLDOWN_MS = 5 * 60e3;  // 근접 · 급변 재알림 쿨다운 5분
const MINUS = '−';

/** KRX 통합 호가 단위 (2023.01.25 개정 이후 현행) */
function krxTick(price) {
  const p = +price;
  if (!(p > 0)) return 1;
  if (p < 2000) return 1;
  if (p < 5000) return 5;
  if (p < 20000) return 10;
  if (p < 50000) return 50;
  if (p < 200000) return 100;
  if (p < 500000) return 500;
  return 1000;
}

/** 기준가(전일 종가) → 상한가(+1, 호가 내림) · 하한가(-1, 호가 올림) */
function limitPrice(base, dir) {
  const b = +base;
  if (!(b > 0)) return null;
  const raw = b * (dir > 0 ? 1.3 : 0.7);
  const t = krxTick(raw);
  return dir > 0 ? Math.floor(raw / t) * t : Math.ceil(raw / t) * t;
}

function kstClock(ms) {
  const d = new Date(ms + KST);
  const hh = d.getUTCHours(), mm = d.getUTCMinutes(), ss = d.getUTCSeconds();
  return {
    hh, mm, ss,
    hm: hh * 100 + mm,
    hms: `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`,
  };
}

function fmtSigned(v) {
  return (v > 0 ? '+' : v < 0 ? MINUS : '') + Math.abs(v).toFixed(1) + '%';
}

/**
 * 순수 알림 평가기: 각 시세 갱신(tick)마다 이전 상태 · 3분 이력 · 쿨다운을 비교해 발생한 알림 목록을 반환해요.
 * @param {object} [opts]
 */
function createEvaluator(opts) {
  const o = opts || {};
  const cooldownMs = isFinite(+o.cooldownMs) ? +o.cooldownMs : COOLDOWN_MS;
  const surgeWinMs = isFinite(+o.surgeWinMs) ? +o.surgeWinMs : SURGE_WIN_MS;
  const surgeMinAge = isFinite(+o.surgeMinAge) ? +o.surgeMinAge : SURGE_MIN_AGE;
  const surgePct = isFinite(+o.surgePct) ? +o.surgePct : SURGE_PCT;
  const prev = new Map();     // code → { lim, p, r }
  const hist = new Map();     // code → Array<[ms, r]>
  const cool = new Map();     // `${code}|${type}` → lastFireMs
  let seeded = false;

  const canFire = (code, type, now) => {
    const k = `${code}|${type}`;
    const last = cool.get(k);
    if (last != null && now - last < cooldownMs) return false;
    cool.set(k, now);
    return true;
  };

  function reset() {
    prev.clear();
    hist.clear();
    cool.clear();
    seeded = false;
  }

  /**
   * @param {Array<{c:string,n?:string,p:number,d:number,r:number,lim?:number,limf?:number}>} stocks
   * @param {{ now: number, mode: 'watch'|'map'|'off', watchSet?: Set<string>, isOpen?: boolean }} ctx
   */
  function evaluate(stocks, ctx) {
    const c = ctx || {};
    const now = isFinite(+c.now) ? +c.now : Date.now();
    const mode = c.mode || 'watch';
    const watchSet = c.watchSet instanceof Set ? c.watchSet : new Set();
    const isOpen = c.isOpen !== false;
    if (mode === 'off' || !isOpen || !Array.isArray(stocks) || !stocks.length) return [];

    const clk = kstClock(now);
    const out = [];
    const first = !seeded;
    seeded = true;

    for (const s of stocks) {
      if (!s || !s.c) continue;
      const code = String(s.c);
      const p = +s.p, d = +s.d, r = +s.r;
      if (!(p > 0) || !isFinite(r)) continue;
      const lim = s.limf === 1 || s.limf === -1 ? s.limf : s.lim === 1 || s.lim === -1 ? s.lim : 0;
      const was = prev.get(code);
      prev.set(code, { lim, p, r });

      const inWatch = watchSet.has(code);
      const trackLim = mode === 'map' || inWatch;

      // 3분 이력 기록 (관심종목만 유지해 메모리 절약)
      if (inWatch) {
        let arr = hist.get(code);
        if (!arr) hist.set(code, arr = []);
        arr.push([now, r]);
        while (arr.length > 1 && now - arr[0][0] > surgeWinMs + 10e3) arr.shift();
      } else if (hist.has(code)) {
        hist.delete(code);
      }

      if (first || !was) continue;

      const name = String(s.n || code);
      // 1) 상 · 하한가 도달 / 풀림
      if (trackLim) {
        if (was.lim !== 1 && lim === 1) {
          out.push({ code, name, type: 'lim_hit', dir: 1, short: '상한가 도달', text: `상한가 도달 (${fmtSigned(r)})`, time: clk.hms, now });
        } else if (was.lim !== -1 && lim === -1) {
          out.push({ code, name, type: 'lim_hit', dir: -1, short: '하한가 도달', text: `하한가 도달 (${fmtSigned(r)})`, time: clk.hms, now });
        } else if (was.lim === 1 && lim !== 1) {
          out.push({ code, name, type: 'lim_off', dir: 0, short: '상한가 풀림', text: `상한가 풀림 (${fmtSigned(r)})`, time: clk.hms, now });
        } else if (was.lim === -1 && lim !== -1) {
          out.push({ code, name, type: 'lim_off', dir: 0, short: '하한가 풀림', text: `하한가 풀림 (${fmtSigned(r)})`, time: clk.hms, now });
        } else if (lim === 0 && isFinite(d)) {
          // 2) 상 · 하한가 근접 (2% 안)
          const base = p - d;
          if (base > 0) {
            const ul = limitPrice(base, 1), ll = limitPrice(base, -1);
            if (ul && p < ul && r >= 25 && (ul - p) / base <= NEAR_PCT && canFire(code, 'near_up', now)) {
              out.push({ code, name, type: 'lim_near', dir: 1, short: '상한가 근접', text: `상한가 근접 (${fmtSigned(r)})`, time: clk.hms, now });
            } else if (ll && p > ll && r <= -25 && (p - ll) / base <= NEAR_PCT && canFire(code, 'near_dn', now)) {
              out.push({ code, name, type: 'lim_near', dir: -1, short: '하한가 근접', text: `하한가 근접 (${fmtSigned(r)})`, time: clk.hms, now });
            }
          }
        }
      }

      // 3) 관심종목 3분 안 ±5% 급변 (09:00~09:03 장초반 동시호가 오탐 방지 가드)
      if (inWatch && clk.hm >= 903) {
        const arr = hist.get(code);
        if (arr && arr.length >= 2) {
          const basePt = arr[0];
          const age = now - basePt[0];
          if (age >= surgeMinAge && age <= surgeWinMs + 10e3) {
            const diff = r - basePt[1];
            if (Math.abs(diff) >= surgePct && canFire(code, diff > 0 ? 'surge_up' : 'surge_dn', now)) {
              const sTxt = fmtSigned(diff);
              out.push({ code, name, type: 'surge_3m', dir: diff > 0 ? 1 : -1, short: `3분 ${sTxt}`, text: `3분 사이 ${sTxt} (현재 ${fmtSigned(r)})`, time: clk.hms, now });
            }
          }
        }
      }
    }
    return out;
  }

  return { evaluate, reset };
}

const API = { krxTick, limitPrice, createEvaluator };
if (typeof module === 'object' && module && module.exports) module.exports = API;
if (!root || !root.KH || root.KHAlerts) return;

/* ───────── 브라우저 런타임 (말풍선 UI · 설정 · 요약 카드 기록 연동) ───────── */
const KH = root.KH;
const h = KH.h;
const LIVE = KH.MODE === 'live';
const MAX_LOG = 50;
const AUTO_HIDE_MS = 6500;

const S = {
  mode: 'watch',
  ev: createEvaluator(),
  log: [],
  host: null,
  toast: null,
  timer: 0,
  paused: false,
};

function isRegularOpen() {
  if (!LIVE) return false;
  if (typeof KH.replay === 'function' && KH.replay()) return false;
  const ms = typeof KH.marketStatus === 'function' ? KH.marketStatus() : {};
  const vals = Object.values(ms || {});
  if (vals.length) return vals.some(v => v === 'OPEN');
  const now = typeof KH.now === 'function' ? KH.now() : Date.now();
  const d = new Date(now + KST), wd = d.getUTCDay(), hm = d.getUTCHours() * 100 + d.getUTCMinutes();
  return wd >= 1 && wd <= 5 && hm >= 900 && hm <= 1530;
}

function ensureHost() {
  if (S.host) return S.host;
  S.host = h('div', { class: 'ka-host', role: 'region', 'aria-label': '실시간 화면 알림', 'aria-live': 'polite' });
  document.body.append(S.host);
  return S.host;
}

function hideToast() {
  clearTimeout(S.timer); S.timer = 0;
  if (!S.toast) return;
  const el = S.toast;
  S.toast = null;
  el.classList.remove('on');
  setTimeout(() => el.remove(), 300);
}

function armHide() {
  clearTimeout(S.timer);
  if (S.paused || !S.toast) return;
  S.timer = setTimeout(hideToast, AUTO_HIDE_MS);
}

function showBatch(events) {
  if (!events.length) return;
  ensureHost();
  hideToast();
  const one = events.length === 1 ? events[0] : null;
  const head = one ? one.name : `${events[0].short} 등 ${events.length}건`;
  const stTxt = one ? one.text : `${events[0].name} 외 ${events.length - 1}종목`;
  const dirCls = one ? (one.dir > 0 ? 'up' : one.dir < 0 ? 'dn' : 'flat') : (events[0].dir > 0 ? 'up' : events[0].dir < 0 ? 'dn' : 'flat');
  const timeTxt = `${events[0].time} 기준`;

  const go = h('button', {
    type: 'button', class: 'ka-go',
    onclick: ev => {
      hideToast();
      if (one && typeof KH.quick === 'function') KH.quick(one.code, ev.currentTarget);
      else {
        const sm = document.getElementById('summary');
        if (sm) sm.scrollIntoView({ behavior: 'smooth', block: 'center' });
        else if (typeof KH.quick === 'function') KH.quick(events[0].code, ev.currentTarget);
      }
    },
  },
    h('span', { class: 'ka-top' },
      h('span', { class: 'ka-nm', text: head }),
      h('span', { class: 'ka-st ' + dirCls, text: stTxt })),
    h('span', { class: 'ka-sub', text: `${timeTxt} · 누르면 확인해요` }));

  const x = h('button', { type: 'button', class: 'ka-x', 'aria-label': '알림 닫기', onclick: hideToast, text: '×' });
  const el = h('div', { class: 'ka-toast' }, go, x);
  el.addEventListener('pointerenter', () => { S.paused = true; clearTimeout(S.timer); });
  el.addEventListener('pointerleave', () => { S.paused = false; armHide(); });
  el.addEventListener('focusin', () => { S.paused = true; clearTimeout(S.timer); });
  el.addEventListener('focusout', () => { S.paused = false; armHide(); });
  S.toast = el;
  S.host.append(el);
  requestAnimationFrame(() => el.classList.add('on'));
  if (KH.ui && typeof KH.ui.live === 'function') KH.ui.live(`${head} ${stTxt}, ${timeTxt}`);
  armHide();
}

function onData() {
  if (S.mode === 'off' || !isRegularOpen()) return;
  const stocks = typeof KH.stocks === 'function' ? KH.stocks() : [];
  if (!stocks.length) return;
  const watchList = KH.watch && typeof KH.watch.list === 'function' ? KH.watch.list() : [];
  const now = typeof KH.now === 'function' ? KH.now() : Date.now();
  const fired = S.ev.evaluate(stocks, { now, mode: S.mode, watchSet: new Set(watchList.map(String)), isOpen: true });
  if (!fired.length) return;
  for (const item of fired) S.log.unshift(item);
  if (S.log.length > MAX_LOG) S.log.length = MAX_LOG;
  showBatch(fired);
  document.dispatchEvent(new CustomEvent('kh:screenalerts', { detail: { fired } }));
}

if (LIVE && typeof KH.addSetting === 'function') {
  KH.addSetting({
    key: 'screenAlert', label: '화면 알림', default: 'watch',
    options: [{ v: 'watch', label: '관심종목' }, { v: 'map', label: '지도 전체' }, { v: 'off', label: '끔' }],
    hint: '장중 상 · 하한가 도달 · 풀림 · 근접(2% 안)과 관심종목 3분 ±5% 급변을 화면에 알려 줘요.',
    onChange: v => { S.mode = v === 'map' || v === 'off' ? v : 'watch'; if (S.mode === 'off') hideToast(); },
  });
}

if (LIVE) {
  document.addEventListener('kh:data', onData);
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && S.toast) hideToast(); });
}

root.KHAlerts = Object.assign({
  log: () => S.log.slice(),
  mode: () => S.mode,
  dismiss: hideToast,
  reset: () => { S.ev.reset(); S.log.length = 0; hideToast(); },
}, API);
})(typeof window !== 'undefined' ? window : null);
