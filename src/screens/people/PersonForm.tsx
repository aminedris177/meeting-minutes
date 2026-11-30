// نموذج إضافة/تعديل شخص — بيتستخدم في دليل الأشخاص وفي معالج السلسلة.
import { useState } from 'preact/hooks';
import { Sheet } from '../../components/Sheet';
import { Segmented, TextField, Toggle } from '../../components/fields';
import { TrashIcon } from '../../components/icons';
import { addPerson, titleName, updatePerson, type PersonInput } from '../../db/repos/people';
import type { Person } from '../../db/types';
import { normalizeTitle, splitTitle, TITLES } from '../../domain/names';
import { fmt, t } from '../../i18n';
import { useLive } from '../../db/live';
import { countryForTz, normalizeEmail, normalizePhone } from '../../domain/contact';
import { getInviteSettings } from '../../export/invite';

interface Props {
  person?: Person;
  onClose: () => void;
  onSaved?: (p: Person) => void;
  onRemove?: (p: Person) => void;
}

export function PersonForm({ person, onClose, onSaved, onRemove }: Props) {
  const m = t().people;
  const [form, setForm] = useState<PersonInput>({
    name: person?.name ?? '',
    title: normalizeTitle(person?.title ?? ''),
    position: person?.position ?? '',
    email: person?.email ?? '',
    phone: person?.phone ?? '',
  });
  const tz = useLive(async () => (await getInviteSettings()).timeZone, []);
  const [active, setActive] = useState(person?.active ?? true);
  const [triedSave, setTriedSave] = useState(false);
  const [busy, setBusy] = useState(false);

  const set = (k: keyof PersonInput) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const phoneCheck = form.phone?.trim() ? normalizePhone(form.phone, countryForTz(tz)) : null;
  const nameError = triedSave && !form.name.trim() ? m.nameRequired : false;

  // لو اللقب اتكتب جوه الاسم («م/ فلان»)، انقله لخانة اللقب
  const extractTitle = () =>
    setForm((f) => {
      const { title, name } = splitTitle(f.name);
      return title ? { ...f, title, name } : f;
    });

  // اختيارات اللقب: الثابتة + لقب قديم غير معروف لو موجود
  const titleOptions = [...TITLES, ...(form.title && !(TITLES as readonly string[]).includes(form.title) ? [form.title] : [])].map((v) => ({
    value: v,
    label: v ? titleName(v) : m.noTitle,
  }));

  const save = async () => {
    setTriedSave(true);
    if (!form.name.trim() || busy) return;
    setBusy(true);
    // لو اللقب لسه جوه الاسم وقت الحفظ
    const split = splitTitle(form.name);
    const withTitle = split.title && !form.title ? { ...form, title: split.title, name: split.name } : form;
    // الإيميل حروف صغيرة، والموبايل بصيغة دولية (+20…)
    const final = { ...withTitle, email: normalizeEmail(withTitle.email), phone: phoneCheck ? phoneCheck.phone : '' };
    try {
      if (person) {
        await updatePerson(person.id, { ...final, active });
        onSaved?.({ ...person, ...final, active });
      } else {
        // مهم: الحفظ منفصل عن onSaved?.() — لأن ?.() بيتجاهل الـ argument كله لو onSaved مش موجود
        const added = await addPerson(final);
        onSaved?.(added);
      }
      onClose();
    } catch (e) {
      alert(fmt(t().common.error, { msg: String(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      title={person ? m.edit : m.add}
      onClose={onClose}
      footer={
        <>
          <button class="btn primary grow" onClick={save} disabled={busy}>
            {t().common.save}
          </button>
          <button class="btn ghost" onClick={onClose}>
            {t().common.cancel}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <TextField label={m.name} value={form.name} onInput={set('name')} onBlur={extractTitle} error={nameError} autoFocus={!person} />
        <div class="field">
          <span class="label">{m.title_}</span>
          <Segmented value={form.title} options={titleOptions} onChange={set('title')} />
        </div>
        <TextField label={m.position} value={form.position} onInput={set('position')} />
        <TextField label={m.email} value={form.email} onInput={set('email')} type="email" inputMode="email" dir="ltr" autoCapitalize="none" />
        <TextField
          label={m.phone}
          value={form.phone ?? ''}
          onInput={set('phone')}
          inputMode="numeric"
          dir="ltr"
          hint={phoneCheck ? (phoneCheck.ok ? phoneCheck.phone : t().pimport.phoneWarn) : undefined}
        />
        {person && <Toggle label={m.active} checked={active} onChange={setActive} />}
        {/* زرار submit مخفي علشان «Go» في كيبورد الموبايل يحفظ */}
        <button type="submit" hidden />
      </form>
      {person && onRemove && (
        <button class="btn danger-ghost full" onClick={() => onRemove(person)}>
          <TrashIcon width={18} height={18} /> {m.remove}
        </button>
      )}
    </Sheet>
  );
}
