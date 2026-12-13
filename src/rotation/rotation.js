/* 장중 섹터 회전 타임라인 & 오늘의 시장 요약 1장 이미지 저장 (Phase 4-C, 로드맵 3번):
   ① 기존 /api/replay?date= 5분 프레임으로 09:00 → 15:30 섹터별 시총가중 등락률 · 순위 이동(범프 차트) 시각화 (추가 호출/KV 쓰기 0)
   ② KHSummary.model() 기반 1080×1350 SNS 공유용 시장 요약 1장 PNG 저장 (현재 테마 · 팔레트 반영, 유의 문구 마지막 줄) */
((root) => {
'use strict';

const MINUS = '−';
const fmtHm = t => {
  const s = String(t || '').replace(/\D/g, '');
  return s.length === 4 ? `${s.slice(0, 2)}:${s.slice(2)}` : String(t || '');
};

/**
 * 순수 장중 섹터 회전 계산기:
 * @param {{ date?:string, codes:string[], frames:Array<{t:string, p?:number[], r:Array<number|null>}> }} replay
 * @param {Map<string,{s?:string,cap?:number,m?:string}>|Record<string,{s?:string,cap?:number,m?:string}>} stockMap
 * @param {{ market?: 'ALL'|'K'|'Q', minStocks?: number }} [opts]
 */
function computeSectorRotation(replay, stockMap, opts) {
  const o = opts || {};
  const mkt = o.market === 'K' || o.market === 'Q' ? o.market : 'ALL';
  const minStocks = Number.isInteger(o.minStocks) && o.minStocks > 0 ? o.minStocks : 2;
  const codes = Array.isArray(replay && replay.codes) ? replay.codes : [];
  const frames = Array.isArray(replay && replay.frames) ? replay.frames : [];
  if (!codes.length || frames.length < 2) return null;

  const get = stockMap instanceof Map ? (c => stockMap.get(c)) : (c => stockMap && stockMap[c]);
  // 코드 인덱스별 섹터·시총 매핑
  const secOfIdx = new Array(codes.length).fill('');
  const capOfIdx = new Array(codes.length).fill(0);
  const secMeta = new Map(); // secName → { count, cap }

  for (let i = 0; i < codes.length; i++) {
    const st = get(codes[i]);
    if (!st || !st.s || st.s === '기타') continue;
    if (mkt !== 'ALL' && st.m !== mkt) continue;
    const cap = +st.cap > 0 ? +st.cap : 1;
    secOfIdx[i] = st.s;
    capOfIdx[i] = cap;
    let info = secMeta.get(st.s);
    if (!info) secMeta.set(st.s, info = { count: 0, cap: 0 });
    info.count++;
    info.cap += cap;
  }

  const validSecs = [...secMeta.entries()]
    .filter(([, v]) => v.count >= minStocks)
    .map(([name]) => name);
  if (validSecs.length < 2) return null;
  const validSet = new Set(validSecs);

  const times = [];
  const seriesBySec = new Map(validSecs.map(s => [s, []]));
  const ranksBySec = new Map(validSecs.map(s => [s, []]));

  for (const fr of frames) {
    if (!fr || !Array.isArray(fr.r)) continue;
    const acc = new Map(); // sec → [wSum, cSum]
    for (let i = 0; i < codes.length; i++) {
      const sec = secOfIdx[i];
      if (!sec || !validSet.has(sec)) continue;
      const rv = fr.r[i];
      if (rv == null || !isFinite(+rv)) continue;
      const w = capOfIdx[i];
      let a = acc.get(sec);
      if (!a) acc.set(sec, a = [0, 0]);
      a[0] += w * (+rv);
      a[1] += w;
    }
    if (acc.size < 2) continue;
    times.push(fmtHm(fr.t));
    const snapshot = [];
    for (const sec of validSecs) {
      const a = acc.get(sec);
      const val = a && a[1] > 0 ? Math.round((a[0] / a[1]) * 100) / 100 : null;
      seriesBySec.get(sec).push(val);
      snapshot.push({ sec, val: val == null ? -Infinity : val });
    }
    snapshot.sort((a, b) => b.val - a.val || a.sec.localeCompare(b.sec));
    snapshot.forEach((x, idx) => {
      ranksBySec.get(x.sec).push(isFinite(x.val) ? idx + 1 : null);
    });
  }

  if (times.length < 2) return null;
  const T = times.length;
  const sectors = validSecs.map(name => {
    const series = seriesBySec.get(name);
    const ranks = ranksBySec.get(name);
    const firstR = series.find(v => v != null) ?? 0;
    let lastR = firstR;
    for (let i = T - 1; i >= 0; i--) { if (series[i] != null) { lastR = series[i]; break; } }
    const firstRank = ranks.find(v => v != null) ?? validSecs.length;
    let lastRank = firstRank;
    for (let i = T - 1; i >= 0; i--) { if (ranks[i] != null) { lastRank = ranks[i]; break; } }
    const leadFrames = ranks.filter(rk => rk === 1).length;
    const meta = secMeta.get(name);
    return {
      name,
      count: meta.count,
      cap: meta.cap,
      series,
      ranks,
      firstR,
      lastR,
      deltaR: Math.round((lastR - firstR) * 100) / 100,
      firstRank,
      lastRank,
      rankShift: firstRank - lastRank, // 양수 = 순위 상승 (예: 8위 → 2위 = +6)
      leadPct: Math.round((leadFrames / T) * 100),
    };
  }).sort((a, b) => a.lastRank - b.lastRank || b.lastR - a.lastR);

  const riser = sectors.slice().sort((a, b) => (b.rankShift - a.rankShift) || (b.deltaR - a.deltaR))[0] || null;
  const faller = sectors.slice().sort((a, b) => (a.rankShift - b.rankShift) || (a.deltaR - b.deltaR))[0] || null;
  const leader = sectors[0] || null;

  return {
    date: replay.date || '',
    market: mkt,
    times,
    sectors,
    highlights: { riser, faller, leader },
  };
}

/**
 * 오늘의 시장 요약 1장 이미지용 순수 데이터 정규화 (KHSummary.model() → 1장 카드 구조)
 * @param {object} M
 */
function buildSummaryCardData(M) {
  const m = M || {};
  const NF0 = new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 0 });
  const NF1 = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const NF2 = new Intl.NumberFormat('ko-KR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtPct = (v, d = 2) => {
    if (v == null || !isFinite(+v)) return '—';
    const n = +(+v).toFixed(d);
    return (n > 0 ? '+' : n < 0 ? MINUS : '') + Math.abs(n).toFixed(d) + '%';
  };
  const fmtAmt = v => {
    if (v == null || !isFinite(+v)) return '—';
    const n = +v, a = Math.abs(n);
    if (a < 0.5) return '0억';
    const sg = n > 0 ? '+' : MINUS;
    return sg + (a >= 10000 ? NF1.format(a / 10000) + '조' : NF0.format(Math.round(a)) + '억');
  };

  const indices = (Array.isArray(m.idx) ? m.idx : []).slice(0, 2).map(x => ({
    name: String(x.name || ''),
    val: isFinite(+x.v) ? NF2.format(+x.v) : '—',
    r: isFinite(+x.r) ? +x.r : 0,
    pct: fmtPct(x.r, 2),
  }));

  const br = m.br ? {
    up: +m.br.up || 0,
    flat: +m.br.flat || 0,
    dn: +m.br.dn || 0,
    lu: +m.br.lu || 0,
    ld: +m.br.ld || 0,
    total: (+m.br.up || 0) + (+m.br.flat || 0) + (+m.br.dn || 0),
    say: String(m.br.say || ''),
  } : null;

  const fl = m.mflows || m.flows;
  const flows = fl && Array.isArray(fl.all) ? [
    { label: '외국인', v: +fl.all[0] || 0, text: fmtAmt(fl.all[0]) },
    { label: '기관', v: +fl.all[1] || 0, text: fmtAmt(fl.all[1]) },
    { label: '개인', v: +fl.all[2] || 0, text: fmtAmt(fl.all[2]) },
  ] : [];

  const indUp = (Array.isArray(m.indUp) ? m.indUp : []).slice(0, 3).map(x => ({ name: x.name, r: +x.r || 0, pct: fmtPct(x.r, 2) }));
  const indDn = (Array.isArray(m.indDn) ? m.indDn : []).slice(0, 3).map(x => ({ name: x.name, r: +x.r || 0, pct: fmtPct(x.r, 2) }));
  const thUp = (Array.isArray(m.thUp) ? m.thUp : []).slice(0, 3).map(x => ({ name: x.name, r: +x.r || 0, pct: fmtPct(x.r, 2) }));

  const movers = [];
  if (m.bigUp) movers.push({ tag: '시총 상위 강세', name: m.bigUp.n, r: +m.bigUp.r || 0, text: fmtPct(m.bigUp.r, 2) });
  if (m.bigDn) movers.push({ tag: '시총 상위 약세', name: m.bigDn.n, r: +m.bigDn.r || 0, text: fmtPct(m.bigDn.r, 2) });
  for (const s of (Array.isArray(m.surge) ? m.surge : []).slice(0, 2)) {
    movers.push({ tag: '거래 급증', name: s.n, r: 0, text: `${NF1.format(Math.floor((+s.mult || 0) * 10) / 10)}배` });
  }

  return {
    pill: String(m.pill || '오늘 시장'),
    when: String(m.when || ''),
    headline: String(m.headline || '오늘의 한국 증시 요약'),
    indices,
    br,
    flows,
    indUp,
    indDn,
    thUp,
    movers,
    disclaimer: '투자 판단의 근거로 쓰지 마세요.',
  };
}

