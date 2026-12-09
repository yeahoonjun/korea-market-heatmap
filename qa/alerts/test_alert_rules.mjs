#!/usr/bin/env node
// Unit tests for src/alerts/alerts.js pure rule engine (KRX ticks, limit prices, hit/off/near, 3m surge + opening guard).
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { krxTick, limitPrice, createEvaluator } = require('../../src/alerts/alerts.js');

// 1) KRX 통합 호가 단위 (2023.01.25 현행)
assert.equal(krxTick(1500), 1);
assert.equal(krxTick(4030), 5);
assert.equal(krxTick(15000), 10);
assert.equal(krxTick(35000), 50);
assert.equal(krxTick(145600), 100);
assert.equal(krxTick(270400), 500);
assert.equal(krxTick(650000), 1000);

// 2) 상 · 하한가 계산 (docs/research/feature-candidates.md §5 실측 검증값)
assert.equal(limitPrice(208000, 1), 270000);  // 삼성전자
assert.equal(limitPrice(3100, 1), 4030);      // 디와이에이
assert.equal(limitPrice(208000, -1), 145600); // 하한가 올림

const kstMs = (hh, mm, ss = 0) => Date.UTC(2026, 11, 9, hh, mm, ss) - 9 * 3600e3;
const W = new Set(['005930']);

// 3) 초기 시드(첫 틱)는 기존 상한가에 대해 알림을 울리지 않음
{
  const ev = createEvaluator();
  const a = ev.evaluate([{ c: '005930', n: '삼성전자', p: 270000, d: 62000, r: 29.8, lim: 1 }], { now: kstMs(10, 0), mode: 'watch', watchSet: W, isOpen: true });
  assert.equal(a.length, 0);
}

// 4) 상한가 도달 → 풀림 전이 감지
{
  const ev = createEvaluator();
  ev.evaluate([{ c: '005930', n: '삼성전자', p: 250000, d: 42000, r: 20.2, lim: 0 }], { now: kstMs(10, 0), mode: 'watch', watchSet: W, isOpen: true });
  const hit = ev.evaluate([{ c: '005930', n: '삼성전자', p: 270000, d: 62000, r: 29.8, lim: 1 }], { now: kstMs(10, 5), mode: 'watch', watchSet: W, isOpen: true });
  assert.equal(hit.length, 1);
  assert.equal(hit[0].type, 'lim_hit');
  assert.equal(hit[0].dir, 1);
  assert.equal(hit[0].time, '10:05:00');
  // 유지 중에는 중복 알림 없음
  const hold = ev.evaluate([{ c: '005930', n: '삼성전자', p: 270000, d: 62000, r: 29.8, lim: 1 }], { now: kstMs(10, 6), mode: 'watch', watchSet: W, isOpen: true });
  assert.equal(hold.length, 0);
  // 풀림
  const off = ev.evaluate([{ c: '005930', n: '삼성전자', p: 266000, d: 58000, r: 27.9, lim: 0 }], { now: kstMs(10, 7), mode: 'watch', watchSet: W, isOpen: true });
  assert.equal(off.length, 1);
  assert.equal(off[0].type, 'lim_off');
}

// 5) 상한가 2% 근접 + 5분 쿨다운
{
  const ev = createEvaluator();
  ev.evaluate([{ c: '005930', n: '삼성전자', p: 250000, d: 42000, r: 20.2, lim: 0 }], { now: kstMs(10, 10), mode: 'watch', watchSet: W, isOpen: true });
  // 208000 기준 상한가 270000 → 266500 (차이 3500 / 208000 = 1.68% ≤ 2%)
  const near1 = ev.evaluate([{ c: '005930', n: '삼성전자', p: 266500, d: 58500, r: 28.1, lim: 0 }], { now: kstMs(10, 10, 10), mode: 'watch', watchSet: W, isOpen: true });
  assert.equal(near1.some(x => x.type === 'lim_near'), true);
  // 10초 뒤 재발화 방지(쿨다운)
  const near2 = ev.evaluate([{ c: '005930', n: '삼성전자', p: 267000, d: 59000, r: 28.4, lim: 0 }], { now: kstMs(10, 10, 20), mode: 'watch', watchSet: W, isOpen: true });
  assert.equal(near2.some(x => x.type === 'lim_near'), false);
}

