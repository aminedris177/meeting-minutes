// إعدادات تصدير المتابعة: الحالات اللي تظهر في ملف المتابعة (PDF وExcel).
// الافتراضي: المفتوح بس (لم يبدأ / جارٍ / معلّق). لازم حالة واحدة على الأقل.
import type { Series, TaskStatus } from '../db/types';

/** نفس ترتيب الحالات في التطبيق */
export const ALL_STATUSES: readonly TaskStatus[] = ['not_started', 'in_progress', 'blocked', 'done', 'cancelled'];
export const DEFAULT_VISIBLE_STATUSES: readonly TaskStatus[] = ['not_started', 'in_progress', 'blocked'];

/** بيرتّب ويشيل المكرر وغير المعروف. فاضية → الافتراضي (مفيش تقرير من غير حالات). */
export function normalizeStatuses(list: readonly unknown[] | undefined): TaskStatus[] {
  const picked = ALL_STATUSES.filter((s) => list?.includes(s));
  return picked.length ? picked : [...DEFAULT_VISIBLE_STATUSES];
}

/** الحالات المحفوظة للسلسلة (السلاسل القديمة من غير إعداد → الافتراضي). */
export function seriesVisibleStatuses(series: Partial<Pick<Series, 'exportSettings'>>): TaskStatus[] {
  return normalizeStatuses(series.exportSettings?.visibleStatuses);
}

/** تعليم/شيل علامة. شيل آخر حالة متعلّمة مش مسموح (بيرجّع نفس القايمة). */
export function toggleStatus(list: readonly TaskStatus[], s: TaskStatus, on: boolean): TaskStatus[] {
  if (on) return normalizeStatuses([...list, s]);
  const next = list.filter((x) => x !== s);
  return next.length ? normalizeStatuses(next) : [...list];
}

export function isDefaultSelection(list: readonly TaskStatus[]): boolean {
  const n = normalizeStatuses(list);
  return n.length === DEFAULT_VISIBLE_STATUSES.length && n.every((s, i) => s === DEFAULT_VISIBLE_STATUSES[i]);
}

export function filterByStatuses<T extends { task: { status: TaskStatus } }>(rows: readonly T[], statuses: readonly TaskStatus[]): T[] {
  const set = new Set(statuses);
  return rows.filter((r) => set.has(r.task.status));
}
