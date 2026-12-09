/* 컨센서스 변화 추이 (초대 전용, Phase 3, AGENTS §3-41).
   worker/src/consensus.js가 평일마다 KV에 영구 보관 중인 시총 상위 100종목 컨센서스 스냅숏(/api/archive/consensus*)을
   초대 사용자(KH.inv.has())에게만 종목 페이지 목표주가·EPS 추이 스파크라인 + 변화 상위 순위 모달로 보여 줘요.
   비초대 사용자에겐 버튼·호출·화면 흔적이 전혀 노출되지 않아요. 순수 계산 함수를 UMD로 내보내 Node 단위 테스트를 지원해요. */
((root) => {
'use strict';

const MINUS = '−';

/** 최신순 날짜 배열에서 최근 windowMax개 이내에서 균등하게 최대 maxPts개 날짜를 골라요 (오래된 순 반환). */
function sampleDates(days, maxPts = 6, windowMax = 65) {
  const clean = (Array.isArray(days) ? days : []).filter(d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')));
  if (!clean.length) return [];
  const win = clean.slice(0, Math.max(1, windowMax));
  if (win.length <= maxPts) return win.slice().reverse();
  const out = [];
  for (let i = 0; i < maxPts; i++) {
    const idx = Math.round((i * (win.length - 1)) / (maxPts - 1));
    if (!out.includes(win[idx])) out.push(win[idx]);
  }
  return out.reverse();   // oldest → newest
}

/** 스냅숏 배열(오래된 순) → 특정 종목의 목표주가 · 추정 EPS · 투자의견 시계열 및 변화율 */
function computeStockTrend(snapshots, code, curPrice) {
  const c = String(code || '');
  const pts = [];
  for (const snap of snapshots || []) {
    if (!snap || !snap.c || !snap.c[c]) continue;
    const row = snap.c[c];
    const tp = isFinite(+row.tp) && +row.tp > 0 ? +row.tp : null;
    const rec = isFinite(+row.rec) && +row.rec > 0 ? +row.rec : null;
    const ceps = isFinite(+row.ceps) ? +row.ceps : null;
    const cper = isFinite(+row.cper) && +row.cper > 0 ? +row.cper : null;
    const ann = Array.isArray(row.a) && row.a[0] ? row.a[0] : null;
    pts.push({
      date: String(snap.asOf || ''),
      tp, rec, ceps, cper,
      op: ann && isFinite(+ann.op) ? +ann.op : null,
      rev: ann && isFinite(+ann.rev) ? +ann.rev : null,
    });
  }
  if (!pts.length) return null;
  pts.sort((a, b) => a.date.localeCompare(b.date));
  const latest = pts[pts.length - 1];
  const tpPts = pts.filter(p => p.tp != null);
  const epsPts = pts.filter(p => p.ceps != null && p.ceps !== 0);
  const firstTp = tpPts.length >= 2 ? tpPts[0] : null;
  const firstEps = epsPts.length >= 2 ? epsPts[0] : null;
  const tpChgPct = firstTp && latest.tp != null ? ((latest.tp / firstTp.tp) - 1) * 100 : null;
  const epsChgPct = firstEps && latest.ceps != null && firstEps.ceps > 0 ? ((latest.ceps / firstEps.ceps) - 1) * 100 : null;
  const gapPct = latest.tp != null && isFinite(+curPrice) && +curPrice > 0 ? ((latest.tp / +curPrice) - 1) * 100 : null;
  return { code: c, pts, tpPts, latest, firstDate: pts[0].date, tpChgPct, epsChgPct, gapPct };
}

/** 최신 스냅숏과 기준(과거) 스냅숏을 비교해 목표가 상향 · 괴리율 · EPS 상향 순위를 계산해요. */
function rankConsensus(latestSnap, baseSnap, quoteOf) {
  if (!latestSnap || !latestSnap.c) return { upTp: [], gap: [], upEps: [], fromDate: null, toDate: null };
  const baseC = (baseSnap && baseSnap.c) || {};
  const rows = [];
  for (const [code, cur] of Object.entries(latestSnap.c)) {
    if (!cur) continue;
    const prev = baseC[code] || null;
    const tp = isFinite(+cur.tp) && +cur.tp > 0 ? +cur.tp : null;
    const prevTp = prev && isFinite(+prev.tp) && +prev.tp > 0 ? +prev.tp : null;
    const tpChgPct = tp != null && prevTp != null ? ((tp / prevTp) - 1) * 100 : null;
    const ceps = isFinite(+cur.ceps) ? +cur.ceps : null;
    const prevEps = prev && isFinite(+prev.ceps) && +prev.ceps > 0 ? +prev.ceps : null;
    const epsChgPct = ceps != null && prevEps != null ? ((ceps / prevEps) - 1) * 100 : null;
    const q = typeof quoteOf === 'function' ? quoteOf(code) : null;
    const p = q && +q.p > 0 ? +q.p : null;
    const gapPct = tp != null && p != null ? ((tp / p) - 1) * 100 : null;
    rows.push({
      c: code, n: String(cur.n || (q && q.n) || code), m: cur.m || 'K',
      tp, prevTp, tpChgPct, ceps, epsChgPct, rec: isFinite(+cur.rec) ? +cur.rec : null, p, gapPct,
    });
  }
  const upTp = rows.filter(r => r.tpChgPct != null && r.tpChgPct > 0.1).sort((a, b) => b.tpChgPct - a.tpChgPct);
  const gap = rows.filter(r => r.gapPct != null).sort((a, b) => b.gapPct - a.gapPct);
  const upEps = rows.filter(r => r.epsChgPct != null && r.epsChgPct > 0.1).sort((a, b) => b.epsChgPct - a.epsChgPct);
  return {
    upTp, gap, upEps,
    fromDate: baseSnap && baseSnap.asOf ? String(baseSnap.asOf) : null,
    toDate: latestSnap.asOf ? String(latestSnap.asOf) : null,
  };
}

const API = { sampleDates, computeStockTrend, rankConsensus };
if (typeof module === 'object' && module && module.exports) module.exports = API;
if (!root || !root.KH || root.KHConsensus) return;

/* ───────── 브라우저 런타임 (초대 전용) ───────── */
const KH = root.KH;
const h = KH.h;
const LIVE = KH.MODE === 'live';

const S = {
  loaded: false,
  loading: null,
  days: [],
  snaps: [],     // oldest → newest
  btn: null,
  dlg: null,
  opener: null,
  tab: 'upTp',   // 'upTp' | 'gap' | 'upEps'
  els: null,
};

const isInvited = () => !!(LIVE && KH.inv && typeof KH.inv.has === 'function' && KH.inv.has());
const fmtPct = (v, d = 1) => (v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : v < 0 ? MINUS : '') + Math.abs(v).toFixed(d) + '%');
const clsOf = v => (v == null || !isFinite(v) || v === 0 ? 'flat' : v > 0 ? 'up' : 'dn');
const svgEl = (tag, attrs, ...kids) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, String(v));
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
};

