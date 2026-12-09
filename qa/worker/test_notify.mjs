// 가격 알림 & 장전·마감 브리핑 Worker 단위 테스트 — node qa/worker/test_notify.mjs
import assert from 'node:assert/strict';
import {
  validateWebhookUrl, sanitizeConfig, evaluateNotifyRules,
  buildPreBriefing, buildCloseBriefing, notifyRoute, notifyTick, configureNotify,
} from '../../worker/src/notify.js';
import { sha256hex } from '../../worker/src/kis.js';

let pass = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); pass++; console.log('PASS', name); }
  catch (e) { fail++; console.log('FAIL', name, '\n   ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n    ') : e); }
}

class FakeKV {
  constructor() { this.m = new Map(); }
  async get(k, type) { const v = this.m.get(k); if (v == null) return null; return type === 'json' ? JSON.parse(v) : v; }
  async put(k, v) { this.m.set(k, String(v)); }
  async delete(k) { this.m.delete(k); }
}

const TOKEN = 'notify_test_invite_token_123456';
const TG_SECRET = '123456789:ABCDEFGHIJKLMNOPQRSTUVWXYZ12345';
const HOOK_URL = 'https://hooks.example.com/services/T000/B000/SECRET999';

async function mkEnv() {
  const kv = new FakeKV();
  const h = await sha256hex(TOKEN);
  await kv.put('inv:' + h, JSON.stringify({ n: '테스터', own: 1, at: '2026-12-09' }));
  return { REPLAY: kv };
}

await t('validateWebhookUrl: 외부 HTTPS만 허용, 로컬·사설망·HTTP 차단(SSRF 방어)', () => {
  assert.ok(validateWebhookUrl(HOOK_URL));
  assert.equal(validateWebhookUrl('http://hooks.example.com/a'), null);
  assert.equal(validateWebhookUrl('https://localhost/hook'), null);
  assert.equal(validateWebhookUrl('https://127.0.0.1/hook'), null);
  assert.equal(validateWebhookUrl('https://169.254.169.254/latest'), null);
  assert.equal(validateWebhookUrl('https://10.0.0.1/hook'), null);
  assert.equal(validateWebhookUrl('https://192.168.1.1/hook'), null);
  assert.equal(validateWebhookUrl('https://user:pass@hooks.example.com/a'), null);
});

await t('evaluateNotifyRules: 목표가 1일 1회 도달 · 상한가 · 3분 ±5% 급변 · 09:03 장초 가드', () => {
  const cfg = {
    enabled: true, limitAlert: true, surgeAlert: true,
    targets: [{ code: '005930', name: '삼성전자', dir: 'above', price: 70000 }],
    watchCodes: ['005930', '000660'],
  };
  const t1 = Date.parse('2026-12-09T09:02:00+09:00');
  const q1 = new Map([['005930', { c: '005930', n: '삼성전자', p: 70500, r: 2.0 }], ['000660', { c: '000660', n: 'SK하이닉스', p: 200000, r: 1.0 }]]);
  const r1 = evaluateNotifyRules(cfg, q1, null, t1);
  assert.equal(r1.events.length, 1);
  assert.equal(r1.events[0].kind, 'target');

  // 같은 날 동일 목표가 재도달 → 중복 없음; SK하이닉스 09:06 +6.5%p 급변 → 1건 발생
  const t2 = Date.parse('2026-12-09T09:06:00+09:00');
  const q2 = new Map([['005930', { c: '005930', n: '삼성전자', p: 71000, r: 2.5 }], ['000660', { c: '000660', n: 'SK하이닉스', p: 215000, r: 7.5 }]]);
  const r2 = evaluateNotifyRules(cfg, q2, r1.nextState, t2);
  assert.equal(r2.events.length, 1);
  assert.equal(r2.events[0].kind, 'surge');
});

await t('buildPreBriefing · buildCloseBriefing: 필수 항목과 마지막 줄 투자 유의 문구', () => {
  const pre = buildPreBriefing({ md: '12/9', us: [{ name: 'S&P 500 선물', r: 0.45 }], fx: { value: 1412.5, r: -0.2 }, calEvents: [{ t: '22:30', title: '미국 CPI' }] });
  assert.match(pre, /장전 브리핑/);
  assert.ok(pre.trim().endsWith('투자 판단의 근거로 쓰지 마세요.'));

  const close = buildCloseBriefing({
    md: '12/9',
    indices: [{ name: '코스피', v: 2650.1, r: 1.1 }],
    breadth: { up: 1200, flat: 100, dn: 800 },
    flows: { all: [3200, -500, -2700] },
    topSectors: [{ name: '정보기술', r: 2.8 }],
    watchQuotes: [{ n: '삼성전자', r: 2.1 }],
  });
  assert.match(close, /마감 브리핑/);
  assert.ok(close.trim().endsWith('투자 판단의 근거로 쓰지 마세요.'));
});

