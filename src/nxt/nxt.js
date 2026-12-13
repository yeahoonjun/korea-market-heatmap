/* 프리·애프터마켓 (NXT) 전용 장외 흐름 카드 (Phase 2).
   이미 수집 중인 stock.nx 필드를 집계해 프리마켓(08:00~08:50) · 애프터마켓(15:30~20:00) 시간대의 거래대금·등락 상위와
   KRX 대비 괴리를 한눈에 보여 줘요. 순수 집계 함수(summarizeNxt)를 UMD로 내보내 Node에서 단위 테스트해요. */
((root) => {
'use strict';

const KST = 9 * 3600e3;
const SES_LABEL = { pre: '프리마켓', reg: 'NXT 메인', after: '애프터마켓' };

function tradeStamp(nx) {
  const ms = Number.isFinite(nx.tm) ? nx.tm : Date.parse(nx.t);
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return new Date(ms + KST).toISOString();
}

/**
 * 순수 NXT 집계기
 * @param {Array<object>} stocks
 * @param {number} [nowMs]
 * @param {'pre'|'reg'|'after'|null} [active] 거래일·장 시간·체결이 모두 확인된 세션
 */
function summarizeNxt(stocks, nowMs = Date.now(), active = null) {
  const today = new Date(nowMs + KST).toISOString().slice(0, 10);
  let latest = '', latestSession = null;
  const rows = [];
  const cnt = { pre: 0, reg: 0, after: 0 };
  let up = 0, flat = 0, dn = 0, sumTv = 0;

  for (const s of stocks || []) {
    if (!s || !s.c || !s.nx || !(+s.nx.p > 0)) continue;
    const x = s.nx;
    const stamp = tradeStamp(x), date = stamp?.slice(0, 10);
    if (active && (x.s !== active || date !== today)) continue;
    if (stamp && stamp > latest) { latest = stamp; latestSession = x.s; }
    const r = isFinite(+x.r) ? +x.r : 0;
    const tv = isFinite(+x.tv) && +x.tv > 0 ? +x.tv : 0;
    const v = isFinite(+x.v) && +x.v > 0 ? +x.v : 0;
    const krxR = isFinite(+s.r) ? +s.r : null;
    const gap = krxR != null ? Math.round((r - krxR) * 100) / 100 : null;
    if (x.s && x.s in cnt) cnt[x.s]++;
    if (r > 0) up++; else if (r < 0) dn++; else flat++;
    sumTv += tv;
    rows.push({
      c: String(s.c), n: String(s.n || s.c), m: s.m || 'K',
      p: +x.p, d: isFinite(+x.d) ? +x.d : 0, r, tv, v, gap,
      hm: stamp?.slice(11, 16) || '', ses: x.s || null, open: !!active && x.o === 1,
    });
  }
  if (!rows.length) return null;

  let session = 'after';
  if (cnt.pre >= cnt.after && cnt.pre >= cnt.reg && cnt.pre > 0) session = 'pre';
  else if (cnt.after >= cnt.reg && cnt.after > 0) session = 'after';
  else if (cnt.reg > 0) session = 'reg';

  if (latestSession in SES_LABEL) session = latestSession;
  const open = rows.some(row => row.open);
  const date = latest.slice(0, 10);
  const offSession = session === 'pre' || session === 'after';

  const byTv = rows.slice().sort((a, b) => (b.tv - a.tv) || (b.v - a.v) || (Math.abs(b.r) - Math.abs(a.r)));
  const byUp = rows.filter(x => x.r > 0).sort((a, b) => (b.r - a.r) || (b.tv - a.tv));
  const byDn = rows.filter(x => x.r < 0).sort((a, b) => (a.r - b.r) || (b.tv - a.tv));

  return {
    total: rows.length, up, flat, dn, sumTv, session,
    label: (SES_LABEL[session] || 'NXT') + (open ? '' : ' 마감'),
    open, offSession, date, today,
    byTv, byUp, byDn,
  };
}

const API = { summarizeNxt };
if (typeof module === 'object' && module && module.exports) module.exports = API;
if (!root || !root.KH || root.KHNxt) return;

/* ───────── 브라우저 카드 UI ───────── */
const KH = root.KH;
const h = KH.h;
const LIVE = KH.MODE === 'live';
const phoneMQ = matchMedia('(max-width:760px)');
const MINUS = '−';

const S = {
  host: null, pill: null, ttl: null, basisBtn: null, togBtn: null, sum: null, body: null, tabs: null, list: null, more: null,
  open: null,   // null = 자동(프리/애프터마켓 열림 시 펼침, 정규장/마감 후 접힘)
  tab: 'tv',    // 'tv' | 'up' | 'dn'
  limit: 8,
  hov: '',
};

const isWorld = () => { const m = typeof KH.market === 'function' ? KH.market() : ''; return m === 'world' || m === 'cmdty' || m === 'cal'; };
const fmtGap = g => (g == null || Math.abs(g) < 0.05 ? '' : `KRX 대비 ${g > 0 ? '+' : MINUS}${Math.abs(g).toFixed(1)}%p`);

function place() {
  if (!S.host) return;
  const sum = document.getElementById('summary');
  const side = document.querySelector('main.layout > .side');
  const lay = document.querySelector('main.layout');
  const news = document.getElementById('news');
  if (phoneMQ.matches && lay) {
    const ref = (sum && sum.parentNode === lay ? sum.nextSibling : news) || null;
    if (S.host.parentNode !== lay || S.host.nextSibling !== ref) lay.insertBefore(S.host, ref);
  } else if (side) {
    const ref = sum && sum.parentNode === side ? sum.nextSibling : side.firstChild;
    if (S.host.parentNode !== side || S.host.nextSibling !== ref) side.insertBefore(S.host, ref);
  }
}

function mount() {
  if (S.host) return;
  S.pill = h('span', { class: 'nx-pill' });
  S.ttl = h('span', { class: 'nx-ttl', text: 'NXT 장외 흐름' });
  S.basisBtn = h('button', {
    type: 'button', class: 'nx-btn', 'aria-pressed': 'false', hidden: true,
    onclick: () => {
      if (typeof KH.setBasis !== 'function') return;
      KH.setBasis(KH.basis() === 'nxt' ? 'int' : 'nxt');
      render();
    }, text: '지도 NXT 보기',
  });
  S.togBtn = h('button', {
    type: 'button', class: 'nx-btn', 'aria-expanded': 'false',
    onclick: () => { S.open = !isOpenNow(lastSummary); render(); },
  });
  S.sum = h('div', { class: 'nx-sum' });
  S.tabs = h('div', { class: 'seg nx-tabs', role: 'group', 'aria-label': 'NXT 순위 기준' },
    [['tv', '거래대금'], ['up', '상승'], ['dn', '하락']].map(([k, l]) =>
      h('button', { type: 'button', 'data-k': k, 'aria-pressed': String(S.tab === k), onclick: () => { S.tab = k; S.limit = 8; render(); }, text: l })));
  S.list = h('ul', { class: 'nx-list' });
  S.list.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch' || phoneMQ.matches) return;
    const b = e.target.closest('.nx-row'), c = b && b.dataset.c ? b.dataset.c : '';
    if (c !== S.hov) { S.hov = c; if (typeof KH.hover === 'function') KH.hover(c ? [c] : null); }
  });
  S.list.addEventListener('pointerleave', () => { if (S.hov) { S.hov = ''; if (typeof KH.hover === 'function') KH.hover(null); } });
  S.more = h('div', { class: 'nx-foot' });
  S.body = h('div', { class: 'nx-body' }, S.tabs, S.list, S.more);
  S.host = h('section', { class: 'card nxt-card', id: 'nxt-flow', 'aria-label': 'NXT 장외 흐름', hidden: true },
    h('div', { class: 'nx-hd' }, S.pill, S.ttl, S.basisBtn, S.togBtn), S.sum, S.body);
  place();
  if (KH.ui && typeof KH.ui.seg === 'function') KH.ui.seg(S.tabs);
  phoneMQ.addEventListener('change', () => place());
}

