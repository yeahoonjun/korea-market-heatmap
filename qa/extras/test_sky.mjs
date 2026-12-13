import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const { seoulSky } = createRequire(import.meta.url)('../../src/extras/extras.js');
// Inputs are Seoul wall time. Neither the viewer's time zone nor exchange status is an input.
for (const [date, hour, expected] of [
  ['2026-06-22', 18, 'sun'], ['2026-12-22', 18, 'moon'],
  ['2026-06-22', 19.5, 'dusk'], ['2026-12-22', 17, 'dusk'],
  ['2026-06-22', 5, 'dawn'], ['2026-12-22', 8, 'dawn'],
  ['2028-02-29', 7, 'dawn'], ['2028-02-29', 18, 'dusk'],
]) {
  assert.equal(seoulSky(date, hour * 60), expected, date + ' at ' + hour);
}

// Sample every day in both a leap and a normal year, including the year boundary.
for (let ms = Date.UTC(2027, 0, 1); ms < Date.UTC(2029, 0, 1); ms += 86400000) {
  const date = new Date(ms).toISOString().slice(0, 10);
  const phases = [];
  for (let minute = 0; minute < 1440; minute += 20) {
    const phase = seoulSky(date, minute);
    if (phase !== phases.at(-1)) phases.push(phase);
  }
  assert.deepEqual(phases, ['moon', 'dawn', 'sun', 'dusk', 'moon'], date);
}
console.log('PASS Seoul seasons, twilight and leap years');
