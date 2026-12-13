/* 보유 종목 손익 · 종목 한 줄 메모 · 내 보유 종목 히트맵 (Phase 3, 로드맵 §3-23c 6번).
   데이터는 이 기기 localStorage(khm.portfolio · khm.notes)에만 저장되며, E2EE 암호화 동기화(src/sync)를 통해서만 기기 간 이동해요.
   순수 손익·섹터집중도 계산기(calcPortfolio)와 순서 있는 띠 트리맵(stripTreemap)을 UMD로 내보내 Node 단위 테스트를 지원해요. */
((root) => {
'use strict';

const PF_KEY = 'khm.portfolio';
const NOTE_KEY = 'khm.notes';
const SEC_COLORS = ['#7c6ef6', '#38bdf8', '#14b8a6', '#f97316', '#e879f9', '#84cc16', '#94a3b8'];
const MINUS = '−';

/**
 * 보유 종목 평가손익 · 오늘 변동 · 비중 · 섹터 쏠림 계산 (순수 함수)
 * @param {Record<string, {qty:number, avg:number, at?:number}>} items
 * @param {(code:string)=>any} quoteOf
 * @param {(code:string)=>any} [stockOf]
 */
function calcPortfolio(items, quoteOf, stockOf) {
  const rows = [];
  let totalCost = 0, totalEval = 0, totalDayPnl = 0;

  for (const [code, hld] of Object.entries(items || {})) {
    if (!hld || !(+hld.qty > 0) || !(+hld.avg > 0)) continue;
    const qty = +hld.qty, avg = +hld.avg;
    const q = (typeof quoteOf === 'function' ? quoteOf(code) : null) || null;
    const st = (typeof stockOf === 'function' ? stockOf(code) : null) || q || null;
    const p = q && +q.p > 0 ? +q.p : st && +st.p > 0 ? +st.p : avg;
    const d = q && isFinite(+q.d) ? +q.d : st && isFinite(+st.d) ? +st.d : 0;
    const r = q && isFinite(+q.r) ? +q.r : st && isFinite(+st.r) ? +st.r : 0;
    const cost = qty * avg;
    const evalAmt = qty * p;
    const pnl = evalAmt - cost;
    const pnlPct = (p / avg - 1) * 100;
    const dayPnl = qty * d;
    totalCost += cost;
    totalEval += evalAmt;
    totalDayPnl += dayPnl;
    rows.push({
      c: String(code), n: (st && st.n) || code, m: (st && st.m) || 'K', s: (st && st.s) || '기타', i: (st && st.i) || '',
      qty, avg, p, d, r, cost, evalAmt, pnl, pnlPct, dayPnl, weight: 0, livePrice: !!(q && +q.p > 0),
    });
  }

  rows.sort((a, b) => b.evalAmt - a.evalAmt);
  const secMap = new Map();
  for (const r of rows) {
    r.weight = totalEval > 0 ? (r.evalAmt / totalEval) * 100 : 0;
    const cur = secMap.get(r.s) || { name: r.s, evalAmt: 0, pnl: 0, dayPnl: 0, count: 0 };
    cur.evalAmt += r.evalAmt; cur.pnl += r.pnl; cur.dayPnl += r.dayPnl; cur.count++;
    secMap.set(r.s, cur);
  }
  const sectors = [...secMap.values()]
    .map(x => Object.assign(x, { weight: totalEval > 0 ? (x.evalAmt / totalEval) * 100 : 0 }))
    .sort((a, b) => b.evalAmt - a.evalAmt);

  const totalPnl = totalEval - totalCost;
  const totalPnlPct = totalCost > 0 ? (totalPnl / totalCost) * 100 : 0;
  const prevEval = totalEval - totalDayPnl;
  const totalDayPct = prevEval > 0 ? (totalDayPnl / prevEval) * 100 : 0;

  return { rows, sectors, totalCost, totalEval, totalPnl, totalPnlPct, totalDayPnl, totalDayPct };
}

/**
 * 순서 있는 띠 트리맵(strip layout, Bederson-Shneiderman-Wattenberg) — 비중 큰 종목부터 왼쪽→오른쪽, 위→아래 배치
 * @param {Array<{val:number}>} nodes
 * @param {number} W
 * @param {number} H
 */
function stripTreemap(nodes, W = 100, H = 100) {
  const valid = (nodes || []).filter(n => n && +n.val > 0);
  const total = valid.reduce((s, n) => s + +n.val, 0);
  if (!valid.length || !(total > 0) || !(W > 0) || !(H > 0)) return [];
  const area = W * H;
  const scaled = valid.map(n => Object.assign({}, n, { _a: (+n.val / total) * area }));
  const aspect = (strip, w) => {
    const s = strip.reduce((acc, x) => acc + x._a, 0);
    const h = s / w;
    if (!(h > 0)) return Infinity;
    let sum = 0;
    for (const x of strip) { const xw = x._a / h; sum += Math.max(xw / h, h / xw); }
    return sum / strip.length;
  };
  const out = [];
  let y = 0, i = 0;
  while (i < scaled.length) {
    const strip = [scaled[i++]];
    let best = aspect(strip, W);
    while (i < scaled.length) {
      strip.push(scaled[i]);
      const next = aspect(strip, W);
      if (next <= best) { best = next; i++; }
      else { strip.pop(); break; }
    }
    const stripArea = strip.reduce((s, x) => s + x._a, 0);
    const rh = i >= scaled.length ? Math.max(0, H - y) : stripArea / W;
    let x = 0;
    for (let k = 0; k < strip.length; k++) {
      const it = strip[k];
      const rw = k === strip.length - 1 ? Math.max(0, W - x) : (rh > 0 ? it._a / rh : 0);
      out.push(Object.assign({}, it, { x, y, w: rw, h: rh }));
      x += rw;
    }
    y += rh;
  }
  return out;
}

function validHolding(qty, avg) {
  return Number.isFinite(+qty) && +qty > 0 && Number.isFinite(+avg) && +avg > 0
    && Number.isFinite(+qty * +avg);
}
const API = { calcPortfolio, stripTreemap, validHolding };
if (typeof module === 'object' && module && module.exports) module.exports = API;
if (!root || !root.KH || root.KHPortfolio) return;

/* ───────── 브라우저 런타임 ───────── */
const KH = root.KH;
const h = KH.h;

const S = {
  items: {},          // code → { qty, avg, at }
  notes: {},          // code → { text, at }
  colorMode: 'day',   // 'day' (오늘 등락률) | 'total' (총 수익률)
  dlg: null,
  openFrame: 0,
  opener: null,
  btn: null,
  btnCnt: null,
  els: null,
  pickCode: '',
};

function iconBrief() {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 20 20'); s.setAttribute('aria-hidden', 'true');
  s.innerHTML = '<rect x="3" y="6" width="14" height="10" rx="2"/><path d="M7 6V4.5A1.5 1.5 0 0 1 8.5 3h3A1.5 1.5 0 0 1 13 4.5V6"/>';
  return s;
}

function loadStore() {
  try {
    const p = JSON.parse(localStorage.getItem(PF_KEY) || 'null');
    S.items = p && p.items && typeof p.items === 'object' ? p.items : {};
  } catch (e) { S.items = {}; }
  try {
    const n = JSON.parse(localStorage.getItem(NOTE_KEY) || 'null');
    S.notes = n && n.items && typeof n.items === 'object' ? n.items : {};
  } catch (e) { S.notes = {}; }
}
function saveStore() {
  let persisted = true;
  try {
    localStorage.setItem(PF_KEY, JSON.stringify({ v: 1, items: S.items }));
    localStorage.setItem(NOTE_KEY, JSON.stringify({ v: 1, items: S.notes }));
  } catch (e) { persisted = false; }
  S.storageWarning = persisted ? '' : '기기에 저장하지 못했어요. 창을 닫으면 변경이 사라질 수 있어요.';
  syncBtn();
  if (S.dlg && S.dlg.open) renderDlg();
  if (KH.cardExtra && typeof KH.cardExtra.refresh === 'function') KH.cardExtra.refresh();
  document.dispatchEvent(new CustomEvent('kh:portfolio'));
}

function setHolding(code, qty, avg, noteText) {
  const c = String(code || '').trim().toUpperCase();
  if (!/^[0-9A-Z]{6}$/.test(c)) return false;
  const now = Date.now();
  const q = +qty, a = +avg;
  // Only the explicit delete action may remove an existing position.
  const noteOnly = !S.items[c] && qty === '' && String(noteText || '').trim();
  if (!validHolding(q, a) && !noteOnly) return false;
  if (!noteOnly) S.items[c] = { qty: q, avg: a, at: now };
  if (noteText !== undefined) {
    const t = String(noteText || '').trim().slice(0, 120);
    if (t) S.notes[c] = { text: t, at: now };
    else delete S.notes[c];
  }
  saveStore();
  return true;
}

function removeHolding(code) {
  delete S.items[String(code)];
  saveStore();
}

const fmtWon = v => {
  const n = Math.round(+v || 0);
  if (Math.abs(n) >= 1e8) return (n / 1e8).toFixed(2).replace(/\.00$/, '') + '억원';
  return n.toLocaleString('ko-KR') + '원';
};
const fmtSignWon = v => {
  const n = Math.round(+v || 0);
  return (n > 0 ? '+' : n < 0 ? MINUS : '') + fmtWon(Math.abs(n));
};
const fmtPct = v => (!isFinite(+v) ? '—' : (+v > 0 ? '+' : +v < 0 ? MINUS : '') + Math.abs(+v).toFixed(2) + '%');
const clsOf = v => (!isFinite(+v) || +v === 0 ? 'flat' : +v > 0 ? 'up' : 'dn');

function syncBtn() {
  if (!S.btnCnt) return;
  const n = Object.keys(S.items).length;
  S.btnCnt.hidden = !n;
  S.btnCnt.textContent = n ? String(n) : '';
}

function summaryNow() {
  return calcPortfolio(S.items, typeof KH.quote === 'function' ? KH.quote : null, typeof KH.stock === 'function' ? KH.stock : null);
}

function renderDlg() {
  const E = S.els;
  if (!E) return;
  const sum = summaryNow();
  const unpriced = sum.rows.filter(r => !r.livePrice).length;
  E.notice.textContent = [S.storageWarning, unpriced ? `시세가 없는 ${unpriced}종목은 매입가로 임시 계산했어요.` : ''].filter(Boolean).join(' ');
  E.notice.hidden = !E.notice.textContent;

  // 1) KPI 4칸
  E.kpis.replaceChildren(
    h('div', { class: 'pf-kpi' }, h('span', { class: 'k', text: '총 평가금액' }), h('span', { class: 'v', text: fmtWon(sum.totalEval) }), h('span', { class: 's', text: `매입 ${fmtWon(sum.totalCost)}` })),
    h('div', { class: 'pf-kpi' }, h('span', { class: 'k', text: '총 평가손익' }), h('span', { class: 'v ' + clsOf(sum.totalPnl), text: fmtSignWon(sum.totalPnl) }), h('span', { class: 's ' + clsOf(sum.totalPnlPct), text: fmtPct(sum.totalPnlPct) })),
    h('div', { class: 'pf-kpi' }, h('span', { class: 'k', text: '오늘 예상 변동' }), h('span', { class: 'v ' + clsOf(sum.totalDayPnl), text: fmtSignWon(sum.totalDayPnl) }), h('span', { class: 's ' + clsOf(sum.totalDayPct), text: fmtPct(sum.totalDayPct) })),
    h('div', { class: 'pf-kpi' }, h('span', { class: 'k', text: '보유 종목' }), h('span', { class: 'v', text: `${sum.rows.length}종목` }), h('span', { class: 's', text: sum.sectors[0] ? `최대 섹터 ${sum.sectors[0].name} ${sum.sectors[0].weight.toFixed(0)}%` : '종목을 추가해 보세요' })));

  // 2) 내 보유 종목 히트맵 + 섹터 쏠림 진단
  for (const b of E.cSeg.querySelectorAll('button[data-cm]')) b.setAttribute('aria-pressed', String(b.dataset.cm === S.colorMode));
  E.mapBox.hidden = !sum.rows.length;
  E.secBox.hidden = !sum.sectors.length;
  if (sum.rows.length) {
    const boxes = stripTreemap(sum.rows.map(r => Object.assign({ val: r.evalAmt }, r)), 100, 100);
    E.map.replaceChildren(...boxes.map(b => {
      const metric = S.colorMode === 'total' ? b.pnlPct : b.r;
      const bg = typeof KH.colorOf === 'function' ? KH.colorOf(metric, S.colorMode === 'total' ? { scope: 'kr', range: 20 } : undefined) : '#383c46';
      const showDetail = b.w >= 14 && b.h >= 22;
      return h('button', {
        type: 'button', class: 'pf-tile',
        style: `left:${b.x.toFixed(2)}%;top:${b.y.toFixed(2)}%;width:${b.w.toFixed(2)}%;height:${b.h.toFixed(2)}%;background:${bg}`,
        title: `${b.n} · 비중 ${b.weight.toFixed(1)}% · 오늘 ${fmtPct(b.r)} · 총 ${fmtPct(b.pnlPct)}`,
        onclick: () => { closeDlg(true); if (typeof KH.openStock === 'function') KH.openStock(b.c, { opener: S.opener }); },
      },
        b.w >= 8 && b.h >= 14 ? h('span', { class: 'tn', text: b.n }) : null,
        showDetail ? h('span', { class: 'tr', text: fmtPct(metric) }) : null,
        b.w >= 18 && b.h >= 34 ? h('span', { class: 'tw', text: `비중 ${b.weight.toFixed(1)}%` }) : null);
    }));
    E.secBar.replaceChildren(...sum.sectors.map((s, i) =>
      h('i', { style: `width:${s.weight.toFixed(2)}%;--c:${SEC_COLORS[i % SEC_COLORS.length]}`, title: `${s.name} ${s.weight.toFixed(1)}%` })));
    E.secList.replaceChildren(...sum.sectors.map((s, i) =>
      h('span', { class: 'pf-secit' }, h('i', { style: `--c:${SEC_COLORS[i % SEC_COLORS.length]}`, 'aria-hidden': 'true' }), `${s.name} ${s.weight.toFixed(1)}%`)));
  }

  // 3) 보유 목록
  if (!sum.rows.length) {
    E.list.replaceChildren(h('li', null, h('p', { class: 'pf-empty', text: '보유 종목이 아직 없어요. 위 입력칸에서 종목 · 평균매수가 · 수량을 기록하면 실시간 손익과 내 보유 히트맵을 바로 볼 수 있어요.' })));
    return;
  }
  E.list.replaceChildren(...sum.rows.map(r => {
    const note = S.notes[r.c] && S.notes[r.c].text;
    return h('li', { class: 'pf-row' },
      h('div', { class: 'pf-rnm' },
        h('button', { type: 'button', class: 'pf-rlink', onclick: () => { closeDlg(true); if (typeof KH.openStock === 'function') KH.openStock(r.c, { opener: S.opener }); }, text: r.n }),
        h('span', { class: 'pf-rsub', text: `${r.qty.toLocaleString('ko-KR')}주 · 평단 ${KH.fmt.int(Math.round(r.avg))}원 · 비중 ${r.weight.toFixed(1)}%` }),
        note ? h('span', { class: 'pf-rnote', text: `메모: ${note}` }) : null),
      h('div', { class: 'pf-rnum pf-col-hide' },
        h('div', { class: 'main', text: fmtWon(r.evalAmt) }),
        h('div', { class: 'sub ' + clsOf(r.dayPnl), text: `오늘 ${fmtSignWon(r.dayPnl)}` })),
      h('div', { class: 'pf-rnum' },
        h('div', { class: 'main ' + clsOf(r.pnl), text: r.livePrice ? fmtSignWon(r.pnl) : '시세 없음' }),
        h('div', { class: 'sub ' + clsOf(r.pnlPct), text: r.livePrice ? fmtPct(r.pnlPct) : '매입가 기준' })),
      h('div', { class: 'pf-racts' },
        h('button', { type: 'button', class: 'pf-sm', onclick: () => fillForm(r.c), text: '수정' }),
        h('button', { type: 'button', class: 'pf-sm', onclick: () => { removeHolding(r.c); renderDlg(); }, text: '삭제' })));
  }));
}

function fillForm(code) {
  const E = S.els;
  if (!E) return;
  const c = String(code || '').toUpperCase();
  const st = KH.quote(c) || KH.stock(c);
  S.pickCode = c;
  E.resetError();
  E.sugg.hidden = true;
  E.qIn.value = st ? `${st.n} (${c})` : c;
  const cur = S.items[c];
  E.avgIn.value = cur ? String(cur.avg) : (st && st.p ? String(Math.round(st.p)) : '');
  E.qtyIn.value = cur ? String(cur.qty) : '';
  E.noteIn.value = (S.notes[c] && S.notes[c].text) || '';
  E.qtyIn.focus();
}

function buildDlg() {
  if (S.dlg) return S.dlg;
  const kpis = h('div', { class: 'pf-kpis' });
  const cSeg = h('div', { class: 'seg', role: 'group', 'aria-label': '보유 히트맵 색 기준' },
    [['day', '오늘 등락률'], ['total', '총 수익률']].map(([k, l]) =>
      h('button', { type: 'button', 'data-cm': k, 'aria-pressed': String(S.colorMode === k), onclick: () => { S.colorMode = k; renderDlg(); }, text: l })));
  const map = h('div', { class: 'pf-map', role: 'region', 'aria-label': '내 보유 종목 히트맵' });
  const mapBox = h('div', { class: 'pf-mapbox' }, h('div', { class: 'pf-mapbar' }, h('h3', { text: '내 보유 종목 히트맵' }), cSeg), map);
  const secBar = h('div', { class: 'pf-secbar', 'aria-hidden': 'true' });
  const secList = h('div', { class: 'pf-seclist' });
  const secBox = h('div', { class: 'pf-secbox' }, secBar, secList);

  const notice = h('p', { class: 'pf-foot', role: 'status', hidden: true });
  const error = h('p', { class: 'pf-error', id: 'pf-error', role: 'alert', hidden: true });
  const sugg = h('div', { class: 'pf-sugg', hidden: true });
  const qIn = h('input', {
    class: 'pf-in', id: 'pf-q', type: 'search', placeholder: '종목명 또는 6자리 코드', autocomplete: 'off',
    oninput: ev => {
      S.pickCode = '';
      if (ev.isComposing) { sugg.hidden = true; return; }
      const q = ev.target.value.trim().toLowerCase();
      if (!q) { sugg.hidden = true; return; }
      const hit = KH.stocks().filter(s => s.n.toLowerCase().includes(q) || s.c.toLowerCase().includes(q)).slice(0, 8);
      if (!hit.length) { sugg.hidden = true; return; }
      sugg.replaceChildren(...hit.map(s => h('button', {
        type: 'button',
        onclick: () => { fillForm(s.c); sugg.hidden = true; },
      }, h('span', { text: s.n }), h('small', { text: s.c }))));
      sugg.hidden = false;
    },
    onblur: ev => { if (!sugg.contains(ev.relatedTarget)) sugg.hidden = true; },
  });
  const avgIn = h('input', { class: 'pf-in', id: 'pf-avg', type: 'number', inputmode: 'decimal', min: '1', placeholder: '평균매수가(원)' });
  const qtyIn = h('input', { class: 'pf-in', id: 'pf-qty', type: 'number', inputmode: 'decimal', min: '0', placeholder: '수량(주)' });
  const noteIn = h('input', { class: 'pf-in', id: 'pf-note', type: 'text', maxlength: '120', placeholder: '개인 한 줄 메모 (예: 2Q 실적 체크)' });
  const reject = (input, message) => {
    error.textContent = message;
    error.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', 'pf-error');
    input.focus();
  };
  const resetError = () => {
    error.hidden = true;
    for (const field of [qIn, avgIn, qtyIn]) {
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-describedby');
    }
  };
  const saveBtn = h('button', {
    type: 'button', class: 'pf-act pri',
    onclick: async () => {
      resetError();
      const input = qIn.value.trim();
      let c = S.pickCode;
      if (!c) {
        const m = /^([0-9A-Z]{6})$/.exec(input.toUpperCase());
        if (m) c = m[1];
        else {
          const hit = KH.stocks().find(s => s.n === qIn.value.trim());
          if (hit) c = hit.c;
        }
      }
      if (!c) return reject(qIn, '목록에서 종목을 선택하거나 정확한 이름 또는 코드를 입력해 주세요.');
      if (!KH.stock(c) && !S.items[c]) {
        const names = await KH.loadData('names');
        if (!dlg.open || qIn.value.trim() !== input) return;
        if (!names?.n?.[c]) return reject(qIn, '종목 코드를 확인할 수 없어요. 검색 목록에서 다시 선택해 주세요.');
      }
      const qty = qtyIn.value.trim(), avg = avgIn.value.trim();
      const noteOnly = !S.items[c] && !qty && !qtyIn.validity.badInput && noteIn.value.trim();
      if (!noteOnly && !(+qty > 0)) return reject(qtyIn, '보유 수량을 0보다 크게 입력해 주세요. 보유 내역은 삭제 버튼으로 지울 수 있어요.');
      if (!setHolding(c, qty, avg, noteIn.value)) return reject(avgIn, '평균매수가를 0보다 크게 입력해 주세요.');
      S.pickCode = ''; qIn.value = ''; avgIn.value = ''; qtyIn.value = ''; noteIn.value = '';
      sugg.hidden = true;
    }, text: '저장',
  });
  const form = h('div', { class: 'pf-form' },
    h('div', { class: 'pf-f' }, h('label', { for: 'pf-q', text: '종목' }), qIn, sugg),
    h('div', { class: 'pf-f' }, h('label', { for: 'pf-avg', text: '평균매수가(원)' }), avgIn),
    h('div', { class: 'pf-f' }, h('label', { for: 'pf-qty', text: '보유 수량(주)' }), qtyIn),
    saveBtn,
    h('div', { class: 'pf-f wide' }, h('label', { for: 'pf-note', text: '종목 한 줄 메모 (선택)' }), noteIn), error);
  form.addEventListener('input', resetError);
  sugg.addEventListener('focusout', e => { if (!sugg.contains(e.relatedTarget)) sugg.hidden = true; });

  const list = h('ul', { class: 'pf-list' });
  const syncBtn = h('button', {
    type: 'button', class: 'pf-act',
    onclick: ev => { if (root.KHSync && typeof root.KHSync.open === 'function') root.KHSync.open(ev.currentTarget); }, text: '암호화 동기화',
  });

  const dlg = h('dialog', { class: 'pf-dlg', 'aria-labelledby': 'pf-ttl' },
    h('span', { class: 'pf-grab', 'aria-hidden': 'true' }),
    h('div', { class: 'pf-hd' },
      h('h2', { id: 'pf-ttl', text: '내 보유 종목' }),
      syncBtn,
      h('button', { type: 'button', class: 'pf-x', 'aria-label': '보유 종목 닫기', onclick: () => closeDlg(), text: '×' })),
    h('div', { class: 'pf-body' },
      notice, kpis, mapBox, secBox, form, list,
      h('p', { class: 'pf-foot', text: '보유 수량 · 평단 · 메모는 이 기기에만 저장돼요. 세금 · 수수료는 포함하지 않은 단순 평가손익이에요.' })));

  dlg.addEventListener('cancel', e => { e.preventDefault(); closeDlg(); });
  dlg.addEventListener('click', e => {
    if (e.target !== dlg) return;
    const r = dlg.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) closeDlg();
  });
  document.body.append(dlg);
  if (KH.ui && typeof KH.ui.seg === 'function') KH.ui.seg(cSeg);
  if (KH.ui && typeof KH.ui.sheetDrag === 'function') {
    KH.ui.sheetDrag(dlg, { zone: '.pf-grab, .pf-hd', on: () => dlg.open && matchMedia('(max-width:760px)').matches, close: () => closeDlg(), prop: 'transform' });
  }
  S.dlg = dlg;
  S.els = { kpis, cSeg, map, mapBox, secBar, secList, secBox, qIn, avgIn, qtyIn, noteIn, list, notice, sugg, resetError };
  return dlg;
}

function openDlg(opener, editCode) {
  S.opener = opener || document.activeElement;
  const dlg = buildDlg();
  renderDlg();
  if (!dlg.open) dlg.showModal();
  cancelAnimationFrame(S.openFrame);
  S.openFrame = requestAnimationFrame(() => {
    S.openFrame = requestAnimationFrame(() => { if (dlg.open) dlg.classList.add('on'); });
  });
  if (editCode) fillForm(editCode);
  else { const x = dlg.querySelector('.pf-x'); if (x) x.focus(); }
}

function closeDlg(noFocus) {
  const dlg = S.dlg;
  if (!dlg || !dlg.open) return;
  cancelAnimationFrame(S.openFrame);
  dlg.classList.remove('on');
  const fin = () => { if (dlg.open && !dlg.classList.contains('on')) { dlg.close(); if (!noFocus && S.opener && S.opener.isConnected) S.opener.focus({ preventScroll: true }); } };
  if (document.documentElement.dataset.motion === 'reduced') fin(); else setTimeout(fin, 260);
}

function cardExtraPortfolio(st, how) {
  if (!st || !st.c) return null;
  const c = String(st.c), hld = S.items[c], note = S.notes[c] && S.notes[c].text;
  if (!hld && !note) return null;
  const kids = [];
  if (hld) {
    const q = (typeof KH.quote === 'function' ? KH.quote(c) : null) || st;
    const p = q && +q.p > 0 ? +q.p : hld.avg;
    const pnl = (p - hld.avg) * hld.qty, pct = (p / hld.avg - 1) * 100;
    kids.push(h('div', { class: 'pf-ex1' },
      h('span', { text: `보유 ${hld.qty.toLocaleString('ko-KR')}주 · 평단 ${KH.fmt.int(Math.round(hld.avg))}원` }),
      h('b', { class: clsOf(pnl), text: `${fmtSignWon(pnl)} (${fmtPct(pct)})` })));
  }
  if (note) kids.push(h('div', { class: 'pf-exnote', text: `메모: ${note}` }));
  if (how === 'sheet') {
    kids.push(h('button', { type: 'button', class: 'pf-sm', onclick: e => openDlg(e.currentTarget, c), text: '보유 · 메모 편집' }));
  }
  return h('div', { class: 'pf-extra' }, kids);
}

function stockBanner(code) {
  const c = String(code || '');
  const hld = S.items[c], note = S.notes[c] && S.notes[c].text;
  if (!hld && !note) {
    return h('button', { type: 'button', class: 'pf-card-btn', onclick: e => openDlg(e.currentTarget, c) },
      h('span', { text: '내 보유 수량 · 평단 · 한 줄 메모 기록' }),
      h('span', { class: 'pf-go', text: '기록 ›' }));
  }
  let left = '';
  let pnlEl = null;
  if (hld) {
    const q = (typeof KH.quote === 'function' ? KH.quote(c) : null) || KH.stock(c);
    const p = q && +q.p > 0 ? +q.p : hld.avg;
    const pnl = (p - hld.avg) * hld.qty, pct = (p / hld.avg - 1) * 100;
    left = `보유 ${hld.qty.toLocaleString('ko-KR')}주 · 평단 ${KH.fmt.int(Math.round(hld.avg))}원`;
    pnlEl = h('b', { class: clsOf(pnl), text: ` ${fmtSignWon(pnl)} (${fmtPct(pct)})` });
  }
  return h('button', { type: 'button', class: 'pf-card-btn', onclick: e => openDlg(e.currentTarget, c) },
    h('span', null, left, pnlEl, note ? ` · 메모: ${note}` : ''),
    h('span', { class: 'pf-go', text: '편집 ›' }));
}

function mountButton() {
  const host = document.getElementById('extras-tools');
  if (!host || S.btn) return;
  S.btnCnt = h('span', { class: 'pf-cnt', hidden: true });
  S.btn = h('button', { type: 'button', class: 'pf-btn', 'data-x': 'portfolio', title: '내 보유 종목 · 손익 · 히트맵', 'aria-label': '내 보유 종목', onclick: e => openDlg(e.currentTarget) },
    iconBrief(), h('span', { class: 'pf-l', text: '내 보유' }), S.btnCnt);
  host.prepend(S.btn);
  syncBtn();
}

loadStore();
mountButton();
if (KH.cardExtra && typeof KH.cardExtra.add === 'function') KH.cardExtra.add('portfolio', cardExtraPortfolio);
document.addEventListener('kh:data', () => { if (S.dlg && S.dlg.open) renderDlg(); });
document.addEventListener('kh:basis', () => { if (S.dlg && S.dlg.open) renderDlg(); });
document.addEventListener('kh:palette', () => { if (S.dlg && S.dlg.open) renderDlg(); });

root.KHPortfolio = Object.assign({
  open: openDlg, close: closeDlg, reload: () => { loadStore(); syncBtn(); if (S.dlg && S.dlg.open) renderDlg(); },
  holding: c => S.items[String(c)] || null,
  note: c => (S.notes[String(c)] && S.notes[String(c)].text) || '',
  setHolding, removeHolding, summary: summaryNow, stockBanner,
}, API);
})(typeof window !== 'undefined' ? window : null);
