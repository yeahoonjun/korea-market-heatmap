/* 종목 페이지 동종업종·테마 멀티 비교 탭 (Phase 2).
   같은 업종 · 같은 테마 · 관심종목(최대 5종목)의 정규화 수익률(%) 상대강도 차트(순수 SVG)와 핵심 지표(시세·기간·수급·52주 위치)
   비교 표를 제공해요. 순수 계산 함수(normalizeSeries · pickPeers)를 UMD로 내보내 Node에서 단위 테스트해요. */
((root) => {
'use strict';

const COLORS = ['var(--cmp-0)', 'var(--cmp-1)', 'var(--cmp-2)', 'var(--cmp-3)', 'var(--cmp-4)'];
const RANGES = [['1m', '1개월', 22], ['3m', '3개월', 65], ['1y', '1년', 245]];
const PERIOD_IX = { w1: 0, m1: 1, m3: 2, ytd: 3, y1: 4 };
const MINUS = '−';

/**
 * 여러 종목의 일봉 배열을 공통 시작일 기준 0.0% 누적 수익률 곡선으로 정규화해요.
 * @param {Record<string, Array<{t:string, c:number}>>} seriesMap
 * @param {string[]} codes
 */
function normalizeSeries(seriesMap, codes) {
  const clean = new Map();
  for (const c of codes || []) {
    const raw = (seriesMap && seriesMap[c]) || [];
    const m = new Map();
    for (const b of raw) {
      if (b && typeof b.t === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.t) && isFinite(+b.c) && +b.c > 0) m.set(b.t, +b.c);
    }
    if (m.size >= 2) clean.set(c, m);
  }
  const active = (codes || []).filter(c => clean.has(c));
  if (!active.length) return { dates: [], series: [], min: -5, max: 5 };

  // 공통 시작일: 첫 번째 종목(기준 종목)의 날짜 축에서 모든 유효 종목 중 가장 늦은 첫 거래일 이후부터
  const firstDays = active.map(c => [...clean.get(c).keys()].sort()[0]);
  const startDay = firstDays.slice().sort().pop();
  const dateSet = new Set();
  for (const c of active) for (const d of clean.get(c).keys()) if (d >= startDay) dateSet.add(d);
  const dates = [...dateSet].sort();
  if (dates.length < 2) return { dates: [], series: [], min: -5, max: 5 };

  let min = 0, max = 0;
  const series = [];
  for (const c of active) {
    const m = clean.get(c);
    // 시작일 또는 그 이후 첫 유효 종가를 0% 기준가로
    let base = null;
    for (const d of dates) if (m.has(d)) { base = m.get(d); break; }
    if (!(base > 0)) continue;
    const pts = [];
    let last = 0;
    for (let i = 0; i < dates.length; i++) {
      const d = dates[i];
      if (!m.has(d)) continue;
      const v = (m.get(d) / base - 1) * 100;
      if (v < min) min = v;
      if (v > max) max = v;
      pts.push({ i, d, v });
      last = v;
    }
    if (pts.length >= 2) series.push({ code: c, pts, last });
  }
  if (max - min < 2) { min -= 1; max += 1; }
  return { dates, series, min, max };
}

/**
 * 기준 종목과 비교할 대표 종목(최대 maxN개)을 고릅니다.
 */
function pickPeers(code, mode, stocks, themesData, watchList, maxN = 5) {
  const c0 = String(code || '');
  const byCode = new Map((stocks || []).map(s => [String(s.c), s]));
  const base = byCode.get(c0) || null;
  const samePref = !/0$/.test(c0);
  const out = [c0];
  let themeName = '';

  const add = list => {
    const sorted = list
      .filter(s => s && s.c && String(s.c) !== c0 && (samePref || /0$/.test(String(s.c))))
      .sort((a, b) => (+b.cap || 0) - (+a.cap || 0));
    for (const s of sorted) {
      if (out.length >= maxN) break;
      const sc = String(s.c);
      if (!out.includes(sc)) out.push(sc);
    }
  };

  if (mode === 'theme' && themesData && Array.isArray(themesData.themes)) {
    const hits = themesData.themes.filter(t => Array.isArray(t.codes) && t.codes.map(String).includes(c0));
    hits.sort((a, b) => (+b.cap || 0) - (+a.cap || 0));
    if (hits.length) {
      themeName = String(hits[0].name || '');
      add(hits[0].codes.map(c => byCode.get(String(c))).filter(Boolean));
    }
  } else if (mode === 'watch') {
    for (const wc of watchList || []) {
      if (out.length >= maxN) break;
      const sc = String(wc);
      if (sc !== c0 && !out.includes(sc)) out.push(sc);
    }
  } else if (base && base.i) {
    add((stocks || []).filter(s => s.i === base.i));
    if (out.length < maxN && base.s) add((stocks || []).filter(s => s.s === base.s));
  }
  return { codes: out.slice(0, maxN), themeName };
}

// 기준 종목은 항상 0번이에요. 검색이 끝날 때까지 기존 순서와 선 색상을 유지해요.
function editCodes(codes, incoming, replacing = '') {
  if (!codes.length || !incoming || codes.includes(incoming)) return codes;
  if (!replacing) return codes.length < 5 ? [...codes, incoming] : codes;
  const i = codes.indexOf(replacing);
  return i > 0 ? codes.map((code, j) => j === i ? incoming : code) : codes;
}

const API = { normalizeSeries, pickPeers, editCodes };
if (typeof module === 'object' && module && module.exports) module.exports = API;
if (!root || !root.KH || root.KHCompare) return;

/* ───────── 브라우저 UI (종목 페이지 '비교' 탭) ───────── */
const KH = root.KH;
const h = KH.h;
const LIVE = KH.MODE === 'live';

const S = {
  code: '',
  mode: 'ind',         // 'ind' | 'theme' | 'watch' | 'custom'
  range: '3m',         // '1m' | '3m' | '1y'
  codes: [],
  replacing: '',
  active: -1,
  themeName: '',
  panel: null,
  gen: 0,
  aux: {},
  auxReady: null,
  bars: new Map(),     // `${code}|${count}` → Array<{t, c}>
  norm: null,
  hoverIdx: -1,
  els: null,
};

const svgEl = (tag, attrs, ...kids) => {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, String(v));
  for (const k of kids.flat(Infinity)) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
};
const fmtPct = (v, d = 1) => (v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : v < 0 ? MINUS : '') + Math.abs(v).toFixed(d) + '%');
const pctCls = v => (v == null || !isFinite(v) ? 'flat' : v > 0 ? 'up' : v < 0 ? 'dn' : 'flat');
const nameOf = c => { const st = KH.stock(c); return (st && st.n) || c; };
const rangeCount = () => (RANGES.find(x => x[0] === S.range) || RANGES[1])[2];