// 6) 관심종목 3분 안 ±5% 급변 + 09:00~09:03 장초반 가드
{
  const ev = createEvaluator();
  // 09:01 → 09:02: 장초반 가드로 억제
  ev.evaluate([{ c: '005930', n: '삼성전자', p: 210000, d: 2000, r: 1.0, lim: 0 }], { now: kstMs(9, 1, 0), mode: 'watch', watchSet: W, isOpen: true });
  const early = ev.evaluate([{ c: '005930', n: '삼성전자', p: 223000, d: 15000, r: 7.2, lim: 0 }], { now: kstMs(9, 2, 0), mode: 'watch', watchSet: W, isOpen: true });
  assert.equal(early.length, 0);

  // 10:20 → 10:21: +6.2%p 급변 감지
  const ev2 = createEvaluator();
  ev2.evaluate([{ c: '005930', n: '삼성전자', p: 210000, d: 2000, r: 1.0, lim: 0 }], { now: kstMs(10, 20, 0), mode: 'watch', watchSet: W, isOpen: true });
  const surge = ev2.evaluate([{ c: '005930', n: '삼성전자', p: 223000, d: 15000, r: 7.2, lim: 0 }], { now: kstMs(10, 21, 0), mode: 'watch', watchSet: W, isOpen: true });
  assert.equal(surge.length, 1);
  assert.equal(surge[0].type, 'surge_3m');
  assert.match(surge[0].text, /3분 사이 \+6\.2%/);

  // 비관심종목은 map 모드에서도 3분 급변은 울리지 않고 상한가만 울림
  const ev3 = createEvaluator();
  ev3.evaluate([{ c: '000660', n: 'SK하이닉스', p: 200000, d: 0, r: 0, lim: 0 }], { now: kstMs(10, 20, 0), mode: 'map', watchSet: W, isOpen: true });
  const nonWatchSurge = ev3.evaluate([{ c: '000660', n: 'SK하이닉스', p: 214000, d: 14000, r: 7.0, lim: 0 }], { now: kstMs(10, 21, 0), mode: 'map', watchSet: W, isOpen: true });
  assert.equal(nonWatchSurge.length, 0);
  const nonWatchLim = ev3.evaluate([{ c: '000660', n: 'SK하이닉스', p: 260000, d: 60000, r: 30.0, lim: 1 }], { now: kstMs(10, 22, 0), mode: 'map', watchSet: W, isOpen: true });
  assert.equal(nonWatchLim.length, 1);
  assert.equal(nonWatchLim[0].type, 'lim_hit');
}

// 7) off 모드 / 장 마감 상태에서는 발화 없음
{
  const ev = createEvaluator();
  ev.evaluate([{ c: '005930', n: '삼성전자', p: 250000, d: 42000, r: 20.2, lim: 0 }], { now: kstMs(10, 0), mode: 'watch', watchSet: W, isOpen: true });
  assert.equal(ev.evaluate([{ c: '005930', n: '삼성전자', p: 270000, d: 62000, r: 29.8, lim: 1 }], { now: kstMs(10, 5), mode: 'off', watchSet: W, isOpen: true }).length, 0);
  assert.equal(ev.evaluate([{ c: '005930', n: '삼성전자', p: 270000, d: 62000, r: 29.8, lim: 1 }], { now: kstMs(16, 5), mode: 'watch', watchSet: W, isOpen: false }).length, 0);
}

console.log('PASS test_alert_rules (7 groups)');