const API = { computeSectorRotation, buildSummaryCardData };
if (typeof module === 'object' && module && module.exports) module.exports = API;
if (!root || !root.KH || root.KHRotation) return;

/* ───────── 브라우저 UI ───────── */
const KH = root.KH;
const h = KH.h;
const LIVE = KH.MODE === 'live';
const LINE_COLS = ['#e66101', '#1b9e77', '#5e81ac', '#d95f02', '#b48ead', '#ebcb8b', '#88c0d0'];
const fmtPct = v => (v == null || !isFinite(v) ? '—' : (v > 0 ? '+' : v < 0 ? MINUS : '') + Math.abs(v).toFixed(2) + '%');

const S = {
  dlg: null,
  body: null,
  opener: null,
  dates: [],
  date: '',
  market: 'ALL',
  mode: 'ratio',   // 'ratio' | 'rank'
  cache: new Map(), // date → replay json
  loading: false,
  err: '',
  pickedSec: '',
  hoverIdx: -1,
};

function stockMap() {
  const m = new Map();
  for (const s of (typeof KH.stocks === 'function' ? KH.stocks() : []) || []) {
    if (s && s.c) m.set(s.c, s);
  }
  return m;
}

async function fetchJson(url) {
  if (typeof KH.sharedFetch === 'function') return KH.sharedFetch(url, { ttl: 60000, timeout: 10000 });
  const r = await fetch(url);
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}