function iconChart() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 20 20'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<path d="M3 15.5h14M4.5 12.5l3.5-4 3 2.5 4.5-6"/>';
  return s;
}

async function ensureLoaded() {
  if (!isInvited()) return false;
  if (S.loaded) return true;
  if (S.loading) return S.loading;
  S.loading = (async () => {
    try {
      const r = await KH.inv.fetch('api/archive/consensus/days');
      if (!r.ok) return false;
      const j = await r.json();
      const days = Array.isArray(j && j.days) ? j.days : [];
      S.days = days;
      const pick = sampleDates(days, 6, 65);
      const got = await Promise.all(pick.map(d =>
        KH.inv.fetch('api/archive/consensus?date=' + encodeURIComponent(d)).then(res => (res.ok ? res.json() : null)).catch(() => null)));
      S.snaps = got.filter(x => x && x.c).sort((a, b) => String(a.asOf).localeCompare(String(b.asOf)));
      S.loaded = true;
      document.dispatchEvent(new CustomEvent('kh:consensus'));
      return true;
    } catch (e) {
      return false;
    } finally {
      S.loading = null;
    }
  })();
  return S.loading;
}

/** 종목 페이지 애널리스트 의견 블록 아래에 삽입할 컨센서스 추이 카드 (초대 전용) */
function stockBlock(code, curPrice) {
  if (!isInvited() || !code) return null;
  if (!S.loaded) { ensureLoaded(); return null; }
  const tr = computeStockTrend(S.snaps, code, curPrice);
  if (!tr || !tr.tpPts.length) return null;

  let fig = null;
  if (tr.tpPts.length >= 2) {
    const W = 480, H = 96, padL = 8, padR = 68, padT = 12, padB = 20;
    const pw = W - padL - padR, ph = H - padT - padB;
    const vals = tr.tpPts.map(p => p.tp);
    const lo0 = Math.min(...vals), hi0 = Math.max(...vals);
    const span = Math.max(lo0 * 0.04, hi0 - lo0) || 1;
    const lo = lo0 - span * 0.15, hi = hi0 + span * 0.15;
    const xOf = i => padL + (i / Math.max(1, tr.tpPts.length - 1)) * pw;
    const yOf = v => padT + ((hi - v) / (hi - lo)) * ph;
    const d = tr.tpPts.map((p, i) => `${i ? 'L' : 'M'}${xOf(i).toFixed(1)} ${yOf(p.tp).toFixed(1)}`).join('');
    fig = svgEl('svg', { class: 'cn-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `목표주가 추이 (${tr.firstDate} ~ ${tr.latest.date})` },
      svgEl('path', { class: 'cn-ln', d }),
      tr.tpPts.map((p, i) => svgEl('circle', { class: 'cn-pt', cx: xOf(i).toFixed(1), cy: yOf(p.tp).toFixed(1), r: i === tr.tpPts.length - 1 ? 3.5 : 2.2 })),
      svgEl('text', { class: 'cn-ax', x: W - 4, y: (yOf(tr.latest.tp) + 4).toFixed(1), 'text-anchor': 'end' }, KH.fmt.int(Math.round(tr.latest.tp)) + '원'),
      svgEl('text', { class: 'cn-ax', x: padL, y: H - 4, 'text-anchor': 'start' }, tr.tpPts[0].date.slice(5).replace('-', '/')),
      svgEl('text', { class: 'cn-ax', x: padL + pw, y: H - 4, 'text-anchor': 'end' }, tr.latest.date.slice(5).replace('-', '/')));
  }

  return h('div', { class: 'cn-box' },
    h('div', { class: 'cn-bhd' },
      h('h4', { text: '컨센서스 변화 추이 (초대 전용)' }),
      h('span', { text: `${tr.firstDate} ~ ${tr.latest.date} · 표본 ${tr.pts.length}일` })),
    h('div', { class: 'cn-kpis' },
      tr.latest.tp != null ? h('span', { class: 'cn-kv' }, '목표주가', h('b', { text: KH.fmt.int(Math.round(tr.latest.tp)) + '원' }),
        tr.tpChgPct != null ? h('b', { class: clsOf(tr.tpChgPct), text: fmtPct(tr.tpChgPct, 1) }) : null) : null,
      tr.gapPct != null ? h('span', { class: 'cn-kv' }, '괴리율', h('b', { class: clsOf(tr.gapPct), text: fmtPct(tr.gapPct, 1) })) : null,
      tr.latest.ceps != null ? h('span', { class: 'cn-kv' }, '추정 EPS', h('b', { text: KH.fmt.int(Math.round(tr.latest.ceps)) + '원' }),
        tr.epsChgPct != null ? h('b', { class: clsOf(tr.epsChgPct), text: fmtPct(tr.epsChgPct, 1) }) : null) : null,
      tr.latest.rec != null ? h('span', { class: 'cn-kv' }, '투자의견', h('b', { text: tr.latest.rec.toFixed(2) })) : null),
    fig,
    h('p', { class: 'cn-note', text: '시총 상위 100 보통주의 평일 마감 컨센서스 스냅숏 기록이에요. 투자 판단의 근거로 쓰지 마세요.' }));
}

function renderDlg() {
  const E = S.els;
  if (!E) return;
  for (const b of E.seg.querySelectorAll('button[data-t]')) b.setAttribute('aria-pressed', String(b.dataset.t === S.tab));
  if (!S.loaded) {
    E.meta.textContent = '스냅숏을 불러오는 중이에요…';
    E.list.replaceChildren(h('li', null, h('p', { class: 'cn-empty', text: '컨센서스 스냅숏을 불러오는 중이에요…' })));
    return;
  }
  const latest = S.snaps[S.snaps.length - 1] || null;
  const base = S.snaps.length >= 2 ? S.snaps[0] : null;
  const ranked = rankConsensus(latest, base, typeof KH.quote === 'function' ? KH.quote : KH.stock);
  E.meta.textContent = ranked.toDate
    ? (ranked.fromDate ? `비교 구간: ${ranked.fromDate} → ${ranked.toDate} (상위 100 보통주)` : `기준일: ${ranked.toDate} (이전 스냅숏이 쌓이면 변화율이 표시돼요)`)
    : '저장된 컨센서스 스냅숏이 아직 없어요.';
  const pool = ranked[S.tab] || [];
  if (!pool.length) {
    E.list.replaceChildren(h('li', null, h('p', { class: 'cn-empty', text: S.tab === 'gap' ? '표시할 종목이 없어요.' : '해당 구간에 상향된 종목이 없거나 스냅숏이 2일 미만이에요.' })));
    return;
  }
  E.list.replaceChildren(...pool.slice(0, 30).map(r => {
    const val = S.tab === 'upTp' ? r.tpChgPct : S.tab === 'upEps' ? r.epsChgPct : r.gapPct;
    const sub = S.tab === 'upTp' ? `목표가 ${KH.fmt.int(Math.round(r.prevTp))} → ${KH.fmt.int(Math.round(r.tp))}원`
      : S.tab === 'upEps' ? `추정 EPS ${KH.fmt.int(Math.round(r.ceps))}원`
        : `목표가 ${KH.fmt.int(Math.round(r.tp))}원 · 현재 ${KH.fmt.int(Math.round(r.p))}원`;
    return h('li', null, h('button', {
      type: 'button', class: 'cn-row',
      onclick: () => { closeDlg(true); if (typeof KH.openStock === 'function') KH.openStock(r.c, { opener: S.opener }); },
    },
      h('div', null, h('div', { class: 'cn-nm', text: r.n }), h('div', { class: 'cn-sub', text: sub })),
      h('div', { class: 'cn-num' }, h('div', { class: 's', text: r.rec != null ? `의견 ${r.rec.toFixed(2)}` : '' })),
      h('div', { class: 'cn-num' }, h('div', { class: 'm ' + clsOf(val), text: fmtPct(val, 1) }))));
  }));
}

function buildDlg() {
  if (S.dlg) return S.dlg;
  const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '컨센서스 순위 기준' },
    [['upTp', '목표가 상향'], ['gap', '괴리율 상위'], ['upEps', '추정 EPS 상향']].map(([k, l]) =>
      h('button', { type: 'button', 'data-t': k, 'aria-pressed': String(S.tab === k), onclick: () => { S.tab = k; renderDlg(); }, text: l })));
  const meta = h('p', { class: 'cn-note' });
  const list = h('ul', { class: 'cn-list' });
  const dlg = h('dialog', { class: 'cn-dlg', 'aria-labelledby': 'cn-ttl' },
    h('span', { class: 'cn-grab', 'aria-hidden': 'true' }),
    h('div', { class: 'cn-hd' },
      h('h2', { id: 'cn-ttl', text: '컨센서스 변화 (상위 100)' }),
      h('button', { type: 'button', class: 'cn-x', 'aria-label': '컨센서스 창 닫기', onclick: () => closeDlg(), text: '×' })),
    h('div', { class: 'cn-body' }, seg, meta, list));
  dlg.addEventListener('cancel', e => { e.preventDefault(); closeDlg(); });
  dlg.addEventListener('click', e => {
    if (e.target !== dlg) return;
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDlg();
  });
  document.body.append(dlg);
  if (KH.ui && typeof KH.ui.seg === 'function') KH.ui.seg(seg);
  if (KH.ui && typeof KH.ui.sheetDrag === 'function') {
    KH.ui.sheetDrag(dlg, { zone: '.cn-grab, .cn-hd', on: () => dlg.open && matchMedia('(max-width:760px)').matches, close: () => closeDlg(), prop: 'transform' });
  }
  S.dlg = dlg;
  S.els = { seg, meta, list };
  return dlg;
}

