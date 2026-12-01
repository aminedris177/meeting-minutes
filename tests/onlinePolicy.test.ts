// v1.12.0: التحقق الدوري من النت — السياسة، الأيام، التنبيه والقفل، الساعة، التحديث الإجباري، والنسخة الاحتياطية.
import { readFileSync } from 'node:fs';
import { h, render } from 'preact';
import { describe, expect, it, vi } from 'vitest';
import { BACKUP_FORMAT, exportBackup, restoreBackup, wipeAllData, type BackupFile } from '../src/db/backup';
import { getSetting, setSetting } from '../src/db/repos/settings';
import {
  applyGate,
  compareVersions,
  DAY_MS,
  DEFAULT_POLICY,
  evaluateGate,
  parsePolicy,
  type OnlinePolicy,
  type OnlineState,
} from '../src/domain/onlinePolicy';
import { applyForcedUpdate, fetchPolicy, getUpdateTried, initOnlineState, readOnlineState, recordCheck, setUpdateTried, touchSeen } from '../src/lib/onlineCheck';
import { freshDb } from './helpers';

vi.mock('../src/lib/backupActions', () => ({ runBackupExport: vi.fn(async () => true) }));

const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);
const at = (days: number, hours = 0) => T0 + days * DAY_MS + hours * 3_600_000;
const st = (lastOnlineCheck: number, lastSeenTime = lastOnlineCheck): OnlineState => ({ lastOnlineCheck, lastSeenTime });
const gate = (state: OnlineState, now: number, policy: OnlinePolicy = DEFAULT_POLICY, appVersion = '1.12.0', updateTriedFor?: string | null) =>
  evaluateGate({ policy, state, now, appVersion, updateTriedFor });

describe('policy.json', () => {
  it('missing, broken or invalid values fall back to the defaults (7 and 14)', () => {
    for (const text of [null, '', 'not json', '[1,2]', '{"warnAfterDays":"x","lockAfterDays":-3,"minVersion":"abc","disabled":"yes"}']) {
      expect(parsePolicy(text)).toEqual(DEFAULT_POLICY);
    }
    expect(parsePolicy('{"warnAfterDays":3,"lockAfterDays":5,"minVersion":"1.11.0","disabled":true,"message":" صيانة "}')).toEqual({
      warnAfterDays: 3,
      lockAfterDays: 5,
      minVersion: '1.11.0',
      disabled: true,
      message: 'صيانة',
    });
    // القفل لازم بعد التنبيه
    expect(parsePolicy('{"warnAfterDays":10,"lockAfterDays":5}')).toMatchObject({ warnAfterDays: 10, lockAfterDays: 14 });
  });

  // القيم نفسها (disabled / message / minVersion / الأيام) بتتعدّل من GitHub — الاختبار مايعتمدش عليها
  // علشان تعديلها عمره ما يوقف النشر. بيتأكد بس إن الملف سليم والأنواع صح ومش في الكاش.
  it('the published policy.json is valid JSON with the right value types, and is not cached by the service worker', () => {
    const raw = JSON.parse(readFileSync('public/policy.json', 'utf8')) as Record<string, unknown>;
    expect(raw && typeof raw === 'object' && !Array.isArray(raw)).toBe(true);
    const types: Record<string, string> = { warnAfterDays: 'number', lockAfterDays: 'number', minVersion: 'string', disabled: 'boolean', message: 'string' };
    for (const [k, type] of Object.entries(types)) if (k in raw) expect(typeof raw[k], k).toBe(type);
    if (typeof raw.minVersion === 'string') expect(raw.minVersion).toMatch(/^\d+(\.\d+){0,2}$/);
    const cfg = readFileSync('vite.config.ts', 'utf8');
    const globs = /globPatterns:\s*\[([^\]]*)\]/.exec(cfg)![1];
    expect(globs).not.toMatch(/json/);
    expect(cfg).not.toMatch(/runtimeCaching/);
  });

  it('compares versions numerically', () => {
    expect(compareVersions('1.9.0', '1.11.0')).toBe(-1);
    expect(compareVersions('1.12.0', '1.12')).toBe(0);
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1);
  });
});

