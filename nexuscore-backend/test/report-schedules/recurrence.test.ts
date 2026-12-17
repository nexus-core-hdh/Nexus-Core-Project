// Scheduled Reports — recurrence in the schedule's own time zone, the daylight-saving policy, and credential
// encryption (no database). Run: npm run test:report-schedules
import { describe, test } from 'node:test';
import * as assert from 'node:assert/strict';
import { nextOccurrence, validateRule, zonedInstant, localDateOf, RecurrenceRule } from '../../src/modules/report-schedules/recurrence';
import { openSecret, sealSecret, secretsConfigured, SecretKeyMissingError } from '../../src/common/security/secret-box';

const rule = (r: Partial<RecurrenceRule>): RecurrenceRule => ({ frequency: 'daily', interval: 1, time: '08:00', timezone: 'Asia/Karachi', startDate: '2026-12-01', ...r } as RecurrenceRule);
const iso = (d: Date | null | undefined) => d?.toISOString() ?? null;
/** Every occurrence from `from` (exclusive), up to n. */
const series = (r: RecurrenceRule, from: string, n: number) => {
  const out: string[] = [];
  let after = new Date(from);
  for (let i = 0; i < n; i++) {
    const o = nextOccurrence(r, after);
    if (!o) break;
    out.push(o.key);
    after = o.at;
  }
  return out;
};

describe('Recurrence', () => {
  test('daily at 08:00 Asia/Karachi (UTC+5) is 03:00 UTC; the next one after a run is the next day', () => {
    const r = rule({});
    const a = nextOccurrence(r, new Date('2026-11-01T00:00:00Z'))!;
    assert.equal(a.key, '2026-12-01T08:00'); // never before the start date
    assert.equal(iso(a.at), '2026-12-01T03:00:00.000Z');
    assert.equal(nextOccurrence(r, a.at)!.key, '2026-12-02T08:00');
    // Later the same local day, before 08:00 → still today's run.
    assert.equal(nextOccurrence(r, new Date('2026-12-05T02:59:00Z'))!.key, '2026-12-05T08:00');
    assert.equal(nextOccurrence(r, new Date('2026-12-05T03:00:00Z'))!.key, '2026-12-06T08:00');
  });

  test('the time zone decides the instant, not the server: 08:00 in New York, Tokyo and London', () => {
    const at = (tz: string) => iso(nextOccurrence(rule({ timezone: tz, startDate: '2026-07-01' }), new Date('2026-06-01T00:00:00Z'))!.at);
    assert.equal(at('America/New_York'), '2026-07-01T12:00:00.000Z'); // EDT, UTC−4
    assert.equal(at('Asia/Tokyo'), '2026-06-30T23:00:00.000Z');
    assert.equal(at('Europe/London'), '2026-07-01T07:00:00.000Z'); // BST
  });

  test('every 2 days; end date is inclusive and then there are no more', () => {
    const r = rule({ interval: 2, endDate: '2026-12-07' });
    assert.deepEqual(series(r, '2026-11-30T00:00:00Z', 10), ['2026-12-01T08:00', '2026-12-03T08:00', '2026-12-05T08:00', '2026-12-07T08:00']);
  });

  test('once: a single run, then none', () => {
    const r = rule({ frequency: 'once', startDate: '2026-12-20', time: '17:30' });
    const o = nextOccurrence(r, new Date('2026-12-01T00:00:00Z'))!;
    assert.equal(o.key, '2026-12-20T17:30');
    assert.equal(nextOccurrence(r, o.at), null);
    assert.equal(nextOccurrence(r, new Date('2026-12-25T00:00:00Z')), null);
  });

  test('weekly on Mon/Wed/Fri, and every 2 weeks counted from the start week', () => {
    // 2026-12-01 is a Tuesday.
    assert.deepEqual(series(rule({ frequency: 'weekly', weekdays: [1, 3, 5] }), '2026-11-30T00:00:00Z', 5),
      ['2026-12-02T08:00', '2026-12-04T08:00', '2026-12-07T08:00', '2026-12-09T08:00', '2026-12-11T08:00']);
    assert.deepEqual(series(rule({ frequency: 'weekly', interval: 2, weekdays: [1] }), '2026-11-30T00:00:00Z', 3),
      ['2026-12-14T08:00', '2026-12-28T08:00', '2027-01-11T08:00']);
  });

  test('monthly on the 31st runs on each month\'s last day; every 3 months', () => {
    assert.deepEqual(series(rule({ frequency: 'monthly', monthDay: 31, startDate: '2027-01-01' }), '2026-12-01T00:00:00Z', 4),
      ['2027-01-31T08:00', '2027-02-28T08:00', '2027-03-31T08:00', '2027-04-30T08:00']);
    assert.deepEqual(series(rule({ frequency: 'monthly', interval: 3, monthDay: 15, startDate: '2027-01-01' }), '2026-12-01T00:00:00Z', 3),
      ['2027-01-15T08:00', '2027-04-15T08:00', '2027-07-15T08:00']);
  });

  test('yearly on 29 February: the 28th in other years, the 29th in a leap year', () => {
    assert.deepEqual(series(rule({ frequency: 'yearly', month: 2, monthDay: 29, startDate: '2027-01-01' }), '2026-12-01T00:00:00Z', 3),
      ['2027-02-28T08:00', '2028-02-29T08:00', '2029-02-28T08:00']);
  });

  test('DST spring forward (New York, 8 Mar 2026): 02:30 does not exist → runs at 03:30 EDT, once', () => {
    const r = rule({ timezone: 'America/New_York', time: '02:30', startDate: '2026-03-07' });
    const s = series(r, '2026-03-06T00:00:00Z', 3);
    assert.deepEqual(s, ['2026-03-07T02:30', '2026-03-08T02:30', '2026-03-09T02:30']);
    const day = nextOccurrence(r, new Date('2026-03-07T12:00:00Z'))!;
    assert.equal(iso(day.at), '2026-03-08T07:30:00.000Z'); // = 03:30 EDT
    assert.equal(localDateOf(day.at, 'America/New_York'), '2026-03-08');
    assert.equal(iso(nextOccurrence(r, day.at)!.at), '2026-03-09T06:30:00.000Z'); // 02:30 EDT next day
  });

  test('DST fall back (New York, 1 Nov 2026): 01:30 happens twice → runs once, at the first (EDT)', () => {
    const r = rule({ timezone: 'America/New_York', time: '01:30', startDate: '2026-10-31' });
    const first = nextOccurrence(r, new Date('2026-10-31T12:00:00Z'))!;
    assert.equal(first.key, '2026-11-01T01:30');
    assert.equal(iso(first.at), '2026-11-01T05:30:00.000Z'); // 01:30 EDT (UTC−4)
    // After that run, the repeated 01:30 EST (06:30Z) is NOT another run: next is 2 November.
    const next = nextOccurrence(r, first.at)!;
    assert.equal(next.key, '2026-11-02T01:30');
    assert.equal(iso(next.at), '2026-11-02T06:30:00.000Z');
    assert.equal(nextOccurrence(r, new Date('2026-11-01T06:00:00Z'))!.key, '2026-11-02T01:30');
  });

  test('zonedInstant for a zone without DST is a fixed offset', () => {
    assert.equal(zonedInstant({ y: 2026, m: 6, d: 1 }, 0, 0, 'Asia/Karachi').toISOString(), '2026-05-31T19:00:00.000Z');
  });

  test('validation: every bad input is reported in plain words; no occurrence for an invalid rule', () => {
    assert.deepEqual(validateRule(rule({})), []);
    const e = validateRule({ frequency: 'weekly', interval: 0, time: '25:00', timezone: 'Mars/Base', startDate: '2026-02-30', weekdays: [] } as any);
    assert.ok(e.some((x) => /Time zone/.test(x)));
    assert.ok(e.some((x) => /HH:mm/.test(x)));
    assert.ok(e.some((x) => /Start date/.test(x)));
    assert.ok(e.some((x) => /Repeat every/.test(x)));
    assert.ok(e.some((x) => /weekday/.test(x)));
    assert.ok(validateRule(rule({ endDate: '2026-11-01' })).some((x) => /before the start/.test(x)));
    assert.ok(validateRule(rule({ frequency: 'yearly', month: 4, monthDay: 31 })).some((x) => /never has this day/.test(x)));
    assert.ok(validateRule(rule({ frequency: 'monthly', monthDay: 0 })).some((x) => /Day of month/.test(x)));
    assert.equal(nextOccurrence({ ...rule({}), timezone: '' }, new Date()), null);
  });
});