const SENT = [];
globalThis.fetch = async (url, init) => {
  SENT.push({ url: String(url), body: init && init.body ? JSON.parse(init.body) : null });
  return new Response('{"ok":true}', { status: 200 });
};

await t('notifyRoute: 비초대 403 · PUT 저장 시 마스킹 반환(비밀값 비노출) · 테스트 발송 · DELETE 정리', async () => {
  const env = await mkEnv();
  const uCfg = new URL('https://panse.pages.dev/api/notify/config');
  const deny = await notifyRoute(new Request(uCfg), env, uCfg);
  assert.equal(deny.status, 403);

  const putReq = new Request(uCfg, {
    method: 'PUT',
    headers: { 'X-Panse-Inv': TOKEN, origin: 'https://panse.pages.dev', 'content-type': 'application/json' },
    body: JSON.stringify({
      channel: 'telegram', botToken: TG_SECRET, chatId: '123456789',
      targets: [{ code: '005930', name: '삼성전자', dir: 'above', price: 70000 }],
      watchCodes: ['005930'], limitAlert: true, surgeAlert: true, briefPre: true, briefClose: true,
    }),
  });
  const rPut = await notifyRoute(putReq, env, uCfg);
  assert.equal(rPut.status, 200);
  const txt = await rPut.text();
  assert.ok(!txt.includes(TG_SECRET), '봇 토큰 원문은 절대 응답에 노출하지 않아요');
  const body = JSON.parse(txt);
  assert.equal(body.config.hasSecret, true);
  assert.equal(body.config.targets.length, 1);

  // 테스트 발송
  SENT.length = 0;
  const uTest = new URL('https://panse.pages.dev/api/notify/test');
  const rTest = await notifyRoute(new Request(uTest, { method: 'POST', headers: { 'X-Panse-Inv': TOKEN, origin: 'https://panse.pages.dev' } }), env, uTest);
  assert.equal(rTest.status, 200);
  assert.equal(SENT.length, 1);
  assert.match(SENT[0].body.text, /테스트/);

  // cron 장전 브리핑(08:45 KST) & 마감 브리핑(15:40 KST) 발송 확인
  configureNotify({
    market: async () => ({ items: [{ key: 'SPX_F', name: 'S&P 500 선물', ratio: 0.5 }, { key: 'USDKRW', value: 1410, ratio: -0.1 }] }),
    calendar: async () => [{ t: '22:30', title: '미국 CPI' }],
    quotes: async () => ({ index: { KOSPI: { v: 2650, r: 1.2 } }, stocks: [{ c: '005930', n: '삼성전자', s: '정보기술', cap: 3000000, p: 71000, r: 2.1 }] }),
    flows: async () => ({ all: [4500, 1200, -5700] }),
  });
  SENT.length = 0;
  const preRes = await notifyTick({ scheduledTime: Date.parse('2026-12-09T08:45:00+09:00') }, env);
  assert.equal(preRes.sent, 1);
  // 같은 날 08:45 재실행 → 중복 발송 0
  const preDup = await notifyTick({ scheduledTime: Date.parse('2026-12-09T08:45:00+09:00') }, env);
  assert.equal(preDup.sent, 0);

  const closeRes = await notifyTick({ scheduledTime: Date.parse('2026-12-09T15:40:00+09:00') }, env);
  assert.equal(closeRes.sent, 1);

  // 휴장일(성탄절 12/25) → 발송 안 함
  const holRes = await notifyTick({ scheduledTime: Date.parse('2026-12-25T08:45:00+09:00') }, env);
  assert.equal(holRes.skipped, 'holiday');

  // DELETE 정리
  const rDel = await notifyRoute(new Request(uCfg, { method: 'DELETE', headers: { 'X-Panse-Inv': TOKEN, origin: 'https://panse.pages.dev' } }), env, uCfg);
  assert.equal(rDel.status, 200);
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
