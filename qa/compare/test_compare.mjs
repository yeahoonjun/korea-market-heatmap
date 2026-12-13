#!/usr/bin/env node
// Unit tests for src/compare/compare.js (normalizeSeries & pickPeers).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { normalizeSeries, pickPeers, editCodes } = require('../../src/compare/compare.js');

// 1) normalizeSeries: 공통 시작일 기준 0% 정렬 + 상대 강도 계산
{
  const data = {
    '005930': [
      { t: '2026-11-01', c: 100 },
      { t: '2026-11-02', c: 105 },
      { t: '2026-11-03', c: 110 },
    ],
    '000660': [
      { t: '2026-11-02', c: 200 }, // 11-02부터 시작 → 공통 시작일은 11-02!
      { t: '2026-11-03', c: 220 },
    ],
  };
  const res = normalizeSeries(data, ['005930', '000660']);
  assert.deepEqual(res.dates, ['2026-11-02', '2026-11-03']);
  assert.equal(res.series.length, 2);
  // 005930: 105 → 110 (+4.76%)
  assert.equal(res.series[0].pts[0].v, 0);
  assert.ok(Math.abs(res.series[0].last - (110 / 105 - 1) * 100) < 1e-6);
  // 000660: 200 → 220 (+10%)
  assert.equal(res.series[1].pts[0].v, 0);
  assert.ok(Math.abs(res.series[1].last - 10) < 1e-6);
}

// 2) pickPeers: 같은 업종 · 같은 테마 · 관심종목
{
  const stocks = [
    { c: '005930', n: '삼성전자', s: 'IT', i: '반도체', cap: 400 },
    { c: '000660', n: 'SK하이닉스', s: 'IT', i: '반도체', cap: 150 },
    { c: '042700', n: '한미반도체', s: 'IT', i: '반도체', cap: 20 },
    { c: '005935', n: '삼성전자우', s: 'IT', i: '반도체', cap: 50 }, // 우선주 제외
    { c: '035420', n: 'NAVER', s: '커뮤', i: '인터넷', cap: 30 },
  ];
  const themes = { themes: [{ id: 12, name: 'HBM', cap: 570, codes: ['005930', '000660', '042700'] }] };

  const ind = pickPeers('005930', 'ind', stocks, themes, ['035420'], 5);
  assert.deepEqual(ind.codes, ['005930', '000660', '042700']);

  const th = pickPeers('005930', 'theme', stocks, themes, ['035420'], 5);
  assert.equal(th.themeName, 'HBM');
  assert.deepEqual(th.codes, ['005930', '000660', '042700']);

  const wl = pickPeers('005930', 'watch', stocks, themes, ['035420', '000660'], 5);
  assert.deepEqual(wl.codes, ['005930', '035420', '000660']);
}

// 3) 기준 종목 고정, 최대 5개, 제자리 교체, 오래된 검색 결과·중복 무시
{
  const full = ['005930', '000660', '005380', '035420', '035720'];
  const next = editCodes(full, '042700', '005380');
  assert.deepEqual(next, ['005930', '000660', '042700', '035420', '035720']);
  assert.equal(full[2], '005380');
  assert.deepEqual(editCodes(full.slice(0, 4), '035720'), full);
  for (const [incoming, previous] of [['042700'], ['042700', '005930'], ['042700', '999999'], ['000660', '005380'], ['', '005380']]) {
    assert.equal(editCodes(full, incoming, previous), full);
  }
}

console.log('PASS test_compare (3 groups)');
