/* 조건 검색 스크리너 (Phase 2, 로드맵 §3-23c): 브라우저에 이미 로드된 시세 · 기간수익률(periods) · 수급(flows) · 표식(marks) ·
   경보(alerts)를 1ms 안에 필터링하고 히트맵 강조(KH.filterCodes) · 관심 그룹 저장 · 조건 링크 공유로 연결해요.
   순수 필터 엔진(evaluateScreener · encodeCond · decodeCond · PRESETS)을 UMD로 내보내 Node 단위 테스트를 지원해요. */
((root) => {
'use strict';

const PERIOD_IX = { w1: 0, m1: 1, m3: 2, ytd: 3, y1: 4 };
const FLOW_IX = { fgn: { 1: 0, 5: 3, 20: 5 }, inst: { 1: 1, 5: 4, 20: 6 } };

const DEFAULT_COND = {
  mkt: 'ALL',         // 'ALL' | 'K' | 'Q'
  pref: false,        // 우선주 포함 여부
  capMin: null,       // 시가총액 최소 (억원)
  capMax: null,       // 시가총액 최대 (억원)
  rMin: null,         // 오늘 등락률 최소 (%)
  rMax: null,         // 오늘 등락률 최대 (%)
  tvMin: null,        // 거래대금 최소 (억원)
  periodKey: 'm1',    // 'w1' | 'm1' | 'm3' | 'ytd' | 'y1'
  periodMin: null,    // 기간 수익률 최소 (%)
  periodMax: null,    // 기간 수익률 최대 (%)
  flowWho: 'any',     // 'any' | 'fgn' | 'inst' | 'both'
  flowWin: 5,         // 1 | 5 | 20
  streakMin: null,    // 외인/기관 연속 순매수 최소 일수
  volMultMin: null,   // 20일 평균 거래대금 대비 최소 배수
  hi52: false,        // 52주 신고가만
  lo52: false,        // 52주 신저가만
  noAlert: false,     // 시장 경보 · 거래정지 제외
  nxtOnly: false,     // NXT 거래 있는 종목만
  q: '',              // 이름/섹터/업종 키워드
  sort: 'r',          // 'r' | 'cap' | 'tv' | 'volMult' | 'fgn' | 'inst' | 'period' | 'streak'
  desc: true,
};

const PRESETS = [
  { id: 'surge_up', label: '거래 급증 + 상승', patch: { volMultMin: 3, rMin: 3, noAlert: true, sort: 'volMult', desc: true } },
  { id: 'both_buy', label: '외인·기관 동시 순매수', patch: { flowWho: 'both', flowWin: 5, noAlert: true, sort: 'fgn', desc: true } },
  { id: 'hi52', label: '52주 신고가', patch: { hi52: true, noAlert: true, sort: 'r', desc: true } },
  { id: 'rebound', label: '낙폭 과대 반등', patch: { periodKey: 'm1', periodMax: -10, rMin: 2, capMin: 1000, noAlert: true, sort: 'r', desc: true } },
  { id: 'large_up', label: '중대형 강세', patch: { capMin: 10000, rMin: 3, tvMin: 100, sort: 'tv', desc: true } },
  { id: 'streak', label: '연속 순매수 5일↑', patch: { streakMin: 5, noAlert: true, sort: 'streak', desc: true } },
];

const numOrNull = v => {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return isFinite(n) ? n : null;
};

function normCond(raw) {
  const c = Object.assign({}, DEFAULT_COND, raw || {});
  c.mkt = c.mkt === 'K' || c.mkt === 'Q' ? c.mkt : 'ALL';
  c.pref = !!c.pref;
  for (const k of ['capMin', 'capMax', 'rMin', 'rMax', 'tvMin', 'periodMin', 'periodMax', 'streakMin', 'volMultMin']) c[k] = numOrNull(c[k]);
  c.periodKey = PERIOD_IX[c.periodKey] != null ? c.periodKey : 'm1';
  c.flowWho = ['any', 'fgn', 'inst', 'both'].includes(c.flowWho) ? c.flowWho : 'any';
  c.flowWin = [1, 5, 20].includes(+c.flowWin) ? +c.flowWin : 5;
  c.hi52 = !!c.hi52; c.lo52 = !!c.lo52; c.noAlert = !!c.noAlert; c.nxtOnly = !!c.nxtOnly;
  c.q = String(c.q || '').trim();
  c.sort = ['r', 'cap', 'tv', 'volMult', 'fgn', 'inst', 'period', 'streak'].includes(c.sort) ? c.sort : 'r';
  c.desc = c.desc !== false;
  return c;
}

function countActive(c) {
  let n = 0;
  if (c.mkt !== 'ALL') n++;
  if (c.capMin != null || c.capMax != null) n++;
  if (c.rMin != null || c.rMax != null) n++;
  if (c.tvMin != null) n++;
  if (c.periodMin != null || c.periodMax != null) n++;
  if (c.flowWho !== 'any') n++;
  if (c.streakMin != null) n++;
  if (c.volMultMin != null) n++;
  if (c.hi52) n++;
  if (c.lo52) n++;
  if (c.noAlert) n++;
  if (c.nxtOnly) n++;
  if (c.q) n++;
  return n;
}

/**
 * 순수 조건 검색 평가기
 * @param {Array<object>} stocks
 * @param {object} rawCond
 * @param {{ periods?: any, flows?: any, marks?: any, alertSet?: Set<string>, quoteOf?: (c:string)=>any }} [aux]
 */
function evaluateScreener(stocks, rawCond, aux) {
  const c = normCond(rawCond);
  const a = aux || {};
  const pMap = a.periods && a.periods.c ? a.periods.c : null;
  const fMap = a.flows && a.flows.f ? a.flows.f : null;
  const mMap = a.marks && a.marks.c ? a.marks.c : null;
  const mAsOf = a.marks && a.marks.asOf ? String(a.marks.asOf) : '';
  const alertSet = a.alertSet instanceof Set ? a.alertSet : null;
  const quoteOf = typeof a.quoteOf === 'function' ? a.quoteOf : null;
  const qLower = c.q.toLowerCase();
  const pIx = PERIOD_IX[c.periodKey];
  const fIx = FLOW_IX.fgn[c.flowWin], iIx = FLOW_IX.inst[c.flowWin];

  const rows = [];
  for (const s of stocks || []) {
    if (!s || !s.c) continue;
    const code = String(s.c);
    if (!c.pref && !/0$/.test(code)) continue;
    if (c.mkt !== 'ALL' && s.m !== c.mkt) continue;

    const q = quoteOf ? quoteOf(code) : null;
    const p = +(q && q.p != null ? q.p : s.p) || 0;
    const d = +(q && q.d != null ? q.d : s.d) || 0;
    const r = +(q && q.r != null ? q.r : s.r) || 0;
    const tv = +(q && q.tv != null ? q.tv : s.tv) || 0;
    const cap = +(q && q.cap != null ? q.cap : s.cap) || 0;
    if (!(p > 0)) continue;

    const hasAlert = !!(s.hx === 1 || (alertSet && alertSet.has(code)));
    if (c.noAlert && hasAlert) continue;

    const hasNxt = !!(s.nx && +s.nx.p > 0);
    if (c.nxtOnly && !hasNxt) continue;

    if (c.capMin != null && cap < c.capMin) continue;
    if (c.capMax != null && cap > c.capMax) continue;
    if (c.rMin != null && r < c.rMin) continue;
    if (c.rMax != null && r > c.rMax) continue;
    if (c.tvMin != null && tv < c.tvMin) continue;

    if (qLower) {
      const hay = `${s.n || ''} ${code} ${s.s || ''} ${s.i || ''}`.toLowerCase();
      if (!hay.includes(qLower)) continue;
    }

    // 기간 수익률 (web/periods.json = 기준가 배열)
    let period = null;
    if (pMap && Array.isArray(pMap[code])) {
      const bp = +pMap[code][pIx];
      if (bp > 0) period = (p / bp - 1) * 100;
    }
    if (c.periodMin != null && (period == null || period < c.periodMin)) continue;
    if (c.periodMax != null && (period == null || period > c.periodMax)) continue;

    // 외국인 · 기관 수급 · 연속 일수 (web/flows.json)
    let fgn = null, inst = null, fStreak = 0, iStreak = 0;
    if (fMap && Array.isArray(fMap[code])) {
      const fr = fMap[code];
      if (isFinite(+fr[fIx])) fgn = +fr[fIx];
      if (isFinite(+fr[iIx])) inst = +fr[iIx];
      if (isFinite(+fr[7])) fStreak = +fr[7];
      if (isFinite(+fr[9])) iStreak = +fr[9];
    }
    const streak = Math.max(fStreak > 0 ? fStreak : 0, iStreak > 0 ? iStreak : 0);
    if (c.flowWho === 'fgn' && !(fgn > 0)) continue;
    if (c.flowWho === 'inst' && !(inst > 0)) continue;
    if (c.flowWho === 'both' && !(fgn > 0 && inst > 0)) continue;
    if (c.streakMin != null && streak < c.streakMin) continue;

    // 거래 급증 배수 · 52주 신고가/신저가 (web/marks.json)
    let volMult = null, isHi52 = false, isLo52 = false;
    if (mMap && Array.isArray(mMap[code])) {
      const mr = mMap[code];
      const tv20 = +mr[0], hi52 = +mr[1], lo52 = +mr[2], hiD = mr[3], loD = mr[4];
      const krxTv = +s.tv || 0;
      if (tv20 > 0 && krxTv >= 10) volMult = krxTv / tv20;
      const base = (+s.p || 0) - (+s.d || 0);
      const validBase = !(base > 0 && hi52 > 0 && lo52 > 0 && (base < lo52 || base > hi52));
      const ohl = s.ohl || (s.hi > 0 && s.lo > 0 ? { hi: +s.hi, lo: +s.lo } : null);
      if (validBase && hi52 > 0 && lo52 > 0) {
        isHi52 = (mAsOf && hiD === mAsOf) || !!(ohl && ohl.hi > hi52);
        isLo52 = (mAsOf && loD === mAsOf) || !!(ohl && ohl.lo < lo52);
      }
    }
    if (c.volMultMin != null && (volMult == null || volMult < c.volMultMin)) continue;
    if (c.hi52 && !isHi52) continue;
    if (c.lo52 && !isLo52) continue;

    rows.push({
      c: code, n: String(s.n || code), m: s.m || 'K', s: s.s || '', i: s.i || '',
      p, d, r, cap, tv, period, fgn, inst, streak, fStreak, iStreak, volMult, isHi52, isLo52, hasAlert, hasNxt,
    });
  }

  const valOf = row => {
    const v = row[c.sort];
    return v == null || !isFinite(v) ? (c.desc ? -Infinity : Infinity) : v;
  };
  rows.sort((x, y) => {
    const dx = valOf(x), dy = valOf(y);
    return (c.desc ? dy - dx : dx - dy) || (y.cap - x.cap);
  });

  return { rows, total: rows.length, activeCount: countActive(c), cond: c };
}

function encodeCond(raw) {
  const c = normCond(raw);
  const parts = [];
  for (const [k, def] of Object.entries(DEFAULT_COND)) {
    const v = c[k];
    if (v === def || v == null || v === '') continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(typeof v === 'boolean' ? (v ? '1' : '0') : String(v))}`);
  }
  return parts.join('&');
}

function decodeCond(str) {
  const out = {};
  for (const seg of String(str || '').split('&')) {
    if (!seg) continue;
    const ix = seg.indexOf('=');
    const k = decodeURIComponent(ix < 0 ? seg : seg.slice(0, ix));
    const v = ix < 0 ? '1' : decodeURIComponent(seg.slice(ix + 1));
    if (!(k in DEFAULT_COND)) continue;
    const def = DEFAULT_COND[k];
    if (typeof def === 'boolean') out[k] = v === '1' || v === 'true';
    else out[k] = v;
  }
  return normCond(out);
}

const API = { DEFAULT_COND, PRESETS, normCond, countActive, evaluateScreener, encodeCond, decodeCond };
if (typeof module === 'object' && module && module.exports) module.exports = API;
if (!root || !root.KH || root.KHScreener) return;

/* ───────── 브라우저 UI ───────── */
const KH = root.KH;
const h = KH.h;
const S = {
  cond: normCond(),
  preset: null,
  aux: { periods: null, flows: null, marks: null },
  auxLoaded: false,
  pageSize: 60,
  dlg: null,
  openFrame: 0,
  opener: null,
  btn: null,
  btnCnt: null,
  activeOnMap: false,
  lastRes: null,
  els: null,
};

function iconFilter() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 20 20');
  s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<path d="M3 4.5h14l-5.2 6.2v4.3l-3.6-1.8v-2.5z"/>';
  return s;
}

function alertCodeSet() {
  const out = new Set();
  if (!KH.alerts || typeof KH.alerts.of !== 'function') return out;
  for (const s of KH.stocks()) if (KH.alerts.of(s.c)) out.add(s.c);
  return out;
}

async function ensureAux() {
  if (S.auxLoaded) return;
  S.auxLoaded = true;
  const [periods, flows, marks] = await Promise.all([
    KH.loadData('periods').catch(() => null),
    KH.loadData('flows').catch(() => null),
    KH.loadData('marks').catch(() => null),
  ]);
  S.aux = { periods, flows, marks };
  if (S.dlg && S.dlg.open) runAndRender();
}

function runAndRender() {
  const res = evaluateScreener(KH.stocks(), S.cond, {
    periods: KH.periodsFor(S.aux.periods), flows: S.aux.flows, marks: S.aux.marks,
    alertSet: alertCodeSet(),
    quoteOf: typeof KH.quote === 'function' ? KH.quote : null,
  });
  S.lastRes = res;
  renderResults(res);
  syncBtn();
}

function syncBtn() {
  if (!S.btn) return;
  const on = S.activeOnMap && KH.filteredCodes && KH.filteredCodes();
  S.btn.dataset.on = on ? '1' : '0';
  if (S.btnCnt) {
    S.btnCnt.hidden = !on;
    S.btnCnt.textContent = on ? String(on.codes.length) : '';
  }
}

function applyPreset(p) {
  if (S.preset === p.id) { S.preset = null; S.cond = normCond(); }
  else { S.preset = p.id; S.cond = normCond(p.patch); }
  S.pageSize = 60;
  syncInputs();
  runAndRender();
}

function resetAll() {
  S.preset = null;
  S.cond = normCond();
  S.pageSize = 60;
  if (S.activeOnMap && typeof KH.filterCodes === 'function') { S.activeOnMap = false; KH.filterCodes(null); }
  syncInputs();
  runAndRender();
}

function syncInputs() {
  const E = S.els;
  if (!E) return;
  const c = S.cond;
  for (const b of E.pre.querySelectorAll('.sc-chip')) b.setAttribute('aria-pressed', String(b.dataset.pid === S.preset));
  E.mkt.value = c.mkt;
  E.capMin.value = c.capMin == null ? '' : String(c.capMin);
  E.capMax.value = c.capMax == null ? '' : String(c.capMax);
  E.rMin.value = c.rMin == null ? '' : String(c.rMin);
  E.rMax.value = c.rMax == null ? '' : String(c.rMax);
  E.tvMin.value = c.tvMin == null ? '' : String(c.tvMin);
  E.pKey.value = c.periodKey;
  E.pMin.value = c.periodMin == null ? '' : String(c.periodMin);
  E.pMax.value = c.periodMax == null ? '' : String(c.periodMax);
  E.fWho.value = c.flowWho;
  E.fWin.value = String(c.flowWin);
  E.vMult.value = c.volMultMin == null ? '' : String(c.volMultMin);
  E.q.value = c.q;
  E.sort.value = `${c.sort}:${c.desc ? 'd' : 'a'}`;
  for (const [k, btn] of Object.entries(E.togs)) {
    const on = k === 'streak' ? c.streakMin != null : !!c[k];
    btn.setAttribute('aria-pressed', String(on));
  }
}

function renderResults(res) {
  const E = S.els;
  if (!E) return;
  const rows = res.rows;
  E.stat.replaceChildren(`${rows.length.toLocaleString('ko-KR')}종목`, h('small', { text: res.activeCount ? `조건 ${res.activeCount}개 적용` : '전체 보통주' }));
  E.btnMap.disabled = !rows.length;
  E.btnWatch.disabled = !rows.length;
  if (!rows.length) {
    E.list.replaceChildren(h('li', null, h('p', { class: 'sc-empty', text: '조건에 맞는 종목이 없어요. 조건을 조금 넓혀 보세요.' })));
    E.more.replaceChildren();
    return;
  }
  const shown = rows.slice(0, S.pageSize);
  E.list.replaceChildren(...shown.map(r => {
    const tags = [];
    if (r.isHi52) tags.push('52주 신고');
    if (r.isLo52) tags.push('52주 신저');
    if (r.volMult != null && r.volMult >= 3) tags.push(`거래 ${r.volMult.toFixed(1)}배`);
    if (r.streak >= 3) tags.push(`연속 ${r.streak}일`);
    if (r.period != null && (S.cond.periodMin != null || S.cond.periodMax != null)) {
      tags.push(`${{ w1: '1주', m1: '1달', m3: '3달', ytd: '올해', y1: '1년' }[S.cond.periodKey]} ${KH.fmt.pct(r.period, 1)}`);
    }
    const rCls = KH.fmt ? KH.fmt.cls(r.r) : 'flat';
    return h('li', null,
      h('button', {
        type: 'button', class: 'sc-item',
        onclick: ev => { closeDlg(true); if (typeof KH.openStock === 'function') KH.openStock(r.c, { opener: S.opener }); else if (typeof KH.quick === 'function') KH.quick(r.c, ev.currentTarget); },
      },
        h('span', { class: 'sc-nmbox' },
          h('span', { class: 'sc-nm1' }, h('span', { class: 'sc-nm', text: r.n }), h('span', { class: 'sc-mk', text: r.m === 'Q' ? '코스닥' : '코스피' })),
          tags.length ? h('span', { class: 'sc-tags' }, tags.map(t => h('span', { class: 'sc-tag', text: t }))) : null),
        h('span', { class: 'sc-num sc-col-m' },
          h('div', { class: 'sc-meta', text: `시총 ${KH.fmt.eok(r.cap)}` }),
          h('div', { class: 'sc-meta', text: `거래 ${KH.fmt.eok(r.tv)}` })),
        h('span', { class: 'sc-num sc-px', text: KH.fmt.int(Math.round(r.p)) }),
        h('span', { class: 'sc-num sc-r ' + rCls, text: KH.fmt.pct(r.r, 2) })));
  }));
  E.more.replaceChildren(rows.length > S.pageSize
    ? h('button', { type: 'button', class: 'sc-act', onclick: () => { S.pageSize += 60; renderResults(res); }, text: `${Math.min(60, rows.length - S.pageSize)}종목 더 보기 (${rows.length - S.pageSize} 남음)` })
    : null);
}

function buildDlg() {
  if (S.dlg) return S.dlg;
  const onChange = fn => ev => { if (ev && ev.isComposing) return; S.preset = null; fn(ev.target.value); S.pageSize = 60; syncInputs(); runAndRender(); };
  const pre = h('div', { class: 'sc-pre', role: 'group', 'aria-label': '빠른 조건 프리셋' },
    PRESETS.map(p => h('button', { type: 'button', class: 'sc-chip', 'data-pid': p.id, 'aria-pressed': 'false', onclick: () => applyPreset(p), text: p.label })));

  const mkt = h('select', { class: 'sc-sel', id: 'sc-mkt', onchange: onChange(v => { S.cond.mkt = v; }) },
    h('option', { value: 'ALL', text: '코스피 + 코스닥' }), h('option', { value: 'K', text: '코스피만' }), h('option', { value: 'Q', text: '코스닥만' }));
  const capMin = h('input', { class: 'sc-in', type: 'number', inputmode: 'decimal', placeholder: '최소(억)', 'aria-label': '시가총액 최소(억원)', oninput: onChange(v => { S.cond.capMin = numOrNull(v); }) });
  const capMax = h('input', { class: 'sc-in', type: 'number', inputmode: 'decimal', placeholder: '최대(억)', 'aria-label': '시가총액 최대(억원)', oninput: onChange(v => { S.cond.capMax = numOrNull(v); }) });
  const rMin = h('input', { class: 'sc-in', type: 'number', step: '0.5', inputmode: 'decimal', placeholder: '최소 %', 'aria-label': '등락률 최소(%)', oninput: onChange(v => { S.cond.rMin = numOrNull(v); }) });
  const rMax = h('input', { class: 'sc-in', type: 'number', step: '0.5', inputmode: 'decimal', placeholder: '최대 %', 'aria-label': '등락률 최대(%)', oninput: onChange(v => { S.cond.rMax = numOrNull(v); }) });
  const tvMin = h('input', { class: 'sc-in', type: 'number', inputmode: 'decimal', placeholder: '예: 100 (억)', 'aria-label': '최소 거래대금(억원)', oninput: onChange(v => { S.cond.tvMin = numOrNull(v); }) });
  const pKey = h('select', { class: 'sc-sel', 'aria-label': '기간 수익률 기준', onchange: onChange(v => { S.cond.periodKey = v; }) },
    [['w1', '1주'], ['m1', '1개월'], ['m3', '3개월'], ['ytd', '올해'], ['y1', '1년']].map(([v, l]) => h('option', { value: v, text: l })));
  const pMin = h('input', { class: 'sc-in', type: 'number', inputmode: 'decimal', placeholder: '최소 %', 'aria-label': '기간 수익률 최소(%)', oninput: onChange(v => { S.cond.periodMin = numOrNull(v); }) });
  const pMax = h('input', { class: 'sc-in', type: 'number', inputmode: 'decimal', placeholder: '최대 %', 'aria-label': '기간 수익률 최대(%)', oninput: onChange(v => { S.cond.periodMax = numOrNull(v); }) });
  const fWho = h('select', { class: 'sc-sel', 'aria-label': '수급 주체', onchange: onChange(v => { S.cond.flowWho = v; }) },
    [['any', '수급 무관'], ['both', '외인·기관 동시 순매수'], ['fgn', '외국인 순매수'], ['inst', '기관 순매수']].map(([v, l]) => h('option', { value: v, text: l })));
  const fWin = h('select', { class: 'sc-sel', 'aria-label': '수급 기간', onchange: onChange(v => { S.cond.flowWin = +v; }) },
    [['1', '1일'], ['5', '5일'], ['20', '20일']].map(([v, l]) => h('option', { value: v, text: l })));
  const vMult = h('input', { class: 'sc-in', type: 'number', step: '0.5', inputmode: 'decimal', placeholder: '예: 3 (배)', 'aria-label': '20일 평균 대비 거래대금 배수', oninput: onChange(v => { S.cond.volMultMin = numOrNull(v); }) });
  const q = h('input', { class: 'sc-in', type: 'search', placeholder: '종목명 · 업종 · 섹터', 'aria-label': '키워드 필터', oninput: onChange(v => { S.cond.q = String(v || '').trim(); }) });

  const mkTog = (key, label) => h('button', {
    type: 'button', class: 'sc-chip', 'aria-pressed': 'false',
    onclick: () => {
      S.preset = null;
      if (key === 'streak') S.cond.streakMin = S.cond.streakMin != null ? null : 5;
      else S.cond[key] = !S.cond[key];
      S.pageSize = 60; syncInputs(); runAndRender();
    }, text: label,
  });
  const togs = {
    hi52: mkTog('hi52', '52주 신고가'),
    lo52: mkTog('lo52', '52주 신저가'),
    streak: mkTog('streak', '연속 순매수 5일↑'),
    noAlert: mkTog('noAlert', '시장 경보 제외'),
    nxtOnly: mkTog('nxtOnly', 'NXT 거래 있음'),
    pref: mkTog('pref', '우선주 포함'),
  };

  const filt = h('div', { class: 'sc-filt' },
    h('div', { class: 'sc-f' }, h('label', { for: 'sc-mkt', text: '시장' }), mkt),
    h('div', { class: 'sc-f' }, h('span', { class: 'sc-flab', text: '시가총액 (억원)' }), h('div', { class: 'sc-row2' }, capMin, h('span', { class: 'sc-sep', text: '~' }), capMax)),
    h('div', { class: 'sc-f' }, h('span', { class: 'sc-flab', text: '오늘 등락률 (%)' }), h('div', { class: 'sc-row2' }, rMin, h('span', { class: 'sc-sep', text: '~' }), rMax)),
    h('div', { class: 'sc-f' }, h('span', { class: 'sc-flab', text: '거래대금 (억원) · 20일 배수' }), h('div', { class: 'sc-row2' }, tvMin, vMult)),
    h('div', { class: 'sc-f' }, h('span', { class: 'sc-flab', text: '기간 수익률 (%)' }), h('div', { class: 'sc-row2' }, pKey, pMin, pMax)),
    h('div', { class: 'sc-f' }, h('span', { class: 'sc-flab', text: '투자자 수급' }), h('div', { class: 'sc-row2' }, fWho, fWin)),
    h('div', { class: 'sc-f' }, h('span', { class: 'sc-flab', text: '종목·업종 검색' }), q),
    h('div', { class: 'sc-togs', role: 'group', 'aria-label': '추가 조건' }, Object.values(togs)));

  const stat = h('span', { class: 'sc-stat' });
  const sort = h('select', { class: 'sc-sort', 'aria-label': '정렬 기준', onchange: e => { const [k, d] = e.target.value.split(':'); S.cond.sort = k; S.cond.desc = d !== 'a'; runAndRender(); } },
    [['r:d', '등락률 높은순'], ['r:a', '등락률 낮은순'], ['cap:d', '시총 큰순'], ['tv:d', '거래대금순'], ['volMult:d', '거래배수순'], ['fgn:d', '외국인 순매수순'], ['inst:d', '기관 순매수순'], ['period:d', '기간수익 높은순'], ['streak:d', '연속일수순']].map(([v, l]) => h('option', { value: v, text: l })));

  const btnMap = h('button', {
    type: 'button', class: 'sc-act pri',
    onclick: () => {
      if (!S.lastRes || !S.lastRes.rows.length || typeof KH.filterCodes !== 'function') return;
      const pObj = PRESETS.find(p => p.id === S.preset);
      const label = pObj ? `조건: ${pObj.label} (${S.lastRes.rows.length})` : `조건 검색 ${S.lastRes.rows.length}종목`;
      S.activeOnMap = true;
      KH.filterCodes(S.lastRes.rows.map(x => x.c), label);
      syncBtn();
      closeDlg();
    }, text: '지도에 강조',
  });
  const btnWatch = h('button', {
    type: 'button', class: 'sc-act',
    onclick: ev => {
      if (!S.lastRes || !S.lastRes.rows.length || !KH.watch || typeof KH.watch.createGroup !== 'function') return;
      const pObj = PRESETS.find(p => p.id === S.preset);
      const gname = (pObj ? pObj.label : '조건 검색').slice(0, 14);
      const gid = KH.watch.createGroup(gname);
      if (!gid) { if (KH.ui && KH.ui.bubble) KH.ui.bubble(ev.currentTarget, '관심 그룹을 더 만들 수 없어요', 'fail'); return; }
      const pick = S.lastRes.rows.slice(0, 50);
      for (const r of pick) KH.watch.add(r.c, gid);
      if (KH.ui && KH.ui.bubble) KH.ui.bubble(ev.currentTarget, `'${gname}'에 ${pick.length}종목 담았어요`, 'done');
    }, text: '관심 그룹 저장',
  });
  const btnLink = h('button', {
    type: 'button', class: 'sc-act',
    onclick: async ev => {
      const qs = encodeCond(S.cond);
      const url = `${location.origin}${location.pathname}${qs ? '#screen=' + qs : ''}`;
      let ok = false;
      try { if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(url); ok = true; } } catch (e) { /* fallback */ }
      if (!ok) {
        const ta = h('textarea', { class: 'sr', readonly: true }); ta.value = url;
        document.body.append(ta); ta.select(); try { ok = document.execCommand('copy'); } catch (e) { ok = false; } ta.remove();
      }
      if (KH.ui && KH.ui.bubble) KH.ui.bubble(ev.currentTarget, ok ? '조건 링크를 복사했어요' : '링크를 복사하지 못했어요', ok ? 'done' : 'fail');
    }, text: '링크 복사',
  });
  const btnReset = h('button', { type: 'button', class: 'sc-act', onclick: resetAll, text: '초기화' });
  const bar = h('div', { class: 'sc-bar' }, stat, sort, btnMap, btnWatch, btnLink, btnReset);
  const list = h('ul', { class: 'sc-list' });
  const more = h('div', { class: 'sc-more' });

  const dlg = h('dialog', { class: 'sc-dlg', 'aria-labelledby': 'sc-ttl' },
    h('span', { class: 'sc-grab', 'aria-hidden': 'true' }),
    h('div', { class: 'sc-hd' },
      h('h2', { id: 'sc-ttl', text: '조건 검색' }),
      h('span', { class: 'sc-sub', text: '현재 지도 데이터 기준 · 추가 호출 0' }),
      h('button', { type: 'button', class: 'sc-x', 'aria-label': '조건 검색 닫기', onclick: () => closeDlg(), text: '×' })),
    h('div', { class: 'sc-body' }, pre, filt, bar, list, more));

  dlg.addEventListener('cancel', e => { e.preventDefault(); closeDlg(); });
  dlg.addEventListener('click', e => {
    if (e.target !== dlg) return;
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDlg();
  });
  document.body.append(dlg);
  if (KH.ui && typeof KH.ui.sheetDrag === 'function') {
    KH.ui.sheetDrag(dlg, { zone: '.sc-grab, .sc-hd', on: () => dlg.open && matchMedia('(max-width:760px)').matches, close: () => closeDlg(), prop: 'transform' });
  }
  S.dlg = dlg;
  S.els = { pre, mkt, capMin, capMax, rMin, rMax, tvMin, pKey, pMin, pMax, fWho, fWin, vMult, q, togs, stat, sort, btnMap, btnWatch, list, more };
  return dlg;
}

function openDlg(opener, initCond) {
  S.opener = opener || document.activeElement;
  if (initCond) { S.cond = normCond(initCond); S.preset = null; }
  const dlg = buildDlg();
  syncInputs();
  runAndRender();
  ensureAux();
  if (!dlg.open) dlg.showModal();
  cancelAnimationFrame(S.openFrame);
  S.openFrame = requestAnimationFrame(() => {
    S.openFrame = requestAnimationFrame(() => { if (dlg.open) dlg.classList.add('on'); });
  });
  const closeBtn = dlg.querySelector('.sc-x');
  if (closeBtn) closeBtn.focus();
}

function closeDlg(noFocus) {
  const dlg = S.dlg;
  if (!dlg || !dlg.open) return;
  cancelAnimationFrame(S.openFrame);
  dlg.classList.remove('on');
  const finish = () => {
    if (!dlg.open || dlg.classList.contains('on')) return;
    dlg.close();
    if (!noFocus && S.opener && S.opener.isConnected) S.opener.focus({ preventScroll: true });
  };
  const reduced = document.documentElement.dataset.motion === 'reduced';
  if (reduced) finish(); else setTimeout(finish, 260);
}

function mountButton() {
  const host = document.getElementById('extras-tools');
  if (!host || S.btn) return;
  S.btnCnt = h('span', { class: 'sc-cnt', hidden: true });
  S.btn = h('button', { type: 'button', class: 'sc-btn', 'data-x': 'screener', title: '조건 검색 (스크리너)', 'aria-label': '조건 검색', onclick: e => openDlg(e.currentTarget) },
    iconFilter(), h('span', { class: 'sc-l', text: '조건 검색' }), S.btnCnt);
  host.prepend(S.btn);
}

mountButton();
document.addEventListener('kh:clearfilters', () => { S.activeOnMap = false; syncBtn(); });
document.addEventListener('kh:data', () => { if (S.dlg && S.dlg.open) runAndRender(); });
// #screen=... 공유 링크 자동 열기
function checkHash() {
  if (location.hash.startsWith('#screen=')) {
    const cond = decodeCond(location.hash.slice(8));
    setTimeout(() => openDlg(S.btn, cond), 300);
  }
}
addEventListener('hashchange', checkHash);
if (location.hash.startsWith('#screen=')) checkHash();

root.KHScreener = Object.assign({ open: (o, c) => openDlg(o, c), close: closeDlg }, API);
})(typeof window !== 'undefined' ? window : null);
