// التحقق الدوري من النت: السياسة (policy.json)، وحساب أيام آخر اتصال، وحالة التطبيق.
// كله حساب صافي (من غير IndexedDB ولا شبكة) علشان يتختبر.

export interface OnlinePolicy {
  warnAfterDays: number;
  lockAfterDays: number;
  /** أقل نسخة مسموح بيها */
  minVersion: string;
  disabled: boolean;
  /** رسالة اختيارية للمستخدمين */
  message: string;
}

export const DEFAULT_POLICY: OnlinePolicy = { warnAfterDays: 7, lockAfterDays: 14, minVersion: '1.0.0', disabled: false, message: '' };
export const DAY_MS = 86_400_000;
/** الرجوع للتطبيق بعد المدة دي في الخلفية بيتحسب «فتح» (ممكن يقفل) */
export const BACKGROUND_RELOCK_MS = 30 * 60_000;

const VERSION_RE = /^\d+(\.\d+){0,2}$/;

/**
 * قراية policy.json: أي قيمة ناقصة أو غلط بترجع للافتراضي. ملف مش موجود أو بايظ → الافتراضي كله.
 * lockAfterDays لازم يبقى أكبر من warnAfterDays.
 */
export function parsePolicy(text: string | null | undefined): OnlinePolicy {
  let raw: Record<string, unknown> = {};
  try {
    const j = text ? JSON.parse(text) : null;
    if (j && typeof j === 'object' && !Array.isArray(j)) raw = j as Record<string, unknown>;
  } catch {
    /* بايظ → الافتراضي */
  }
  const days = (v: unknown, def: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : def);
  const warn = days(raw.warnAfterDays, DEFAULT_POLICY.warnAfterDays);
  let lock = days(raw.lockAfterDays, DEFAULT_POLICY.lockAfterDays);
  if (lock <= warn) lock = Math.max(warn + 1, DEFAULT_POLICY.lockAfterDays);
  return {
    warnAfterDays: warn,
    lockAfterDays: lock,
    minVersion: typeof raw.minVersion === 'string' && VERSION_RE.test(raw.minVersion.trim()) ? raw.minVersion.trim() : DEFAULT_POLICY.minVersion,
    disabled: raw.disabled === true,
    message: typeof raw.message === 'string' ? raw.message.trim().slice(0, 500) : '',
  };
}

/** مقارنة نسخ: 1.9.0 < 1.11.0 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0);
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d < 0 ? -1 : 1;
  }
  return 0;
}

export interface OnlineState {
  /** آخر اتصال ناجح — بتاريخ السيرفر (ms) */
  lastOnlineCheck: number;
  /** أحدث وقت شافه التطبيق (ms) — بيزيد بس */
  lastSeenTime: number;
}

/** الوقت الفعلي: الأكبر بين ساعة الموبايل وآخر وقت اتشاف — رجوع الساعة لورا مش بيقلل المدة. */
export const effectiveNow = (now: number, s: OnlineState) => Math.max(now, s.lastSeenTime);
/** الساعة رجعت لورا أكتر من يوم */
export const clockRolledBack = (now: number, s: OnlineState) => s.lastSeenTime - now > DAY_MS;
/** أيام كاملة من غير اتصال */
export const daysOffline = (now: number, s: OnlineState) => Math.max(0, Math.floor((effectiveNow(now, s) - s.lastOnlineCheck) / DAY_MS));

export type GateStatus = 'ok' | 'warn' | 'locked' | 'update' | 'updateUnavailable' | 'disabled';

export interface GateInput {
  policy: OnlinePolicy;
  state: OnlineState;
  now: number;
  appVersion: string;
  /** اتعمل تحديث إجباري لنفس minVersion قبل كده والنسخة لسه أقل — متعملش reload تاني */
  updateTriedFor?: string | null;
}

export interface GateResult {
  status: GateStatus;
  days: number;
  /** فاضل كام يوم قبل القفل */
  daysLeft: number;
  rolledBack: boolean;
}

export function evaluateGate({ policy, state, now, appVersion, updateTriedFor }: GateInput): GateResult {
  const days = daysOffline(now, state);
  const daysLeft = Math.max(0, policy.lockAfterDays - days);
  const rolledBack = clockRolledBack(now, state);
  const base = { days, daysLeft, rolledBack };
  if (policy.disabled) return { ...base, status: 'disabled' };
  if (compareVersions(appVersion, policy.minVersion) < 0) {
    return { ...base, status: updateTriedFor === policy.minVersion ? 'updateUnavailable' : 'update' };
  }
  if (days >= policy.lockAfterDays) return { ...base, status: 'locked' };
  if (days >= policy.warnAfterDays || rolledBack) return { ...base, status: 'warn' };
  return { ...base, status: 'ok' };
}

/** الحالات اللي بتوقف التطبيق (شاشة كاملة) */
export const isBlocking = (s: GateStatus) => s === 'locked' || s === 'update' || s === 'disabled';

/**
 * القفل بيتطبّق بس عند الفتح أو الرجوع بعد 30 دقيقة في الخلفية — مش في نص الاستخدام.
 * في نص الاستخدام: الحالة الحالية لو مش بتوقف، أو «تنبيه» بدل القفل. الفك (حالة مش بتوقف) بيحصل على طول.
 */
export function applyGate(prevApplied: GateStatus, live: GateStatus, atEntry: boolean): GateStatus {
  if (atEntry || !isBlocking(live)) return live;
  if (isBlocking(prevApplied)) return prevApplied;
  return live === 'locked' ? 'warn' : prevApplied;
}
