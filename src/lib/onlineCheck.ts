// التحقق من النت: قراية policy.json من غير كاش + تحديث الـ Service Worker، وتسجيل آخر اتصال بتاريخ السيرفر.
// أي رد من السيرفر (حتى 404 أو ملف بايظ) = اتصال ناجح. الفشل بس لو مفيش اتصال خالص (خطأ شبكة أو timeout).
import { getSetting, setSetting, SETTING } from '../db/repos/settings';
import { db, type AppDB } from '../db/schema';
import { DEFAULT_POLICY, parsePolicy, type OnlinePolicy, type OnlineState } from '../domain/onlinePolicy';

export const POLICY_TIMEOUT_MS = 10_000;

export type CheckResult = { ok: true; serverTime: number; policy: OnlinePolicy } | { ok: false };

type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** طلب واحد لـ policy.json. fetchFn للاختبارات. */
export async function fetchPolicy(url: string, fetchFn: FetchFn = (u, i) => fetch(u, i), now: () => number = Date.now, timeoutMs = POLICY_TIMEOUT_MS): Promise<CheckResult> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : undefined;
  const timer = setTimeout(() => ctrl?.abort(), timeoutMs);
  try {
    const res = await fetchFn(`${url}${url.includes('?') ? '&' : '?'}t=${now()}`, { cache: 'no-store', signal: ctrl?.signal });
    const header = res.headers.get('Date');
    const serverTime = header && !Number.isNaN(Date.parse(header)) ? Date.parse(header) : now();
    let text: string | null = null;
    if (res.ok) {
      try {
        text = await res.text();
      } catch {
        text = null;
      }
    }
    return { ok: true, serverTime, policy: parsePolicy(text) };
  } catch {
    return { ok: false };
  } finally {
    clearTimeout(timer);
  }
}

/** أول مرة (أول تثبيت، أو المستخدمين اللي قبل التحديث ده): آخر اتصال = دلوقتي. */
export async function initOnlineState(now = Date.now(), d: AppDB = db): Promise<void> {
  if (typeof (await getSetting<number>(SETTING.lastOnlineCheck, d)) !== 'number') await setSetting(SETTING.lastOnlineCheck, now, d);
}

/** حالة الاتصال المحفوظة (قراءة بس — بتنفع جوه liveQuery). */
export async function readOnlineState(now = Date.now(), d: AppDB = db): Promise<{ state: OnlineState; policy: OnlinePolicy }> {
  const [last, seen, policy] = await Promise.all([
    getSetting<number>(SETTING.lastOnlineCheck, d),
    getSetting<number>(SETTING.lastSeenTime, d),
    getSetting<OnlinePolicy>(SETTING.lastPolicy, d),
  ]);
  return {
    state: { lastOnlineCheck: typeof last === 'number' ? last : now, lastSeenTime: typeof seen === 'number' ? seen : now },
    policy: policy ? parsePolicy(JSON.stringify(policy)) : DEFAULT_POLICY,
  };
}

/** آخر وقت شافه التطبيق — بيزيد بس (رجوع الساعة لورا مش بيقلله). */
export async function touchSeen(now = Date.now(), d: AppDB = db): Promise<void> {
  const seen = await getSetting<number>(SETTING.lastSeenTime, d);
  if (typeof seen !== 'number' || now > seen) await setSetting(SETTING.lastSeenTime, now, d);
}

/** نتيجة التحقق: لو نجح → آخر اتصال وآخر وقت = تاريخ السيرفر، والسياسة الجديدة. لو فشل → مفيش تغيير. */
export async function recordCheck(r: CheckResult, d: AppDB = db): Promise<void> {
  if (!r.ok) return;
  await setSetting(SETTING.lastOnlineCheck, r.serverTime, d);
  await setSetting(SETTING.lastSeenTime, r.serverTime, d);
  await setSetting(SETTING.lastPolicy, r.policy, d);
}

export const policyUrl = () => `${import.meta.env.BASE_URL}policy.json`;

/** التحقق كامل: السياسة + تحديث الـ Service Worker + التسجيل. */
export async function checkOnlineNow(reg?: ServiceWorkerRegistration | null): Promise<CheckResult> {
  const r = await fetchPolicy(policyUrl());
  if (r.ok) void reg?.update().catch(() => {});
  await recordCheck(r);
  return r;
}

// ===== التحديث الإجباري: مرة واحدة لكل minVersion (مفيش حلقة reload) =====
const TRIED_KEY = 'forced-update-tried';

export function getUpdateTried(): string | null {
  try {
    return localStorage.getItem(TRIED_KEY);
  } catch {
    return null;
  }
}
export function setUpdateTried(minVersion: string | null): void {
  try {
    if (minVersion) localStorage.setItem(TRIED_KEY, minVersion);
    else localStorage.removeItem(TRIED_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * يفعّل النسخة الجديدة لو موجودة (skipWaiting + reload). قبل الـ reload بيسجّل إنه حاول لـ minVersion ده،
 * فلو النسخة بعد التحميل لسه أقل، التطبيق بيشتغل عادي ومش بيعمل reload تاني.
 * بيرجع false لو مفيش نسخة جديدة متاحة.
 */
export async function applyForcedUpdate(reg: ServiceWorkerRegistration | null | undefined, minVersion: string, waitMs = 8000): Promise<boolean> {
  setUpdateTried(minVersion);
  if (!reg) return false;
  try {
    await reg.update();
  } catch {
    /* من غير نت */
  }
  const started = Date.now();
  while (!reg.waiting && Date.now() - started < waitMs) {
    if (!reg.installing) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  const waiting = reg.waiting;
  if (!waiting) return false;
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
  waiting.postMessage({ type: 'SKIP_WAITING' });
  return true;
}