function ensureAux() {
  if (!S.auxReady) S.auxReady = Promise.all([
    KH.loadData('themes').catch(() => null),
    KH.loadData('periods').catch(() => null),
    KH.loadData('flows').catch(() => null),
    KH.loadData('marks').catch(() => null),
  ]).then(([themes, periods, flows, marks]) => {
    S.aux = { themes, periods, flows, marks };
  });
  return S.auxReady;
}

async function fetchDayBars(code, count) {
  const key = `${code}|${count}`;
  if (S.bars.has(key)) return S.bars.get(key);
  if (!LIVE) return [];
  const url = `api/stock/${code}/chart?iv=day&count=${count}&warm=0`;
  try {
    const j = typeof KH.sharedFetch === 'function'
      ? await KH.sharedFetch(url, { ttl: 300e3, timeout: 12e3 })
      : await fetch(url).then(r => (r.ok ? r.json() : null));
    const rows = Array.isArray(j && j.bars) ? j.bars.filter(b => b && b.t && isFinite(+b.c)).map(b => ({ t: String(b.t), c: +b.c })) : [];
    if (rows.length) S.bars.set(key, rows);
    return rows;
  } catch (e) {
    return [];
  }
}

function selectGroup(mode) {
  clearEdit();
  S.mode = mode;
  const watch = KH.watch && typeof KH.watch.list === 'function' ? KH.watch.list() : [];
  const picked = pickPeers(S.code, mode, KH.stocks(), S.aux.themes, watch, 5);
  S.codes = picked.codes;
  S.themeName = picked.themeName;
  S.hoverIdx = -1;
  renderAll();
  loadCharts();
}

