// «دعوة الاجتماع القادم»: ملف .ics (METHOD:REQUEST) بالحاضرين اللي ليهم إيميل، ووصف فيه المهام المفتوحة.
// الإرسال من تطبيق الإيميل: انسخ الإيميلات ← شارك الملف ← الزق في «إلى» ← إرسال.
import { useEffect, useState } from 'preact/hooks';
import { TextField } from '../../components/fields';
import { Sheet } from '../../components/Sheet';
import { useLive } from '../../db/live';
import type { Meeting } from '../../db/types';
import { isValidEmail } from '../../export/ics';
import { buildInviteFile, loadInviteData, rememberChoice, saveOrganizer, savedChoice, type InviteChoice } from '../../export/invite';
import { shareOrDownload } from '../../export/share';
import { fmt, t } from '../../i18n';
import { formatDate, todayISO } from '../../lib/dates';

/** نسخ للحافظة، ومن غير Clipboard API: textarea مؤقتة */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/** يفتح تطبيق Outlook؛ لو الصفحة فضلت ظاهرة بعد ثانيتين، الرابط مااشتغلش. */
function openOutlook(onFail: () => void): void {
  let left = false;
  const hide = () => {
    if (document.visibilityState === 'hidden') left = true;
  };
  document.addEventListener('visibilitychange', hide);
  window.addEventListener('pagehide', hide);
  window.addEventListener('blur', hide);
  try {
    window.location.href = 'ms-outlook://';
  } catch {
    /* بعض المتصفحات بترمي خطأ للروابط غير المعروفة */
  }
  setTimeout(() => {
    document.removeEventListener('visibilitychange', hide);
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('blur', hide);
    if (!left) onFail();
  }, 2000);
}

export function InviteSheet({ meeting, onClose }: { meeting: Meeting; onClose: () => void }) {
  const m = t().invite;
  const data = useLive(() => loadInviteData(meeting.id), [meeting.id, meeting.updatedAt]);
  const [choice, setChoice] = useState<InviteChoice | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shared, setShared] = useState(false);

  useEffect(() => {
    if (!data || loaded) return;
    setLoaded(true);
    setChoice(savedChoice(data.series));
    setName(data.settings.organizerName);
    setEmail(data.settings.organizerEmail);
  }, [data]);

  if (!data || !choice) return null;
  const next = data.meeting.nextDate;
  const emailOk = isValidEmail(email);
  // الملف بيتبني من البيانات المحمّلة + المكتوب دلوقتي (من غير انتظار وقت المشاركة)
  const file = emailOk ? buildInviteFile({ ...data, settings: { ...data.settings, organizerName: name, organizerEmail: email } }, choice, todayISO()) : null;
  const preview = buildInviteFile({ ...data, settings: { ...data.settings, organizerEmail: email || 'x@x.x' } }, choice, todayISO());

  const commitOrganizer = () => {
    if (name.trim() !== data.settings.organizerName || email.trim() !== data.settings.organizerEmail) void saveOrganizer(name, email);
  };
  const share = async () => {
    if (!file) return;
    commitOrganizer();
    void rememberChoice(data.series, choice);
    try {
      await shareOrDownload(new Blob([file.text], { type: 'text/calendar;charset=utf-8;method=REQUEST' }), file.fileName, file.fileName, { kind: 'calendar', seriesName: data.series.name });
      setShared(true);
    } catch (e) {
      if ((e as Error).name === 'AbortError') setShared(true);
      else alert(fmt(t().common.error, { msg: String(e) }));
    }
  };
  const copy = async () => {
    if (!preview?.attendees.length) return;
    setCopied(await copyText(preview.attendees.map((a) => a.email).join(', ')));
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Sheet title={m.title} onClose={onClose}>
      {!next ? (
        <p class="warn small">{m.noNext}</p>
      ) : (
        <>
          <p class="muted small">
            {fmt(m.meetingN, { n: data.meeting.number + 1 })} · <span dir="ltr">{formatDate(next)}</span> · {data.series.name}
          </p>
          <div class="field-pair">
            <div class="field">
              <label for="inv-time">{t().addToCal.time}</label>
              <input id="inv-time" type="time" value={choice.time} dir="ltr" onInput={(e) => e.currentTarget.value && setChoice({ ...choice, time: e.currentTarget.value })} />
            </div>
            <div class="field">
              <label for="inv-dur">{t().addToCal.duration}</label>
              <input
                id="inv-dur"
                type="number"
                inputMode="numeric"
                min={15}
                max={600}
                step={15}
                dir="ltr"
                value={choice.durationMin}
                onInput={(e) => {
                  const n = parseInt(e.currentTarget.value, 10);
                  if (n > 0) setChoice({ ...choice, durationMin: Math.min(600, n) });
                }}
              />
            </div>
          </div>

          <TextField label={m.organizerName} value={name} onInput={setName} onBlur={commitOrganizer} placeholder={data.orgName || m.organizerNameHint} />
          <TextField label={m.organizerEmail} value={email} onInput={setEmail} onBlur={commitOrganizer} type="email" dir="ltr" error={email && !emailOk ? m.badEmail : undefined} />
          {!email && <p class="warn small">{m.needEmail}</p>}

          {preview && (
            <div class="invite-people">
              <p class="small">
                <b>{fmt(m.attendees, { n: preview.attendees.length })}:</b> {preview.attendees.map((a) => a.name).join('، ') || '—'}
              </p>
              {preview.missing.length > 0 && <p class="warn small">{fmt(m.missing, { names: preview.missing.join('، ') })}</p>}
            </div>
          )}

          <div class="btn-col">
            <button class="btn" onClick={() => void copy()} disabled={!preview?.attendees.length}>
              {copied ? m.copied : m.copyEmails}
            </button>
            <button class="btn primary" onClick={() => void share()} disabled={!file}>
              {m.share}
            </button>
            {shared && (
              <button class="btn ghost" onClick={() => openOutlook(() => alert(m.outlookFailed))}>
                {m.openOutlook}
              </button>
            )}
          </div>
          <p class="muted small">{m.steps}</p>
          <p class="help-tip">{m.hint}</p>
        </>
      )}
    </Sheet>
  );
}
