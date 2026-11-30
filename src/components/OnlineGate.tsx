// التحقق من النت: الشريط اللي فوق (تنبيه / رسالة / النسخة مش متاحة)، والشاشات الكاملة (قفل / لازم تحدّث / متوقف).
// النسخة الاحتياطية شغالة دايماً، حتى والتطبيق مقفول.
import { useState } from 'preact/hooks';
import type { GateStatus } from '../domain/onlinePolicy';
import { fmt, t } from '../i18n';
import { runBackupExport } from '../lib/backupActions';
import { applyForcedUpdate } from '../lib/onlineCheck';
import type { OnlineGate } from '../lib/useOnlineGate';

const MSG_KEY = 'policy-message-dismissed';
const readDismissed = () => {
  try {
    return localStorage.getItem(MSG_KEY);
  } catch {
    return null;
  }
};

function BackupButton() {
  const m = t().online;
  const [busy, setBusy] = useState(false);
  return (
    <button
      class="btn"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        void runBackupExport()
          .catch((e) => alert(fmt(t().common.error, { msg: String(e) })))
          .finally(() => setBusy(false));
      }}
    >
      {m.backup}
    </button>
  );
}

function CheckButton({ gate, primary }: { gate: OnlineGate; primary?: boolean }) {
  const m = t().online;
  return (
    <button class={`btn ${primary ? 'primary' : 'sm'}`} disabled={gate.checking} onClick={() => void gate.check()}>
      {gate.checking ? m.checking : m.checkNow}
    </button>
  );
}

/** شاشة كاملة: قفل / لازم تحدّث / متوقف */
export function OnlineGateScreen({ gate, status, getReg }: { gate: OnlineGate; status: GateStatus; getReg: () => ServiceWorkerRegistration | null }) {
  const m = t().online;
  const [updating, setUpdating] = useState(false);
  const update = async () => {
    if (!gate.policy) return;
    setUpdating(true);
    const ok = await applyForcedUpdate(getReg(), gate.policy.minVersion);
    if (!ok) {
      // مفيش نسخة أحدث: التطبيق يشتغل عادي، ومفيش reload تاني لنفس minVersion
      alert(m.updateUnavailable);
      void gate.check();
    }
    setUpdating(false);
  };
  return (
    <div class="app online-gate" role="alertdialog" aria-live="assertive">
      <section class="card gate-card">
        {status === 'locked' && (
          <>
            <h1>{m.lockedTitle}</h1>
            <p>{m.lockedText}</p>
            {gate.lastResult === 'fail' && !gate.checking && <p class="warn small">{m.stillOffline}</p>}
            <div class="btn-col">
              <CheckButton gate={gate} primary />
              <BackupButton />
            </div>
            <p class="muted small">{m.lockedHint}</p>
          </>
        )}
        {status === 'update' && (
          <>
            <h1>{m.updateTitle}</h1>
            <p>{fmt(m.updateText, { min: gate.policy?.minVersion ?? '', cur: __APP_VERSION__ })}</p>
            <div class="btn-col">
              <button class="btn primary" disabled={updating} onClick={() => void update()}>
                {updating ? m.checking : m.updateNow}
              </button>
              <BackupButton />
            </div>
          </>
        )}
        {status === 'disabled' && (
          <>
            <h1>{m.disabledTitle}</h1>
            {gate.policy?.message && <p class="gate-message">{gate.policy.message}</p>}
            <div class="btn-col">
              <BackupButton />
            </div>
          </>
        )}
      </section>
    </div>
  );
}

/** الشريط الثابت فوق: تنبيه قبل القفل، أو «النسخة المطلوبة مش متاحة»، أو رسالة السياسة. */
export function OnlineBanner({ gate, getReg }: { gate: OnlineGate; getReg: () => ServiceWorkerRegistration | null }) {
  const m = t().online;
  const [dismissed, setDismissed] = useState(readDismissed);
  const live = gate.live;
  if (!live) return null;
  const warn = gate.applied === 'warn' || live.status === 'warn' || (live.status === 'locked' && gate.applied !== 'locked');
  const unavailable = live.status === 'updateUnavailable';
  const message = gate.policy?.message && gate.policy.message !== dismissed ? gate.policy.message : '';
  if (!warn && !unavailable && !message) return null;
  return (
    <div class="online-banners">
      {warn && (
        <div class="online-banner warn" role="status">
          <span>{fmt(m.warn, { n: live.daysLeft })}</span>
          <CheckButton gate={gate} />
        </div>
      )}
      {unavailable && (
        <div class="online-banner" role="status">
          <span>{m.updateUnavailable}</span>
          <button
            class="btn sm"
            onClick={() => {
              // بطلب منك بس — مش حلقة: لو مفيش نسخة أحدث، الرسالة بتفضل والتطبيق شغال
              if (!gate.policy) return;
              void applyForcedUpdate(getReg(), gate.policy.minVersion).then((ok) => !ok && alert(t().online.updateUnavailable));
            }}
          >
            {m.retry}
          </button>
        </div>
      )}
      {message && (
        <div class="online-banner info" role="status">
          <span>{message}</span>
          <button
            class="btn ghost sm"
            onClick={() => {
              try {
                localStorage.setItem(MSG_KEY, message);
              } catch {
                /* ignore */
              }
              setDismissed(message);
            }}
          >
            {m.dismiss}
          </button>
        </div>
      )}
    </div>
  );
}
