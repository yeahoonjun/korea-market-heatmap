#!/usr/bin/env node
// Unit tests for src/sync/sync.js Web Crypto E2EE (PBKDF2-SHA256 + AES-256-GCM) and payload merge logic.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { makePassphrase, encryptPayload, decryptPayload, mergePayloads } = require('../../src/sync/sync.js');

// 1) 암호 생성 형식 확인
const pass = makePassphrase();
assert.match(pass, /^[2-9A-Z]{4}-[2-9A-Z]{4}-[2-9A-Z]{4}$/);

// 2) 실제 AES-256-GCM 암호화 → 복호화 왕복 + 짧은 암호 거부 + 오답 암호 거부 + 변조 감지
const sample = {
  v: 1,
  at: '2026-12-09T09:30:00Z',
  watch: { v: 1, groups: [{ id: 'g1', name: '기본', codes: ['005930', '000660'] }] },
  holdings: { v: 1, items: { '005930': { qty: 10, avg: 72000, at: 1000 } } },
  notes: { v: 1, items: { '005930': { text: '반도체 핵심', at: 1000 } } },
};

await assert.rejects(() => encryptPayload(sample, '12345'), /6자 이상/);
const env = await encryptPayload(sample, pass, 60000);
assert.equal(env.v, 1);
assert.equal(env.alg, 'AES-256-GCM');
assert.equal(JSON.stringify(env).includes('005930'), false); // 평문이 절대 노출되지 않음

const back = await decryptPayload(env, pass);
assert.deepEqual(back, sample);

await assert.rejects(() => decryptPayload(env, 'WRONG-PASS-1234'), /맞지 않거나/);
const tampered = Object.assign({}, env, { ct: env.ct.slice(0, -2) + (env.ct.endsWith('AA') ? 'BB' : 'AA') });
await assert.rejects(() => decryptPayload(tampered, pass), /맞지 않거나/);

// 3) mergePayloads: 합치기(merge) vs 덮어쓰기(replace)
{
  const local = {
    watch: { v: 1, groups: [{ id: 'g1', name: '기본', codes: ['005930'] }], active: 'all' },
    holdings: { v: 1, items: { '005930': { qty: 5, avg: 70000, at: 500 }, '035420': { qty: 2, avg: 180000, at: 900 } } },
    notes: { v: 1, items: { '005930': { text: '구메모', at: 100 } } },
  };
  const merged = mergePayloads(local, sample, { watch: true, holdings: true, notes: true }, 'merge');
  assert.deepEqual(merged.watch.groups[0].codes, ['005930', '000660']);
  assert.equal(merged.holdings.items['005930'].qty, 10);       // 더 최신(1000 > 500) 반영
  assert.equal(merged.holdings.items['035420'].qty, 2);        // 기존 항목 보존
  assert.equal(merged.notes.items['005930'].text, '반도체 핵심');

  const replaced = mergePayloads(local, sample, { watch: false, holdings: true, notes: false }, 'replace');
  assert.deepEqual(replaced.watch.groups[0].codes, ['005930']); // 선택 안 한 관심종목 유지
  assert.equal(replaced.holdings.items['035420'], undefined);   // 선택한 보유종목만 덮어쓰기
  assert.equal(replaced.notes.items['005930'].text, '구메모');
}

console.log('PASS test_sync_crypto (Web Crypto AES-256-GCM + merge)');
