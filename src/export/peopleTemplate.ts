// «تنزيل نموذج» لاستيراد دليل الأشخاص: الأعمدة بلغة التطبيق، وعمود الموبايل «نص» علشان الصفر ميضيعش.
import { DEFAULT_COLORS } from '../domain/series';
import { isRtl, t } from '../i18n';
import { safeFileName, shareOrDownload } from './share';
import { buildXlsx } from './xlsxWrite';

export function buildPeopleTemplate(): Uint8Array {
  const m = t().pimport;
  return buildXlsx([
    {
      name: m.sheetName,
      rtl: isRtl(),
      headerColor: DEFAULT_COLORS.primary,
      columns: [
        { header: m.fields.name, width: 28 },
        { header: m.fields.title, width: 10 },
        { header: m.fields.position, width: 24 },
        { header: m.fields.email, width: 30 },
        { header: m.fields.phone, width: 18, text: true },
      ],
      // صف مثال ببيانات وهمية
      rows: [[m.sample.name, m.sample.title, m.sample.position, 'name@example.com', '01000000000']],
    },
  ]);
}

export async function downloadPeopleTemplate(): Promise<void> {
  const blob = new Blob([buildPeopleTemplate() as BlobPart], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  try {
    await shareOrDownload(blob, `${safeFileName(t().pimport.templateFile)}.xlsx`, t().pimport.templateFile, { kind: 'other' });
  } catch (e) {
    if ((e as Error).name !== 'AbortError') throw e;
  }
}