async function loadCharts() {
  if (!S.codes.length || !S.els) return;
  const g = ++S.gen, cnt = rangeCount(), codes = S.codes.slice();
  S.norm = null;
  S.els.read.replaceChildren();
  if (!LIVE) return renderChart();
  S.els.chartHost.replaceChildren(h('p', { class: 'cmp-msg', text: '비교 차트를 불러오는 중이에요…' }));
  const map = {};
  await Promise.all(codes.map(async c => { map[c] = await fetchDayBars(c, cnt); }));
  if (g !== S.gen) return;
  S.norm = normalizeSeries(map, codes);
  S.hoverIdx = -1;
  renderChart();
}

function renderReadout(idx) {
  const E = S.els, N = S.norm;
  if (!E || !N || !N.dates.length) return;
  const i = idx >= 0 && idx < N.dates.length ? idx : N.dates.length - 1;
  const dt = N.dates[i];
  const items = [];
  for (let si = 0; si < N.series.length; si++) {
    const sr = N.series[si];
    const pt = sr.pts.find(p => p.i === i) || sr.pts.filter(p => p.i <= i).pop();
    const val = pt ? pt.v : null;
    const ci = Math.max(0, S.codes.indexOf(sr.code)) % COLORS.length;
    items.push({ code: sr.code, name: nameOf(sr.code), val, color: COLORS[ci] });
  }
  items.sort((a, b) => (b.val ?? -Infinity) - (a.val ?? -Infinity));
  E.read.replaceChildren(
    h('span', { class: 'cmp-dt', text: dt }),
    ...items.map(it => h('span', { class: 'cmp-ri' },
      h('i', { class: 'cmp-dot', style: `--c:${it.color}`, 'aria-hidden': 'true' }),
      it.name, ' ', h('b', { class: pctCls(it.val), text: fmtPct(it.val, 1) }))));
}

