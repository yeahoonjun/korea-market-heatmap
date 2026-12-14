#!/usr/bin/env node
// Unified browserless CI test runner for 판세 (korea-market-heatmap).
// Usage:
//   node scripts/run_ci_tests.mjs           # all browserless unit tests, CSS audits, token & daily checks
//   node scripts/run_ci_tests.mjs --worker  # worker + datago + policy + news unit tests only
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(new URL('..', import.meta.url).pathname);
const workerOnly = process.argv.includes('--worker');

const WORKER_TESTS = [
  ['node', ['qa/worker/test_calendar.mjs']],
  ['node', ['qa/worker/test_chart_group.mjs']],
  ['node', ['qa/worker/test_consensus.mjs']],
  ['node', ['qa/worker/test_extra_data.mjs']],
  ['node', ['qa/worker/test_flows_live.mjs']],
  ['node', ['qa/worker/test_icons.mjs']],
  ['node', ['qa/worker/test_koreaexim.mjs']],
  ['node', ['qa/worker/test_live_core.mjs']],
  ['node', ['qa/worker/test_live_hub.mjs']],
  ['node', ['qa/worker/test_stock_datago.mjs']],
  ['node', ['qa/worker/test_sync.mjs']],
  ['node', ['qa/worker/test_notify.mjs']],
  ['node', ['qa/datago/test_crno.mjs']],
  ['node', ['qa/datago/test_datago.mjs']],
  ['node', ['qa/datago/test_funds.mjs']],
  ['node', ['qa/datago/test_customs.mjs']],
  ['node', ['qa/policy/worker_test.mjs']],
  ['node', ['qa/news/worker_test.mjs']],
];
if (existsSync(join(ROOT, 'worker/dist/worker.js'))) {
  WORKER_TESTS.push(['node', ['qa/worker/test_deploy_script.mjs']]);
}

const EXTRA_TESTS = [
  ['node', ['qa/extras/test_sky.mjs']],
  ['node', ['qa/news/match_test.cjs']],
  ['node', ['qa/alerts/test_alert_rules.mjs']],
  ['node', ['qa/why/test_why_and_cal.mjs']],
  ['node', ['qa/screener/test_screener.mjs']],
  ['node', ['qa/nxt/test_nxt.mjs']],
  ['node', ['qa/compare/test_compare.mjs']],
  ['node', ['qa/sync/test_sync_crypto.mjs']],
  ['node', ['qa/portfolio/test_portfolio.mjs']],
  ['node', ['qa/consensus/test_consensus_ui.mjs']],
  ['node', ['qa/groups/test_groups.mjs']],
  ['node', ['qa/rotation/test_rotation.mjs']],
  ['node', ['qa/notify/test_notify_ui.mjs']],
  ['node', ['qa/motion/test_springs.mjs', '--no-browser']],
  ['node', ['scripts/design_tokens.mjs', '--check']],
  ['python3', ['qa/daily/test_extra_daily.py']],
];

// Discover all qa/*/audit_css.py scripts dynamically
const qaDir = join(ROOT, 'qa');
for (const entry of readdirSync(qaDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
  if (!entry.isDirectory()) continue;
  const audit = join('qa', entry.name, 'audit_css.py');
  if (existsSync(join(ROOT, audit))) EXTRA_TESTS.push(['python3', [audit]]);
}

const suite = workerOnly ? WORKER_TESTS : [...WORKER_TESTS, ...EXTRA_TESTS];
let failed = 0;
for (const [cmd, args] of suite) {
  const label = `${cmd} ${args.join(' ')}`;
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', timeout: 90000 });
  const ms = Date.now() - t0;
  if (r.status === 0) {
    console.log(`PASS (${ms}ms)  ${label}`);
  } else {
    failed++;
    console.error(`FAIL (${ms}ms, rc=${r.status})  ${label}`);
    const out = ((r.stdout || '') + '\n' + (r.stderr || '')).trim().split('\n').slice(-12).join('\n');
    if (out) console.error(out);
  }
}
console.log(`\nSummary: ${suite.length - failed}/${suite.length} passed`);
process.exit(failed ? 1 : 0);
