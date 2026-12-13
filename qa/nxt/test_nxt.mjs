#!/usr/bin/env node
// Unit tests for src/nxt/nxt.js pure NXT session aggregator.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { summarizeNxt } = require('../../src/nxt/nxt.js');

const kstMs = (hh, mm) => Date.UTC(2026, 11, 9, hh, mm) - 9 * 3600e3; // 수요일

// 1) NXT 데이터 없으면 null
assert.equal(summarizeNxt([{ c: '005930', n: '삼성전자', p: 80000, r: 1.0, nx: null }], kstMs(17, 0)), null);

// 2) 애프터마켓 집계 · KRX 괴리 · 정렬 확인
const stocks = [
  { c: '005930', n: '삼성전자', m: 'K', p: 80000, r: 2.0, nx: { p: 81200, d: 2800, r: 3.5, tv: 420, v: 520000, s: 'after', o: 1, t: '2026-12-09T17:12:00+09:00' } },
  { c: '000660', n: 'SK하이닉스', m: 'K', p: 200000, r: -1.0, nx: { p: 196000, d: -6000, r: -3.0, tv: 680, v: 340000, s: 'after', o: 1, t: '2026-12-09T17:15:00+09:00' } },
  { c: '035420', n: 'NAVER', m: 'K', p: 180000, r: 0.0, nx: { p: 180000, d: 0, r: 0.0, tv: 50, v: 2800, s: 'after', o: 1, t: '2026-12-09T17:10:00+09:00' } },
  { c: '999990', n: '미거래주', m: 'Q', p: 10000, r: 5.0, nx: null },
];
const sum = summarizeNxt(stocks, kstMs(17, 16), 'after');
assert.equal(sum.total, 3);
assert.equal(sum.up, 1);
assert.equal(sum.flat, 1);
assert.equal(sum.dn, 1);
assert.equal(sum.sumTv, 1150);
assert.equal(sum.session, 'after');
assert.equal(sum.open, true);
assert.equal(sum.offSession, true);
assert.equal(sum.label, '애프터마켓');
assert.deepEqual(sum.byTv.map(x => x.c), ['000660', '005930', '035420']);
assert.deepEqual(sum.byUp.map(x => x.c), ['005930']);
assert.deepEqual(sum.byDn.map(x => x.c), ['000660']);
assert.equal(sum.byUp[0].gap, 1.5);   // 3.5 - 2.0
assert.equal(sum.byDn[0].gap, -2.0);  // -3.0 - (-1.0)
assert.equal(sum.byUp[0].hm, '17:12');

// 3) 20:30 마감 상태
const closed = summarizeNxt([{ c: '005930', n: '삼성전자', p: 80000, r: 1.0, nx: { p: 80500, r: 1.6, tv: 100, s: 'after', o: 0 } }], kstMs(20, 30));
assert.equal(closed.open, false);
assert.equal(closed.label, '애프터마켓 마감');

// 달력과 체결을 확인한 세션만 개장으로 표시해요. 날짜만 지난 채 o=1이 남아 있을 수도 있어요.
assert.equal(summarizeNxt(stocks, kstMs(17, 16), null).open, false);
assert.equal(summarizeNxt(stocks, kstMs(17, 16) + 86400000).open, false);
assert.equal(summarizeNxt(stocks, kstMs(17, 16) + 86400000, 'after'), null);
const old = { c: '000001', nx: { p: 10, t: '2026-12-08T19:00:00+09:00', s: 'after', o: 1 } };
const one = { c: '000002', nx: { p: 20, t: '2026-12-08T23:10:00Z', s: 'pre', o: 1, v: 5 } };
const pre = summarizeNxt([...stocks, old, one], kstMs(8, 20), 'pre');
assert.equal(pre.session, 'pre');
assert.equal(pre.total, 1);
assert.equal(pre.byTv[0].hm, '08:10');
assert.equal(pre.sumTv, 0);
assert.equal(pre.open, true);
assert.equal(summarizeNxt([{ ...one, nx: { ...one.nx, o: 0 } }], kstMs(8, 25), 'pre').open, false);
console.log('PASS test_nxt (5 groups)');