function renderChart() {
  const E = S.els, N = S.norm;
  if (!E) return;
  if (!LIVE) {
    E.read.replaceChildren();
    E.chartHost.replaceChildren(h('p', { class: 'cmp-msg', text: '상대 강도 비교 차트는 실시간 버전에서 볼 수 있어요.' }));
    return;
  }
  if (!N || !N.series.length || N.dates.length < 2) {
    E.read.replaceChildren();
    E.chartHost.replaceChildren(h('p', { class: 'cmp-msg', text: '비교할 일봉 기록이 부족해요.' }));
    return;
  }
  // Match the SVG's coordinates to CSS pixels so axis text stays readable on phones.
  const W = E.chartHost.clientWidth;
  if (!W) return;
  const H = Math.max(168, Math.min(284, Math.round(W * 0.38))), padL = 8, padR = 60, padT = 14, padB = 22;
  const pw = W - padL - padR, ph = H - padT - padB;
  const span = Math.max(2, N.max - N.min), padV = span * 0.08;
  const lo = N.min - padV, hi = N.max + padV;
  const xOf = i => padL + (i / Math.max(1, N.dates.length - 1)) * pw;
  const yOf = v => padT + ((hi - v) / (hi - lo)) * ph;

  const yZero = yOf(0);
  const ticks = [0, ...[hi, lo].filter(v => Math.abs(yOf(v) - yZero) >= 16)];
  const xhair = svgEl('line', { class: 'cmp-xhair', x1: -10, x2: -10, y1: padT, y2: padT + ph, visibility: 'hidden' });

  const paths = N.series.map(sr => {
    const ci = Math.max(0, S.codes.indexOf(sr.code)) % COLORS.length;
    const isBase = sr.code === S.code;
    const d = sr.pts.map((p, k) => `${k ? 'L' : 'M'}${xOf(p.i).toFixed(1)} ${yOf(p.v).toFixed(1)}`).join('');
    return svgEl('path', { class: 'cmp-ln', d, stroke: COLORS[ci], 'stroke-width': isBase ? 2.4 : 1.5, opacity: isBase ? 1 : 0.85 });
  });

  const last = N.dates.length - 1;
  const indices = last === 1 ? [0, last] : [0, Math.floor(last / 2), last];
  const dateLabels = indices.map(idx => {
    const dt = N.dates[idx].slice(5).replace('-', '/');
    return svgEl('text', { class: 'cmp-ax', x: xOf(idx).toFixed(1), y: H - 5, 'text-anchor': !idx ? 'start' : idx === last ? 'end' : 'middle' }, dt);
  });

  const chartSvg = svgEl('svg', { class: 'cmp-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '종목별 누적 수익률 비교 차트' },
    ticks.map(t => svgEl('line', { class: t === 0 ? 'cmp-zero' : 'cmp-grid', x1: padL, x2: padL + pw, y1: yOf(t).toFixed(1), y2: yOf(t).toFixed(1) })),
    ticks.map(t => svgEl('text', { class: 'cmp-ax', x: W - 4, y: (yOf(t) + 4).toFixed(1), 'text-anchor': 'end' }, fmtPct(t, 1))),
    dateLabels,
    paths,
    xhair);

  const onMove = ev => {
    const rect = chartSvg.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    const xSvg = ((ev.clientX - rect.left) / rect.width) * W;
    const ratio = Math.max(0, Math.min(1, (xSvg - padL) / pw));
    const idx = Math.round(ratio * (N.dates.length - 1));
    if (idx === S.hoverIdx) return;
    S.hoverIdx = idx;
    const x = xOf(idx).toFixed(1);
    xhair.setAttribute('x1', x); xhair.setAttribute('x2', x); xhair.setAttribute('visibility', 'visible');
    renderReadout(idx);
  };
  const onLeave = () => {
    S.hoverIdx = -1;
    xhair.setAttribute('visibility', 'hidden');
    renderReadout(-1);
  };
  chartSvg.addEventListener('pointermove', onMove);
  chartSvg.addEventListener('pointerleave', onLeave);

  E.chartHost.replaceChildren(chartSvg);
  renderReadout(-1);
}

function hideSuggestions() {
  const E = S.els;
  S.active = -1;
  E.sugg.hidden = true;
  E.sugg.replaceChildren();
  E.addIn.setAttribute('aria-expanded', 'false');
  E.addIn.removeAttribute('aria-activedescendant');
}

function clearEdit() {
  S.replacing = '';
  if (!S.els) return;
  S.els.addIn.value = '';
  hideSuggestions();
}

function focusChip(code) {
  const chip = Array.from(S.els.chips.querySelectorAll('.cmp-change')).find(b => b.dataset.code === code);
  (chip || S.els.addIn).focus();
}

function cancelEdit() {
  const E = S.els;
  if (!E || (!S.replacing && !E.addIn.value && E.sugg.hidden)) return false;
  const previous = S.replacing;
  clearEdit();
  renderChips();
  focusChip(previous);
  return true;
}

function applyCodes(codes, focusCode) {
  if (codes === S.codes) return;
  clearEdit();
  S.codes = codes;
  S.mode = 'custom';
  renderAll();
  loadCharts();
  focusChip(focusCode);
}

function updateHint(note) {
  const left = 5 - S.codes.length;
  S.els.hint.textContent = note || (S.replacing
    ? `${nameOf(S.replacing)} 대신 넣을 종목을 선택하세요.`
    : left ? `${left}종목 더 추가할 수 있어요.` : '5종목을 비교 중이에요. 이름을 눌러 바꿀 수 있어요.');
}

function suggest() {
  const E = S.els;
  hideSuggestions();
  const q = E.addIn.value.trim().toLowerCase();
  if (!q) return updateHint();
  const matches = KH.stocks().filter(s => s.n.toLowerCase().includes(q) || s.c.toLowerCase().includes(q));
  const hits = matches.filter(s => !S.codes.includes(s.c)).slice(0, 8);
  if (!hits.length) return updateHint(matches.length ? '이미 비교 중인 종목이에요.' : '일치하는 종목이 없어요.');
  updateHint();
  E.sugg.replaceChildren(...hits.map((s, i) => h('button', {
    type: 'button', role: 'option', id: 'cmp-opt-' + i, tabindex: '-1', 'aria-selected': 'false',
    onmousedown: ev => ev.preventDefault(),
    onclick: () => applyCodes(editCodes(S.codes, s.c, S.replacing), s.c),
  }, h('span', { text: s.n }), h('small', { text: s.c }))));
  E.sugg.hidden = false;
  E.sugg.scrollTop = 0;
  E.addIn.setAttribute('aria-expanded', 'true');
}

function searchKey(ev) {
  if (ev.isComposing || ev.keyCode === 229) return;
  const E = S.els, options = E.sugg.children;
  if (E.sugg.hidden || !options.length) return;
  if (ev.key === 'Enter') {
    ev.preventDefault();
    options[Math.max(0, S.active)].click();
    return;
  }
  if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
  ev.preventDefault();
  const dir = ev.key === 'ArrowDown' ? 1 : -1;
  const i = S.active < 0 ? (dir > 0 ? 0 : options.length - 1) : (S.active + dir + options.length) % options.length;
  if (S.active >= 0) options[S.active].setAttribute('aria-selected', 'false');
  S.active = i;
  options[i].setAttribute('aria-selected', 'true');
  E.addIn.setAttribute('aria-activedescendant', options[i].id);
  options[i].scrollIntoView({ block: 'nearest' });
}

function renderChips() {
  const E = S.els;
  if (!E) return;
  const chips = S.codes.map((c, idx) => {
    const dot = h('i', { class: 'cmp-dot', style: `--c:${COLORS[idx % COLORS.length]}`, 'aria-hidden': 'true' });
    const name = h('span', { class: 'cmp-name', text: nameOf(c) });
    if (c === S.code) return h('span', { class: 'cmp-chip base' }, dot, name, h('small', { text: '기준' }));
    return h('span', { class: 'cmp-chip' },
      h('button', {
        type: 'button', class: 'cmp-change', 'data-code': c, 'aria-pressed': String(S.replacing === c),
        'aria-label': `${nameOf(c)} 다른 종목으로 교체`,
        onclick: () => {
          if (S.replacing === c) return cancelEdit();
          clearEdit();
          S.replacing = c;
          renderChips();
          E.addIn.focus();
        },
      }, dot, name),
      h('button', {
        type: 'button', class: 'cmp-rm', 'aria-label': `${nameOf(c)} 비교에서 빼기`,
        onclick: () => applyCodes(S.codes.filter(x => x !== c)), text: '×',
      }));
  });
  E.chips.replaceChildren(...chips);
  updateHint();
  E.cancel.hidden = !S.replacing;
  E.addIn.placeholder = S.replacing ? '새 종목명 또는 코드' : '추가할 종목명 또는 코드';
  E.addIn.setAttribute('aria-label', S.replacing ? nameOf(S.replacing) + ' 대신 넣을 종목' : '비교할 종목 추가');
  if (S.codes.length < 5 || S.replacing) {
    if (!E.addBox.isConnected) E.hint.after(E.addBox);
  } else E.addBox.remove();
}

function renderTable() {
  const E = S.els;
  if (!E) return;
  const pMap = KH.periodsFor(S.aux.periods)?.c;
  const fMap = S.aux.flows && S.aux.flows.f ? S.aux.flows.f : null;
  const mMap = S.aux.marks && S.aux.marks.c ? S.aux.marks.c : null;

  const pRet = (c, p, key) => {
    const arr = pMap && pMap[c], bp = arr ? +arr[PERIOD_IX[key]] : 0;
    return p > 0 && bp > 0 ? (p / bp - 1) * 100 : null;
  };
  const pos52 = (c, p) => {
    const arr = mMap && mMap[c];
    if (!arr || !(p > 0)) return null;
    const hi = +arr[1], lo = +arr[2];
    if (!(hi > lo)) return null;
    return Math.max(0, Math.min(100, Math.round(((p - lo) / (hi - lo)) * 100)));
  };
  const fmtFlow = v => (v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : v < 0 ? MINUS : '') + Math.round(Math.abs(v)).toLocaleString('ko-KR') + '억');

  const tbody = h('tbody', null, S.codes.map((c, idx) => {
    const q = (typeof KH.quote === 'function' ? KH.quote(c) : null) || KH.stock(c);
    const p = q ? +q.p : 0, r = q ? +q.r : null;
    const fr = fMap && fMap[c] ? fMap[c] : null;
    const f5 = fr && isFinite(+fr[3]) ? +fr[3] : null;
    const i5 = fr && isFinite(+fr[4]) ? +fr[4] : null;
    const pos = pos52(c, p);
    const cellPct = v => h('td', { class: pctCls(v), text: fmtPct(v, 1) });
    return h('tr', { class: c === S.code ? 'base' : null },
      h('td', null, h('button', {
        type: 'button', class: 'cmp-go',
        onclick: () => { if (c !== S.code && typeof KH.openStock === 'function') KH.openStock(c, {}); },
      }, h('i', { class: 'cmp-dot', style: `--c:${COLORS[idx % COLORS.length]}`, 'aria-hidden': 'true' }), nameOf(c))),
      h('td', { text: p > 0 ? KH.fmt.int(Math.round(p)) : '—' }),
      cellPct(r),
      cellPct(pRet(c, p, 'w1')),
      cellPct(pRet(c, p, 'm1')),
      cellPct(pRet(c, p, 'm3')),
      cellPct(pRet(c, p, 'y1')),
      h('td', { text: q && q.cap > 0 ? KH.fmt.eok(q.cap) : '—' }),
      h('td', { text: q && q.tv > 0 ? KH.fmt.eok(q.tv) : '—' }),
      h('td', { class: pctCls(f5), text: fmtFlow(f5) }),
      h('td', { class: pctCls(i5), text: fmtFlow(i5) }),
      h('td', { text: pos != null ? `${pos}%` : '—' }));
  }));

  E.tbox.replaceChildren(h('table', { class: 'cmp-tbl' },
    h('thead', null, h('tr', null,
      ['종목', '현재가', '오늘', '1주', '1개월', '3개월', '1년', '시총', '거래대금', '외인 5일', '기관 5일', '52주 위치'].map(t => h('th', { scope: 'col', text: t })))),
    tbody));
}

