/* 가격 알림 & 장전·마감 브리핑 (Phase 4-A, 로드맵 1번):
   ① 모든 사용자(서버 호출 0): 종목별 목표가(이상/이하) 지정(khm.targets) → 장중 도달 시 화면 안 말풍선 알림
   ② 초대 토큰 보유자(KH.inv.has()): 텔레그램 봇 또는 HTTPS 웹훅(디스코드·슬랙)으로 목표가 · 상/하한가 · 3분 ±5% 급변 ·
      장전(08:45)·마감(15:40) 브리핑 연동 (/api/notify/config, /api/notify/test) */
((root) => {
'use strict';

const STORAGE_KEY = 'khm.targets';
const FIRED_KEY = 'khm.targetsFired';
const MINUS = '−';

/**
 * 순수 로컬 목표가 판정기 (당일 1회만 알림)
 * @param {Array<{id:string,code:string,name:string,dir:'above'|'below',price:number}>} targets
 * @param {Map<string,{p:number,r?:number,n?:string}>|Record<string,{p:number,r?:number,n?:string}>} stockMap
 * @param {Record<string,string>} fired  id → 'YYYY-MM-DD'
 * @param {string} today  'YYYY-MM-DD'
 */
function evaluateLocalTargets(targets, stockMap, fired, today) {
  const get = stockMap instanceof Map ? (c => stockMap.get(c)) : (c => stockMap && stockMap[c]);
  const hits = [];
  const nextFired = Object.assign({}, fired || {});
  for (const t of Array.isArray(targets) ? targets : []) {
    if (!t || !t.id || !t.code || !(t.price > 0)) continue;
    if (nextFired[t.id] === today) continue;
    const s = get(t.code);
    if (!s || !(s.p > 0)) continue;
    const matched = t.dir === 'below' ? s.p <= t.price : s.p >= t.price;
    if (matched) {
      nextFired[t.id] = today;
      hits.push({
        id: t.id,
        code: t.code,
        name: s.n || t.name || t.code,
        dir: t.dir,
        targetPrice: t.price,
        price: s.p,
        r: isFinite(+s.r) ? +s.r : 0,
      });
    }
  }
  return { hits, nextFired };
}

function resolveTarget(input, picked, quotes) {
  const text = String(input || '').trim();
  if (!text) return null;
  if (picked && text === `${picked.n} (${picked.c})`) return quotes.get(picked.c) || null;
  return quotes.get(text.toUpperCase()) || [...quotes.values()].find(s => s.n === text) || null;
}

function normalizeTargets(list) {
  const out = [], seen = new Set();
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x !== 'object') continue;
    const code = String(x.code || '').trim().toUpperCase();
    const dir = x.dir === 'below' ? 'below' : 'above';
    const price = Math.round(+x.price);
    if (!/^[0-9A-Z]{6}$/.test(code) || !(price > 0) || !isFinite(price)) continue;
    const id = `${code}|${dir}|${price}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, code, name: String(x.name || code).slice(0, 24), dir, price });
    if (out.length >= 30) break;
  }
  return out;
}

const API = { evaluateLocalTargets, normalizeTargets, resolveTarget };
if (typeof module === 'object' && module && module.exports) module.exports = API;
if (!root || !root.KH || root.KHNotify) return;

/* ───────── 브라우저 UI ───────── */
const KH = root.KH;
const h = KH.h;
const LIVE = KH.MODE === 'live';
const NF0 = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
const fmtP = v => (v > 0 ? NF0.format(Math.round(v)) + '원' : '—');
const fmtPct = v => (v == null || !isFinite(v) ? '' : (v > 0 ? '+' : v < 0 ? MINUS : '') + Math.abs(v).toFixed(2) + '%');
const kstDay = () => new Date((typeof KH.now === 'function' ? KH.now() : Date.now()) + 9 * 3600e3).toISOString().slice(0, 10);
const hasInv = () => !!(LIVE && KH.inv && typeof KH.inv.has === 'function' && KH.inv.has());

const S = {
  targets: [],
  fired: {},
  log: [],
  dlg: null,
  body: null,
  opener: null,
  prefillCode: '',
  remote: null,
  remoteLoaded: false,
  remoteMsg: '',
  busy: false,
  form: { channel: 'telegram', chatId: '', botToken: '', webhookUrl: '', limitAlert: true, surgeAlert: true, briefPre: true, briefClose: true, enabled: true },
};

function loadLocal() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    S.targets = raw ? normalizeTargets(JSON.parse(raw)) : [];
  } catch (e) { S.targets = []; }
  try {
    const last = JSON.parse(localStorage.getItem(FIRED_KEY) || '{}');
    S.fired = Object.fromEntries(S.targets.filter(t => last[t.id] === kstDay()).map(t => [t.id, last[t.id]]));
  } catch (e) { S.fired = {}; }
}
function saveLocal() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(S.targets));
    S.warning = '';
  } catch (e) { S.warning = '기기에 저장하지 못했어요. 창을 닫으면 변경이 사라질 수 있어요.'; }
  document.dispatchEvent(new CustomEvent('kh:notify'));
}

function stockMap(list = KH.stocks()) {
  const m = new Map();
  for (const s of list) {
    const q = s && s.c && KH.quote(s.c);
    if (q) m.set(s.c, q);
  }
  return m;
}

function checkTargets() {
  if (!S.targets.length || !KH.priceLive()) return;
  const today = kstDay();
  const quotes = stockMap(S.targets.map(t => ({ c: t.code })));
  // A fallback KRX close is not a live NXT trade.
  for (const [code, q] of quotes) {
    if (q.venue === 'KRX' && KH.marketStatus()[q.m === 'Q' ? 'KOSDAQ' : 'KOSPI'] !== 'OPEN') quotes.delete(code);
  }
  const { hits, nextFired } = evaluateLocalTargets(S.targets, quotes, S.fired, today);
  S.fired = nextFired;
  if (!hits.length) return;
  try { localStorage.setItem(FIRED_KEY, JSON.stringify(S.fired)); } catch (e) { /* keep this tab's deduplication */ }
  for (const hit of hits) {
    const line = `${hit.name} ${fmtP(hit.price)} (${hit.dir === 'below' ? '이하' : '이상'} 목표가 ${fmtP(hit.targetPrice)} 도달)`;
    S.log.unshift({ at: new Date().toISOString(), text: line, code: hit.code });
    if (S.log.length > 20) S.log.length = 20;
  }
  if (KH.ui && KH.ui.bubble) {
    const msg = hits.length === 1
      ? `목표가 도달 · ${hits[0].name} ${fmtP(hits[0].price)} (${fmtPct(hits[0].r)})`
      : `목표가 ${hits.length}종목 도달 · ${hits[0].name} 외 ${hits.length - 1}건`;
    KH.ui.bubble(msg);
  }
  if (S.dlg?.open && !S.body.contains(document.activeElement)) renderDlg();
}

async function fetchRemote() {
  if (!hasInv()) return;
  try {
    const r = await KH.inv.fetch('api/notify/config');
    if (r.ok) {
      const j = await r.json();
      S.remote = j.config || null;
      if (S.remote) {
        S.form = {
          channel: S.remote.channel || 'telegram',
          chatId: S.remote.chatId || '',
          botToken: '',
          webhookUrl: '',
          limitAlert: !!S.remote.limitAlert,
          surgeAlert: !!S.remote.surgeAlert,
          briefPre: !!S.remote.briefPre,
          briefClose: !!S.remote.briefClose,
          enabled: S.remote.enabled !== false,
        };
      }
    }
  } catch (e) {}
  S.remoteLoaded = true;
  if (S.dlg && S.dlg.open) renderDlg();
}

async function saveRemote() {
  if (!hasInv() || S.busy) return;
  S.busy = true; S.remoteMsg = '저장하는 중…'; renderDlg();
  try {
    const watchCodes = KH.watch && typeof KH.watch.codes === 'function' ? KH.watch.codes() : [];
    const payload = {
      channel: S.form.channel,
      enabled: S.form.enabled,
      chatId: S.form.chatId,
      botToken: S.form.botToken || undefined,
      webhookUrl: S.form.webhookUrl || undefined,
      limitAlert: S.form.limitAlert,
      surgeAlert: S.form.surgeAlert,
      briefPre: S.form.briefPre,
      briefClose: S.form.briefClose,
      targets: S.targets.map(t => ({ code: t.code, name: t.name, dir: t.dir, price: t.price })),
      watchCodes,
    };
    const r = await KH.inv.fetch('api/notify/config', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { S.remoteMsg = j.error || '저장에 실패했어요.'; }
    else {
      S.remote = j.config || null;
      S.form.botToken = '';
      S.form.webhookUrl = '';
      S.remoteMsg = '알림 · 브리핑 설정을 저장했어요.';
    }
  } catch (e) {
    S.remoteMsg = '네트워크 오류로 저장하지 못했어요.';
  } finally {
    S.busy = false; renderDlg();
  }
}

async function sendTest() {
  if (!hasInv() || S.busy) return;
  S.busy = true; S.remoteMsg = '테스트 메시지를 보내는 중…'; renderDlg();
  try {
    const r = await KH.inv.fetch('api/notify/test', { method: 'POST' });
    const j = await r.json().catch(() => ({}));
    S.remoteMsg = r.ok ? '테스트 메시지를 보냈어요. 수신함을 확인해 주세요.' : (j.error || '테스트 발송에 실패했어요.');
  } catch (e) {
    S.remoteMsg = '네트워크 오류로 전송하지 못했어요.';
  } finally {
    S.busy = false; renderDlg();
  }
}

async function clearRemote() {
  if (!hasInv() || S.busy) return;
  S.busy = true; S.remoteMsg = '설정을 지우는 중…'; renderDlg();
  try {
    const r = await KH.inv.fetch('api/notify/config', { method: 'DELETE' });
    if (r.ok) { S.remote = null; S.remoteMsg = '서버 알림 설정과 토큰을 삭제했어요.'; }
    else S.remoteMsg = '삭제하지 못했어요.';
  } catch (e) {
    S.remoteMsg = '네트워크 오류가 발생했어요.';
  } finally {
    S.busy = false; renderDlg();
  }
}

function renderLocalSection() {
  const m = stockMap();
  if (S.prefillCode && !m.has(S.prefillCode)) {
    const q = KH.quote(S.prefillCode);
    if (q) m.set(q.c, q);
  }
  const pre = S.prefillCode ? m.get(S.prefillCode) : null;
  let picked = pre ? { c: pre.c, n: pre.n, p: pre.p } : null;
  let dir = 'above';
  let composing = false;

  const qIn = h('input', {
    type: 'text', class: 'nt-in', placeholder: '종목명 또는 코드 검색',
    value: picked ? `${picked.n} (${picked.c})` : '',
    'aria-label': '알림 종목 검색',
  });
  const sug = h('div', { class: 'nt-sug', hidden: true });
  const message = h('p', { class: 'nt-desc', role: 'alert', hidden: !S.warning, text: S.warning || '' });
  const pIn = h('input', {
    type: 'number', class: 'nt-in num', placeholder: '목표가 (원)', inputmode: 'numeric', min: '1', step: '100',
    value: picked && picked.p > 0 ? String(Math.round(picked.p)) : '',
    'aria-label': '목표가',
  });
  const dirBtns = h('div', { class: 'nt-seg', role: 'group', 'aria-label': '도달 조건' },
    [['above', '이상'], ['below', '이하']].map(([k, lb]) =>
      h('button', {
        type: 'button', class: 'nt-tab', 'aria-pressed': String(dir === k),
        onclick: e => {
          dir = k;
          for (const b of e.currentTarget.parentElement.children) b.setAttribute('aria-pressed', String(b === e.currentTarget));
        },
      }, lb)));

  const updateSug = () => {
    if (picked && pIn.value === String(Math.round(picked.p))) pIn.value = '';
    picked = null;
    if (!S.warning) message.hidden = true;
    if (composing) return;
    const kw = qIn.value.trim().toLowerCase();
    if (!kw) { sug.hidden = true; sug.replaceChildren(); return; }
    const hits = [];
    for (const s of m.values()) {
      if (s.n.toLowerCase().includes(kw) || s.c.toLowerCase().includes(kw)) {
        hits.push(s);
        if (hits.length >= 6) break;
      }
    }
    if (!hits.length) { sug.hidden = true; sug.replaceChildren(); return; }
    sug.replaceChildren(...hits.map(s =>
      h('button', {
        type: 'button', class: 'nt-srow',
        onclick: () => {
          picked = s;
          qIn.value = `${s.n} (${s.c})`;
          if (s.p > 0) pIn.value = String(Math.round(s.p));
          sug.hidden = true;
          pIn.focus();
          pIn.select();
        },
      }, h('b', { text: s.n }), h('span', { class: 'num', text: `${s.c} · ${fmtP(s.p)}` }))));
    sug.hidden = false;
  };
  qIn.addEventListener('compositionstart', () => { composing = true; sug.hidden = true; });
  qIn.addEventListener('compositionend', () => { composing = false; updateSug(); });
  qIn.addEventListener('input', updateSug);
  const hideSug = e => { if (e.relatedTarget !== qIn && !sug.contains(e.relatedTarget)) sug.hidden = true; };
  qIn.addEventListener('blur', hideSug);
  sug.addEventListener('focusout', hideSug);
  qIn.addEventListener('keydown', e => {
    if (e.isComposing || composing || sug.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); sug.hidden = true; }
    if (e.key === 'ArrowDown') { e.preventDefault(); sug.querySelector('button')?.focus(); }
  });
  const warn = (input, text) => {
    message.textContent = text;
    message.hidden = false;
    input.focus();
  };

  const addBtn = h('button', {
    type: 'button', class: 'nt-btn', 'data-on': '1',
    onclick: () => {
      const stock = resolveTarget(qIn.value, picked, m);
      const price = Math.round(+pIn.value);
      if (!stock) return warn(qIn, '목록에서 종목을 선택하거나 정확한 이름 또는 코드를 입력해 주세요.');
      if (!(price > 0)) return warn(pIn, '목표가를 0보다 크게 입력해 주세요.');
      const next = normalizeTargets(S.targets.concat([{ code: stock.c, name: stock.n, dir, price }]));
      if (next.length === S.targets.length) return warn(pIn, S.targets.length >= 30 ? '목표가는 30개까지 저장할 수 있어요.' : '같은 목표가가 이미 있어요.');
      S.targets = next;
      S.prefillCode = '';
      saveLocal();
      checkTargets();
      renderDlg();
      S.body.querySelector('.nt-row:last-child')?.focus();
    },
  }, '목표가 추가');

  const today = kstDay();
  const list = S.targets.length
    ? h('div', { class: 'nt-list' }, S.targets.map(t => {
        const cur = m.get(t.code);
        const hit = S.fired[t.id] === today;
        return h('div', { class: 'nt-row', tabindex: '-1' },
          h('div', { class: 'nt-rl' },
            h('b', { class: 'nt-rnm', text: t.name }),
            h('span', { class: 'nt-rsub num', text: `${fmtP(t.price)} ${t.dir === 'below' ? '이하' : '이상'}${cur ? ` · 현재 ${fmtP(cur.p)}` : ''}${hit ? ' · 도달함' : ''}` })),
          h('button', {
            type: 'button', class: 'nt-del', 'aria-label': `${t.name} 목표가 삭제`,
            onclick: () => { S.targets = S.targets.filter(x => x.id !== t.id); saveLocal(); renderDlg(); },
          }, '삭제'));
      }))
    : h('p', { class: 'nt-empty', text: '설정한 목표가가 아직 없어요. 장중에 도달하면 화면 말풍선으로 알려 드려요.' });

  return h('section', { class: 'nt-sec' },
    h('h3', { class: 'nt-sttl', text: '목표가 알림 (이 기기)' }),
    h('p', { class: 'nt-desc', text: `지도와 같은 ${{ krx: 'KRX', nxt: 'NXT', int: '통합' }[KH.basis()]} 기준이에요. 화면을 열어 둔 동안 장중에 알려 드려요.` }),
    h('div', { class: 'nt-form' },
      h('div', { class: 'nt-qwrap' }, qIn, sug),
      h('div', { class: 'nt-frow' }, pIn, dirBtns, addBtn)),
    message, list);
}

function renderRemoteSection() {
  if (!hasInv()) return null;
  const f = S.form;
  const chSeg = h('div', { class: 'nt-seg', role: 'group', 'aria-label': '외부 알림 채널' },
    [['telegram', '텔레그램 봇'], ['webhook', 'HTTPS 웹훅']].map(([k, lb]) =>
      h('button', { type: 'button', class: 'nt-tab', 'aria-pressed': String(f.channel === k), onclick: () => { f.channel = k; renderDlg(); } }, lb)));

  const fields = f.channel === 'telegram'
    ? [
        h('input', {
          type: 'password', class: 'nt-in', autocomplete: 'off',
          placeholder: S.remote && S.remote.channel === 'telegram' && S.remote.hasSecret ? `봇 토큰 저장됨 (${S.remote.secretHint}) — 바꿀 때만 입력` : '텔레그램 봇 토큰 (123456:ABC...)',
          value: f.botToken, oninput: e => { f.botToken = e.target.value; },
        }),
        h('input', {
          type: 'text', class: 'nt-in num', autocomplete: 'off', placeholder: '채팅 ID (예: 123456789)',
          value: f.chatId, oninput: e => { f.chatId = e.target.value; },
        }),
      ]
    : [
        h('input', {
          type: 'url', class: 'nt-in', autocomplete: 'off',
          placeholder: S.remote && S.remote.channel === 'webhook' && S.remote.hasSecret ? `웹훅 저장됨 (${S.remote.secretHint}) — 바꿀 때만 입력` : 'https://discord.com/api/webhooks/... 또는 슬랙 웹훅',
          value: f.webhookUrl, oninput: e => { f.webhookUrl = e.target.value; },
        }),
      ];

  const chk = (key, label) => h('label', { class: 'nt-chk' },
    h('input', { type: 'checkbox', checked: f[key] ? 'checked' : null, onchange: e => { f[key] = e.target.checked; } }),
    h('span', { text: label }));

  const actions = h('div', { class: 'nt-acts' },
    h('button', { type: 'button', class: 'nt-btn', 'data-on': '1', disabled: S.busy ? 'disabled' : null, onclick: saveRemote }, '저장 · 동기화'),
    h('button', { type: 'button', class: 'nt-btn', disabled: (S.busy || !S.remote) ? 'disabled' : null, onclick: sendTest }, '테스트 발송'),
    S.remote ? h('button', { type: 'button', class: 'nt-del', disabled: S.busy ? 'disabled' : null, onclick: clearRemote }, '연동 해제') : null);

  return h('section', { class: 'nt-sec' },
    h('h3', { class: 'nt-sttl', text: '외부 알림 · 장전/마감 브리핑 (초대 전용)' }),
    h('p', { class: 'nt-desc', text: '설정한 목표가와 관심종목을 서버에 반영해 장중 5분마다 점검하고, 평일 개장일에 장전(08:45) · 마감(15:40) 브리핑을 보내 드려요.' }),
    chSeg,
    h('div', { class: 'nt-fields' }, ...fields),
    h('div', { class: 'nt-chks' },
      chk('briefPre', '장전 브리핑 (08:45)'),
      chk('briefClose', '마감 브리핑 (15:40)'),
      chk('limitAlert', '관심종목 상·하한가'),
      chk('surgeAlert', '관심종목 3분 ±5% 급변')),
    actions,
    S.remoteMsg ? h('p', { class: 'nt-msg', role: 'status', text: S.remoteMsg }) : null);
}

function renderDlg() {
  if (!S.body) return;
  const kids = [renderLocalSection()];
  const rem = renderRemoteSection();
  if (rem) kids.push(rem);
  kids.push(h('p', { class: 'nt-foot', text: '알림은 사실 전달용이며 투자 판단의 근거로 쓰지 마세요.' }));
  S.body.replaceChildren(...kids);
}

function ensureDlg() {
  if (S.dlg) return S.dlg;
  const closeBtn = h('button', { type: 'button', class: 'nt-x', 'aria-label': '닫기', onclick: close }, '✕');
  const hd = h('div', { class: 'nt-hd' },
    h('h2', { class: 'nt-ttl', id: 'nt-ttl', text: '가격 알림 · 브리핑' }),
    closeBtn);
  S.body = h('div', { class: 'nt-body' });
  S.dlg = h('dialog', { class: 'nt-dlg', 'aria-labelledby': 'nt-ttl' }, hd, S.body);
  S.dlg.addEventListener('click', e => { if (e.target === S.dlg) close(); });
  S.dlg.addEventListener('close', () => {
    if (S.opener && S.opener.isConnected) { try { S.opener.focus({ preventScroll: true }); } catch (e) {} }
    S.opener = null;
  });
  document.body.appendChild(S.dlg);
  return S.dlg;
}

function open(code, opener) {
  S.opener = opener || document.activeElement;
  S.prefillCode = typeof code === 'string' ? code : '';
  S.remoteMsg = '';
  const dlg = ensureDlg();
  if (!dlg.open) {
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }
  renderDlg();
  if (hasInv() && !S.remoteLoaded) fetchRemote();
}

function close() {
  if (!S.dlg || !S.dlg.open) return;
  if (typeof S.dlg.close === 'function') S.dlg.close();
  else S.dlg.removeAttribute('open');
}

/** 종목 상세 페이지 빠른 목표가 알림 칩 */
function stockChip(code) {
  const cnt = S.targets.filter(t => t.code === code).length;
  return h('button', {
    type: 'button', class: 'nt-chip', 'data-on': cnt ? '1' : null,
    onclick: e => open(code, e.currentTarget),
  }, cnt ? `목표가 알림 ${cnt}건` : '+ 목표가 알림');
}

function iconSvg(pathD) {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = pathD;
  return s;
}

function mountButtons() {
  const bar = document.getElementById('extras-tools');
  if (bar && !bar.querySelector('.nt-open')) {
    bar.appendChild(h('button', {
      type: 'button', class: 'nt-open', 'aria-label': '가격 알림 · 브리핑 설정', title: '목표가 알림 · 장전/마감 브리핑 설정',
      onclick: e => open('', e.currentTarget),
    }, iconSvg('<path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>'),
    h('span', { class: 'nt-l', text: '알림' })));
  }
}

loadLocal();
mountButtons();
document.addEventListener('kh:render', mountButtons);
document.addEventListener('kh:data', checkTargets);
document.addEventListener('kh:inv', () => { S.remoteLoaded = false; S.remote = null; if (S.dlg && S.dlg.open) { renderDlg(); if (hasInv()) fetchRemote(); } });

root.KHNotify = {
  open,
  close,
  targets: () => S.targets.slice(),
  log: () => S.log.slice(),
  stockChip,
  evaluateLocalTargets,
  normalizeTargets,
};
})(typeof window !== 'undefined' ? window : globalThis);