describe('days offline, warning and lock', () => {
  it('counts whole days from the last successful check', () => {
    expect(gate(st(T0), at(6, 23))).toMatchObject({ status: 'ok', days: 6 });
    expect(gate(st(T0), at(7))).toMatchObject({ status: 'warn', days: 7, daysLeft: 7 });
    expect(gate(st(T0), at(13, 23))).toMatchObject({ status: 'warn', daysLeft: 1 });
    expect(gate(st(T0), at(14))).toMatchObject({ status: 'locked', daysLeft: 0 });
  });

  it('setting the clock back does not shorten the time, and over a day shows the warning (not the lock)', () => {
    // آخر اتصال من 10 أيام، والتطبيق شاف يوم 10، والساعة رجعت ليوم 2
    const s = st(T0, at(10));
    expect(gate(s, at(2))).toMatchObject({ status: 'warn', days: 10, rolledBack: true });
    // رجوع بسيط (أقل من يوم) مش بيعمل حاجة
    expect(gate(st(T0, at(1)), at(1) - 3_600_000)).toMatchObject({ status: 'ok', rolledBack: false });
    // الساعة رجعت أكتر من يوم بس المدة قليلة: تنبيه بس
    expect(gate(st(at(5), at(5)), at(3))).toMatchObject({ status: 'warn', rolledBack: true });
    // حتى لو المدة الفعلية عدّت 14 يوم: قفل (المدة مش بتقل)
    expect(gate(st(T0, at(15)), at(1)).status).toBe('locked');
  });

  it('minVersion and disabled', () => {
    const p = { ...DEFAULT_POLICY, minVersion: '1.13.0' };
    expect(gate(st(T0), at(1), p, '1.12.0').status).toBe('update');
    expect(gate(st(T0), at(1), p, '1.13.0').status).toBe('ok');
    expect(gate(st(T0), at(1), { ...DEFAULT_POLICY, disabled: true }).status).toBe('disabled');
    expect(gate(st(T0), at(1), { ...p, disabled: true }).status).toBe('disabled');
  });

  it('after a forced update the version is still lower: no reload loop, the app keeps working', () => {
    const p = { ...DEFAULT_POLICY, minVersion: '9.0.0' };
    expect(gate(st(T0), at(1), p, '1.12.0', '9.0.0').status).toBe('updateUnavailable');
    // minVersion اتغير → يطلب التحديث تاني
    expect(gate(st(T0), at(1), p, '1.12.0', '8.0.0').status).toBe('update');
  });

  it('applyForcedUpdate with no newer version marks the attempt and does not reload', async () => {
    setUpdateTried(null);
    const reg = { update: vi.fn(async () => undefined), waiting: null, installing: null } as unknown as ServiceWorkerRegistration;
    expect(await applyForcedUpdate(reg, '9.0.0', 50)).toBe(false);
    expect(reg.update).toHaveBeenCalled();
    expect(getUpdateTried()).toBe('9.0.0');
    expect(gate(st(T0), at(1), { ...DEFAULT_POLICY, minVersion: '9.0.0' }, '1.12.0', getUpdateTried()).status).toBe('updateUnavailable');
    expect(await applyForcedUpdate(null, '9.0.0')).toBe(false);
    setUpdateTried(null);
  });

  it('never locks in the middle of use — only on opening or after 30 minutes in the background; unlocks at once', () => {
    expect(applyGate('ok', 'locked', false)).toBe('warn');
    expect(applyGate('warn', 'locked', false)).toBe('warn');
    expect(applyGate('ok', 'locked', true)).toBe('locked');
    expect(applyGate('ok', 'update', false)).toBe('ok');
    expect(applyGate('ok', 'disabled', false)).toBe('ok');
    // مقفول ولسه مفيش اتصال → يفضل مقفول
    expect(applyGate('locked', 'locked', false)).toBe('locked');
    // اتصل → يتفك على طول من غير فتح جديد
    expect(applyGate('locked', 'ok', false)).toBe('ok');
    expect(applyGate('locked', 'warn', false)).toBe('warn');
  });
});