function renderAll() {
  const E = S.els;
  if (!E) return;
  for (const b of E.modeSeg.querySelectorAll('button[data-m]')) b.setAttribute('aria-pressed', String(b.dataset.m === S.mode));
  for (const b of E.rangeSeg.querySelectorAll('button[data-r]')) b.setAttribute('aria-pressed', String(b.dataset.r === S.range));
  E.note.textContent = S.mode === 'theme' && S.themeName
    ? `테마 '${S.themeName}' 시총 상위 종목과 비교해요 · 시작일 종가를 0%로 맞춘 누적 수익률이에요.`
    : '시작일 종가를 0%로 맞춘 상대 강도(%) 비교예요 · 표의 종목 이름을 누르면 상세 화면으로 이동해요.';
  renderChips();
  renderTable();
}

function build(panel) {
  S.panel = panel;
  const modeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': '비교 대상' },
    [['ind', '같은 업종'], ['theme', '같은 테마'], ['watch', '관심종목']].map(([m, l]) =>
      h('button', { type: 'button', 'data-m': m, 'aria-pressed': 'false', onclick: () => selectGroup(m), text: l })));
  const rangeSeg = h('div', { class: 'seg', role: 'group', 'aria-label': '비교 기간' },
    RANGES.map(([k, l]) =>
      h('button', { type: 'button', 'data-r': k, 'aria-pressed': 'false', onclick: () => { S.range = k; clearEdit(); renderAll(); loadCharts(); }, text: l })));

  const hint = h('p', { class: 'cmp-hint', id: 'cmp-hint', role: 'status' });
  const sugg = h('div', { class: 'cmp-sugg', id: 'cmp-sugg', role: 'listbox', 'aria-label': '비교할 종목', hidden: true });
  const addIn = h('input', {
    class: 'cmp-in', type: 'search', role: 'combobox', autocomplete: 'off', 'aria-autocomplete': 'list',
    'aria-controls': 'cmp-sugg', 'aria-expanded': 'false', 'aria-describedby': 'cmp-hint',
    onfocus: suggest, oncompositionstart: hideSuggestions, oncompositionend: suggest,
    oninput: ev => { if (!ev.isComposing) suggest(); },
    onkeydown: searchKey,
  });
  const cancel = h('button', { type: 'button', class: 'cmp-cancel', text: '취소', onclick: cancelEdit });
  const addBox = h('div', { class: 'cmp-addbox', onfocusout: ev => {
    if (!addBox.contains(ev.relatedTarget)) { hideSuggestions(); updateHint(); }
  } }, addIn, cancel, sugg);
  const chips = h('div', { class: 'cmp-chips' });
  const read = h('div', { class: 'cmp-read' });
  const chartHost = h('div', null);
  const tbox = h('div', { class: 'cmp-tbox' });
  const note = h('p', { class: 'cmp-note' });

  const wrap = h('div', { class: 'cmp-wrap' },
    h('div', { class: 'cmp-top' }, h('div', { class: 'cmp-segs' }, modeSeg), h('div', { class: 'cmp-segs' }, rangeSeg)),
    h('div', { class: 'cmp-editor' }, chips, hint),
    h('div', { class: 'cmp-card' }, read, chartHost),
    tbox,
    note);
  panel.replaceChildren(wrap);
  if (KH.ui && typeof KH.ui.seg === 'function') { KH.ui.seg(modeSeg); KH.ui.seg(rangeSeg); }
  S.els?.resize?.disconnect();
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
    const svg = chartHost.querySelector('.cmp-svg');
    if (S.norm && chartHost.clientWidth && svg?.viewBox.baseVal.width !== chartHost.clientWidth) {
      S.hoverIdx = -1;
      renderChart();
    }
  }) : null;
  resize?.observe(chartHost);
  S.els = { modeSeg, rangeSeg, chips, hint, addBox, addIn, cancel, sugg, read, chartHost, tbox, note, resize };
}

async function show(code, panel) {
  if (!S.els && panel) build(panel);
  const c = String(code || '');
  const changed = c !== S.code || !S.codes.length;
  const gen = ++S.gen;
  await ensureAux();
  if (gen !== S.gen) return;
  S.code = c;
  if (changed) {
    selectGroup(S.mode === 'custom' ? 'ind' : S.mode);
  } else {
    if (!S.els.addBox.contains(document.activeElement)) renderAll();
    else renderTable();
    if (!S.norm) loadCharts();
  }
}

function hide() { S.gen++; clearEdit(); }
function reset() { hide(); S.code = ''; S.codes = []; S.norm = null; S.hoverIdx = -1; }

root.KHCompare = Object.assign({ build, show, hide, reset, cancelEdit }, API);
})(typeof window !== 'undefined' ? window : null);
