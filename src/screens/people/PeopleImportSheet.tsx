// استيراد دليل الأشخاص: «لصق قائمة» و«استيراد من Excel» — نفس الكود:
// جدول ← ربط الأعمدة ← معاينة (جديد / تحديث / تعارض / مرفوض) ← تأكيد. مفيش مسح ولا تكرار.
import { useMemo, useState } from 'preact/hooks';
import { Sheet } from '../../components/Sheet';
import { useLive } from '../../db/live';
import { applyPeopleImport, listPeople, titleName } from '../../db/repos/people';
import { countryForTz, cellText, type RawCell } from '../../domain/contact';
import { TITLES, type Title } from '../../domain/names';
import { autoMap, firstSheet, P_FIELDS, pastedTable, planCounts, planImport, tableRows, type ColumnMap, type PField, type PlanItem } from '../../domain/peopleImport';
import { getInviteSettings } from '../../export/invite';
import { fmt, isRtl, t } from '../../i18n';

type Mode = 'paste' | 'excel';

export function PeopleImportSheet({ mode, onClose }: { mode: Mode; onClose: () => void }) {
  const m = t().pimport;
  const mp = t().people;
  const people = useLive(() => listPeople(), []);
  const tz = useLive(async () => (await getInviteSettings()).timeZone, []);
  const [text, setText] = useState('');
  const [table, setTable] = useState<RawCell[][] | null>(null);
  const [map, setMap] = useState<ColumnMap>({});
  const [hasHeader, setHasHeader] = useState(false);
  const [fileName, setFileName] = useState('');
  const [titles, setTitles] = useState<Record<number, Title>>({});
  const [takeNew, setTakeNew] = useState<Set<string>>(new Set());
  const [activate, setActivate] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const sep = isRtl() ? '، ' : ', ';

  const resetChoices = () => {
    setTitles({});
    setTakeNew(new Set());
    setActivate(new Set());
  };
  const load = (tb: RawCell[][]) => {
    const a = autoMap(tb);
    setTable(tb);
    setMap(a.map);
    setHasHeader(a.hasHeader);
    resetChoices();
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setFileName(file.name);
    try {
      const { default: readXlsxFile } = await import('read-excel-file/browser');
      // المكتبة بترجع كل الشيتات — بناخد أول شيت بس
      load(firstSheet(await readXlsxFile(file)));
    } catch {
      alert(m.readError);
      setTable(null);
    } finally {
      setBusy(false);
    }
  };

  const plan = useMemo<PlanItem[]>(() => {
    if (!table || !people) return [];
    return planImport(tableRows(table, map, hasHeader, countryForTz(tz)), people);
  }, [table, map, hasHeader, people, tz]);
  const counts = planCounts(plan);
  const actionable = counts.new + counts.update + counts.conflict + activate.size > 0;

  const width = Math.max(0, ...(table ?? []).map((r) => r.length));
  const columnLabel = (i: number) => {
    const head = hasHeader ? cellText(table![0][i]) : '';
    if (head) return head;
    const sample = (table ?? []).map((r) => cellText(r[i])).find(Boolean) ?? '';
    return fmt(m.column, { n: i + 1 }) + (sample ? ` (${sample.slice(0, 18)})` : '');
  };
  const setField = (f: PField, v: string) => {
    const next = { ...map };
    if (v === '') delete next[f];
    else next[f] = Number(v);
    setMap(next);
    resetChoices();
  };
  const toggle = <T,>(set: Set<T>, v: T, on: boolean) => {
    const n = new Set(set);
    if (on) n.add(v);
    else n.delete(v);
    return n;
  };

  const confirmImport = async () => {
    if (!actionable || busy) return;
    setBusy(true);
    try {
      const r = await applyPeopleImport(plan, { titles, takeNew, activate });
      alert(fmt(m.done, r));
      onClose();
    } catch (e) {
      alert(fmt(t().common.error, { msg: String(e) }));
    } finally {
      setBusy(false);
    }
  };

  const inactive = (p: PlanItem, i: number) =>
    p.kind !== 'new' && p.kind !== 'rejected' && !p.person.active ? (
      <label class="check-row small">
        <span class="badge muted-badge">{mp.inactive}</span>
        <input type="checkbox" checked={activate.has(i)} onChange={(e) => setActivate(toggle(activate, i, e.currentTarget.checked))} />
        <span>{m.activate}</span>
      </label>
    ) : null;
  const fieldName = (f: string) => m.fields[f as PField] ?? f;

  return (
    <Sheet
      title={mode === 'paste' ? mp.pasteTitle : m.excelTitle}
      onClose={onClose}
      footer={
        <>
          <button class="btn primary grow" onClick={() => void confirmImport()} disabled={busy || !actionable}>
            {m.confirm}
          </button>
          <button class="btn ghost" onClick={onClose}>
            {t().common.cancel}
          </button>
        </>
      }
    >
      {mode === 'paste' ? (
        <>
          <p class="muted small">{m.pasteHint}</p>
          <textarea
            class="paste-area"
            rows={6}
            value={text}
            placeholder={mp.pastePlaceholder}
            onInput={(e) => {
              setText(e.currentTarget.value);
              load(pastedTable(e.currentTarget.value));
            }}
            autoFocus
          />
        </>
      ) : (
        <>
          <p class="muted small">{m.excelHint}</p>
          <label class="btn full-width">
            {fileName || m.chooseFile}
            <input type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => void readFile(e.currentTarget.files?.[0])} />
          </label>
        </>
      )}

      {table && width > 1 && (
        <details class="map-box" open={mode === 'excel'}>
          <summary>{m.mapping}</summary>
          {P_FIELDS.map((f) => (
            <div class="field map-row" key={f}>
              <span class="label">
                {m.fields[f]}
                {f === 'name' ? ' *' : ''}
              </span>
              <select value={map[f] ?? ''} onChange={(e) => setField(f, e.currentTarget.value)} aria-label={m.fields[f]}>
                <option value="">{m.none}</option>
                {Array.from({ length: width }, (_, i) => (
                  <option value={i}>{columnLabel(i)}</option>
                ))}
              </select>
            </div>
          ))}
          {map.name === undefined && <p class="warn small">{m.needName}</p>}
        </details>
      )}

      {plan.length > 0 && (
        <>
          <div class="chips import-counts">
            <span class="chip">{fmt(m.countNew, { n: counts.new })}</span>
            <span class="chip">{fmt(m.countUpdate, { n: counts.update })}</span>
            <span class={`chip ${counts.conflict ? 'danger' : ''}`}>{fmt(m.countConflict, { n: counts.conflict })}</span>
            <span class="chip">{fmt(m.countRejected, { n: counts.rejected })}</span>
          </div>
          {counts.same > 0 && <p class="muted small">{fmt(m.same, { n: counts.same })}</p>}

          {counts.new > 0 && <h3 class="preview-heading">{fmt(m.countNew, { n: counts.new })}</h3>}
          <ul class="list paste-preview">
            {plan.map((p, i) =>
              p.kind !== 'new' ? null : (
                <li key={i}>
                  <select class="title-select" value={titles[i] ?? p.row.title} aria-label={mp.title_} onChange={(e) => setTitles({ ...titles, [i]: e.currentTarget.value as Title })}>
                    {TITLES.map((v) => (
                      <option value={v}>{v ? titleName(v) : mp.noTitle}</option>
                    ))}
                  </select>
                  <span class="list-main">
                    <span class="list-title">{p.row.name}</span>
                    <span class="list-sub">
                      {[p.row.position, p.row.email, p.row.phone].filter(Boolean).map((x, k) => (
                        <>
                          {k > 0 ? ' · ' : ''}
                          {/* الإيميل والموبايل شمال-لليمين علشان «+» متتنقلش */}
                          <bdi key={k} dir={x === p.row.position ? 'auto' : 'ltr'}>
                            {x}
                          </bdi>
                        </>
                      ))}
                      {p.row.phoneWarn && <span class="warn"> · {m.phoneWarn}</span>}
                    </span>
                  </span>
                </li>
              ),
            )}
          </ul>

          {counts.update > 0 && <h3 class="preview-heading">{fmt(m.countUpdate, { n: counts.update })}</h3>}
          <ul class="list paste-preview">
            {plan.map((p, i) =>
              p.kind !== 'update' ? null : (
                <li key={i} class="import-item">
                  <span class="list-main">
                    <span class="list-title">{p.person.name}</span>
                    <span class="list-sub">
                      {m.fills}: {Object.keys(p.fills).map(fieldName).join(sep)}
                    </span>
                    {inactive(p, i)}
                  </span>
                </li>
              ),
            )}
          </ul>

          {counts.conflict > 0 && <h3 class="preview-heading">{fmt(m.countConflict, { n: counts.conflict })}</h3>}
          <ul class="list paste-preview">
            {plan.map((p, i) =>
              p.kind !== 'conflict' ? null : (
                <li key={i} class="import-item">
                  <span class="list-main">
                    <span class="list-title">{p.person.name}</span>
                    {Object.keys(p.fills).length > 0 && (
                      <span class="list-sub">
                        {m.fills}: {Object.keys(p.fills).map(fieldName).join(sep)}
                      </span>
                    )}
                    {p.conflicts.map((c) => {
                      const key = `${i}:${c.field}`;
                      return (
                        <fieldset class="conflict" key={key}>
                          <legend>{m.fields[c.field]}</legend>
                          <label class="check-row small">
                            <input type="radio" name={key} checked={!takeNew.has(key)} onChange={() => setTakeNew(toggle(takeNew, key, false))} />
                            <span>
                              {m.keep}: <bdi dir="ltr">{c.current}</bdi>
                            </span>
                          </label>
                          <label class="check-row small">
                            <input type="radio" name={key} checked={takeNew.has(key)} onChange={() => setTakeNew(toggle(takeNew, key, true))} />
                            <span>
                              {m.take}: <bdi dir="ltr">{c.incoming}</bdi>
                            </span>
                          </label>
                        </fieldset>
                      );
                    })}
                    {inactive(p, i)}
                  </span>
                </li>
              ),
            )}
          </ul>

          {plan.some((p) => p.kind === 'same' && !p.person.active) && <h3 class="preview-heading">{m.sameInactive}</h3>}
          <ul class="list paste-preview">
            {plan.map((p, i) =>
              p.kind === 'same' && !p.person.active ? (
                <li key={i} class="import-item">
                  <span class="list-main">
                    <span class="list-title">{p.person.name}</span>
                    {inactive(p, i)}
                  </span>
                </li>
              ) : null,
            )}
          </ul>

          {counts.rejected > 0 && <h3 class="preview-heading">{fmt(m.countRejected, { n: counts.rejected })}</h3>}
          <ul class="list paste-preview">
            {plan.map((p, i) =>
              p.kind !== 'rejected' ? null : (
                <li key={i} class="skip">
                  <span class="list-main">
                    <span class="list-title">{p.row.name || p.row.rawEmail || '—'}</span>
                    <span class="list-sub">
                      {fmt(m.line, { n: p.row.line })} · {m.reasons[p.reason]}
                      {p.reason === 'badEmail' && (
                        <>
                          {' '}
                          <bdi dir="ltr">{p.row.rawEmail}</bdi>
                        </>
                      )}
                    </span>
                  </span>
                </li>
              ),
            )}
          </ul>
        </>
      )}
      {table && plan.length === 0 && map.name !== undefined && <p class="muted small">{m.empty}</p>}
    </Sheet>
  );
}
