// أزرار تصدير ملف المتابعة لسلسلة واحدة: PDF وExcel.
// الزرار بيفتح قايمة الحالات (متعلّم فيها المحفوظ)؛ التغيير للتصدير ده بس إلا مع «احفظ كإعداد افتراضي».
import { useState } from 'preact/hooks';
import { setSeriesExportStatuses } from '../db/repos/series';
import { db } from '../db/schema';
import type { TaskStatus } from '../db/types';
import { seriesVisibleStatuses } from '../domain/exportStatuses';
import { fmt, t } from '../i18n';
import { ExportStatusPicker } from './ExportStatusPicker';
import { Sheet } from './Sheet';

type Kind = 'pdf' | 'xlsx';

/** التصدير نفسه (مستقل عن الواجهة — بيتنادى من زرار جوه القايمة علشان المشاركة على الآيفون). */
export async function runFollowupExport(seriesId: string, kind: Kind, statuses: readonly TaskStatus[], saveDefault: boolean): Promise<void> {
  if (saveDefault) await setSeriesExportStatuses(seriesId, statuses);
  if (kind === 'pdf') {
    const { exportFollowupPdf } = await import('../export/pdf');
    await exportFollowupPdf(seriesId, statuses);
  } else {
    const { exportFollowupXlsx } = await import('../export/followupXlsx');
    await exportFollowupXlsx(seriesId, statuses);
  }
}

export function FollowupExportButtons({ seriesId }: { seriesId: string }) {
  const [open, setOpen] = useState<{ kind: Kind; statuses: TaskStatus[] } | null>(null);
  const [saveDefault, setSaveDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const m = t().exportSet;

  const pick = async (kind: Kind) => {
    const s = await db.series.get(seriesId);
    setSaveDefault(false);
    setOpen({ kind, statuses: s ? seriesVisibleStatuses(s) : seriesVisibleStatuses({}) });
  };
  const run = async () => {
    if (!open) return;
    setBusy(true);
    try {
      await runFollowupExport(seriesId, open.kind, open.statuses, saveDefault);
      setOpen(null);
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') alert(fmt(t().common.error, { msg: String(e) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div class="btn-row tight">
        <button class="btn ghost grow" onClick={() => void pick('pdf')}>
          {t().report.export}
        </button>
        <button class="btn ghost grow" onClick={() => void pick('xlsx')}>
          {t().xlsx.button}
        </button>
      </div>
      {open && (
        <Sheet
          title={m.sheetTitle}
          onClose={() => !busy && setOpen(null)}
          footer={
            <>
              <button class="btn primary grow" onClick={() => void run()} disabled={busy}>
                {busy ? t().meeting.exporting : open.kind === 'pdf' ? m.exportPdf : m.exportXlsx}
              </button>
              <button class="btn" onClick={() => setOpen(null)} disabled={busy}>
                {t().common.cancel}
              </button>
            </>
          }
        >
          <p class="muted small">{m.sheetHint}</p>
          <ExportStatusPicker value={open.statuses} onChange={(statuses) => setOpen({ ...open, statuses })} />
          <label class="check-row save-default">
            <input type="checkbox" checked={saveDefault} onChange={(e) => setSaveDefault(e.currentTarget.checked)} />
            <span>{m.saveDefault}</span>
          </label>
        </Sheet>
      )}
    </>
  );
}

/** صفحة السلسلة ← «إعدادات تصدير المتابعة» على طول، من غير المعالج. */
export function ExportSettingsSheet({ seriesId, initial, onClose }: { seriesId: string; initial: TaskStatus[]; onClose: () => void }) {
  const m = t().exportSet;
  const [statuses, setStatuses] = useState<TaskStatus[]>(initial);
  const save = async () => {
    await setSeriesExportStatuses(seriesId, statuses);
    onClose();
  };
  return (
    <Sheet
      title={m.title}
      onClose={onClose}
      footer={
        <>
          <button class="btn primary grow" onClick={() => void save()}>
            {t().common.save}
          </button>
          <button class="btn" onClick={onClose}>
            {t().common.cancel}
          </button>
        </>
      }
    >
      <p class="muted small">{m.hint}</p>
      <ExportStatusPicker value={statuses} onChange={setStatuses} />
    </Sheet>
  );
}
