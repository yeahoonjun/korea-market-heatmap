#!/usr/bin/env node
// Browserless unit tests for Phase 1 modules:
// - src/calendar/calendar.js (formatCountdown: <60m, <24h, >24h, done, expired, notime, tentative)
// - src/why/why.js (windowStartMs, firstSentence, matchesTitle incl. 2-char/DENY stocks & false-positive guard)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const NEWS_MATCH = require('../../src/news/match.js');

function makeSandbox(nowMs) {
  const listeners = new Map();
  const cardExtras = new Map();
  const settings = [];
  const doc = {
    hidden: false,
    documentElement: { dataset: { motion: 'standard' } },
    body: { append() {} },
    getElementById: () => null,
    addEventListener(k, fn) { (listeners.get(k) || listeners.set(k, []).get(k)).push(fn); },
    dispatchEvent() {},
  };
  const win = {
    document: doc,
    KHNewsMatch: NEWS_MATCH,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: fn => fn(),
    CustomEvent: class CustomEvent { constructor(t, o) { this.type = t; this.detail = o && o.detail; } },
    KH: {
      MODE: 'snapshot',
      now: () => nowMs,
      h: (tag, props, ...kids) => ({ tag, props, kids }),
      addSetting: o => settings.push(o),
      cardExtra: { add: (k, fn) => cardExtras.set(k, fn), refresh() {} },
      loadData: () => Promise.resolve(null),
      stock: () => null,
      quote: () => null,
      watch: { has: () => false, list: () => [] },
      disclosures: () => [],
    },
  };
  win.window = win;
  win.globalThis = win;
  return { win, cardExtras, settings };
}

const kstMs = (y, m, d, hh, mm) => Date.UTC(y, m - 1, d, hh, mm) - 9 * 3600e3;

// ── 1) calendar.js formatCountdown
{
  const now = kstMs(2026, 12, 10, 14, 38); // 목요일 14:38 KST
  const { win } = makeSandbox(now);
  vm.runInNewContext(readFileSync('src/calendar/calendar.js', 'utf8'), win);
  const { formatCountdown } = win.KHCal;
  assert.equal(typeof formatCountdown, 'function');

  // < 60m (42분 뒤)
  const soon = formatCountdown({ d: '2026-12-10', t: '15:20', title: '선물 · 옵션 동시만기' }, now);
  assert.equal(soon.state, 'soon');
  assert.equal(soon.badge, '42분 뒤');
  assert.equal(soon.within24h, true);

  // < 24h (7시간 52분 뒤)
  const day = formatCountdown({ d: '2026-12-10', t: '22:30', title: '미국 소비자물가(CPI)' }, now);
  assert.equal(day.state, 'day');
  assert.equal(day.badge, '7시간 52분 뒤');
  assert.equal(day.within24h, true);

  // > 24h (5일 뒤)
  const fut = formatCountdown({ d: '2026-12-16', t: '04:00', title: 'FOMC 금리 결정' }, now);
  assert.equal(fut.state, 'future');
  assert.equal(fut.badge, '5일 뒤');
  assert.equal(fut.within24h, false);
  assert.match(fut.text, /새벽 4:00/);

  // 발표됐어요 (2시간 전 + 실제 값)
  const done = formatCountdown({ d: '2026-12-10', t: '12:00', title: '한국 무역수지', value: { text: '+42억달러' } }, now);
  assert.equal(done.state, 'done');
  assert.equal(done.badge, '발표됐어요');
  assert.match(done.text, /\+42억달러/);

  // 6시간 초과 지난 일정 → null
  assert.equal(formatCountdown({ d: '2026-12-10', t: '04:00', title: '지남' }, now), null);

  // 시각 미정 (금통위)
  const notime = formatCountdown({ d: '2026-12-12', title: '금통위 통화정책방향 결정' }, now);
  assert.equal(notime.state, 'notime');
  assert.match(notime.badge, /시각 미정/);
  assert.equal(notime.within24h, false);

  // tentative → 카운트다운 없음
  const tent = formatCountdown({ d: '2026-12-20', t: '10:00', title: '잠정 일정', tentative: '보도 기준' }, now);
  assert.equal(tent.state, 'tentative');
  assert.equal(tent.badge, '예정');
  assert.equal(tent.within24h, false);
}

// ── 2) why.js (windowStartMs, firstSentence, matchesTitle)
{
  const mon = kstMs(2026, 12, 7, 10, 0); // 월요일 10:00 KST → 직전 평일은 금요일(12/4) 15:30 KST
  const { win } = makeSandbox(mon);
  vm.runInNewContext(readFileSync('src/why/why.js', 'utf8'), win);
  const { windowStartMs, firstSentence, matchesTitle } = win.KHWhy;

  assert.equal(windowStartMs(mon), kstMs(2026, 12, 4, 15, 30));
  assert.equal(windowStartMs(kstMs(2026, 12, 9, 10, 0)), kstMs(2026, 12, 8, 15, 30)); // 수 → 화 15:30
  assert.equal(windowStartMs(kstMs(2026, 12, 6, 10, 0)), kstMs(2026, 12, 4, 15, 30)); // 일 → 금 15:30

  assert.equal(firstSentence('반도체 자동화 장비 제조. 글로벌 고객사 납품 확대.', 60), '반도체 자동화 장비 제조.');
  assert.equal(firstSentence('가'.repeat(80), 20).length, 20);

  // 일반 종목 · 별칭 · 오매칭 방지 · 2글자/DENY 종목 경계 매칭
  assert.equal(matchesTitle('[특징주] 삼성전자, HBM 공급 확대 소식에 강세', '005930', '삼성전자'), true);
  assert.equal(matchesTitle('삼전 주가 7만원 돌파', '005930', '삼성전자'), true);
  assert.equal(matchesTitle('한울앤제주 실적 발표', '320000', '한울반도체'), false);
  assert.equal(matchesTitle('한화가 3분기 영업이익 발표', '000880', '한화'), true);
  assert.equal(matchesTitle('한화시스템 수주 계약', '000880', '한화'), false);
  assert.equal(matchesTitle('SK, 자사주 소각 결정', '034730', 'SK'), true);
  assert.equal(matchesTitle('SK하이닉스 실적 발표', '034730', 'SK'), false);
}

console.log('PASS test_why_and_cal (calendar countdown + why matching)');
