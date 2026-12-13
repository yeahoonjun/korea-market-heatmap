/* ① 같은 날 소식 (AGENTS §3-37 ① B안) · ⑤-ⓒ 관심종목 소식 모아보기 (AGENTS §3-37 ⑤-ⓒ).
   원인이라고 단정하지 않고 같은 날(전 거래일 15:30~지금) 공시 · 종목 뉴스 · 같은 방향 테마(+ 편입 이유 첫 문장)를 시각과 원문 링크로
   함께 보여 줘요. 금지어(급등 · 급락 · 주목 · 조심 · ~때문에)와 생성 요약은 쓰지 않아요.
   window.KHWhy = { forStock(code), headerLine(code, onGo), themeOf(code), windowStartMs, firstSentence } */
(() => {
'use strict';
const KH = window.KH;
if (!KH || window.KHWhy) return;
const h = KH.h;
const LIVE = KH.MODE === 'live';
const KST = 9 * 3600e3;
const DAY = 86400e3;
const NEWS_TTL = 5 * 60e3;
const WATCH_TTL = 10 * 60e3;
const WHY_TTL = 10 * 60e3;
const WATCH_BATCH = 15;
const WATCH_CONC = 3;
const SRC_NAME = { einfomax: '연합인포맥스', hankyung: '한국경제', mk: '매일경제' };

const nowMs = () => (typeof KH.now === 'function' ? KH.now() : Date.now());
const safeHttps = u => (typeof u === 'string' && /^https:\/\//i.test(u.trim()) ? u.trim() : null);

function kstParts(ms) {
  const d = new Date(ms + KST);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes(), wd: d.getUTCDay(), day: d.toISOString().slice(0, 10) };
}
function prevWeekdayMs(ms) {
  const p = kstParts(ms);
  let back = 1;
  if (p.wd === 1) back = 3;      // 월 → 금
  else if (p.wd === 0) back = 2; // 일 → 금
  else if (p.wd === 6) back = 1; // 토 → 금
  return Date.UTC(p.y, p.m - 1, p.d, 15, 30) - KST - back * DAY;
}
function windowStartMs(ms) {
  const n = ms != null ? ms : nowMs();
  return prevWeekdayMs(n);
}
function parseKstMs(v) {
  if (!v) return null;
  let s = String(v).trim();
  const c = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?$/.exec(s);
  if (c) s = `${c[1]}-${c[2]}-${c[3]}T${c[4]}:${c[5]}:${c[6] || '00'}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += 'T00:00:00';
  s = s.replace(' ', 'T').replace(/T(\d{2}:\d{2})(?=$|[+-]|Z)/, 'T$1:00');
  if (!/(Z|[+-]\d{2}:?\d{2})$/.test(s)) s += '+09:00';
  const t = Date.parse(s);
  return isFinite(t) ? t : null;
}
function fmtClock(ms) {
  if (!isFinite(ms)) return '';
  const p = kstParts(ms), t = kstParts(nowMs());
  const hm = `${String(p.hh).padStart(2, '0')}:${String(p.mm).padStart(2, '0')}`;
  return p.day === t.day ? hm : `${p.m}/${p.d} ${hm}`;
}
function firstSentence(text, maxLen = 60) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const cut = s.split(/(?<=[.!?다요])\s+|(?<=\.)\s*/)[0] || s;
  return cut.length > maxLen ? cut.slice(0, maxLen - 1).trim() + '…' : cut;
}

/* ───────── 공용 데이터 (테마 목록 · 실시간 테마 등락 · theme_why · 종목 뉴스) ───────── */
const S = {
  codeThemes: null,       // Map<code, number[]>
  themeMeta: new Map(),   // id → { id, name, codes }
  liveThemes: new Map(),  // id → { id, name, ratio, up, flat, down }
  liveAt: 0,
  liveBusy: null,
  whyCache: new Map(),    // id → { at, r }
  whyBusy: new Map(),
  newsCache: new Map(),   // code → { at, rows }
  newsBusy: new Map(),
  idxCache: new Map(),    // code → KHNewsMatch index
};

async function fetchJson(url, ttl) {
  if (typeof KH.sharedFetch === 'function') return KH.sharedFetch(url, { ttl, timeout: 10e3 });
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
function ensureThemeMap() {
  if (S.codeThemes) return Promise.resolve(S.codeThemes);
  return KH.loadData('themes').then(j => {
    const byCode = new Map();
    for (const t of (j && Array.isArray(j.themes) ? j.themes : [])) {
      const id = +t.id;
      if (!isFinite(id)) continue;
      const codes = (t.codes || []).map(String);
      S.themeMeta.set(id, { id, name: String(t.name || ''), codes });
      for (const c of codes) {
        let a = byCode.get(c);
        if (!a) byCode.set(c, a = []);
        a.push(id);
      }
    }
    S.codeThemes = byCode;
    return byCode;
  }).catch(() => null);
}
function ensureLiveThemes() {
  if (!LIVE) return Promise.resolve(S.liveThemes);
  if (S.liveThemes.size && Date.now() - S.liveAt < 60e3) return Promise.resolve(S.liveThemes);
  if (S.liveBusy) return S.liveBusy;
  S.liveBusy = fetchJson('api/themes', 60e3).then(j => {
    const m = new Map();
    for (const t of (j && Array.isArray(j.themes) ? j.themes : [])) {
      if (!t || !isFinite(+t.id)) continue;
      m.set(+t.id, { id: +t.id, name: String(t.name || ''), ratio: +t.ratio || 0, up: t.up, flat: t.flat, down: t.down });
    }
    if (m.size) { S.liveThemes = m; S.liveAt = Date.now(); }
    return S.liveThemes;
  }).catch(() => S.liveThemes).finally(() => { S.liveBusy = null; });
  return S.liveBusy;
}
function ensureThemeWhy(id) {
  const n = +id;
  if (!LIVE || !isFinite(n)) return Promise.resolve(null);
  const hit = S.whyCache.get(n);
  if (hit && Date.now() - hit.at < WHY_TTL) return Promise.resolve(hit.r);
  if (S.whyBusy.has(n)) return S.whyBusy.get(n);
  const p = fetchJson(`data/theme_why/${n}.json`, WHY_TTL).then(j => {
    const r = j && j.r && typeof j.r === 'object' ? j.r : {};
    S.whyCache.set(n, { at: Date.now(), r });
    notify();
    return r;
  }).catch(() => {
    S.whyCache.set(n, { at: Date.now(), r: {} });
    return {};
  }).finally(() => S.whyBusy.delete(n));
  S.whyBusy.set(n, p);
  return p;
}
function ensureStockNews(code, ttl = NEWS_TTL) {
  const c = String(code || '');
  if (!LIVE || !/^[0-9A-Z]{6}$/.test(c)) return Promise.resolve([]);
  const hit = S.newsCache.get(c);
  if (hit && Date.now() - hit.at < ttl) return Promise.resolve(hit.rows);
  if (S.newsBusy.has(c)) return S.newsBusy.get(c);
  const p = fetchJson(`api/stock/${c}/news`, ttl).then(j => {
    const rows = Array.isArray(j && j.rows) ? j.rows.filter(r => r && r.title) : [];
    S.newsCache.set(c, { at: Date.now(), rows });
    notify();
    return rows;
  }).catch(() => {
    S.newsCache.set(c, { at: Date.now(), rows: [] });
    return [];
  }).finally(() => S.newsBusy.delete(c));
  S.newsBusy.set(c, p);
  return p;
}
function notify() {
  if (KH.cardExtra && typeof KH.cardExtra.refresh === 'function') KH.cardExtra.refresh();
  document.dispatchEvent(new CustomEvent('kh:why'));
}

/* ───────── 종목명 매칭 · 같은 날 소식 고르기 ───────── */
function stockName(code) {
  const st = KH.stock(code);
  return (st && st.n) || '';
}
const WORD_CH = /[가-힣A-Za-z0-9]/;
function matchesTitle(title, code, name) {
  if (!title || !name) return false;
  const M = window.KHNewsMatch;
  if (M && typeof M.build === 'function' && typeof M.match === 'function') {
    let idx = S.idxCache.get(code + '|' + name);
    if (!idx) { idx = M.build([{ c: code, n: name }]); S.idxCache.set(code + '|' + name, idx); }
    if (idx.cand && idx.cand.length) {
      const res = M.match(title, idx, 1);
      return !!(res && res.marks && res.marks.length);
    }
    // 2글자 · DENY 종목(SK · 한화 · 두산 · 신세계 등)의 자체 종목 뉴스는 단어 경계로 확인해요
    const t = M.clean ? M.clean(title) : String(title), n = M.clean ? M.clean(name) : String(name);
    let from = 0;
    while (n) {
      const i = t.indexOf(n, from);
      if (i < 0) return false;
      const j = i + n.length; from = i + 1;
      const okL = i === 0 || !WORD_CH.test(t[i - 1]);
      const okR = j >= t.length || !WORD_CH.test(t[j]) || (Array.isArray(M.PARTICLES) && M.PARTICLES.some(p => t.startsWith(p, j) && (j + p.length >= t.length || !WORD_CH.test(t[j + p.length]))));
      if (okL && okR) return true;
    }
    return false;
  }
  return String(title).includes(name);
}
function pickDisclosures(code) {
  const rows = typeof KH.disclosures === 'function' ? KH.disclosures(code) : [];
  if (!Array.isArray(rows) || !rows.length) return { main: [], rest: 0 };
  const main = rows.filter(x => x.k === '실적' || x.k === '주요');
  const rest = rows.length - main.length;
  return { main: main.slice(0, 2), rest };
}
function pickNewsItem(code, name) {
  const win0 = windowStartMs();
  const cands = [];
  // 1) 이미 받아 둔 시장 뉴스 RSS
  const mNews = window.KHNews && typeof window.KHNews.items === 'function' ? window.KHNews.items() : null;
  if (mNews && Array.isArray(mNews.items)) {
    for (const it of mNews.items) {
      const ms = parseKstMs(it.t);
      if (ms != null && ms < win0) continue;
      if (!matchesTitle(it.title, code, name)) continue;
      cands.push({ title: it.title, press: SRC_NAME[it.src] || it.src || '', ms, url: safeHttps(it.url), featured: /특징주/.test(it.title) });
    }
  }
  // 2) 캐시된 종목 뉴스 (/api/stock/:code/news)
  const hit = S.newsCache.get(code);
  if (hit && Array.isArray(hit.rows)) {
    for (const r of hit.rows) {
      const ms = parseKstMs(r.datetime);
      if (ms == null || ms < win0) continue;
      if (!matchesTitle(r.title, code, name)) continue;
      cands.push({ title: r.title, press: r.press || '', ms, url: safeHttps(r.url), featured: /특징주/.test(r.title) });
    }
  }
  if (!cands.length) return null;
  cands.sort((a, b) => (b.featured ? 1 : 0) - (a.featured ? 1 : 0) || (b.ms || 0) - (a.ms || 0));
  return cands[0];
}
function bestTheme(code, ratio) {
  if (!S.codeThemes || !S.liveThemes.size) return null;
  const ids = S.codeThemes.get(code);
  if (!ids || !ids.length) return null;
  const r = +ratio || 0, sgn = Math.sign(r);
  const cands = [];
  for (const id of ids) {
    const t = S.liveThemes.get(id);
    if (!t || !isFinite(t.ratio)) continue;
    if (sgn !== 0 && Math.sign(t.ratio) !== sgn) continue;
    if (Math.abs(t.ratio) < 1.5 && Math.abs(r) < 3) continue;
    cands.push(t);
  }
  if (!cands.length) return null;
  cands.sort((a, b) => Math.abs(b.ratio) - Math.abs(a.ratio));
  const top = cands[0];
  const whyHit = S.whyCache.get(top.id);
  const whyTxt = whyHit && whyHit.r && whyHit.r[code] ? firstSentence(whyHit.r[code], 60) : '';
  return { id: top.id, name: top.name, ratio: top.ratio, up: top.up, flat: top.flat, down: top.down, why: whyTxt };
}
function themeOf(code) {
  const st = KH.quote ? KH.quote(code) : KH.stock(code);
  if (!st) return null;
  const t = bestTheme(String(code), st.r);
  if (!t) return null;
  return t.name.length > 12 ? t.name.slice(0, 11) + '…' : t.name;
}

/* ───────── ① 같은 날 소식: 빠른 보기 · 툴팁 · 종목 페이지 머리 ───────── */
function buildItems(st, fetchExtra) {
  const code = String(st.c), name = st.n || stockName(code);
  const disc = pickDisclosures(code);
  const news = pickNewsItem(code, name);
  const theme = bestTheme(code, st.r);
  if (fetchExtra && LIVE) {
    ensureThemeMap().then(() => ensureLiveThemes()).then(() => {
      const th = bestTheme(code, st.r);
      if (th && !S.whyCache.has(th.id)) ensureThemeWhy(th.id);
    });
    if (!S.newsCache.has(code)) ensureStockNews(code);
    if (theme && !S.whyCache.has(theme.id)) ensureThemeWhy(theme.id);
  }
  const rows = [];
  if (disc.main.length) {
    const d = disc.main[0];
    const url = /^\d{14}$/.test(String(d.r || '')) ? `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${d.r}` : null;
    rows.push({ kind: 'disc', tag: '공시', time: d.s || '', text: d.t, url, title: `${d.k} 공시 · ${d.t}` });
  }
  if (news) {
    const prefix = news.press ? `${news.press} · ` : '';
    rows.push({ kind: 'news', tag: '뉴스', time: fmtClock(news.ms), text: prefix + news.title, url: news.url, title: news.title });
  }
  if (theme && rows.length < 3) {
    const cnt = isFinite(+theme.up) && isFinite(+theme.down)
      ? ` (${+theme.up + (+theme.flat || 0) + (+theme.down)}개 중 ${theme.ratio >= 0 ? theme.up + '개 오름' : theme.down + '개 내림'})` : '';
    const rTxt = (theme.ratio >= 0 ? '+' : '−') + Math.abs(theme.ratio).toFixed(1) + '%';
    const txt = `${theme.name} ${rTxt}${cnt}${theme.why ? ' · ' + theme.why : ''}`;
    rows.push({ kind: 'theme', tag: '테마', time: '', text: txt, url: null, title: txt });
  }
  if (!disc.main.length && disc.rest > 0 && rows.length < 3) {
    rows.push({ kind: 'disc', tag: '공시', time: '', text: `정기 · 기타 공시 ${disc.rest}건`, url: null, title: `그 밖 공시 ${disc.rest}건` });
  }
  return { rows: rows.slice(0, 3), loading: !!(fetchExtra && LIVE && S.newsBusy.has(code)) };
}
function cardExtraWhy(st, how) {
  if (!st || !st.c || !LIVE) return null;
  if (typeof KH.replay === 'function' && KH.replay()) return null;
  if (how === 'tip') {
    // 툴팁: ±5% 이상일 때만 공시·테마 한 줄 (종목 뉴스는 요청하지 않아요)
    if (Math.abs(+st.r || 0) < 5) return null;
    const { rows } = buildItems(st, false);
    const hit = rows.find(x => x.kind === 'disc' || x.kind === 'theme');
    if (!hit) return null;
    return h('div', { class: 'wy-tip' },
      h('span', { class: 'wy-tag', text: hit.tag }),
      hit.time ? h('span', { class: 'wy-tm', text: hit.time }) : null,
      h('span', { class: 'wy-txt', title: hit.title, text: hit.text }));
  }
  // 빠른 보기 (sheet): 최대 3줄 + 시각·원문 링크 + 사실 고지 꼬리
  const { rows, loading } = buildItems(st, true);
  return h('div', { class: 'wy-box' },
    h('div', { class: 'wy-hd' }, h('span', { text: '같은 날 소식' }), loading ? h('span', { text: '확인 중…' }) : null),
    rows.length
      ? h('ul', { class: 'wy-list' }, rows.map(r => h('li', { class: 'wy-row' },
          h('span', { class: 'wy-tag', text: r.tag }),
          r.time ? h('span', { class: 'wy-tm', text: r.time }) : null,
          r.url
            ? h('a', { class: 'wy-txt', href: r.url, target: '_blank', rel: 'noopener noreferrer', title: `${r.title} (새 탭)`, text: r.text })
            : h('span', { class: 'wy-txt', title: r.title, text: r.text }))))
      : h('p', { class: 'wy-empty', text: loading ? '같은 날 공시 · 기사를 찾는 중이에요…' : '같은 날 나온 공시 · 기사를 찾지 못했어요.' }),
    h('p', { class: 'wy-sub', text: '움직인 까닭인지는 알 수 없어요 · 시각과 원문을 확인해 주세요.' }));
}
function headerLine(code, onGo) {
  if (!LIVE || !code) return null;
  const st = (typeof KH.quote === 'function' ? KH.quote(code) : null) || KH.stock(code) || { c: String(code), n: stockName(code), r: 0 };
  const { rows } = buildItems(st, true);
  if (!rows.length) return null;
  const r = rows[0];
  return h('button', { type: 'button', class: 'sp-why-btn', onclick: () => { if (typeof onGo === 'function') onGo(r.kind === 'disc' ? 'disc' : 'news'); } },
    h('span', { class: 'wy-tag', text: `같은 날 ${r.tag}` }),
    r.time ? h('span', { class: 'wy-tm', text: r.time }) : null,
    h('span', { class: 'wy-txt', title: r.title, text: r.text }),
    h('span', { class: 'wy-go', text: '뉴스·공시 ›' }));
}

/* ───────── ⑤-ⓒ 관심종목 소식 모아보기 (뉴스 카드 "관심" 탭) ───────── */
const W = {
  tabbed: false, visible: false, loading: false, okAt: 0, limit: WATCH_BATCH, hov: '',
  pane: null, bar: null, list: null, foot: null, L: null,
};
function watchCodes() {
  if (!KH.watch || typeof KH.watch.list !== 'function') return [];
  try {
    const act = typeof KH.watch.active === 'function' ? KH.watch.active() : 'all';
    const arr = KH.watch.list(act === 'all' ? undefined : act);
    return Array.isArray(arr) ? arr.map(String) : [];
  } catch (e) { return []; }
}
async function loadWatchNews(force) {
  const codes = watchCodes().slice(0, W.limit);
  if (!codes.length || !LIVE) { W.loading = false; renderWatch(); return true; }
  W.loading = true; renderWatch();
  const queue = codes.slice();
  const workers = Array.from({ length: Math.min(WATCH_CONC, queue.length) }, async () => {
    while (queue.length) {
      const c = queue.shift();
      if (force) S.newsCache.delete(c);
      await ensureStockNews(c, WATCH_TTL);
    }
  });
  await Promise.all(workers);
  W.loading = false; W.okAt = Date.now();
  renderWatch();
  if (window.KHNews && typeof window.KHNews.update === 'function') window.KHNews.update();
  return true;
}
function watchItems() {
  const codes = watchCodes();
  if (!codes.length) return { codes, items: [] };
  const set = new Set(codes), items = [], win0 = windowStartMs();
  // 1) 관심종목 오늘 공시 (비용 0)
  const dAll = typeof KH.disclosures === 'function' ? KH.disclosures() : null;
  if (dAll && Array.isArray(dAll.rows)) {
    for (const r of dAll.rows) {
      if (!set.has(r.c)) continue;
      const ms = r.s && dAll.date ? parseKstMs(`${dAll.date}T${r.s}:00+09:00`) : parseKstMs(dAll.date);
      const url = /^\d{14}$/.test(String(r.r || '')) ? `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${r.r}` : null;
      items.push({ kind: 'disc', c: r.c, n: stockName(r.c) || r.n || r.c, title: r.t, sub: `${r.k} 공시`, time: r.s || '오늘', ms: ms || 0, url });
    }
  }
  // 2) 관심종목 뉴스 (표시 범위 내 캐시된 것)
  for (const c of codes.slice(0, W.limit)) {
    const nm = stockName(c), hit = S.newsCache.get(c);
    if (!hit || !Array.isArray(hit.rows)) continue;
    let added = 0;
    for (const r of hit.rows) {
      const ms = parseKstMs(r.datetime);
      if (ms != null && ms < win0) continue;
      if (nm && !matchesTitle(r.title, c, nm)) continue;
      items.push({ kind: 'news', c, n: nm || c, title: r.title, sub: r.press || '뉴스', time: fmtClock(ms), ms: ms || 0, url: safeHttps(r.url) });
      if (++added >= 3) break;
    }
  }
  items.sort((a, b) => (b.ms || 0) - (a.ms || 0));
  return { codes, items };
}
function renderWatch() {
  if (!W.pane) return;
  const { codes, items } = watchItems();
  W.bar.replaceChildren(
    h('span', { text: codes.length ? `관심종목 ${codes.length}개 중 ${Math.min(codes.length, W.limit)}개 확인` : '관심종목 소식' }),
    ...(W.loading ? [h('span', { text: '불러오는 중…' })] : []));
  if (!codes.length) {
    W.list.replaceChildren(h('li', null, h('p', { class: 'wn-msg', text: '관심종목이 비어 있어요. 종목의 ☆를 눌러 담으면 여기에서 공시와 기사를 모아 볼 수 있어요.' })));
    W.foot.replaceChildren();
    return;
  }
  if (!items.length) {
    W.list.replaceChildren(h('li', null, h('p', { class: 'wn-msg', text: W.loading ? '관심종목 공시와 뉴스를 불러오는 중이에요…' : '오늘 새로 나온 관심종목 공시 · 기사가 아직 없어요.' })));
  } else {
    const cap = W.L && W.L.rows ? Math.max(10, W.L.rows) : 24;
    W.list.replaceChildren(...items.slice(0, cap).map(it => {
      const q = typeof KH.quote === 'function' ? KH.quote(it.c) : KH.stock(it.c);
      const rTxt = q && isFinite(+q.r) && KH.fmt ? KH.fmt.pct(+q.r, 1) : '';
      const rCls = q && isFinite(+q.r) && KH.fmt ? KH.fmt.cls(+q.r) : 'flat';
      return h('li', { class: 'wn-row', 'data-c': it.c },
        h('button', { type: 'button', class: 'wn-chip', 'data-c': it.c, 'aria-label': `${it.n} 빠른 보기`, onclick: e => { if (typeof KH.quick === 'function') KH.quick(it.c, e.currentTarget); } },
          it.n, rTxt ? h('b', { class: rCls, text: rTxt }) : null),
        it.url
          ? h('a', { class: 'wn-a', href: it.url, target: '_blank', rel: 'noopener noreferrer', title: `${it.title} (${it.sub} · 새 탭)`, text: it.title })
          : h('span', { class: 'wn-a', title: it.title, text: it.title }),
        h('span', { class: 'wn-meta' }, h('span', { text: it.sub }), it.time ? h('span', { text: it.time }) : null));
    }));
  }
  W.foot.replaceChildren();
  if (codes.length > W.limit) W.foot.append(h('button', { type: 'button', class: 'wn-more',
    onclick: () => { W.limit += WATCH_BATCH; loadWatchNews(false); },
    text: `관심종목 ${Math.min(WATCH_BATCH, codes.length - W.limit)}개 더 확인` }));
  if (window.KHNews && typeof window.KHNews.relayout === 'function') window.KHNews.relayout();
}
function mountWatchTab() {
  if (!LIVE || W.tabbed || !window.KHNews || typeof window.KHNews.addTab !== 'function') return;
  W.bar = h('div', { class: 'wn-bar' });
  W.list = h('ul', { class: 'wn-list' });
  W.foot = h('div', { class: 'wn-foot' });
  W.pane = h('div', { class: 'wn-pane' }, W.bar, W.list, W.foot);
  W.list.addEventListener('pointerover', e => {
    if (e.pointerType === 'touch') return;
    const row = e.target.closest('.wn-row'), c = row && row.dataset.c && KH.stock(row.dataset.c) ? row.dataset.c : '';
    if (c !== W.hov) { W.hov = c; if (typeof KH.hover === 'function') KH.hover(c ? [c] : null); }
  });
  W.list.addEventListener('pointerleave', () => { if (W.hov) { W.hov = ''; if (typeof KH.hover === 'function') KH.hover(null); } });
  W.tabbed = true;
  window.KHNews.addTab({
    key: 'watch', pane: W.pane, list: W.list,
    label: () => '관심',
    count: () => { const { items } = watchItems(); return items.length ? String(items.length) : ''; },
    at: () => {
      if (!W.okAt) return [];
      const t = fmtClock(W.okAt);
      return [window.KHNews.atTime ? window.KHNews.atTime(t) : h('span', { text: `${t} 기준` })];
    },
    refresh: () => loadWatchNews(true),
    freshAt: () => W.okAt,
    render(L) { W.L = L; renderWatch(); },
    onShow() { W.visible = true; loadWatchNews(false); },
    onHide() { W.visible = false; if (W.hov) { W.hov = ''; if (typeof KH.hover === 'function') KH.hover(null); } },
  });
}

/* ───────── 배선 ───────── */
if (KH.cardExtra && typeof KH.cardExtra.add === 'function') KH.cardExtra.add('why', cardExtraWhy);
if (LIVE) {
  setTimeout(() => { ensureThemeMap().then(() => ensureLiveThemes()); }, 2400);
  mountWatchTab();
  document.addEventListener('kh:watch', () => { if (W.visible) loadWatchNews(false); else if (W.tabbed && window.KHNews && window.KHNews.update) window.KHNews.update(); });
  document.addEventListener('kh:news', () => { if (KH.cardExtra && KH.cardExtra.refresh) KH.cardExtra.refresh(); });
  setInterval(() => { if (!document.hidden && W.visible && Date.now() - W.okAt >= WATCH_TTL) loadWatchNews(false); }, 60e3);
}

window.KHWhy = {
  forStock: code => {
    const st = (typeof KH.quote === 'function' ? KH.quote(code) : null) || KH.stock(code);
    return st ? buildItems(st, false) : { rows: [], loading: false };
  },
  headerLine, themeOf, windowStartMs, firstSentence, matchesTitle,
};
})();
