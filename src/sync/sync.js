/* E2EE 암호화 동기화 · 백업 (Phase 3, 로드맵 §3-23b):
   브라우저 Web Crypto API(PBKDF2-SHA256 120,000회 + AES-256-GCM)로 기기 안에서만 암호화·복호화해요.
   서버(/api/sync/drop · /api/sync/vault)에는 암호문 봉투만 올라가며 평문 관심종목 · 보유 종목 · 메모는 절대 나가지 않아요.
   순수 암호화/병합 엔진(encryptPayload · decryptPayload · mergePayloads · makePassphrase)을 UMD로 내보내 Node 단위 테스트를 지원해요. */
((root) => {
'use strict';

const PBKDF2_ITER = 120000;
const KEYS = { watch: 'khm.watchGroups', holdings: 'khm.portfolio', notes: 'khm.notes' };

function getCrypto() {
  const c = (root && root.crypto) || (typeof globalThis !== 'undefined' && globalThis.crypto);
  if (!c || !c.subtle) throw new Error('이 환경은 Web Crypto 암호화를 지원하지 않아요');
  return c;
}

function toB64u(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < u8.length; i++) bin += String.fromCharCode(u8[i]);
  const b64 = typeof btoa === 'function' ? btoa(bin) : Buffer.from(u8).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64u(str) {
  const s = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  if (typeof atob === 'function') {
    const bin = atob(s + pad);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(s + pad, 'base64'));
}

function makePassphrase() {
  const alpha = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  const b = getCrypto().getRandomValues(new Uint8Array(12));
  let s = '';
  for (let i = 0; i < 12; i++) {
    if (i && i % 4 === 0) s += '-';
    s += alpha[b[i] % alpha.length];
  }
  return s;
}

async function deriveKey(passphrase, salt, iter) {
  const c = getCrypto();
  const enc = new TextEncoder().encode(String(passphrase || '').trim());
  const baseKey = await c.subtle.importKey('raw', enc, 'PBKDF2', false, ['deriveKey']);
  return c.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/** 평문 객체 → E2EE 암호문 봉투 ({v:1, alg:'AES-256-GCM', iter, salt, iv, ct}) */
async function encryptPayload(payload, passphrase, iter = PBKDF2_ITER) {
  const pass = String(passphrase || '').trim();
  if (pass.length < 6) throw new Error('동기화 암호는 6자 이상이어야 해요');
  const c = getCrypto();
  const salt = c.getRandomValues(new Uint8Array(16));
  const iv = c.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pass, salt, iter);
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const buf = await c.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return { v: 1, alg: 'AES-256-GCM', iter, salt: toB64u(salt), iv: toB64u(iv), ct: toB64u(new Uint8Array(buf)) };
}

/** E2EE 암호문 봉투 → 평문 객체 (암호 불일치·변조 시 오류) */
async function decryptPayload(env, passphrase) {
  if (!env || env.v !== 1 || env.alg !== 'AES-256-GCM') throw new Error('지원하지 않는 암호문 형식이에요');
  const salt = fromB64u(env.salt);
  const iv = fromB64u(env.iv);
  const ct = fromB64u(env.ct);
  const iter = Number.isInteger(env.iter) ? env.iter : PBKDF2_ITER;
  const key = await deriveKey(passphrase, salt, iter);
  let buf;
  try {
    buf = await getCrypto().subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  } catch (e) {
    throw new Error('암호가 맞지 않거나 데이터가 손상됐어요');
  }
  const text = new TextDecoder().decode(buf);
  return JSON.parse(text);
}

/** 관심종목 · 보유 종목 · 메모 병합/덮어쓰기 (순수 함수) */
function mergePayloads(local, incoming, pick, mode = 'merge') {
  const loc = local || {}, inc = incoming || {}, p = pick || { watch: true, holdings: true, notes: true };
  const out = { watch: loc.watch || null, holdings: loc.holdings || null, notes: loc.notes || null };

  if (p.watch && inc.watch && Array.isArray(inc.watch.groups)) {
    if (mode === 'replace' || !loc.watch || !Array.isArray(loc.watch.groups)) {
      out.watch = inc.watch;
    } else {
      const groups = loc.watch.groups.map(g => ({ id: g.id, name: g.name, codes: Array.isArray(g.codes) ? [...new Set(g.codes.map(String))] : [] }));
      for (const ig of inc.watch.groups) {
        if (!ig || !ig.name) continue;
        const hit = groups.find(g => g.id === ig.id || g.name === ig.name);
        const codes = Array.isArray(ig.codes) ? ig.codes.map(String) : [];
        if (hit) hit.codes = [...new Set(hit.codes.concat(codes))];
        else groups.push({ id: String(ig.id || ('g' + Math.random().toString(36).slice(2, 7))), name: String(ig.name), codes: [...new Set(codes)] });
      }
      out.watch = { v: 1, groups, active: loc.watch.active || 'all' };
    }
  }

  const mergeMap = (curObj, addObj) => {
    const a = curObj && curObj.items ? Object.assign({}, curObj.items) : {};
    const b = addObj && addObj.items ? addObj.items : {};
    if (mode === 'replace') return { v: 1, items: Object.assign({}, b) };
    for (const [c, rec] of Object.entries(b)) {
      if (!rec) continue;
      if (!a[c] || (+rec.at || 0) >= (+a[c].at || 0)) a[c] = rec;
    }
    return { v: 1, items: a };
  };

  if (p.holdings && inc.holdings) out.holdings = mergeMap(loc.holdings, inc.holdings);
  if (p.notes && inc.notes) out.notes = mergeMap(loc.notes, inc.notes);
  return out;
}

const API = { PBKDF2_ITER, makePassphrase, encryptPayload, decryptPayload, mergePayloads };
if (typeof module === 'object' && module && module.exports) module.exports = API;
if (!root || !root.KH || root.KHSync) return;

/* ───────── 브라우저 UI ───────── */
const KH = root.KH;
const h = KH.h;
const LIVE = KH.MODE === 'live';

const S = { dlg: null, opener: null, pick: { watch: true, holdings: true, notes: true }, mode: 'merge', els: null };

function readLocal() {
  const rd = k => { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
  return { watch: rd(KEYS.watch), holdings: rd(KEYS.holdings), notes: rd(KEYS.notes) };
}
function writeLocal(next, pick) {
  try {
    if (pick.watch && next.watch) localStorage.setItem(KEYS.watch, JSON.stringify(next.watch));
    if (pick.holdings && next.holdings) localStorage.setItem(KEYS.holdings, JSON.stringify(next.holdings));
    if (pick.notes && next.notes) localStorage.setItem(KEYS.notes, JSON.stringify(next.notes));
  } catch (e) { /* storage full/blocked */ }
  if (root.KHPortfolio && typeof root.KHPortfolio.reload === 'function') root.KHPortfolio.reload();
  document.dispatchEvent(new CustomEvent('kh:portfolio'));
  if (pick.watch && next.watch) {
    // 관심종목은 템플릿이 localStorage에서 부팅 시 읽으므로 즉시 리로드 안내 또는 재적용
    document.dispatchEvent(new CustomEvent('kh:watch'));
  }
}

function buildPayload() {
  const loc = readLocal();
  const out = { v: 1, at: new Date().toISOString() };
  if (S.pick.watch && loc.watch) out.watch = loc.watch;
  if (S.pick.holdings && loc.holdings) out.holdings = loc.holdings;
  if (S.pick.notes && loc.notes) out.notes = loc.notes;
  return out;
}

function setMsg(text, st) {
  if (!S.els) return;
  S.els.msg.textContent = text || '';
  if (st) S.els.msg.dataset.st = st; else delete S.els.msg.dataset.st;
}

async function copyStr(str) {
  try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(str); return true; } } catch (e) { /* fallback */ }
  const ta = h('textarea', { class: 'sr', readonly: true }); ta.value = str;
  document.body.append(ta); ta.select();
  let ok = false; try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  ta.remove();
  return ok;
}

function buildDlg() {
  if (S.dlg) return S.dlg;
  const pickBtns = [['watch', '관심종목'], ['holdings', '보유 종목'], ['notes', '종목 메모']].map(([k, l]) =>
    h('button', {
      type: 'button', class: 'sy-chip', 'aria-pressed': String(S.pick[k]),
      onclick: ev => { S.pick[k] = !S.pick[k]; ev.currentTarget.setAttribute('aria-pressed', String(S.pick[k])); }, text: l,
    }));
  const modeBtns = [['merge', '합치기 (권장)'], ['replace', '덮어쓰기']].map(([m, l]) =>
    h('button', {
      type: 'button', class: 'sy-chip', 'data-m': m, 'aria-pressed': String(S.mode === m),
      onclick: () => { S.mode = m; for (const b of modeBtns) b.setAttribute('aria-pressed', String(b.dataset.m === m)); }, text: l,
    }));

  const passIn = h('input', { class: 'sy-in', type: 'password', autocomplete: 'off', placeholder: '동기화 암호 (6자 이상)', 'aria-label': '동기화 암호' });
  const genBtn = h('button', {
    type: 'button', class: 'sy-btn',
    onclick: () => { passIn.type = 'text'; passIn.value = makePassphrase(); setMsg('새 무작위 암호를 만들었어요. 다른 기기에서 복원할 때 필요해요.', 'done'); }, text: '암호 생성',
  });
  const codeOut = h('div', { class: 'sy-code', hidden: true });
  const msg = h('p', { class: 'sy-msg', role: 'status', 'aria-live': 'polite' });

  // 1) 24시간 암호화 전달 코드 (기기 간 이동)
  const dropSendBtn = h('button', {
    type: 'button', class: 'sy-btn pri',
    onclick: async () => {
      if (!LIVE) { setMsg('전달 코드는 실시간 버전에서만 만들 수 있어요. 아래 파일 저장을 이용해 주세요.', 'fail'); return; }
      try {
        const pass = passIn.value.trim() || (passIn.type = 'text', passIn.value = makePassphrase());
        const env = await encryptPayload(buildPayload(), pass);
        setMsg('암호화해 올리는 중…');
        const r = await fetch('api/sync/drop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ env }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
        const combined = `${j.id}.${pass}`;
        codeOut.hidden = false;
        codeOut.textContent = combined;
        const copied = await copyStr(combined);
        setMsg(copied ? '전달 코드(24시간 유효)를 복사했어요. 다른 기기에서 붙여 넣어 주세요.' : '전달 코드(24시간 유효)를 만들었어요.', 'done');
      } catch (e) { setMsg(e.message || '전달 코드를 만들지 못했어요', 'fail'); }
    }, text: '전달 코드 만들기',
  });

  const dropRecvIn = h('input', { class: 'sy-in', type: 'text', autocomplete: 'off', placeholder: '전달 코드 (코드.암호 또는 코드만)', 'aria-label': '전달 코드 입력' });
  const dropRecvBtn = h('button', {
    type: 'button', class: 'sy-btn',
    onclick: async () => {
      if (!LIVE) { setMsg('전달 코드는 실시간 버전에서만 받을 수 있어요.', 'fail'); return; }
      try {
        const raw = dropRecvIn.value.trim();
        const dot = raw.indexOf('.');
        const id = (dot > 0 ? raw.slice(0, dot) : raw).trim();
        const pass = (dot > 0 ? raw.slice(dot + 1) : passIn.value).trim();
        if (!id || pass.length < 6) throw new Error('전달 코드와 암호(6자 이상)를 함께 넣어 주세요');
        setMsg('암호문을 받아 복호화하는 중…');
        const r = await fetch('api/sync/drop/' + encodeURIComponent(id), { cache: 'no-store' });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
        const plain = await decryptPayload(j.env, pass);
        const merged = mergePayloads(readLocal(), plain, S.pick, S.mode);
        writeLocal(merged, S.pick);
        const needReload = !!(S.pick.watch && plain.watch);
        setMsg(needReload ? '복호화해 반영했어요. 관심종목 변경은 새로고침 후 완전히 적용돼요.' : '복호화해 반영했어요.', 'done');
      } catch (e) { setMsg(e.message || '복원하지 못했어요', 'fail'); }
    }, text: '코드로 받기',
  });

  // 2) 초대 전용 개인 암호화 금고 (X-Panse-Inv)
  const vaultSec = h('section', { class: 'sy-sec', hidden: true },
    h('h3', { text: '개인 암호화 금고 (초대 전용)' }),
    h('p', { class: 'sy-sub', text: '내 초대 토큰 전용 칸에 AES-256-GCM 암호문만 180일간 보관해요. 위 암호를 잊으면 복구할 수 없어요.' }),
    h('div', { class: 'sy-row' },
      h('button', {
        type: 'button', class: 'sy-btn pri',
        onclick: async () => {
          try {
            const pass = passIn.value.trim();
            if (pass.length < 6) throw new Error('먼저 위 칸에 6자 이상 암호를 입력해 주세요');
            const env = await encryptPayload(buildPayload(), pass);
            setMsg('암호화 금고에 저장하는 중…');
            const r = await KH.inv.fetch('api/sync/vault', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ env }) });
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
            setMsg('암호화 금고에 안전하게 저장했어요.', 'done');
          } catch (e) { setMsg(e.message || '금고 저장에 실패했어요', 'fail'); }
        }, text: '금고에 저장',
      }),
      h('button', {
        type: 'button', class: 'sy-btn',
        onclick: async () => {
          try {
            const pass = passIn.value.trim();
            if (pass.length < 6) throw new Error('먼저 위 칸에 저장할 때 쓴 암호를 입력해 주세요');
            setMsg('금고에서 받아 복호화하는 중…');
            const r = await KH.inv.fetch('api/sync/vault');
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
            const plain = await decryptPayload(j.env, pass);
            const merged = mergePayloads(readLocal(), plain, S.pick, S.mode);
            writeLocal(merged, S.pick);
            setMsg('암호화 금고에서 복원했어요.' + (S.pick.watch && plain.watch ? ' 관심종목은 새로고침 후 완전히 반영돼요.' : ''), 'done');
          } catch (e) { setMsg(e.message || '금고에서 불러오지 못했어요', 'fail'); }
        }, text: '금고에서 불러오기',
      })));

  // 3) 로컬 암호화 파일 백업/복원 (오프라인 포함)
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files && fileIn.files[0];
    fileIn.value = '';
    if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      let plain = j;
      if (j && j.alg === 'AES-256-GCM') {
        const pass = passIn.value.trim();
        if (pass.length < 6) throw new Error('암호화된 파일이에요. 위 칸에 암호를 입력하고 다시 선택해 주세요');
        plain = await decryptPayload(j, pass);
      }
      const merged = mergePayloads(readLocal(), plain, S.pick, S.mode);
      writeLocal(merged, S.pick);
      setMsg('백업 파일에서 복원했어요.' + (S.pick.watch && plain.watch ? ' 관심종목은 새로고침 후 완전히 반영돼요.' : ''), 'done');
    } catch (e) { setMsg(e.message || '파일을 읽지 못했어요', 'fail'); }
  });
  const fileSec = h('section', { class: 'sy-sec' },
    h('h3', { text: '기기 파일 백업 · 복원' }),
    h('p', { class: 'sy-sub', text: '암호를 입력하면 AES-256-GCM으로 암호화해 저장하고, 비워 두면 JSON으로 내려받아요.' }),
    h('div', { class: 'sy-row' },
      h('button', {
        type: 'button', class: 'sy-btn',
        onclick: async () => {
          try {
            const pass = passIn.value.trim();
            const payload = buildPayload();
            const body = pass ? await encryptPayload(payload, pass) : payload;
            const blob = new Blob([JSON.stringify(body, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = h('a', { href: url, download: `panse-backup-${new Date().toISOString().slice(0, 10)}.json`, hidden: true });
            document.body.append(a); a.click(); a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 10000);
            setMsg(pass ? '암호화 백업 파일을 저장했어요.' : 'JSON 백업 파일을 저장했어요.', 'done');
          } catch (e) { setMsg(e.message || '파일 저장에 실패했어요', 'fail'); }
        }, text: '파일로 백업',
      }),
      h('button', { type: 'button', class: 'sy-btn', onclick: () => fileIn.click(), text: '파일에서 복원' }),
      fileIn));

  const dlg = h('dialog', { class: 'sy-dlg', 'aria-labelledby': 'sy-ttl' },
    h('span', { class: 'sy-grab', 'aria-hidden': 'true' }),
    h('div', { class: 'sy-hd' },
      h('h2', { id: 'sy-ttl', text: '암호화 동기화 · 백업' }),
      h('button', { type: 'button', class: 'sy-x', 'aria-label': '동기화 창 닫기', onclick: () => closeDlg(), text: '×' })),
    h('div', { class: 'sy-body' },
      h('p', { class: 'sy-note', text: '모든 데이터는 기기 안에서 AES-256-GCM으로 암호화한 뒤 전송돼요. 서버는 평문 관심종목 · 보유 수량 · 메모를 볼 수 없어요.' }),
      h('section', { class: 'sy-sec' },
        h('h3', { text: '대상 항목 · 암호' }),
        h('div', { class: 'sy-chips', role: 'group', 'aria-label': '동기화 항목' }, pickBtns),
        h('div', { class: 'sy-chips', role: 'group', 'aria-label': '복원 방식' }, modeBtns),
        h('div', { class: 'sy-row' }, passIn, genBtn)),
      h('section', { class: 'sy-sec' },
        h('h3', { text: '기기 간 전달 코드 (24시간)' }),
        h('div', { class: 'sy-row' }, dropSendBtn),
        codeOut,
        h('div', { class: 'sy-row' }, dropRecvIn, dropRecvBtn)),
      vaultSec,
      fileSec,
      msg));

  dlg.addEventListener('cancel', e => { e.preventDefault(); closeDlg(); });
  dlg.addEventListener('click', e => {
    if (e.target !== dlg) return;
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDlg();
  });
  document.body.append(dlg);
  if (KH.ui && typeof KH.ui.sheetDrag === 'function') {
    KH.ui.sheetDrag(dlg, { zone: '.sy-grab, .sy-hd', on: () => dlg.open && matchMedia('(max-width:760px)').matches, close: () => closeDlg(), prop: 'transform' });
  }
  S.dlg = dlg;
  S.els = { vaultSec, msg, codeOut };
  return dlg;
}

function openDlg(opener) {
  S.opener = opener || document.activeElement;
  const dlg = buildDlg();
  S.els.vaultSec.hidden = !(LIVE && KH.inv && typeof KH.inv.has === 'function' && KH.inv.has());
  setMsg('');
  if (!dlg.open) dlg.showModal();
  requestAnimationFrame(() => requestAnimationFrame(() => { if (dlg.open) dlg.classList.add('on'); }));
  const x = dlg.querySelector('.sy-x'); if (x) x.focus();
}

function closeDlg() {
  const dlg = S.dlg;
  if (!dlg || !dlg.open) return;
  dlg.classList.remove('on');
  const fin = () => { if (dlg.open && !dlg.classList.contains('on')) { dlg.close(); if (S.opener && S.opener.isConnected) S.opener.focus({ preventScroll: true }); } };
  if (document.documentElement.dataset.motion === 'reduced') fin(); else setTimeout(fin, 260);
}

root.KHSync = Object.assign({ open: openDlg, close: closeDlg }, API);
})(typeof window !== 'undefined' ? window : null);