describe('checking online', () => {
  const res = (status: number, body: string, date?: string) =>
    new Response(body, { status, headers: date ? { Date: date } : {} });
  const SERVER = 'Mon, 30 Nov 2026 10:00:00 GMT';

  it('any server reply counts as success (even 404 or a broken file) with the server Date and default values', async () => {
    let seen: [string, RequestInit] | null = null;
    const f404 = await fetchPolicy('/p/policy.json', async (u, i) => ((seen = [u, i]), res(404, 'Not found', SERVER)), () => 123);
    expect(f404).toEqual({ ok: true, serverTime: Date.parse(SERVER), policy: DEFAULT_POLICY });
    expect(seen![0]).toBe('/p/policy.json?t=123');
    expect(seen![1].cache).toBe('no-store');
    const broken = await fetchPolicy('/p/policy.json', async () => res(200, '{oops', SERVER));
    expect(broken).toEqual({ ok: true, serverTime: Date.parse(SERVER), policy: DEFAULT_POLICY });
    const good = await fetchPolicy('/p/policy.json', async () => res(200, '{"lockAfterDays":20}', SERVER));
    expect(good).toMatchObject({ ok: true, policy: { lockAfterDays: 20 } });
  });

  it('only a network error or a timeout is a failure', async () => {
    expect(await fetchPolicy('/x', async () => Promise.reject(new TypeError('Failed to fetch')))).toEqual({ ok: false });
    const hang = (_u: string, i: RequestInit) => new Promise<Response>((_, rej) => i.signal?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
    expect(await fetchPolicy('/x', hang, Date.now, 30)).toEqual({ ok: false });
  });

  it('a failed check does not change the last connection; a successful one records the server time', async () => {
    const d = freshDb();
    await initOnlineState(T0, d);
    await recordCheck({ ok: false }, d);
    expect((await readOnlineState(at(3), d)).state.lastOnlineCheck).toBe(T0);
    await recordCheck({ ok: true, serverTime: at(2), policy: { ...DEFAULT_POLICY, lockAfterDays: 30 } }, d);
    const r = await readOnlineState(at(3), d);
    expect(r.state).toEqual({ lastOnlineCheck: at(2), lastSeenTime: at(2) });
    expect(r.policy.lockAfterDays).toBe(30);
  });

  it('first install starts the count now; the last seen time only moves forward', async () => {
    const d = freshDb();
    await initOnlineState(T0, d);
    await initOnlineState(at(5), d); // مايغيّرش
    expect(await getSetting('lastOnlineCheck', d)).toBe(T0);
    await touchSeen(at(4), d);
    await touchSeen(at(1), d); // الساعة رجعت
    expect(await getSetting('lastSeenTime', d)).toBe(at(4));
  });
});

describe('backup and wipe', () => {
  it('online dates are not exported, not restored, and survive “wipe all data”', async () => {
    const d = freshDb();
    await setSetting('lastOnlineCheck', at(10), d);
    await setSetting('lastSeenTime', at(11), d);
    await setSetting('lastPolicy', DEFAULT_POLICY, d);
    const b = await exportBackup('t', d);
    expect((b.tables.settings as { key: string }[]).map((r) => r.key)).not.toEqual(expect.arrayContaining(['lastOnlineCheck']));
    const old: BackupFile = { ...b, format: BACKUP_FORMAT, tables: { ...b.tables, settings: [{ key: 'lastOnlineCheck', value: T0 }, { key: 'lastSeenTime', value: T0 }] } };
    await restoreBackup(old, d);
    expect(await getSetting('lastOnlineCheck', d)).toBe(at(10));
    await wipeAllData('t', d);
    expect(await getSetting('lastOnlineCheck', d)).toBe(at(10));
    expect(await getSetting('lastSeenTime', d)).toBe(at(11));
  });

  it('the backup button works on the lock screen', async () => {
    const { OnlineGateScreen } = await import('../src/components/OnlineGate');
    const { runBackupExport } = await import('../src/lib/backupActions');
    const el = document.createElement('div');
    document.body.appendChild(el);
    const fake = { ready: true, live: null, applied: 'locked', policy: DEFAULT_POLICY, lastOnline: T0, checking: false, lastResult: null, check: vi.fn(async () => false) };
    render(h(OnlineGateScreen, { gate: fake as never, status: 'locked', getReg: () => null }), el);
    const buttons = [...el.querySelectorAll('button')];
    expect(buttons).toHaveLength(2);
    buttons[1].click();
    expect(runBackupExport).toHaveBeenCalled();
    buttons[0].click();
    expect(fake.check).toHaveBeenCalled();
    render(h(OnlineGateScreen, { gate: { ...fake, policy: { ...DEFAULT_POLICY, disabled: true, message: 'صيانة' } } as never, status: 'disabled', getReg: () => null }), el);
    expect(el.textContent).toContain('صيانة');
    expect(el.querySelectorAll('button')).toHaveLength(1);
    el.remove();
  });
});
