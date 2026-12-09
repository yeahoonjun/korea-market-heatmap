// E2EE 암호화 동기화 (Phase 3, 로드맵 §3-23b): 서버는 기기에서 AES-256-GCM으로 암호화한 불투명 암호문만 보관해요.
// 평문 관심종목 · 보유 종목 · 메모는 절대 서버로 전송되거나 저장되지 않아요.
//
//   POST /api/sync/drop       → {id, expiresIn}   24시간 단기 전달 코드(랜덤 12자, 하루 200건 상한, 동일 출처)
//   GET  /api/sync/drop/{id}  → {env, at}         암호문 수령 (없는 코드 404)
//   GET  /api/sync/vault      → {env, at} | 404   초대 전용(X-Panse-Inv) 개인 암호화 금고 읽기
//   PUT  /api/sync/vault      → {ok:true, at}     초대 전용(X-Panse-Inv) 개인 암호화 금고 쓰기(180일 TTL, 동일 출처)
//   DELETE /api/sync/vault    → {ok:true}         초대 전용 개인 암호화 금고 비우기
//
// 모두 `cache-control: private, no-store`, 최대 본문 64 KB.

import { inviteRecord } from './kis.js';

const MAX_BYTES = 64 * 1024;
const DROP_TTL_S = 86400;          // 24시간
const VAULT_TTL_S = 180 * 86400;   // 180일 (초대 TTL과 동일)
const DROP_DAILY_CAP = 200;
const DROP_ID_RE = /^[A-Za-z0-9_-]{10,24}$/;
const B64U_RE = /^[A-Za-z0-9_-]{8,}$/;
const SYNC_ORIGINS = ['https://panse.pages.dev', 'https://korea-market-heatmap.ssslot.workers.dev'];

const out = (b, s = 200) => new Response(JSON.stringify(b), {
  status: s,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' },
});
const todayKst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');

function sameOriginMutation(request, url) {
  const o = request.headers.get('origin');
  const sfs = (request.headers.get('sec-fetch-site') || '').toLowerCase();
  if (sfs && sfs !== 'same-origin' && sfs !== 'none') return false;
  if (!o) return true;
  if (SYNC_ORIGINS.includes(o)) return true;
  return !!url && (url.hostname === 'localhost' || url.hostname === '127.0.0.1') && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o);
}

export function newDropId() {
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';   // 혼동 문자(0/O/1/I) 제외
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += alphabet[bytes[i] % alphabet.length];
  return s;
}

/** 서버가 받는 본문이 올바른 E2EE 암호문 봉투인지 검증해요 (평문 업로드 차단). */
export function validateEnvelope(env) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) return false;
  if (env.v !== 1 || env.alg !== 'AES-256-GCM') return false;
  if (!Number.isInteger(env.iter) || env.iter < 50000 || env.iter > 600000) return false;
  if (typeof env.salt !== 'string' || !B64U_RE.test(env.salt) || env.salt.length > 64) return false;
  if (typeof env.iv !== 'string' || !B64U_RE.test(env.iv) || env.iv.length > 48) return false;
  if (typeof env.ct !== 'string' || !B64U_RE.test(env.ct) || env.ct.length < 24) return false;
  // 허용 키만 남기고 평문 필드가 섞여 들어오지 않도록 차단
  const keys = Object.keys(env);
  if (keys.some(k => !['v', 'alg', 'iter', 'salt', 'iv', 'ct'].includes(k))) return false;
  return true;
}

async function readEnvelope(request) {
  const raw = await request.text();
  if (!raw || raw.length > MAX_BYTES) return { err: '암호문 크기가 허용 범위(64KB)를 넘었어요', status: 413 };
  let j;
  try { j = JSON.parse(raw); } catch (e) { return { err: '올바른 JSON 형식이 아니에요', status: 400 }; }
  const env = j && j.env ? j.env : j;
  if (!validateEnvelope(env)) return { err: '올바른 E2EE 암호문 형식이 아니에요', status: 400 };
  return { env };
}

export async function syncRoute(request, env, url) {
  env = env || {};
  if (!env.REPLAY) return out({ error: '저장소를 사용할 수 없어요' }, 503);
  const path = url.pathname, method = request.method;

  // 1) 24시간 단기 암호화 전달 코드 (모든 사용자)
  if (path === '/api/sync/drop') {
    if (method !== 'POST') return out({ error: 'POST만 돼요' }, 405);
    if (!sameOriginMutation(request, url)) return out({ error: 'forbidden' }, 403);
    const parsed = await readEnvelope(request);
    if (parsed.err) return out({ error: parsed.err }, parsed.status);

    const capKey = 'sync:drop:n:' + todayKst();
    const used = parseInt((await env.REPLAY.get(capKey)) || '0', 10) || 0;
    if (used >= DROP_DAILY_CAP) return out({ error: '오늘 전달 코드 생성 한도에 도달했어요. 파일 백업을 이용해 주세요.' }, 429);

    const id = newDropId();
    const at = new Date().toISOString();
    await Promise.all([
      env.REPLAY.put('sync:drop:' + id, JSON.stringify({ env: parsed.env, at }), { expirationTtl: DROP_TTL_S }),
      env.REPLAY.put(capKey, String(used + 1), { expirationTtl: 172800 }),
    ]);
    return out({ id, at, expiresIn: DROP_TTL_S }, 201);
  }

  const dm = path.match(/^\/api\/sync\/drop\/([^/]+)$/);
  if (dm) {
    if (method !== 'GET') return out({ error: 'GET만 돼요' }, 405);
    const id = dm[1];
    if (!DROP_ID_RE.test(id)) return out({ error: '전달 코드 형식이 올바르지 않아요' }, 400);
    const hit = await env.REPLAY.get('sync:drop:' + id, 'json');
    if (!hit || !hit.env) return out({ error: '코드를 찾지 못했거나 24시간이 지나 만료됐어요' }, 404);
    return out({ env: hit.env, at: hit.at || null });
  }

  // 2) 초대 전용 개인 암호화 금고 (X-Panse-Inv)
  if (path === '/api/sync/vault') {
    const me = await inviteRecord(request, env);
    if (!me) return out({ error: 'forbidden' }, 403);
    const key = 'sync:vault:' + me.h;
    if (method === 'GET') {
      const hit = await env.REPLAY.get(key, 'json');
      if (!hit || !hit.env) return out({ error: '저장된 암호화 금고가 아직 없어요' }, 404);
      return out({ env: hit.env, at: hit.at || null });
    }
    if (method === 'PUT') {
      if (!sameOriginMutation(request, url)) return out({ error: 'forbidden' }, 403);
      const parsed = await readEnvelope(request);
      if (parsed.err) return out({ error: parsed.err }, parsed.status);
      const at = new Date().toISOString();
      await env.REPLAY.put(key, JSON.stringify({ env: parsed.env, at }), { expirationTtl: VAULT_TTL_S });
      return out({ ok: true, at });
    }
    if (method === 'DELETE') {
      if (!sameOriginMutation(request, url)) return out({ error: 'forbidden' }, 403);
      await env.REPLAY.delete(key);
      return out({ ok: true });
    }
    return out({ error: 'GET · PUT · DELETE만 돼요' }, 405);
  }

  return out({ error: '없는 경로예요' }, 404);
}
