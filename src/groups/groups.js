/* 핵심 기업집단(그룹) 보기 (AGENTS §3-36, Phase 4):
   공정거래위원회 공시대상기업집단 상장 계열사 기준 — 기존 테마와 따로 그룹 묶음(시총순 · 상승률순 · 하락률순) +
   종목 상세 페이지 "○○ 그룹 · 계열사 N개" 칩. (관심 그룹 일괄 담기는 §3-36 결정대로 두지 않아요.) */
((root) => {
'use strict';

/**
 * 순수 그룹 통계 계산기: 그룹별 상장 계열사 시총 합, 시총가중 등락률, 상승/보합/하락 수, 거래대금 합, 대표 계열사를 계산해요.
 * @param {{ asOf?:string, source?:string, groups:Array<{id:string,name:string,codes:string[]}> }|null} doc
 * @param {Map<string,object>|Record<string,object>} stockMap
 */
function computeGroupStats(doc, stockMap) {
  const get = stockMap instanceof Map ? (c => stockMap.get(c)) : (c => stockMap && stockMap[c]);
  const list = Array.isArray(doc && doc.groups) ? doc.groups : [];
  const out = [];
  for (const g of list) {
    if (!g || !g.id || !g.name || !Array.isArray(g.codes)) continue;
    const members = [];
    let cap = 0, wSum = 0, tv = 0, up = 0, flat = 0, dn = 0;
    for (const c of g.codes) {
      const s = get(c);
      if (!s) continue;
      const sc = +s.cap || 0, sr = isFinite(+s.r) ? +s.r : 0, stv = +s.tv || 0;
      members.push({ c: s.c || c, n: s.n || c, m: s.m || '', p: +s.p || 0, r: sr, cap: sc, tv: stv });
      cap += sc;
      wSum += sc * sr;
      tv += stv;
      if (sr > 0.005) up++;
      else if (sr < -0.005) dn++;
      else flat++;
    }
    if (!members.length) continue;
    members.sort((a, b) => b.cap - a.cap);
    const ratio = cap > 0 ? wSum / cap : members.reduce((a, x) => a + x.r, 0) / members.length;
    out.push({
      id: g.id,
      name: g.name,
      codes: members.map(m => m.c),
      members,
      count: members.length, listed: g.codes.length,
      cap,
      ratio: Math.round(ratio * 100) / 100,
      tv,
      up, flat, dn,
      lead: members[0],
    });
  }
  return out;
}

/** 코드 → 소속 기업집단 { id, name, codes } | null */
function groupOfCode(doc, code) {
  const c = String(code || '').trim().toUpperCase();
  if (!c || !doc || !Array.isArray(doc.groups)) return null;
  for (const g of doc.groups) {
    if (Array.isArray(g.codes) && g.codes.includes(c)) return g;
  }
  return null;
}

/** 정렬: 'cap' | 'up' | 'dn' */
function sortGroups(rows, sort) {
  const arr = rows.slice();
  if (sort === 'up') arr.sort((a, b) => (b.ratio - a.ratio) || (b.cap - a.cap));
  else if (sort === 'dn') arr.sort((a, b) => (a.ratio - b.ratio) || (b.cap - a.cap));
  else arr.sort((a, b) => (b.cap - a.cap) || (b.ratio - a.ratio));
  return arr;
}

const API = { computeGroupStats, groupOfCode, sortGroups };
if (typeof module === 'object' && module && module.exports) module.exports = API;
if (!root || !root.KH || root.KHGroups) return;

/* ───────── 브라우저 UI ───────── */
const KH = root.KH;
const h = KH.h;
const MINUS = '−';
const NF0 = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
const fmtPct = v => (v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : v < 0 ? MINUS : '') + Math.abs(v).toFixed(2) + '%');
const fmtCap = v => { const n = +v || 0; return n >= 10000 ? (n / 10000).toFixed(1) + '조' : NF0.format(Math.round(n)) + '억'; };
const fmtP = v => (v > 0 ? NF0.format(Math.round(v)) : '—');
const clsOf = v => (v > 0.005 ? 'up' : v < -0.005 ? 'dn' : 'flat');

const S = {
  doc: null,
  loaded: false,
  loading: null,
  dlg: null,
  body: null,
  sort: 'cap',        // 'cap' | 'up' | 'dn'
  selectedId: null,   // 드릴다운 중인 그룹 id
  opener: null,
  themeBar: null,
};

async function loadDoc() {
  if (S.doc) return S.doc;
  if (S.loading) return S.loading;
  S.loading = (async () => {
    try {
      const j = typeof KH.loadData === 'function' ? await KH.loadData('groups') : null;
      if (j && Array.isArray(j.groups)) S.doc = j;
    } catch (e) { /* 무시 */ }
    S.loaded = true;
    S.loading = null;
    document.dispatchEvent(new CustomEvent('kh:groups'));
    return S.doc;
  })();
  return S.loading;
}

function stockMap() {
  const m = new Map();
  for (const s of (typeof KH.stocks === 'function' ? KH.stocks() : []) || []) {
    if (s && s.c) m.set(s.c, KH.quote(s.c) || s);
  }
  return m;
}

function asOfLabel() {
  const d = S.doc && S.doc.asOf;
  const src = (S.doc && S.doc.source) || '공정거래위원회';
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
  return m ? `${m[1]}년 ${+m[2]}월 ${+m[3]}일 기준 · ${src}` : src;
}

function renderList(rows) {
  const sorted = sortGroups(rows, S.sort);
  const tabs = h('div', { class: 'gr-tabs', role: 'group', 'aria-label': '기업집단 정렬' },
    [['cap', '시총순'], ['up', '상승률순'], ['dn', '하락률순']].map(([k, lb]) =>
      h('button', {
        type: 'button', class: 'gr-tab', 'aria-pressed': String(S.sort === k),
        onclick: () => { S.sort = k; renderDlg(); S.body.querySelector('.gr-tab[aria-pressed=true]')?.focus(); },
      }, lb)));

  const list = h('div', { class: 'gr-list', role: 'group', 'aria-label': '기업집단' }, sorted.map(g => {
    const col = typeof KH.colorOf === 'function' ? KH.colorOf(g.ratio) : '';
    return h('button', {
      type: 'button', class: 'gr-row', 'data-group': g.id,
      onclick: () => { S.selectedId = g.id; renderDlg(); S.body.querySelector('.gr-btn')?.focus(); },
    },
    h('span', { class: 'gr-sw', style: col ? `background:${col}` : '', 'aria-hidden': 'true' }),
    h('span', { class: 'gr-info' },
      h('b', { class: 'gr-nm', text: g.name }),
      h('span', { class: 'gr-sub', text: `시세 ${g.count}개 · 시총 ${fmtCap(g.cap)} · ${g.lead ? g.lead.n : ''} 외` })),
    h('span', { class: 'gr-stat' },
      h('b', { class: 'gr-r num ' + clsOf(g.ratio), text: fmtPct(g.ratio) }),
      h('span', { class: 'gr-ud num', text: `▲${g.up} · ▼${g.dn}` })));
  }));

  return [tabs, list, h('p', { class: 'gr-foot', text: `${asOfLabel()} · 주요 공시대상기업집단 보통주 기준` })];
}

function renderDetail(g) {
  const back = h('button', {
    type: 'button', class: 'gr-btn',
    onclick: () => {
      S.selectedId = null; renderDlg();
      [...S.body.querySelectorAll('.gr-row')].find(b => b.dataset.group === String(g.id))?.focus();
    },
  }, '← 전체 그룹');

  const onMap = typeof KH.filterCodes === 'function'
    ? h('button', {
        type: 'button', class: 'gr-btn', 'data-on': '1',
        onclick: () => {
          KH.filterCodes(g.codes, `${g.name} 그룹`, opener => open(g.id, opener));
          close();
        },
      }, '지도에서 강조')
    : null;

  const head = h('div', { class: 'gr-det-hd' },
    h('div', { class: 'gr-det-top' }, back, onMap),
    h('div', { class: 'gr-det-title' },
      h('h3', { class: 'gr-det-nm', text: `${g.name} 그룹` }),
      h('span', { class: 'gr-det-r num ' + clsOf(g.ratio), text: fmtPct(g.ratio) })),
    h('p', { class: 'gr-det-meta', text: `등록 ${g.listed}개 중 ${g.count}개 시세 · 총 시총 ${fmtCap(g.cap)} · 상승 ${g.up} · 보합 ${g.flat} · 하락 ${g.dn}` }));

  // 시총 비례 미니 띠 바 (상위 8종목)
  const totalCap = Math.max(1, g.cap);
  const strip = h('div', { class: 'gr-strip', 'aria-hidden': 'true' },
    g.members.slice(0, 12).map(m => {
      const pctW = Math.max(2, (m.cap / totalCap) * 100);
      const col = typeof KH.colorOf === 'function' ? KH.colorOf(m.r) : '';
      return h('span', { class: 'gr-seg', style: `width:${pctW.toFixed(2)}%;${col ? `background:${col}` : ''}`, title: `${m.n} ${fmtPct(m.r)}` });
    }));

  const rows = h('div', { class: 'gr-mlist', role: 'group', 'aria-label': '계열사' }, g.members.map(m =>
    h('button', {
      type: 'button', class: 'gr-mrow', 'data-code': m.c,
      onclick: () => {
        close();
        if (typeof KH.openStock === 'function') KH.openStock(m.c);
      },
    },
    h('span', { class: 'gr-m-l' },
      h('b', { class: 'gr-m-nm', text: m.n }),
      h('span', { class: 'gr-m-sub num', text: `${m.c} · 시총 ${fmtCap(m.cap)}` })),
    h('span', { class: 'gr-m-r' },
      h('b', { class: 'gr-m-p num', text: fmtP(m.p) }),
      h('span', { class: 'gr-m-chg num ' + clsOf(m.r), text: fmtPct(m.r) })))));

  return [head, strip, rows, h('p', { class: 'gr-foot', text: asOfLabel() })];
}

function renderDlg() {
  if (!S.body) return;
  if (!S.doc) {
    S.body.replaceChildren(h('p', { class: 'gr-empty', text: S.loaded ? '기업집단 자료를 불러오지 못했어요.' : '기업집단 목록을 불러오는 중…' }));
    return;
  }
  const rows = computeGroupStats(S.doc, stockMap());
  if (!rows.length) {
    S.body.replaceChildren(h('p', { class: 'gr-empty', text: '표시할 계열사 시세가 아직 없어요.' }));
    return;
  }
  const sel = S.selectedId ? rows.find(x => x.id === S.selectedId) : null;
  const buttons = () => [...S.body.querySelectorAll('button')];
  const before = document.activeElement;
  const key = S.body.contains(before) && (before.dataset.group || before.dataset.code || before.textContent);
  S.body.replaceChildren(...(sel ? renderDetail(sel) : renderList(rows)));
  if (key) buttons().find(b => (b.dataset.group || b.dataset.code || b.textContent) === key)?.focus({ preventScroll: true });
}

function ensureDlg() {
  if (S.dlg) return S.dlg;
  const closeBtn = h('button', { type: 'button', class: 'gr-x', 'aria-label': '닫기', onclick: close }, '✕');
  const hd = h('div', { class: 'gr-hd' },
    h('h2', { class: 'gr-ttl', id: 'gr-ttl', text: '기업집단(그룹) 보기' }),
    closeBtn);
  S.body = h('div', { class: 'gr-body' });
  S.dlg = h('dialog', { class: 'gr-dlg', 'aria-labelledby': 'gr-ttl' }, hd, S.body);
  S.dlg.addEventListener('click', e => { if (e.target === S.dlg) close(); });
  S.dlg.addEventListener('close', () => {
    if (S.opener && S.opener.isConnected) { try { S.opener.focus({ preventScroll: true }); } catch (e) {} }
    S.opener = null;
  });
  document.body.appendChild(S.dlg);
  return S.dlg;
}

async function open(groupId, opener) {
  S.opener = opener || document.activeElement;
  S.selectedId = groupId || null;
  const dlg = ensureDlg();
  if (!dlg.open) {
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }
  renderDlg();
  if (!S.doc) { await loadDoc(); renderDlg(); }
}

function close() {
  if (!S.dlg || !S.dlg.open) return;
  if (typeof S.dlg.close === 'function') S.dlg.close();
  else S.dlg.removeAttribute('open');
}

/** 종목 상세 페이지 헤더 칩: "○○ 그룹 · 계열사 N개" (없으면 null) */
function stockChip(code) {
  if (!S.doc) { loadDoc(); return null; }
  const g = groupOfCode(S.doc, code);
  if (!g) return null;
  return h('button', {
    type: 'button', class: 'gr-chip',
    onclick: e => open(g.id, e.currentTarget),
  }, `${g.name} 그룹 · 계열사 ${g.codes.length}개`);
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
  if (bar && !bar.querySelector('.gr-open')) {
    bar.appendChild(h('button', {
      type: 'button', class: 'gr-open', 'aria-label': '기업집단(그룹) 보기', title: '공시대상기업집단(그룹)별 계열사 보기',
      onclick: e => open(null, e.currentTarget),
    }, iconSvg('<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>'),
    h('span', { class: 'gr-l', text: '그룹' })));
  }
}

/* 테마 탭 진입 시 상단에 "기업집단(그룹) 보기" 전환 띠를 따로 제공 (§3-36) */
function syncThemeBar() {
  const isTheme = typeof KH.market === 'function' && KH.market() === 'THEME';
  const mapCard = document.querySelector('main.layout > .mapcard') || document.getElementById('map')?.parentElement;
  if (!isTheme) {
    if (S.themeBar) S.themeBar.hidden = true;
    return;
  }
  if (!S.themeBar && mapCard) {
    S.themeBar = h('div', { class: 'gr-tbar' },
      h('span', { class: 'gr-tbar-txt', text: '주요 기업집단(삼성 · SK · 현대차 · LG 등)별로 따로 묶어 볼 수 있어요.' }),
      h('button', { type: 'button', class: 'gr-tbar-btn', onclick: e => open(null, e.currentTarget) }, '기업집단 보기'));
    mapCard.insertBefore(S.themeBar, mapCard.firstChild);
  }
  if (S.themeBar) S.themeBar.hidden = false;
}

mountButtons();
loadDoc();
syncThemeBar();
document.addEventListener('kh:render', () => { mountButtons(); syncThemeBar(); });
document.addEventListener('kh:data', () => { if (S.dlg && S.dlg.open) renderDlg(); });
document.addEventListener('kh:palette', () => { if (S.dlg && S.dlg.open) renderDlg(); });

root.KHGroups = {
  open,
  close,
  load: loadDoc,
  stockChip,
  groupOf: code => groupOfCode(S.doc, code),
  stats: () => computeGroupStats(S.doc, stockMap()),
  computeGroupStats,
  groupOfCode,
  sortGroups,
};
})(typeof window !== 'undefined' ? window : globalThis);