async function ensureDates() {
  if (!LIVE || S.dates.length) return;
  try {
    const j = await fetchJson('api/replay/dates');
    if (j && Array.isArray(j.dates)) {
      S.dates = j.dates.slice(0, 20);
      if (!S.date && S.dates.length) S.date = S.dates[0];
    }
  } catch (e) {
    S.err = '리플레이 날짜 목록을 불러오지 못했어요.';
  }
}

async function loadDate(date) {
  if (!LIVE || !date) return;
  if (S.cache.has(date)) { S.err = ''; renderDlg(); return; }
  S.loading = true; S.err = ''; renderDlg();
  try {
    const j = await fetchJson(`api/replay?date=${encodeURIComponent(date)}`);
    S.cache.set(date, j);
  } catch (e) {
    S.err = '해당 날짜의 5분 장중 기록을 불러오지 못했어요.';
  } finally {
    S.loading = false;
    renderDlg();
  }
}

function pickLines(rot) {
  const secs = rot.sectors;
  const pick = [];
  const add = x => { if (x && !pick.includes(x)) pick.push(x); };
  for (const x of secs.slice(0, 4)) add(x);
  add(rot.highlights.riser);
  add(rot.highlights.faller);
  for (const x of secs.slice(-2)) add(x);
  return pick.slice(0, LINE_COLS.length);
}

