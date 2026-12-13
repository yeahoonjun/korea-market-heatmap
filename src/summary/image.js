/* KHSummary의 한 시점 자료로 만드는 4:5 공유 이미지. 저장할 때 추가로 시세를 요청하지 않아요. */
((root) => {
'use strict';

const valid = v => v != null && v !== '' && Number.isFinite(+v);
const number = n => new Intl.NumberFormat('ko-KR', { maximumFractionDigits: n, minimumFractionDigits: n });
const int = number(0), one = number(1), two = number(2);
const sign = n => n > 0 ? '+' : n < 0 ? '−' : '';
const pct = r => valid(r) ? sign(+Number(r).toFixed(2)) + two.format(Math.abs(r)) + '%' : '—';
function amount(v, signed = true) {
  if (!valid(v)) return '—';
  const n = Math.abs(v);
  if (n < 0.5) return '0억';
  return (signed ? sign(v) : '') + (n >= 10000 ? one.format(n / 10000) + '조' : int.format(n) + '억');
}
function day(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || '')) return '';
  const d = new Date(s + 'T00:00:00Z');
  return Number.isFinite(+d) && d.toISOString().startsWith(s) ? s : '';
}
const shortDay = s => day(s) ? s.slice(5).replace('-', '/') : '';
const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const count = n => valid(n) && n >= 0 ? +n : null;
function breadth(b) {
  if (!b) return null;
  const up = count(b.up), flat = count(b.fl ?? b.flat), dn = count(b.dn);
  if (up == null || flat == null || dn == null || !(up + flat + dn)) return null;
  return { up, flat, dn, total: up + flat + dn, lu: count(b.lu), ld: count(b.ld),
    med: valid(b.med) ? +b.med : null, date: day(b.date), src: b.src, fail: !!b.fail, say: clean(b.say) };
}
function indexTitle(indices, fallback) {
  if (indices.length !== 2) return clean(fallback) || '국내 증시 요약';
  const [k, q] = indices.map(x => Math.sign(+x.r.toFixed(2)));
  if (k === q) return '코스피·코스닥 ' + (k > 0 ? '동반 상승' : k < 0 ? '동반 하락' : '모두 보합');
  const dir = n => n > 0 ? '상승' : n < 0 ? '하락' : '보합';
  return '코스피 ' + dir(k) + ', 코스닥 ' + dir(q);
}
function buildSummaryCardData(model) {
  const m = model || {};
  const b = m.br, br = breadth(b);
  const indices = (m.idx || []).filter(x => x && valid(x.v) && valid(x.r)).slice(0, 2).map((x, i) => ({
    name: clean(x.name), val: two.format(x.v), r: +x.r, pct: pct(x.r),
    br: breadth(b?.[x.key === 'KOSDAQ' || x.name === '코스닥' || (!x.key && i === 1) ? 'Q' : 'K']),
  }));
  const date = day(m.date) || br?.date || day(m.itemDay);
  const basis = ({ int: 'KRX·NXT 통합', nxt: 'NXT', 'krx-prev': 'KRX 전일' })[m.basis] || 'KRX';
  const at = m.live ? (m.priceTime ? m.priceTime + ' 기준' : '장중') : '정규장 종가';
  const asOf = [date ? date.replace(/-/g, '.') : '거래일 미확인', at, m.pill === '스냅샷' ? m.pill : ''].filter(Boolean).join('  ·  ');
  const fl = m.mflows || m.flows;
  const labels = ['외국인', '기관', '개인'];
  const flow = xs => labels.map((label, i) => ({
    label, v: valid(xs[i]) ? +xs[i] : null, text: amount(xs[i]),
  }));
  const flows = Array.isArray(fl?.all) && fl.all.some(valid) ? flow(fl.all) : [];
  const byMarket = ['K', 'Q'].filter(k => Array.isArray(fl?.sum?.[k]))
    .map(k => ({ name: k === 'K' ? '코스피' : '코스닥', cells: flow(fl.sum[k]) }));
  const flowNote = fl ? [
    shortDay(fl.date) || '날짜 미확인', fl.at, m.mflows ? '누적' : '종가 기준 추정',
    fl.only ? (fl.only === 'K' ? '코스피만' : '코스닥만') : '', fl.stale ? '이전 자료' : '',
  ].filter(Boolean).join(' · ') : '';
  const ranked = arr => (arr || []).filter(x => x?.name && valid(x.r)).slice(0, 2)
    .map(x => ({ name: clean(x.name), r: +x.r, pct: pct(x.r) }));
  const indUp = ranked(m.indUp), indDn = ranked(m.indDn), thUp = ranked(m.thUp), thDn = ranked(m.thDn);
  const movers = [];
  const stock = (x, tag, metric) => {
    if (!x?.n || !valid(x.r)) return;
    movers.push({ tag, name: clean(x.n), r: +x.r, text: pct(x.r), metric });
  };
  stock(m.bigUp, '시총 100위 내 상승 1위', valid(m.bigUp?.tv) ? amount(m.bigUp.tv, false) : '—');
  stock(m.bigDn, '시총 100위 내 하락 1위', valid(m.bigDn?.tv) ? amount(m.bigDn.tv, false) : '—');
  const volume = (m.tvTop || []).slice(0, 2);
  volume.forEach((x, i) => stock(x, '거래대금 ' + (i + 1) + '위', amount(x.tv, false)));
  if (!volume.length) {
    for (const s of (m.surge || []).slice(0, 2)) {
      if (s?.n && valid(s.mult)) movers.push({ tag: '거래대금 급증', name: clean(s.n), r: null,
        text: one.format(Math.floor(s.mult * 10) / 10) + '배', metric: '20일 대비' });
    }
  }
  const scope = br?.src === 'stream' ? '시총 상위' : br?.src === 'snapshot' ? '수록' : '전체';
  const note = [];
  if (br) {
    const lead = Math.max(br.up, br.flat, br.dn);
    const dir = lead === br.dn ? '하락' : lead === br.up ? '상승' : '보합';
    if (br.date && date !== br.date) note.push(shortDay(br.date) + ' 분포');
    if (br.fail && br.src !== 'stream') note.push('이전 집계');
    note.push(scope + ' ' + int.format(br.total) + '종목 중 ' + one.format(lead / br.total * 100) + '% ' + dir);
    if (br.med != null) note.push('등락률 중앙값 ' + pct(br.med));
  }
  const extremes = m.hi52 != null && m.lo52 != null ? [['52주 신고가', m.hi52], ['52주 신저가', m.lo52]]
    : [['10% 이상 상승', b?.u10], ['10% 이상 하락', b?.d10]];
  const facts = [['상한가', br?.lu], ['하한가', br?.ld], ...extremes].filter(([,v]) => count(v) != null);
  return {
    date, asOf, basis, pill: clean(m.pill), when: clean(m.when), itemDay: day(m.itemDay) || date,
    headline: indexTitle(indices, m.headline), insight: note.join('   ·   '), facts, indices, br, flows, byMarket,
    flowNote, indUp, indDn, thUp, thDn, movers,
    filename: 'panse-summary' + (date ? '-' + date.replace(/-/g, '') : '') + '.png',
    disclaimer: '투자 판단의 근거로 쓰지 마세요.',
  };
}

