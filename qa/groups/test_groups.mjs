// 핵심 기업집단(그룹) 보기 단위 테스트 — node qa/groups/test_groups.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { computeGroupStats, groupOfCode, sortGroups } = require('../../src/groups/groups.js');

const groupsDoc = JSON.parse(readFileSync(new URL('../../data/groups.json', import.meta.url), 'utf8'));
const snapshot = JSON.parse(readFileSync(new URL('../../data/snapshot.json', import.meta.url), 'utf8'));

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS', name); }
  catch (e) { fail++; console.log('FAIL', name, '\n   ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e); }
}

t('data/groups.json: 구조 · 공정위 메타 · 중복 없는 유효 상장 코드', () => {
  assert.equal(groupsDoc.source, '공정거래위원회');
  assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(groupsDoc.asOf));
  assert.ok(groupsDoc.groups.length >= 20, '20대 이상 기업집단');
  const snapSet = new Set(snapshot.stocks.map(s => s.c));
  const seen = new Set();
  for (const g of groupsDoc.groups) {
    assert.ok(g.id && g.name && g.codes.length >= 2, g.name);
    for (const c of g.codes) {
      assert.ok(snapSet.has(c), `${g.name} code ${c} must exist in snapshot.json`);
      assert.ok(!seen.has(c), `duplicate code ${c}`);
      seen.add(c);
    }
  }
});

t('computeGroupStats: 시총가중 등락률 · 상승/하락 집계 · 대표 종목', () => {
  const m = new Map([
    ['005930', { c: '005930', n: '삼성전자', m: 'K', cap: 3000000, p: 60000, r: 2.0, tv: 10000 }],
    ['000810', { c: '000810', n: '삼성화재', m: 'K', cap: 1000000, p: 300000, r: -2.0, tv: 1000 }],
    ['000660', { c: '000660', n: 'SK하이닉스', m: 'K', cap: 2000000, p: 200000, r: 4.0, tv: 8000 }],
  ]);
  const doc = { groups: [{ id: 'samsung', name: '삼성', codes: ['005930', '000810'] }, { id: 'sk', name: 'SK', codes: ['000660'] }] };
  const stats = computeGroupStats(doc, m);
  assert.equal(stats.length, 2);
  const sam = stats.find(x => x.id === 'samsung');
  assert.equal(sam.cap, 4000000);
  assert.equal(sam.ratio, 1.0); // (3*2 + 1*-2) / 4 = 1.0
  assert.equal(sam.up, 1); assert.equal(sam.dn, 1);
  assert.equal(sam.lead.c, '005930');
  assert.equal(sortGroups(stats, 'up')[0].id, 'sk');
  assert.equal(sortGroups(stats, 'cap')[0].id, 'samsung');
});

t('groupOfCode: 삼성전자 → 삼성, 미소속 → null', () => {
  const g = groupOfCode(groupsDoc, '005930');
  assert.equal(g && g.name, '삼성');
  assert.equal(groupOfCode(groupsDoc, '999999'), null);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
