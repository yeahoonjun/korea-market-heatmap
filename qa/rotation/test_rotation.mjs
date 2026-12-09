// 장중 섹터 회전 타임라인 & 시장 요약 1장 이미지 데이터 단위 테스트 — node qa/rotation/test_rotation.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { computeSectorRotation, buildSummaryCardData } = require('../../src/rotation/rotation.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS', name); }
  catch (e) { fail++; console.log('FAIL', name, '\n   ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e); }
}

t('computeSectorRotation: 시총가중 등락률 · 순위 이동(강세/약세 전환) · 1위 유지율', () => {
  const stockMap = new Map([
    ['A1', { s: '정보기술', cap: 300, m: 'K' }],
    ['A2', { s: '정보기술', cap: 100, m: 'K' }],
    ['B1', { s: '산업재', cap: 200, m: 'K' }],
    ['B2', { s: '산업재', cap: 200, m: 'K' }],
    ['C1', { s: '헬스케어', cap: 150, m: 'Q' }],
    ['C2', { s: '헬스케어', cap: 150, m: 'Q' }],
  ]);
  const replay = {
    date: '2026-12-09',
    codes: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
    frames: [
      { t: '0905', r: [3.0, 1.0, 0.0, 0.0, -1.0, -1.0] },   // IT +2.5(1위), 산업재 0.0(2위), 헬스케어 -1.0(3위)
      { t: '1100', r: [1.0, 1.0, 1.5, 1.5, 2.0, 2.0] },     // 헬스케어 +2.0(1위), 산업재 +1.5(2위), IT +1.0(3위)
      { t: '1530', r: [-1.0, -1.0, 1.0, 1.0, 4.0, 4.0] },   // 헬스케어 +4.0(1위), 산업재 +1.0(2위), IT -1.0(3위)
    ],
  };
  const rot = computeSectorRotation(replay, stockMap);
  assert.equal(rot.times.join(','), '09:05,11:00,15:30');
  assert.equal(rot.sectors[0].name, '헬스케어');
  assert.equal(rot.sectors[0].firstRank, 3);
  assert.equal(rot.sectors[0].lastRank, 1);
  assert.equal(rot.sectors[0].rankShift, 2);
  assert.equal(rot.sectors[0].leadPct, 67);
  assert.equal(rot.highlights.riser.name, '헬스케어');
  assert.equal(rot.highlights.faller.name, '정보기술');

  // 시장 필터(코스피만): 헬스케어 제외
  const kOnly = computeSectorRotation(replay, stockMap, { market: 'K' });
  assert.equal(kOnly.sectors.length, 2);
  assert.equal(kOnly.sectors[0].name, '산업재');
});

t('buildSummaryCardData: 지수 · 분포 · 3주체 · 투자 유의 문구 마지막 줄', () => {
  const card = buildSummaryCardData({
    pill: '오늘 마감',
    when: '15:30 정규장 종가 기준',
    headline: '코스피·코스닥 동반 강세로 마감했어요.',
    idx: [{ name: '코스피', v: 2650.12, r: 1.25 }, { name: '코스닥', v: 740.5, r: -0.35 }],
    br: { up: 1400, flat: 120, dn: 1180, lu: 5, ld: 1, say: '상승 우위' },
    mflows: { all: [5200, -1200, -4000] },
    indUp: [{ name: '반도체', r: 3.2 }],
    indDn: [{ name: '유틸리티', r: -1.4 }],
    thUp: [{ name: 'HBM', r: 4.1 }],
    bigUp: { n: '삼성전자', r: 2.5 },
    surge: [{ n: '에코프로', mult: 4.38 }],
  });
  assert.equal(card.indices.length, 2);
  assert.equal(card.indices[0].pct, '+1.25%');
  assert.equal(card.br.total, 2700);
  assert.equal(card.flows[0].text, '+5,200억');
  assert.equal(card.movers.length, 2);
  assert.equal(card.disclaimer, '투자 판단의 근거로 쓰지 마세요.');
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