let lastSummary = null;
const isOpenNow = sum => (S.open != null ? S.open : !!(sum && sum.open && sum.offSession));

function render() {
  if (!LIVE) return;
  mount();
  if (isWorld() || (typeof KH.replay === 'function' && KH.replay())) { S.host.hidden = true; return; }
  const now = typeof KH.now === 'function' ? KH.now() : Date.now();
  const sum = lastSummary = summarizeNxt(KH.stocks(), now, KH.nxtOpenSession());
  if (!sum) { S.host.hidden = true; return; }
  S.host.hidden = false;

  const open = isOpenNow(sum);
  S.pill.className = 'nx-pill' + (sum.open ? ' live' : '');
  S.pill.textContent = sum.label;
  S.ttl.textContent = sum.offSession ? 'NXT 장외 흐름' : 'NXT 거래 현황';

  const canNxt = typeof KH.basisOpts === 'function' && KH.basisOpts().includes('nxt');
  S.basisBtn.hidden = !canNxt;
  if (canNxt) {
    const on = typeof KH.basis === 'function' && KH.basis() === 'nxt';
    S.basisBtn.setAttribute('aria-pressed', String(on));
    S.basisBtn.textContent = on ? 'NXT 지도 적용 중' : '지도 NXT 보기';
  }
  S.togBtn.setAttribute('aria-expanded', String(open));
  S.togBtn.textContent = open ? '접기' : '펼치기';

  S.sum.replaceChildren(
    ...(sum.date && sum.date !== sum.today ? [h('span', { text: sum.date.slice(5).replace('-', '/') + ' 기준' })] : []),
    h('span', { text: `${sum.total.toLocaleString('ko-KR')}종목` }),
    h('span', null, '상승 ', h('b', { class: 'up', text: String(sum.up) })),
    h('span', null, '보합 ', h('b', { class: 'flat', text: String(sum.flat) })),
    h('span', null, '하락 ', h('b', { class: 'dn', text: String(sum.dn) })),
    h('span', { text: sum.sumTv > 0 ? `합계 ${KH.fmt.eok(sum.sumTv)}` : '거래대금 미제공' }));
  const sortLabel = sum.sumTv > 0 ? '거래대금' : '거래량';
  const sortBtn = S.tabs.querySelector('button[data-k="tv"]');
  if (sortBtn.textContent !== sortLabel) sortBtn.textContent = sortLabel;

  S.body.hidden = !open;
  if (!open) return;

  for (const b of S.tabs.querySelectorAll('button[data-k]')) b.setAttribute('aria-pressed', String(b.dataset.k === S.tab));
  const pool = S.tab === 'up' ? sum.byUp : S.tab === 'dn' ? sum.byDn : sum.byTv;
  const shown = pool.slice(0, S.limit);
  if (!shown.length) {
    S.list.replaceChildren(h('li', null, h('p', { class: 'nx-note', text: '해당 조건의 NXT 거래 종목이 아직 없어요.' })));
  } else {
    S.list.replaceChildren(...shown.map(r => {
      const gapTxt = fmtGap(r.gap);
      const subParts = [r.tv > 0 ? KH.fmt.eok(r.tv) : !sum.sumTv && r.v ? KH.fmt.int(r.v) + '주' : null, gapTxt || null, r.hm || null].filter(Boolean);
      return h('li', null,
        h('button', { type: 'button', class: 'nx-row', 'data-c': r.c, onclick: ev => { if (typeof KH.quick === 'function') KH.quick(r.c, ev.currentTarget); } },
          h('span', { class: 'nx-nmbox' },
            h('span', { class: 'nx-nm', text: r.n }),
            h('span', { class: 'nx-meta', text: subParts.join(' · ') })),
          h('span', { class: 'nx-px', text: KH.fmt.int(Math.round(r.p)) }),
          h('span', { class: 'nx-r ' + KH.fmt.cls(r.r), text: KH.fmt.pct(r.r, 2) })));
    }));
  }
  S.more.replaceChildren(h('p', { class: 'nx-note', text: '넥스트레이드(NXT) · KRX 기준가 대비 · 정규장과 유동성이 다를 수 있어요.' }));
  if (pool.length > 8) {
    const expand = S.limit === 8;
    S.more.append(h('button', { type: 'button', class: 'nx-btn', onclick: () => { S.limit = expand ? 20 : 8; render(); },
      text: expand ? Math.min(20, pool.length) + '위까지' : '줄이기' }));
  }
}

if (LIVE) {
  for (const ev of ['kh:data', 'kh:basis', 'kh:render', 'kh:palette', 'kh:calendar']) document.addEventListener(ev, render);
  render();
}

root.KHNxt = Object.assign({ render, summary: () => lastSummary }, API);
})(typeof window !== 'undefined' ? window : null);