describe('Credential encryption (secret-box)', () => {
  const env = { NEXUSCORE_SECRETS_KEY: Buffer.alloc(32, 7).toString('base64') } as NodeJS.ProcessEnv;
  test('round trip; ciphertext differs every time and does not contain the secret', () => {
    const a = sealSecret({ password: 'p@ss-123' }, env);
    const b = sealSecret({ password: 'p@ss-123' }, env);
    assert.notEqual(a, b);
    assert.ok(!a.includes('p@ss'));
    assert.deepEqual(openSecret(a, env), { password: 'p@ss-123' });
  });
  test('a wrong key or a tampered value is refused (no garbage), and no key means no storing', () => {
    const sealed = sealSecret({ password: 'x' }, env);
    assert.throws(() => openSecret(sealed, { NEXUSCORE_SECRETS_KEY: Buffer.alloc(32, 9).toString('base64') } as NodeJS.ProcessEnv));
    const parts = sealed.split(':');
    parts[3] = Buffer.from('tampered').toString('base64');
    assert.throws(() => openSecret(parts.join(':'), env));
    assert.throws(() => sealSecret({ password: 'x' }, {} as NodeJS.ProcessEnv), SecretKeyMissingError);
    assert.equal(secretsConfigured({ NEXUSCORE_SECRETS_KEY: 'short' } as NodeJS.ProcessEnv), false);
    assert.equal(secretsConfigured({ NEXUSCORE_SECRETS_KEY: 'ab'.repeat(32) } as NodeJS.ProcessEnv), true);
  });
});