function buildSvgChart(rot, lines) {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs, kids) => {
    const n = document.createElementNS(SVG_NS, tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
    if (kids) for (const c of kids) if (c) n.appendChild(c);
    return n;
  };

  const W = 520, H = 220, PL = 42, PR = 14, PT = 14, PB = 26;
  const cw = W - PL - PR, ch = H - PT - PB;
  const T = rot.times.length;
  const N = rot.sectors.length;
  const xAt = i => PL + (T <= 1 ? 0 : (i / (T - 1)) * cw);

  let yMin = -1, yMax = 1;
  if (S.mode === 'rank') {
    yMin = 1; yMax = Math.max(2, N);
  } else {
    let lo = Infinity, hi = -Infinity;
    for (const s of lines) for (const v of s.series) if (v != null) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!isFinite(lo)) { lo = -2; hi = 2; }
    const pad = Math.max(0.4, (hi - lo) * 0.12);
    yMin = lo - pad; yMax = hi + pad;
  }
  const yAt = v => S.mode === 'rank'
    ? PT + ((v - 1) / Math.max(1, yMax - 1)) * ch
    : PT + (1 - (v - yMin) / Math.max(0.01, yMax - yMin)) * ch;

  const children = [];
  // 가로 보조선
  const ticks = S.mode === 'rank'
    ? [1, Math.round((N + 1) / 2), N]
    : [yMax, 0, yMin].filter((v, idx, a) => idx === 0 || Math.abs(v - a[idx - 1]) > 0.25);
  for (const tv of ticks) {
    if (S.mode === 'ratio' && (tv < yMin || tv > yMax)) continue;
    const yy = yAt(tv);
    children.push(el('line', { x1: PL, x2: W - PR, y1: yy.toFixed(1), y2: yy.toFixed(1), class: tv === 0 && S.mode === 'ratio' ? 'rt-zero' : 'rt-grid' }));
    const lbl = el('text', { x: PL - 6, y: (yy + 3.5).toFixed(1), 'text-anchor': 'end', class: 'rt-ax' });
    lbl.textContent = S.mode === 'rank' ? `${tv}위` : `${tv > 0 ? '+' : tv < 0 ? MINUS : ''}${Math.abs(tv).toFixed(1)}%`;
    children.push(lbl);
  }

  // X축 시각 (시작 · 중간 · 끝)
  for (const idx of [0, Math.floor((T - 1) / 2), T - 1]) {
    const lbl = el('text', { x: xAt(idx).toFixed(1), y: H - 6, 'text-anchor': idx === 0 ? 'start' : idx === T - 1 ? 'end' : 'middle', class: 'rt-ax' });
    lbl.textContent = rot.times[idx];
    children.push(lbl);
  }

  // 라인 경로
  lines.forEach((sec, li) => {
    const vals = S.mode === 'rank' ? sec.ranks : sec.series;
    let d = '';
    for (let i = 0; i < T; i++) {
      if (vals[i] == null) continue;
      d += (d ? 'L' : 'M') + xAt(i).toFixed(1) + ' ' + yAt(vals[i]).toFixed(1);
    }
    const dim = S.pickedSec && S.pickedSec !== sec.name;
    children.push(el('path', {
      d, fill: 'none', stroke: LINE_COLS[li % LINE_COLS.length],
      'stroke-width': S.pickedSec === sec.name ? 3 : 2,
      opacity: dim ? 0.22 : 0.95,
    }));
  });

  // 호버 수직선
  const guide = el('line', { x1: 0, x2: 0, y1: PT, y2: H - PB, class: 'rt-guide', visibility: 'hidden' });
  children.push(guide);

  const svg = el('svg', { class: 'rt-svg', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': '장중 섹터 회전 차트' }, children);
  const tip = h('div', { class: 'rt-tip', text: '차트 위에 마우스나 손가락을 올리면 시각별 섹터 순위를 볼 수 있어요.' });

  const showAt = idx => {
    const ci = Math.max(0, Math.min(T - 1, idx));
    guide.setAttribute('x1', xAt(ci).toFixed(1));
    guide.setAttribute('x2', xAt(ci).toFixed(1));
    guide.setAttribute('visibility', 'visible');
    const items = lines.map(s => ({
      name: s.name,
      r: s.series[ci],
      rk: s.ranks[ci],
    })).sort((a, b) => (a.rk || 99) - (b.rk || 99));
    tip.textContent = `${rot.times[ci]} · ` + items.slice(0, 4).map(x => `${x.rk}위 ${x.name} ${fmtPct(x.r)}`).join(' · ');
  };

  svg.addEventListener('pointermove', e => {
    const rect = svg.getBoundingClientRect();
    if (!rect.width) return;
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const ratio = (px - PL) / Math.max(1, cw);
    showAt(Math.round(ratio * (T - 1)));
  });
  svg.addEventListener('pointerleave', () => {
    guide.setAttribute('visibility', 'hidden');
  });

  return { svg, tip };
}

function renderDlg() {
  if (!S.body) return;
  if (!LIVE) {
    S.body.replaceChildren(h('p', { class: 'rt-empty', text: '장중 섹터 회전 타임라인은 실시간 모드에서 5분 리플레이 기록을 불러와 보여 줘요.' }));
    return;
  }

  const old = document.activeElement;
  const focus = S.body.contains(old) ? old.matches('select') ? 'select' : old.textContent : null;
  const display = (...children) => {
    S.body.replaceChildren(...children);
    if (focus) [...S.body.querySelectorAll('select,button')].find(el =>
      focus === 'select' ? el.matches('select') : el.textContent === focus)?.focus({ preventScroll: true });
  };
  const dateSel = h('select', {
    class: 'rt-sel', 'aria-label': '날짜 선택',
    onchange: e => { S.date = e.target.value; loadDate(S.date); },
  }, S.dates.map(d => h('option', { value: d, selected: d === S.date ? 'selected' : null, text: d })));

  const mktTabs = h('div', { class: 'rt-seg', role: 'group', 'aria-label': '시장' },
    [['ALL', '전체'], ['K', '코스피'], ['Q', '코스닥']].map(([k, lb]) =>
      h('button', { type: 'button', class: 'rt-tab', 'aria-pressed': String(S.market === k), onclick: () => { S.market = k; renderDlg(); } }, lb)));

  const modeTabs = h('div', { class: 'rt-seg', role: 'group', 'aria-label': '차트 보기' },
    [['ratio', '등락률 추이'], ['rank', '순위 변화']].map(([k, lb]) =>
      h('button', { type: 'button', class: 'rt-tab', 'aria-pressed': String(S.mode === k), onclick: () => { S.mode = k; renderDlg(); } }, lb)));

  const ctrl = h('div', { class: 'rt-ctrl' }, dateSel, mktTabs, modeTabs);

  if (S.loading) {
    display(ctrl, h('p', { class: 'rt-empty', text: '5분 장중 기록을 불러오는 중…' }));
    return;
  }
  if (S.err) {
    display(ctrl, h('p', { class: 'rt-empty', text: S.err }));
    return;
  }
  const replay = S.cache.get(S.date);
  const rot = replay ? computeSectorRotation(replay, stockMap(), { market: S.market }) : null;
  if (!rot) {
    display(ctrl, h('p', { class: 'rt-empty', text: S.dates.length ? '표시할 섹터 회전 프레임이 부족해요.' : '기록된 장중 리플레이 날짜가 아직 없어요.' }));
    return;
  }

  const lines = pickLines(rot);
  const { svg, tip } = buildSvgChart(rot, lines);
  const legend = h('div', { class: 'rt-leg' }, lines.map((sec, i) =>
    h('button', {
      type: 'button', class: 'rt-lchip', 'aria-pressed': String(S.pickedSec === sec.name),
      onclick: () => { S.pickedSec = S.pickedSec === sec.name ? '' : sec.name; renderDlg(); },
    }, h('i', { class: 'rt-dot', style: `background:${LINE_COLS[i % LINE_COLS.length]}` }), `${sec.lastRank}위 ${sec.name}`)));

  const hi = rot.highlights;
  const kpis = h('div', { class: 'rt-kpis' }, [
    hi.leader ? h('div', { class: 'rt-kpi' },
      h('span', { class: 'rt-kl', text: '마감 1위 섹터' }),
      h('b', { class: 'rt-kv', text: hi.leader.name }),
      h('span', { class: 'rt-ks num', text: `${fmtPct(hi.leader.lastR)} · 1위 유지 ${hi.leader.leadPct}%` })) : null,
    hi.riser ? h('div', { class: 'rt-kpi' },
      h('span', { class: 'rt-kl', text: '장중 강세 전환' }),
      h('b', { class: 'rt-kv', text: hi.riser.name }),
      h('span', { class: 'rt-ks num', text: `${hi.riser.firstRank}위 → ${hi.riser.lastRank}위 (${hi.riser.rankShift >= 0 ? '+' : MINUS}${Math.abs(hi.riser.rankShift)})` })) : null,
    hi.faller ? h('div', { class: 'rt-kpi' },
      h('span', { class: 'rt-kl', text: '장중 약세 전환' }),
      h('b', { class: 'rt-kv', text: hi.faller.name }),
      h('span', { class: 'rt-ks num', text: `${hi.faller.firstRank}위 → ${hi.faller.lastRank}위 (${hi.faller.rankShift >= 0 ? '+' : MINUS}${Math.abs(hi.faller.rankShift)})` })) : null,
  ].filter(Boolean));

  const tbl = h('div', { class: 'rt-tbl' }, rot.sectors.map(s =>
    h('div', { class: 'rt-trow' },
      h('span', { class: 'rt-trk num', text: `${s.lastRank}위` }),
      h('b', { class: 'rt-tnm', text: s.name }),
      h('span', { class: 'rt-tsh num', text: `${s.firstRank}→${s.lastRank}위` }),
      h('span', { class: 'rt-tr num ' + (s.lastR > 0 ? 'up' : s.lastR < 0 ? 'dn' : 'flat'), text: fmtPct(s.lastR) }))));

  display(
    ctrl, kpis, svg, tip, legend, tbl,
    h('p', { class: 'rt-foot', text: `${rot.date} · ${rot.times[0]}~${rot.times[rot.times.length - 1]} (${rot.times.length}개 5분 프레임) · 시총가중 등락률` })
  );
}

function ensureDlg() {
  if (S.dlg) return S.dlg;
  const closeBtn = h('button', { type: 'button', class: 'rt-x', 'aria-label': '닫기', onclick: close }, '✕');
  const hd = h('div', { class: 'rt-hd' },
    h('h2', { class: 'rt-ttl', id: 'rt-ttl', text: '장중 섹터 회전 타임라인' }),
    closeBtn);
  S.body = h('div', { class: 'rt-body' });
  S.dlg = h('dialog', { class: 'rt-dlg', 'aria-labelledby': 'rt-ttl' }, hd, S.body);
  S.dlg.addEventListener('click', e => { if (e.target === S.dlg) close(); });
  S.dlg.addEventListener('close', () => {
    if (S.opener && S.opener.isConnected) { try { S.opener.focus({ preventScroll: true }); } catch (e) {} }
    S.opener = null;
  });
  document.body.appendChild(S.dlg);
  return S.dlg;
}

async function open(opener) {
  S.opener = opener || document.activeElement;
  const dlg = ensureDlg();
  if (!dlg.open) {
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
  }
  renderDlg();
  if (LIVE) {
    await ensureDates();
    if (S.date) await loadDate(S.date);
    else renderDlg();
  }
}

function close() {
  if (!S.dlg || !S.dlg.open) return;
  if (typeof S.dlg.close === 'function') S.dlg.close();
  else S.dlg.removeAttribute('open');
}

/* ───────── ② 오늘의 시장 요약 1장 PNG 저장 ───────── */
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function wrapText(ctx, text, x, y, maxW, lh, maxLines) {
  const words = String(text || '').split(/\s+/);
  let line = '', lines = 0;
  for (let i = 0; i < words.length; i++) {
    const cand = line ? line + ' ' + words[i] : words[i];
    if (ctx.measureText(cand).width > maxW && line) {
      lines++;
      if (lines >= maxLines) { ctx.fillText(line + '…', x, y); return y + lh; }
      ctx.fillText(line, x, y);
      y += lh;
      line = words[i];
    } else line = cand;
  }
  if (line) { ctx.fillText(line, x, y); y += lh; }
  return y;
}

async function saveSummaryImage() {
  const Sum = root.KHSummary;
  if (!Sum || typeof Sum.model !== 'function') return false;
  const data = buildSummaryCardData(Sum.model());
  const W = 1080, H = 1350;
  const cv = document.createElement('canvas');
  cv.width = W; cv.height = H;
  const ctx = cv.getContext('2d');
  if (!ctx) return false;

  const theme = typeof KH.theme === 'function' ? KH.theme() : 'base';
  const light = theme === 'paper' || theme === 'glass-light';
  const pal = typeof KH.palette === 'function' ? KH.palette('kr') : null;
  const cs = getComputedStyle(document.documentElement);
  const bg = theme === 'paper' ? '#f6e8da' : light ? '#eef0f4' : '#131418';
  const cardBg = light ? '#ffffff' : '#1c1e25';
  const bd = light ? 'rgba(20,16,12,0.12)' : 'rgba(255,255,255,0.12)';
  const fg = light ? '#18191e' : '#eef0f3';
  const muted = light ? '#575c66' : '#9aa1ad';
  const upC = cs.getPropertyValue('--up-text').trim() || (pal && pal.up) || '#f25c54';
  const dnC = cs.getPropertyValue('--dn-text').trim() || (pal && pal.dn) || '#2ec4b6';
  const flatC = cs.getPropertyValue('--muted').trim() || muted;
  const acc = cs.getPropertyValue('--acc').trim() || '#ffb547';
  const font = "'Pretendard Variable', Pretendard, -apple-system, BlinkMacSystemFont, sans-serif";
  const colorOfV = v => (v > 0.005 ? upC : v < -0.005 ? dnC : flatC);

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const PAD = 56;
  let y = 64;

  // 상단 뱃지 & 판세 브랜드
  ctx.font = `700 26px ${font}`;
  ctx.fillStyle = acc;
  ctx.fillText(`판세 · ${data.pill}`, PAD, y);
  ctx.font = `500 24px ${font}`;
  ctx.fillStyle = muted;
  ctx.textAlign = 'right';
  ctx.fillText(data.when || '오늘의 시장 요약', W - PAD, y);
  ctx.textAlign = 'left';
  y += 52;

  // 헤드라인
  ctx.font = `700 42px ${font}`;
  ctx.fillStyle = fg;
  y = wrapText(ctx, data.headline, PAD, y, W - PAD * 2, 54, 2) + 22;

  // 1) 코스피 · 코스닥 카드
  if (data.indices.length) {
    const gap = 24, cw = (W - PAD * 2 - gap) / 2, ch = 156;
    data.indices.forEach((idx, i) => {
      const x = PAD + i * (cw + gap);
      roundRect(ctx, x, y, cw, ch, 20);
      ctx.fillStyle = cardBg; ctx.fill();
      ctx.strokeStyle = bd; ctx.lineWidth = 2; ctx.stroke();
      ctx.font = `600 26px ${font}`; ctx.fillStyle = muted;
      ctx.fillText(idx.name, x + 28, y + 48);
      ctx.font = `700 48px ${font}`; ctx.fillStyle = fg;
      ctx.fillText(idx.val, x + 28, y + 106);
      ctx.font = `700 30px ${font}`; ctx.fillStyle = colorOfV(idx.r);
      ctx.textAlign = 'right';
      ctx.fillText(idx.pct, x + cw - 28, y + 106);
      ctx.textAlign = 'left';
    });
    y += ch + 28;
  }

  // 2) 전 종목 등락 분포 카드
  if (data.br && data.br.total > 0) {
    const ch = 150;
    roundRect(ctx, PAD, y, W - PAD * 2, ch, 20);
    ctx.fillStyle = cardBg; ctx.fill();
    ctx.strokeStyle = bd; ctx.lineWidth = 2; ctx.stroke();
    ctx.font = `600 24px ${font}`; ctx.fillStyle = muted;
    ctx.fillText('전 종목 등락 분포', PAD + 28, y + 44);
    if (data.br.lu || data.br.ld) {
      ctx.textAlign = 'right';
      ctx.fillStyle = fg;
      ctx.fillText(`상한가 ${data.br.lu} · 하한가 ${data.br.ld}`, W - PAD - 28, y + 44);
      ctx.textAlign = 'left';
    }
    const bx = PAD + 28, bw = W - PAD * 2 - 56, by = y + 66, bh = 22;
    const uW = bw * (data.br.up / data.br.total);
    const fW = bw * (data.br.flat / data.br.total);
    const dW = Math.max(0, bw - uW - fW);
    ctx.fillStyle = upC; ctx.fillRect(bx, by, uW, bh);
    ctx.fillStyle = flatC; ctx.fillRect(bx + uW, by, fW, bh);
    ctx.fillStyle = dnC; ctx.fillRect(bx + uW + fW, by, dW, bh);
    ctx.font = `700 26px ${font}`;
    ctx.fillStyle = upC; ctx.fillText(`상승 ${data.br.up.toLocaleString('ko-KR')}`, bx, y + 124);
    ctx.fillStyle = muted; ctx.textAlign = 'center';
    ctx.fillText(`보합 ${data.br.flat.toLocaleString('ko-KR')}`, bx + bw / 2, y + 124);
    ctx.fillStyle = dnC; ctx.textAlign = 'right';
    ctx.fillText(`하락 ${data.br.dn.toLocaleString('ko-KR')}`, bx + bw, y + 124);
    ctx.textAlign = 'left';
    y += ch + 28;
  }

  // 3) 투자자 수급 (외국인 · 기관 · 개인)
  if (data.flows.length) {
    const ch = 132;
    roundRect(ctx, PAD, y, W - PAD * 2, ch, 20);
    ctx.fillStyle = cardBg; ctx.fill();
    ctx.strokeStyle = bd; ctx.lineWidth = 2; ctx.stroke();
    ctx.font = `600 24px ${font}`; ctx.fillStyle = muted;
    ctx.fillText('시장 3주체 순매수', PAD + 28, y + 42);
    const colW = (W - PAD * 2 - 56) / 3;
    data.flows.forEach((f, i) => {
      const fx = PAD + 28 + i * colW;
      ctx.font = `600 24px ${font}`; ctx.fillStyle = muted;
      ctx.fillText(f.label, fx, y + 82);
      ctx.font = `700 32px ${font}`; ctx.fillStyle = colorOfV(f.v);
      ctx.fillText(f.text, fx, y + 116);
    });
    y += ch + 28;
  }

  // 4) 오른 업종 / 내린 업종 2열
  if (data.indUp.length || data.indDn.length) {
    const gap = 24, cw = (W - PAD * 2 - gap) / 2, ch = 224;
    const cols = [['많이 오른 업종', data.indUp], ['많이 내린 업종', data.indDn]];
    cols.forEach(([ttl, rows], i) => {
      const x = PAD + i * (cw + gap);
      roundRect(ctx, x, y, cw, ch, 20);
      ctx.fillStyle = cardBg; ctx.fill();
      ctx.strokeStyle = bd; ctx.lineWidth = 2; ctx.stroke();
      ctx.font = `600 24px ${font}`; ctx.fillStyle = muted;
      ctx.fillText(ttl, x + 28, y + 44);
      rows.forEach((r, ri) => {
        const ry = y + 92 + ri * 48;
        ctx.font = `600 26px ${font}`; ctx.fillStyle = fg;
        ctx.fillText(r.name.slice(0, 12), x + 28, ry);
        ctx.font = `700 26px ${font}`; ctx.fillStyle = colorOfV(r.r);
        ctx.textAlign = 'right';
        ctx.fillText(r.pct, x + cw - 28, ry);
        ctx.textAlign = 'left';
      });
    });
    y += ch + 28;
  }

  // 5) 눈에 띄는 종목 & 강세 테마
  if (data.movers.length || data.thUp.length) {
    const ch = 186;
    roundRect(ctx, PAD, y, W - PAD * 2, ch, 20);
    ctx.fillStyle = cardBg; ctx.fill();
    ctx.strokeStyle = bd; ctx.lineWidth = 2; ctx.stroke();
    ctx.font = `600 24px ${font}`; ctx.fillStyle = muted;
    ctx.fillText('눈에 띄는 종목 · 강세 테마', PAD + 28, y + 44);
    let ry = y + 88;
    for (const mv of data.movers.slice(0, 2)) {
      ctx.font = `600 24px ${font}`; ctx.fillStyle = muted;
      ctx.fillText(mv.tag, PAD + 28, ry);
      ctx.font = `700 26px ${font}`; ctx.fillStyle = fg;
      ctx.fillText(mv.name, PAD + 220, ry);
      ctx.textAlign = 'right'; ctx.fillStyle = mv.r ? colorOfV(mv.r) : acc;
      ctx.fillText(mv.text, W - PAD - 28, ry);
      ctx.textAlign = 'left';
      ry += 40;
    }
    if (data.thUp.length) {
      ctx.font = `500 23px ${font}`; ctx.fillStyle = muted;
      ctx.fillText('강세 테마: ' + data.thUp.map(t => `${t.name} ${t.pct}`).join(' · '), PAD + 28, y + ch - 24);
    }
  }

  // 바닥글 (항상 마지막 줄에 투자 유의 문구)
  ctx.font = `500 22px ${font}`;
  ctx.fillStyle = muted;
  ctx.fillText('출처: 네이버 증권 · panse.pages.dev', PAD, H - 76);
  ctx.font = `600 22px ${font}`;
  ctx.fillStyle = muted;
  ctx.fillText(data.disclaimer, PAD, H - 40);

  const blob = await new Promise(res => cv.toBlob(res, 'image/png'));
  if (!blob) return false;
  const dStr = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `panse-summary-${dStr}.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  if (KH.ui && KH.ui.bubble) KH.ui.bubble('오늘의 시장 요약 이미지를 저장했어요.');
  return true;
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
  if (bar && !bar.querySelector('.rt-open')) {
    bar.appendChild(h('button', {
      type: 'button', class: 'rt-open', 'aria-label': '장중 섹터 회전 타임라인', title: '5분 리플레이 기반 장중 섹터 순위 이동 타임라인',
      onclick: e => open(e.currentTarget),
    }, iconSvg('<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>'),
    h('span', { class: 'rt-l', text: '섹터 회전' })));
  }
}

mountButtons();
document.addEventListener('kh:render', mountButtons);

root.KHRotation = {
  open,
  close,
  saveSummaryImage,
  computeSectorRotation,
  buildSummaryCardData,
};
})(typeof window !== 'undefined' ? window : globalThis);