function openDlg(opener) {
  if (!isInvited()) return;
  S.opener = opener || document.activeElement;
  const dlg = buildDlg();
  renderDlg();
  if (!dlg.open) dlg.showModal();
  requestAnimationFrame(() => requestAnimationFrame(() => { if (dlg.open) dlg.classList.add('on'); }));
  const x = dlg.querySelector('.cn-x'); if (x) x.focus();
  ensureLoaded().then(() => { if (dlg.open) renderDlg(); });
}

function closeDlg(noFocus) {
  const dlg = S.dlg;
  if (!dlg || !dlg.open) return;
  dlg.classList.remove('on');
  const fin = () => { if (dlg.open && !dlg.classList.contains('on')) { dlg.close(); if (!noFocus && S.opener && S.opener.isConnected) S.opener.focus({ preventScroll: true }); } };
  if (document.documentElement.dataset.motion === 'reduced') fin(); else setTimeout(fin, 260);
}

function syncInvite() {
  const host = document.getElementById('extras-tools');
  const on = isInvited();
  if (!on) {
    if (S.btn) S.btn.hidden = true;
    S.loaded = false; S.snaps = []; S.days = [];
    closeDlg(true);
    return;
  }
  if (!S.btn && host) {
    S.btn = h('button', { type: 'button', class: 'cn-btn', 'data-x': 'consensus', title: '컨센서스 변화 순위 (초대 전용)', 'aria-label': '컨센서스 변화', onclick: e => openDlg(e.currentTarget) },
      iconChart(), h('span', { class: 'cn-l', text: '컨센서스' }));
    host.prepend(S.btn);
  }
  if (S.btn) S.btn.hidden = false;
}

syncInvite();
document.addEventListener('kh:inv', syncInvite);

root.KHConsensus = Object.assign({ open: openDlg, close: closeDlg, stockBlock, ensureLoaded }, API);
})(typeof window !== 'undefined' ? window : null);
