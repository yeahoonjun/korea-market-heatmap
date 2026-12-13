#!/usr/bin/env node
// Unit tests for src/portfolio/portfolio.js (calcPortfolio P&L/sector weights + stripTreemap geometry).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { calcPortfolio, stripTreemap, validHolding } = require('../../src/portfolio/portfolio.js');

assert.ok(validHolding('1.5', '1205.5'));
for (const bad of ['', ' ', 0, '0', -10, NaN, Infinity, '1e999', '잘못된 값']) {
  assert.equal(validHolding(bad, 10000), false);
  assert.equal(validHolding(1, bad), false);
}

// 1) 보유 손익 · 오늘 변동 · 비중 · 섹터 쏠림 계산
{
  const items = {
    '005930': { qty: 100, avg: 70000, at: 1 }, // 매입 700만, 평가 800만 (+100만, +14.29%), 오늘 +20만
    '000660': { qty: 10, avg: 200000, at: 1 }, // 매입 200만, 평가 190만 (-10만, -5.0%), 오늘 -5만
    '068270': { qty: 10, avg: 100000, at: 1 }, // 매입 100만, 평가 110만 (+10만, +10%), 오늘 +1만
  };
  const map = {
    '005930': { c: '005930', n: '삼성전자', m: 'K', s: '정보기술', p: 80000, d: 2000, r: 2.56 },
    '000660': { c: '000660', n: 'SK하이닉스', m: 'K', s: '정보기술', p: 190000, d: -5000, r: -2.56 },
    '068270': { c: '068270', n: '셀트리온', m: 'K', s: '헬스케어', p: 110000, d: 1000, r: 0.92 },
  };
  const sum = calcPortfolio(items, c => map[c], c => map[c]);
  assert.equal(sum.totalCost, 10000000);
  assert.equal(sum.totalEval, 11000000);
  assert.equal(sum.totalPnl, 1000000);
  assert.ok(Math.abs(sum.totalPnlPct - 10) < 1e-6);
  assert.equal(sum.totalDayPnl, 160000);
  assert.equal(sum.rows.length, 3);
  assert.equal(sum.rows[0].c, '005930');
  assert.equal(sum.sectors.length, 2);
  assert.equal(sum.sectors[0].name, '정보기술');
  // 정보기술 = (800만 + 190만) / 1100만 = 90%
  assert.ok(Math.abs(sum.sectors[0].weight - 90) < 1e-6);
}

// 2) stripTreemap 면적 합 = W × H, 범위 이탈 없음
{
  const boxes = stripTreemap([{ c: 'A', val: 60 }, { c: 'B', val: 25 }, { c: 'C', val: 10 }, { c: 'D', val: 5 }], 100, 100);
  assert.equal(boxes.length, 4);
  const totalArea = boxes.reduce((s, b) => s + b.w * b.h, 0);
  assert.ok(Math.abs(totalArea - 10000) < 1e-4);
  for (const b of boxes) {
    assert.ok(b.x >= -1e-6 && b.y >= -1e-6 && b.x + b.w <= 100 + 1e-4 && b.y + b.h <= 100 + 1e-4);
  }
}

console.log('PASS test_portfolio (P&L + sector concentration + stripTreemap)');
