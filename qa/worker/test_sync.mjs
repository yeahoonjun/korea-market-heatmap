#!/usr/bin/env node
// Worker unit tests for worker/src/sync.js (E2EE drop codes, invited encrypted vault, envelope validation, CORS/origin guards).
import assert from 'node:assert/strict';
import { sha256hex } from '../../worker/src/kis.js';
import { syncRoute, validateEnvelope } from '../../worker/src/sync.js';

function makeKv() {
  const m = new Map();
  return {
    m,
    async get(k, type) {
      const v = m.get(k);
      if (v == null) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    async put(k, v) { m.set(k, String(v)); },
    async delete(k) { m.delete(k); },
  };
}

const VALID_ENV = {
  v: 1, alg: 'AES-256-GCM', iter: 120000,
  salt: 'ABCDEFGHIJKLMNOPQRSTUV',
  iv: '1234567890abcdef',
  ct: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-abcdef',
};

// 1) validateEnvelope: 평문 및 비정상 구조 거부
assert.equal(validateEnvelope(VALID_ENV), true);
assert.equal(validateEnvelope({ watch: ['005930'] }), false);
assert.equal(validateEnvelope(Object.assign({}, VALID_ENV, { plain: 'nope' })), false);
assert.equal(validateEnvelope(Object.assign({}, VALID_ENV, { iter: 10 })), false);

const kv = makeKv();
const tokA = 'invite-token-alpha-1234567890';
const tokB = 'invite-token-bravo-1234567890';
const hashA = await sha256hex(tokA);
const hashB = await sha256hex(tokB);
await kv.put('inv:' + hashA, JSON.stringify({ n: '가족A', own: 1, at: '2026-12-01' }));
await kv.put('inv:' + hashB, JSON.stringify({ n: '가족B', at: '2026-12-01' }));
const env = { REPLAY: kv };

const call = (method, path, body, headers = {}) => {
  const url = new URL('https://panse.pages.dev' + path);
  const req = new Request(url, {
    method,
    headers: Object.assign({ origin: 'https://panse.pages.dev' }, headers),
    body: body != null ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });
  return syncRoute(req, env, url);
};

// 2) 단기 전달 코드 생성 → 조회 + 교차 출처 차단 + 평문 거부
{
  const cross = await call('POST', '/api/sync/drop', { env: VALID_ENV }, { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' });
  assert.equal(cross.status, 403);

  const plain = await call('POST', '/api/sync/drop', { watch: ['005930'] });
  assert.equal(plain.status, 400);

  const big = await call('POST', '/api/sync/drop', 'x'.repeat(70000));
  assert.equal(big.status, 413);

  const created = await call('POST', '/api/sync/drop', { env: VALID_ENV });
  assert.equal(created.status, 201);
  const cj = await created.json();
  assert.match(cj.id, /^[A-Z0-9]{12}$/);

  const got = await call('GET', '/api/sync/drop/' + cj.id);
  assert.equal(got.status, 200);
  const gj = await got.json();
  assert.deepEqual(gj.env, VALID_ENV);
  assert.match(got.headers.get('cache-control') || '', /no-store/);

  const miss = await call('GET', '/api/sync/drop/ZZZZZZZZZZZZ');
  assert.equal(miss.status, 404);
}

// 3) 초대 전용 개인 암호화 금고 — 토큰 검증 + 초대자별 격리 + 삭제
{
  const noAuth = await call('GET', '/api/sync/vault');
  assert.equal(noAuth.status, 403);

  const putA = await call('PUT', '/api/sync/vault', { env: VALID_ENV }, { 'x-panse-inv': tokA });
  assert.equal(putA.status, 200);

  const getA = await call('GET', '/api/sync/vault', null, { 'x-panse-inv': tokA });
  assert.equal(getA.status, 200);
  assert.deepEqual((await getA.json()).env, VALID_ENV);

  // 가족B는 가족A의 금고를 볼 수 없음 (격리 확인)
  const getB = await call('GET', '/api/sync/vault', null, { 'x-panse-inv': tokB });
  assert.equal(getB.status, 404);

  const delA = await call('DELETE', '/api/sync/vault', null, { 'x-panse-inv': tokA });
  assert.equal(delA.status, 200);
  assert.equal((await call('GET', '/api/sync/vault', null, { 'x-panse-inv': tokA })).status, 404);
}

console.log('PASS test_sync (worker E2EE drop + vault)');
