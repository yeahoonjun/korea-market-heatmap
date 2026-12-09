#!/usr/bin/env node
// Unit tests for src/consensus/consensus.js (sampleDates, computeStockTrend, rankConsensus).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { sampleDates, computeStockTrend, rankConsensus } = require('../../src/consensus/consensus.js');

// 1) sampleDates: 최신순 배열 → 균등 추출 후 오래된 순 반환
{
  const days = Array.from({ length: 30 }, (_, i) => `2026-11-${String(30 - i).padStart(2, '0')}`);
  const picked = sampleDates(days, 6, 30);
  assert.equal(picked.length, 6);
  assert.equal(picked[0], '2026-11-01');
  assert.equal(picked[picked.length - 1], '2026-11-30');
}

// 2) computeStockTrend + rankConsensus
{
  const snaps = [
    { asOf: '2026-11-01', c: { '005930': { n: '삼성전자', tp: 100000, rec: 4.0, ceps: 5000 }, '000660': { n: 'SK하이닉스', tp: 250000, rec: 4.2, ceps: 20000 } } },
    { asOf: '2026-12-01', c: { '005930': { n: '삼성전자', tp: 112000, rec: 4.1, ceps: 5500 }, '000660': { n: 'SK하이닉스', tp: 300000, rec: 4.4, ceps: 26000 } } },
  ];
  const tr = computeStockTrend(snaps, '005930', 80000);
  assert.ok(Math.abs(tr.tpChgPct - 12) < 1e-6);
  assert.ok(Math.abs(tr.epsChgPct - 10) < 1e-6);
  assert.ok(Math.abs(tr.gapPct - 40) < 1e-6);

  const ranked = rankConsensus(snaps[1], snaps[0], c => (c === '005930' ? { p: 80000 } : { p: 250000 }));
  assert.equal(ranked.upTp[0].c, '000660');   // +20% > +12%
  assert.equal(ranked.gap[0].c, '005930');    // 괴리율 +40% > +20%
  assert.equal(ranked.upEps[0].c, '000660');  // +30% > +10%
}

console.log('PASS test_consensus_ui (sampleDates + trend + ranking)');
