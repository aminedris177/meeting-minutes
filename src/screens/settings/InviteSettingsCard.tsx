// الإعدادات ← دعوات الاجتماعات: اسمي وإيميلي (المنظم)، والمنطقة الزمنية لملفات التقويم.
import { useEffect, useRef, useState } from 'preact/hooks';
import { TextField } from '../../components/fields';
import { useLive } from '../../db/live';
import { isValidEmail, TIMEZONES } from '../../export/ics';
import { getInviteSettings, saveOrganizer, saveTimeZone } from '../../export/invite';
import { t } from '../../i18n';

export function InviteSettingsCard() {
  const m = t().invite;
  const s = useLive(() => getInviteSettings(), []);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const loaded = useRef(false);
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    if (s && !loaded.current) {
      loaded.current = true;
      setName(s.organizerName);
      setEmail(s.organizerEmail);
    }
  }, [s]);

  const commit = async () => {
    if (!s || (name.trim() === s.organizerName && email.trim() === s.organizerEmail)) return;
    await saveOrganizer(name, email);
    setFlash(true);
    setTimeout(() => setFlash(false), 1500);
  };

  return (
    <section class="card">
      <div class="card-title-row">
        <h2>{m.settingsTitle}</h2>
        {flash && <span class="saved">{t().org.saved} ✓</span>}
      </div>
      <p class="muted small">{m.settingsHint}</p>
      <TextField label={m.organizerName} value={name} onInput={setName} onBlur={() => void commit()} placeholder={m.organizerNameHint} />
      <TextField
        label={m.organizerEmail}
        value={email}
        onInput={setEmail}
        onBlur={() => void commit()}
        type="email"
        dir="ltr"
        error={email && !isValidEmail(email) ? m.badEmail : undefined}
      />
      <div class="field">
        <span class="label">{m.timeZone}</span>
        <select aria-label={m.timeZone} value={s?.timeZone} onChange={(e) => void saveTimeZone(e.currentTarget.value)}>
          {Object.keys(TIMEZONES).map((tz) => (
            <option value={tz}>{m.zones[tz] ?? tz}</option>
          ))}
        </select>
      </div>
    </section>
  );
}
