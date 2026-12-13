// 로컬 목표가 알림 단위 테스트 — node qa/notify/test_notify_ui.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { evaluateLocalTargets, normalizeTargets, resolveTarget } = require('../../src/notify/notify.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS', name); }
  catch (e) { fail++; console.log('FAIL', name, '\n   ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e); }
}

t('종목을 바꾸거나 지우면 이전 선택을 사용하지 않아요', () => {
  const a = { c: '005930', n: '삼성전자' }, b = { c: '000660', n: 'SK하이닉스' };
  const quotes = new Map([[a.c, a], [b.c, b]]);
  assert.equal(resolveTarget('삼성전자 (005930)', a, quotes), a);
  assert.equal(resolveTarget(' 000660 ', a, quotes), b);
  assert.equal(resolveTarget('SK하이닉스', a, quotes), b);
  for (const input of ['', ' ', 'SK', '000000', '삼성전자 (000660)']) {
    assert.equal(resolveTarget(input, a, quotes), null);
  }
});

t('normalizeTargets: 중복 제거 · 비정상 입력 제외', () => {
  const list = normalizeTargets([
    { code: '005930', name: '삼성전자', dir: 'above', price: 70000 },
    { code: '005930', name: '삼성전자', dir: 'above', price: 70000 },
    { code: 'BAD', name: '잘못됨', dir: 'above', price: 1000 },
    { code: '000660', name: 'SK하이닉스', dir: 'below', price: 180000 },
  ]);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, '005930|above|70000');
  assert.equal(list[1].dir, 'below');
});

t('evaluateLocalTargets: 이상/이하 도달 감지 및 당일 중복 방지', () => {
  const targets = normalizeTargets([
    { code: '005930', name: '삼성전자', dir: 'above', price: 70000 },
    { code: '000660', name: 'SK하이닉스', dir: 'below', price: 180000 },
  ]);
  const map = new Map([
    ['005930', { p: 70500, r: 2.1, n: '삼성전자' }],
    ['000660', { p: 185000, r: -1.0, n: 'SK하이닉스' }],
  ]);
  const r1 = evaluateLocalTargets(targets, map, {}, '2026-12-09');
  assert.equal(r1.hits.length, 1);
  assert.equal(r1.hits[0].code, '005930');
  // 같은 날 재평가 → 중복 없음
  const r2 = evaluateLocalTargets(targets, map, r1.nextFired, '2026-12-09');
  assert.equal(r2.hits.length, 0);
  // 다음 날 → 다시 판정 가능
  const r3 = evaluateLocalTargets(targets, map, r1.nextFired, '2026-12-10');
  assert.equal(r3.hits.length, 1);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