const W = 1080, H = 1350, L = 48, R = W - L, MID = W / 2;
const face = '"Pretendard Variable", Pretendard, -apple-system, BlinkMacSystemFont, sans-serif';

function drawSummary(ctx, d, theme, cs) {
  const color = key => cs.getPropertyValue('--' + key).trim();
  const fg = color('fg'), muted = color('fg2'), line = color('line2'), bg = color('page');
  const up = color('up-text'), dn = color('dn-text'), flat = color('muted');
  const ink = v => v >= 0.005 ? up : v <= -0.005 ? dn : muted;
  const paper = theme === 'paper';
  const box = (x, y, w, h, r, fill) => {
    ctx.fillStyle = fill;
    if (r && ctx.roundRect) {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, r);
      ctx.fill();
    } else ctx.fillRect(x, y, w, h);
  };
  const rule = y => box(L, y, R - L, 2, 0, line);
  // 측정한 폭으로 숫자와 이름을 분리하고 값이 길어도 다음 열이나 바닥글을 침범하지 않아요.
  function text(s, x, y, width, size = 28, weight = 600, fill = fg, align = 'left') {
    let str = clean(s);
    if (!str) return;
    let px = size;
    ctx.font = weight + ' ' + px + 'px ' + face;
    const w = ctx.measureText(str).width;
    if (w > width) {
      px = Math.max(23, Math.floor(size * width / w));
      ctx.font = weight + ' ' + px + 'px ' + face;
      if (ctx.measureText(str).width > width) {
        const chars = Array.from(str);
        while (chars.length && ctx.measureText(chars.join('') + '…').width > width) chars.pop();
        str = chars.join('') + '…';
      }
    }
    ctx.textAlign = align;
    ctx.fillStyle = fill;
    ctx.fillText(str, x, y);
  }
  const right = (s, x, y, width, size, weight, fill) => text(s, x, y, width, size, weight, fill, 'right');
  const caption = (s, x, y, w) => text(s, x, y, w, 27, 540, muted);
  const heading = (s, x, y, w) => text(s, x, y, w, 32, 760);
  box(0, 0, W, H, 0, bg);
  // 판세 아이콘 · 날짜는 지수의 실제 거래일
  box(L, 32, 20, 20, 3, up);
  box(L + 23, 32, 13, 20, 3, dn);
  box(L, 55, 13, 13, 3, flat);
  box(L + 16, 55, 20, 13, 3, dn);
  text('판세', L + 49, 63, 82, 37, 820);
  caption('국내 증시', L + 143, 61, 170);
  right(d.asOf, R, 61, 654, 28, 620, muted);
  text(d.headline, L, 136, R - L, 54, 790);
  text(d.insight || '종목별 등락 분포를 받지 못했어요.', L, 181, R - L, 30, 540, muted);

  function distribution(b, x, w, y) {
    let edge = x;
    for (const [n, c] of [[b.up, up], [b.flat, flat], [b.dn, dn]]) {
      const width = w * n / b.total;
      if (width > 0) box(edge, y, width, 15, 0, c);
      edge += width;
    }
    text('상승 ' + int.format(b.up), x, y + 54, w * 0.34, 28, 650, up);
    text('보합 ' + int.format(b.flat), x + w / 2, y + 54, w * 0.29, 27, 540, muted, 'center');
    right('하락 ' + int.format(b.dn), x + w, y + 54, w * 0.34, 28, 650, dn);
  }
  const split = d.indices.length === 2;
  const perMarket = d.indices.length && d.indices.every(x => x.br);
  const panel = paper ? color('panel2') : theme === 'glass-light' ? '#ffffff' : color('panel2');
  const end = d.facts.length ? 475 : 422;
  box(L, 209, R - L, end - 209, paper ? 0 : 28, panel);
  if (split) box(MID - 1, 237, 2, perMarket ? 156 : 85, 0, line);
  d.indices.forEach((v, i) => {
    const x = (i === 0 ? L : MID) + 30, w = (split ? MID - L : R - L) - 60;
    heading(v.name, x, 259, w);
    const valueW = w * 0.58;
    text(v.val, x, 323, valueW, 54, 760);
    right(v.pct, x + w, 321, w - valueW - 10, 39, 720, ink(v.r));
    if (perMarket) distribution(v.br, x, w, 341);
  });
  if (!d.indices.length) caption('지수를 받지 못했어요.', L + 30, 286, R - L - 60);
  if (!perMarket) {
    if (d.br) distribution(d.br, L + 30, R - L - 60, 341);
    else caption('분포 집계 전', L + 30, 378, R - L - 60);
  }
  if (d.facts.length) {
    box(L + 30, 417, R - L - 60, 2, 0, line);
    const unit = (R - L - 38) / d.facts.length;
    d.facts.forEach(([label, n], i) =>
      text(label + ' ' + int.format(n), L + 19 + (i + 0.5) * unit, 455, unit - 8, 27, 600, muted, 'center'));
  }

  // 아래 세 단은 자료 개수에 맞춰 나눠요. 수급이 늦어도 그 빈자리가 큰 공백으로 남지 않아요.
  const sections = [];
  if (d.flows.length) {
    const rows = d.byMarket.length === 2 ? [...d.byMarket, { name: '합계', cells: d.flows }] :
      [{ name: d.byMarket[0]?.name || '합계', cells: d.flows }];
    sections.push({ size: 108 + rows.length * 46, paint(y, h) {
      heading('투자자 순매수', L, y + 42, 306);
      right(d.flowNote, R, y + 41, 635, 25, 510, muted);
      const xs = [456, 744, R];
      d.flows.forEach((f, i) => right(f.label, xs[i], y + 83, 240, 26, 580, muted));
      const step = (h - 108) / rows.length;
      rows.forEach(({ name, cells }, j) => {
        const lineY = y + 83 + step * (j + 1), total = name === '합계';
        if (total && j) box(L, lineY - step + 13, R - L, 1, 0, line);
        text(name, L, lineY, 155, 28, total ? 720 : 540, total ? fg : muted);
        cells.forEach((f, i) => right(f.text, xs[i], lineY, 265, total ? 31 : 29, total ? 740 : 620, ink(f.v)));
      });
    } });
  }
  const lists = [
    { title: '업종 등락', note: '시총 가중', items: [...d.indUp, ...d.indDn] },
    { title: '테마 등락', note: '', items: [...d.thUp, ...d.thDn] },
  ].filter(x => x.items.length);
  if (lists.length) {
    const n = Math.max(...lists.map(x => x.items.length));
    sections.push({ size: 74 + n * 47, paint(y, h) {
      const gap = 60, w = lists.length === 2 ? MID - L - gap / 2 : R - L;
      if (lists.length === 2) box(MID, y + 25, 2, h - 50, 0, line);
      lists.forEach((list, col) => {
        const x = L + col * (w + gap);
        heading(list.title, x, y + 48, 198);
        right(list.note, x + w, y + 46, w - 204, 24, 540, muted);
        list.items.forEach((v, i) => {
          const row = y + 48 + (i + 1) * (h - 77) / n;
          text(v.name, x, row, w - 145, 28, 570);
          right(v.pct, x + w, row, 137, 29, 700, ink(v.r));
        });
      });
    } });
  }
  if (d.movers.length) {
    sections.push({ size: 79 + d.movers.length * 47, paint(y, h) {
      heading('주요 종목', L, y + 50, 235);
      caption('선정 기준', L + 245, y + 48, 262);
      right('거래대금', R - 206, y + 48, 236, 25, 540, muted);
      right('등락률', R, y + 48, 177, 25, 540, muted);
      d.movers.forEach((m, i) => {
        const row = y + 50 + (i + 1) * (h - 80) / d.movers.length;
        text(m.name, L, row, 228, 28, 640);
        caption(m.tag, L + 245, row, 301);
        right(m.metric, R - 206, row, 220, 28, 580, m.r == null ? muted : fg);
        right(m.text, R, row, 184, 29, 710, ink(m.r));
      });
    } });
  }
  let y = end + 8;
  const lower = 1250;
  const missing = [!d.flows.length && '수급', !lists.length && '업종·테마', !d.movers.length && '종목'].filter(Boolean);
  const usable = lower - y - (missing.length ? 60 : 0);
  const sum = sections.reduce((v, s) => v + s.size, 0);
  for (const [i, section] of sections.entries()) {
    if (i) rule(y);
    const h = section.size * Math.min(1.55, usable / sum);
    section.paint(y, h);
    y += h;
  }
  if (missing.length) caption(missing.join(' · ') + ' 자료를 확인할 수 없어요.', L, y + 36, R - L);
  rule(lower);
  const dayNote = d.itemDay && d.itemDay !== d.date ? shortDay(d.itemDay) + ' ' : '';
  caption('네이버 증권  ·  업종·종목은 ' + dayNote + d.basis + ' 시장별 시총 상위 300개 기준', L, 1291, 764);
  right('panse.pages.dev', R, 1291, 204, 24, 610, muted);
  text(d.disclaimer, L, 1327, R - L, 25, 580, muted);
}

