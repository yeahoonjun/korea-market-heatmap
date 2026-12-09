#!/usr/bin/env node
// Unit tests for src/screener/screener.js pure filter engine & URL condition codec.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PRESETS, evaluateScreener, encodeCond, decodeCond, normCond } = require('../../src/screener/screener.js');

const STOCKS = [
  // 대형 반도체 강세 + 거래급증 + 외인/기관 동시순매수 + 52주 신고 + NXT 있음
  { c: '005930', n: '삼성전자', m: 'K', s: '정보기술', i: '반도체', cap: 4000000, p: 80000, d: 3500, r: 4.58, tv: 15000, ohl: { hi: 81000, lo: 77000 }, hx: 0, nx: { p: 80400, r: 5.1, tv: 300 } },
  // 낙폭 과대 반등 (1개월 -15%, 오늘 +3.5%)
  { c: '035420', n: 'NAVER', m: 'K', s: '커뮤니케이션', i: '인터넷', cap: 300000, p: 170000, d: 5750, r: 3.5, tv: 1200, ohl: { hi: 171000, lo: 165000 }, hx: 0, nx: null },
  // 코스닥 경보 종목 (관리종목 + 거래급증 + 상한가)
  { c: '900010', n: '경보바이오', m: 'Q', s: '헬스케어', i: '바이오', cap: 800, p: 5200, d: 1200, r: 30.0, tv: 500, ohl: { hi: 5200, lo: 4100 }, hx: 0, nx: null },
  // 우선주 (기본 제외 대상)
  { c: '005935', n: '삼성전자우', m: 'K', s: '정보기술', i: '반도체', cap: 500000, p: 65000, d: 2600, r: 4.17, tv: 800, ohl: { hi: 65500, lo: 63000 }, hx: 0, nx: null },
  // 권리락(기준가가 lo52 밖) 종목 — 52주 신저가 오탐 방지 검증
  { c: '123450', n: '권리락주', m: 'Q', s: '산업재', i: '기계', cap: 2000, p: 5000, d: -500, r: -9.1, tv: 200, ohl: { hi: 5500, lo: 4900 }, hx: 0, nx: null },
];

const AUX = {
  periods: { c: { '005930': [76000, 72000, 68000, 65000, 60000], '035420': [168000, 200000, 210000, 220000, 230000] } },
  flows: { f: { '005930': [500, 300, -800, 2200, 1400, 5000, 3100, 7, 4500, 5, 2200], '035420': [-100, 200, -100, -500, 600, -900, 400, -3, -800, 2, 300] } },
  marks: {
    asOf: '2026-12-08',
    c: {
      '005930': [4000, 80500, 55000, '2026-11-01', '2026-01-10'],   // tv 15000 / 4000 = 3.75x, hi 81000 > 80500
      '900010': [100, 5000, 2000, '2026-10-01', '2026-02-01'],      // tv 500 / 100 = 5x
      '123450': [50, 15000, 10000, '2026-05-01', '2026-01-05'],     // base 5500 < lo52 10000 → 권리락 가드로 신저가 제외
    },
  },
  alertSet: new Set(['900010']),
};

// 1) 기본: 우선주 제외 → 4종목
{
  const r = evaluateScreener(STOCKS, {}, AUX);
  assert.equal(r.total, 4);
  assert.equal(r.rows.some(x => x.c === '005935'), false);
  const rPref = evaluateScreener(STOCKS, { pref: true }, AUX);
  assert.equal(rPref.total, 5);
}

// 2) 프리셋 '거래 급증 + 상승' (경보 제외 → 경보바이오 탈락, 삼성전자만 통과)
{
  const p = PRESETS.find(x => x.id === 'surge_up');
  const r = evaluateScreener(STOCKS, p.patch, AUX);
  assert.deepEqual(r.rows.map(x => x.c), ['005930']);
  assert.ok(r.rows[0].volMult >= 3.7);
}

// 3) 프리셋 '외인·기관 동시 순매수'
{
  const p = PRESETS.find(x => x.id === 'both_buy');
  const r = evaluateScreener(STOCKS, p.patch, AUX);
  assert.deepEqual(r.rows.map(x => x.c), ['005930']);
}

// 4) 프리셋 '낙폭 과대 반등' (1개월 기준가 200000 → 현재 170000 = -15% ≤ -10%, 오늘 +3.5%)
{
  const p = PRESETS.find(x => x.id === 'rebound');
  const r = evaluateScreener(STOCKS, p.patch, AUX);
  assert.deepEqual(r.rows.map(x => x.c), ['035420']);
}

// 5) 권리락 종목은 기준가가 52주 범위 밖이라 52주 신저가 오탐에서 제외됨
{
  const r = evaluateScreener(STOCKS, { lo52: true }, AUX);
  assert.equal(r.total, 0);
}

// 6) NXT 전용 필터 & 키워드 필터
{
  const nxt = evaluateScreener(STOCKS, { nxtOnly: true }, AUX);
  assert.deepEqual(nxt.rows.map(x => x.c), ['005930']);
  const kw = evaluateScreener(STOCKS, { q: '인터넷' }, AUX);
  assert.deepEqual(kw.rows.map(x => x.c), ['035420']);
}

// 7) 조건 링크 직렬화 왕복
{
  const orig = normCond({ mkt: 'K', capMin: 10000, rMin: 3, flowWho: 'both', hi52: true, noAlert: true, sort: 'tv' });
  const enc = encodeCond(orig);
  assert.ok(enc.includes('capMin=10000') && enc.includes('hi52=1'));
  assert.deepEqual(decodeCond(enc), orig);
}

console.log('PASS test_screener (7 groups)');
