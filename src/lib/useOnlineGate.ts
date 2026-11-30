// حالة التحقق من النت في التطبيق: التحقق عند الفتح وكل ساعة وعند الرجوع وحدث online،
// والقفل بيتطبّق بس عند الفتح أو الرجوع بعد 30 دقيقة في الخلفية (مش في نص الاستخدام).
import { useEffect, useRef, useState } from 'preact/hooks';
import { useLive } from '../db/live';
import { applyGate, BACKGROUND_RELOCK_MS, compareVersions, evaluateGate, type GateResult, type GateStatus, type OnlinePolicy } from '../domain/onlinePolicy';
import { checkOnlineNow, getUpdateTried, initOnlineState, readOnlineState, setUpdateTried, touchSeen } from './onlineCheck';

const CHECK_EVERY_MS = 60 * 60 * 1000;

export interface OnlineGate {
  ready: boolean;
  live: GateResult | null;
  applied: GateStatus;
  policy: OnlinePolicy | null;
  lastOnline: number | null;
  checking: boolean;
  /** نتيجة آخر «تحقق الآن» */
  lastResult: 'ok' | 'fail' | null;
  check: (asEntry?: boolean) => Promise<boolean>;
}

export function useOnlineGate(getReg: () => ServiceWorkerRegistration | null): OnlineGate {
  const [inited, setInited] = useState(false);
  const [tick, setTick] = useState(0);
  const [applied, setApplied] = useState<GateStatus>('ok');
  const [checking, setChecking] = useState(false);
  const [lastResult, setLastResult] = useState<'ok' | 'fail' | null>(null);
  const entry = useRef(true);
  const hiddenAt = useRef<number | null>(null);
  const busy = useRef(false);

  const data = useLive(() => (inited ? readOnlineState() : Promise.resolve(null)), [inited]);
  const now = Date.now();
  const live = data
    ? evaluateGate({ policy: data.policy, state: data.state, now, appVersion: __APP_VERSION__, updateTriedFor: getUpdateTried() })
    : null;

  /** asEntry: التحقق اللي بيحصل وقت الفتح (أو الرجوع بعد 30 دقيقة) — نتيجته بتتطبّق زي الفتح */
  const check = async (asEntry = false): Promise<boolean> => {
    if (busy.current) return false;
    busy.current = true;
    setChecking(true);
    try {
      const r = await checkOnlineNow(getReg());
      setLastResult(r.ok ? 'ok' : 'fail');
      // النسخة بقت كفاية → امسح علامة «حاول يحدّث»
      if (r.ok && compareVersions(__APP_VERSION__, r.policy.minVersion) >= 0) setUpdateTried(null);
      if (asEntry && r.ok) entry.current = true;
      setTick((n) => n + 1);
      return r.ok;
    } finally {
      busy.current = false;
      setChecking(false);
    }
  };

  // الفتح: أول مرة آخر اتصال = دلوقتي، وآخر وقت اتشاف، وبعدين تحقق لو فيه نت
  useEffect(() => {
    void (async () => {
      await initOnlineState();
      await touchSeen();
      setInited(true);
      if (navigator.onLine) void check(true);
    })();
    const every = setInterval(() => {
      void touchSeen();
      if (navigator.onLine) void check();
    }, CHECK_EVERY_MS);
    const onVisible = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt.current = Date.now();
        return;
      }
      // رجوع بعد 30 دقيقة أو أكتر في الخلفية = زي الفتح
      const long = hiddenAt.current !== null && Date.now() - hiddenAt.current >= BACKGROUND_RELOCK_MS;
      if (long) entry.current = true;
      hiddenAt.current = null;
      void touchSeen();
      setTick((n) => n + 1);
      if (navigator.onLine) void check(long);
    };
    const onOnline = () => void check();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(every);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, []);

  // الحالة المطبّقة: القفل عند الفتح بس، والفك على طول
  useEffect(() => {
    if (!live) return;
    const atEntry = entry.current;
    entry.current = false;
    setApplied((prev) => applyGate(prev, live.status, atEntry));
  }, [live?.status, tick, data]);

  return {
    ready: !!data,
    live,
    applied,
    policy: data?.policy ?? null,
    lastOnline: data?.state.lastOnlineCheck ?? null,
    checking,
    lastResult,
    check,
  };
}