async function saveSummaryImage() {
  const KH = root.KH;
  if (!root.KHSummary?.model) return false;
  const data = buildSummaryCardData(root.KHSummary.model());
  if (!data.indices.length && !data.br && !data.movers.length) return false;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const ctx = cv.getContext('2d');
  if (!ctx) return false;
  // 다른 탭의 온디맨드 글꼴이 늦어져도 이미 보이는 요약을 저장할 수 있게 해요.
  if (document.fonts?.status === 'loading') {
    await Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 1200))]);
  }
  drawSummary(ctx, data, KH.theme(), getComputedStyle(document.documentElement));
  const blob = await new Promise(res => cv.toBlob(res, 'image/png'));
  if (!blob) return false;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = data.filename;
  document.body.appendChild(a);
  try { a.click(); } finally {
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  return true;
}

if (typeof module === 'object' && module.exports) module.exports = { buildSummaryCardData, drawSummary };
if (root.KHSummary) {
  Object.assign(root.KHSummary, { buildSummaryCardData, saveSummaryImage });
  // 기존 연동을 쓰는 클라이언트도 같은 이미지와 파일명을 받아요.
  if (root.KHRotation) Object.assign(root.KHRotation, { buildSummaryCardData, saveSummaryImage });
}
})(typeof window !== 'undefined' ? window : globalThis);
