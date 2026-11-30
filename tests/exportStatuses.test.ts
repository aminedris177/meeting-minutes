// v1.8.0: إعدادات تصدير المتابعة، والإغلاق/إعادة الفتح، والـ migration لنسخة 2.
import { unzipSync, strFromU8 } from 'fflate';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BACKUP_FORMAT, exportSeriesFile, importSeriesFile, restoreBackup, type BackupFile } from '../src/db/backup';
import { createMeeting } from '../src/db/repos/meetings';
import { createSeries, listSeriesSummaries, setSeriesExportStatuses } from '../src/db/repos/series';
import { addTaskUpdate, createTask, listTaskUpdates, reopenTask, setTaskStatus } from '../src/db/repos/tasks';
import { AppDB, db as globalDb } from '../src/db/schema';
import type { TaskStatus } from '../src/db/types';
import {
  DEFAULT_VISIBLE_STATUSES,
  isDefaultSelection,
  normalizeStatuses,
  seriesVisibleStatuses,
  toggleStatus,
} from '../src/domain/exportStatuses';
import { emptySeriesDraft } from '../src/domain/series';
import { buildFollowupData } from '../src/export/followupData';
import { buildFollowupXlsx } from '../src/export/followupXlsx';
import { computeAlerts } from '../src/lib/alerts';
import { freshDb, freshDbName } from './helpers';

const TODAY = '2026-11-30';

// التصدير نفسه (PDF/Excel) متبدّل: بنسجّل الحالات اللي اتبعتت بس
const exported: { kind: string; statuses?: readonly TaskStatus[] }[] = [];
vi.mock('../src/export/pdf', () => ({ exportFollowupPdf: async (_id: string, statuses?: TaskStatus[]) => void exported.push({ kind: 'pdf', statuses }) }));
vi.mock('../src/export/followupXlsx', async (orig) => ({
  ...(await orig<typeof import('../src/export/followupXlsx')>()),
  exportFollowupXlsx: async (_id: string, statuses?: TaskStatus[]) => void exported.push({ kind: 'xlsx', statuses }),
}));

/** سلسلة فيها مهمة بكل حالة (واحدة متأخرة) */
async function seed(d: AppDB) {
  const s = await createSeries({ ...emptySeriesDraft(), name: 'سلسلة', taskPrefix: 'T' }, d);
  const mk = async (status: TaskStatus, targetDate?: string) => {
    const task = await createTask({ seriesId: s.id, description: status, topic: '', ownerId: null, createdDate: '2026-11-01', targetDate, priority: 'medium' }, d);
    if (status !== 'not_started') await setTaskStatus(task.id, status, TODAY, {}, d);
    return task;
  };
  const tasks = {
    notStarted: await mk('not_started', '2026-11-10'), // متأخرة
    inProgress: await mk('in_progress'),
    blocked: await mk('blocked'),
    done: await mk('done'),
    cancelled: await mk('cancelled'),
  };
  return { s, tasks };
}

const statusesOf = (rows: { task: { status: TaskStatus } }[]) => rows.map((r) => r.task.status);

describe('export statuses (domain)', () => {
  it('default shows the open statuses and hides done/cancelled', () => {
    expect(DEFAULT_VISIBLE_STATUSES).toEqual(['not_started', 'in_progress', 'blocked']);
    expect(seriesVisibleStatuses({})).toEqual(['not_started', 'in_progress', 'blocked']);
    expect(emptySeriesDraft().exportSettings.visibleStatuses).toEqual(['not_started', 'in_progress', 'blocked']);
  });

  it('cannot untick every status', () => {
    expect(toggleStatus(['done'], 'done', false)).toEqual(['done']);
    expect(toggleStatus(['in_progress', 'done'], 'done', false)).toEqual(['in_progress']);
    expect(toggleStatus(['done'], 'not_started', true)).toEqual(['not_started', 'done']);
    expect(normalizeStatuses([])).toEqual([...DEFAULT_VISIBLE_STATUSES]);
  });

  it('knows when the selection differs from the default', () => {
    expect(isDefaultSelection(['blocked', 'not_started', 'in_progress'])).toBe(true);
    expect(isDefaultSelection(['not_started', 'in_progress', 'blocked', 'done'])).toBe(false);
    expect(isDefaultSelection(['not_started', 'in_progress'])).toBe(false);
  });
});

describe('follow-up export respects the chosen statuses', () => {
  it('uses the saved series setting, or a one-off override; counts stay for the whole series', async () => {
    const d = freshDb();
    const { s } = await seed(d);
    const def = await buildFollowupData(s.id, TODAY, d);
    expect(statusesOf(def.rows).sort()).toEqual(['blocked', 'in_progress', 'not_started']);
    expect(def.counts).toMatchObject({ open: 3, overdue: 1, done: 1, total: 5 });

    const once = await buildFollowupData(s.id, TODAY, d, ['done', 'cancelled']);
    expect(statusesOf(once.rows).sort()).toEqual(['cancelled', 'done']);
    expect(once.counts).toMatchObject({ open: 3, overdue: 1, done: 1, total: 5 });
    // التغيير المؤقت مغيّرش المحفوظ
    expect(seriesVisibleStatuses((await d.series.get(s.id))!)).toEqual([...DEFAULT_VISIBLE_STATUSES]);

    await setSeriesExportStatuses(s.id, ['in_progress', 'done'], d);
    expect(statusesOf((await buildFollowupData(s.id, TODAY, d)).rows).sort()).toEqual(['done', 'in_progress']);
  });

  it('refuses to save an empty selection', async () => {
    const d = freshDb();
    const { s } = await seed(d);
    await expect(setSeriesExportStatuses(s.id, [], d)).rejects.toThrow();
  });

  it('Excel: the closed sheet only when done or cancelled is selected', async () => {
    const d = freshDb();
    const { s } = await seed(d);
    const sheets = (statuses?: TaskStatus[]) =>
      buildFollowupData(s.id, TODAY, d, statuses).then((data) => {
        const wb = strFromU8(unzipSync(buildFollowupXlsx(data))['xl/workbook.xml']);
        return [...wb.matchAll(/<sheet [^>]*name="([^"]+)"/g)].length;
      });
    expect(await sheets()).toBe(1);
    expect(await sheets(['in_progress', 'done'])).toBe(2);
  });

  it('a one-off change does not touch the saved setting unless “save as default” is ticked', async () => {
    const { runFollowupExport } = await import('../src/components/FollowupExportButtons');
    const s = await createSeries({ ...emptySeriesDraft(), name: 'سلسلة', taskPrefix: 'G' }, globalDb);
    await runFollowupExport(s.id, 'pdf', ['done'], false);
    expect(exported.at(-1)).toEqual({ kind: 'pdf', statuses: ['done'] });
    expect(seriesVisibleStatuses((await globalDb.series.get(s.id))!)).toEqual([...DEFAULT_VISIBLE_STATUSES]);
    await runFollowupExport(s.id, 'xlsx', ['in_progress', 'cancelled'], true);
    expect(exported.at(-1)).toEqual({ kind: 'xlsx', statuses: ['in_progress', 'cancelled'] });
    expect(seriesVisibleStatuses((await globalDb.series.get(s.id))!)).toEqual(['in_progress', 'cancelled']);
  });
});

describe('closing and reopening', () => {
  let d: AppDB;
  beforeEach(() => {
    d = freshDb();
  });

  it('records the closing meeting and the status before closing', async () => {
    const { s, tasks } = await seed(d);
    const m = await createMeeting(s.id, TODAY, d);
    await setTaskStatus(tasks.blocked.id, 'done', TODAY, { meetingId: m.id }, d);
    expect(await d.tasks.get(tasks.blocked.id)).toMatchObject({ status: 'done', closedDate: TODAY, closedInMeetingId: m.id, statusBeforeClose: 'blocked' });
    // من «تم» لـ«ملغي»: نفس الاجتماع ونفس الحالة اللي قبل الإغلاق
    await setTaskStatus(tasks.blocked.id, 'cancelled', '2026-12-01', {}, d);
    expect(await d.tasks.get(tasks.blocked.id)).toMatchObject({ closedDate: TODAY, closedInMeetingId: m.id, statusBeforeClose: 'blocked' });
  });

  it('reopen returns to the last open status, keeps the number and the history, and logs an update', async () => {
    const { tasks } = await seed(d);
    const id = tasks.blocked.id;
    await addTaskUpdate(id, { text: 'تحديث قديم', nextAction: '', date: TODAY }, d);
    await setTaskStatus(id, 'done', TODAY, {}, d);
    const before = await listTaskUpdates(id, d);
    expect(await reopenTask(id, '2026-12-02', 'اتفتحت تاني', d)).toBe('blocked');
    const t = (await d.tasks.get(id))!;
    expect(t).toMatchObject({ status: 'blocked', code: tasks.blocked.code, number: tasks.blocked.number });
    expect(t.closedDate).toBeUndefined();
    expect(t.closedInMeetingId).toBeUndefined();
    expect(t.statusBeforeClose).toBeUndefined();
    const after = await listTaskUpdates(id, d);
    expect(after).toHaveLength(before.length + 1);
    expect(after[0]).toMatchObject({ text: 'اتفتحت تاني', status: 'blocked', prevStatus: 'done', date: '2026-12-02' });
    expect(after.slice(1).map((u) => u.id)).toEqual(before.map((u) => u.id));
  });

  it('reopen falls back to “in progress” when the previous status is unknown', async () => {
    const { tasks } = await seed(d);
    await d.tasks.update(tasks.done.id, { statusBeforeClose: undefined });
    expect(await reopenTask(tasks.done.id, TODAY, 'x', d)).toBe('in_progress');
  });

  it('home counters and the overdue count ignore export settings', async () => {
    const { s } = await seed(d);
    const before = [(await listSeriesSummaries(TODAY, d))[0], (await computeAlerts(TODAY, d)).overdue];
    await setSeriesExportStatuses(s.id, ['done', 'cancelled'], d);
    const after = [(await listSeriesSummaries(TODAY, d))[0], (await computeAlerts(TODAY, d)).overdue];
    expect(after[0]).toMatchObject({ openTasks: 3, overdueTasks: 1 });
    expect(after[1]).toBe(1);
    expect({ ...(after[0] as object), series: undefined }).toEqual({ ...(before[0] as object), series: undefined });
  });
});

describe('migration to schema 2', () => {
  it('upgrades a v1 database with data (defaults, closing meeting only when clear)', async () => {
    const name = freshDbName();
    const old = new AppDB(name, 1);
    await old.open();
    // صفوف بشكل نسخة 1 (من غير الحقول الجديدة)
    await old.series.add({ id: 's', name: 'قديمة', taskPrefix: 'O', recurrence: { kind: 'weekly' }, memberIds: [], defaultTopics: [], colors: { primary: '#000000', secondary: '#111111' }, sections: { decisions: true, newTasks: true, register: false, signatures: true }, registerName: '', taskCounter: 3, meetingCounter: 1, archived: false, createdAt: 1, updatedAt: 1 } as never);
    const task = (id: string, status: TaskStatus) => ({ id, seriesId: 's', number: 1, code: id, topic: '', description: id, ownerId: null, createdDate: '2026-01-01', priority: 'medium', status, closedDate: '2026-02-01', createdAt: 1, updatedAt: 1 });
    await old.tasks.bulkAdd([task('clear', 'done'), task('noMeeting', 'cancelled'), task('noLog', 'done'), task('open', 'in_progress')] as never);
    await old.taskUpdates.bulkAdd([
      { id: 'u1', taskId: 'clear', meetingId: 'm1', text: '', nextAction: '', date: '2026-02-01', status: 'done', prevStatus: 'blocked', createdAt: 5 },
      { id: 'u2', taskId: 'noMeeting', text: '', nextAction: '', date: '2026-02-01', status: 'cancelled', prevStatus: 'not_started', createdAt: 5 },
      { id: 'u3', taskId: 'noLog', text: 'نتيجة', nextAction: '', date: '2026-02-01', createdAt: 5 },
    ] as never);
    old.close();

    const up = new AppDB(name);
    await up.open();
    expect(up.verno).toBeGreaterThanOrEqual(2);
    expect((await up.series.get('s'))!.exportSettings).toEqual({ visibleStatuses: ['not_started', 'in_progress', 'blocked'] });
    expect(await up.tasks.get('clear')).toMatchObject({ closedInMeetingId: 'm1', statusBeforeClose: 'blocked' });
    const noMeeting = (await up.tasks.get('noMeeting'))!;
    expect(noMeeting.closedInMeetingId).toBeUndefined();
    expect(noMeeting.statusBeforeClose).toBe('not_started');
    const noLog = (await up.tasks.get('noLog'))!;
    expect(noLog.closedInMeetingId).toBeUndefined();
    expect(noLog.statusBeforeClose).toBeUndefined();
    expect((await up.tasks.get('open'))!.closedInMeetingId).toBeUndefined();
    expect(await up.taskUpdates.count()).toBe(3);
    up.close();
  });

  it('restores an old (schema 1) backup with the default export setting', async () => {
    const d = freshDb();
    const backup: BackupFile = {
      format: BACKUP_FORMAT,
      schemaVersion: 1,
      appVersion: '1.7.0',
      exportedAt: '2026-11-01T00:00:00Z',
      tables: {
        org: [],
        people: [],
        series: [{ id: 's', name: 'قديمة', taskPrefix: 'O', recurrence: { kind: 'weekly' }, memberIds: [], defaultTopics: [], colors: { primary: '#000000', secondary: '#111111' }, sections: { decisions: true, newTasks: true, register: false, signatures: true }, registerName: '', taskCounter: 0, meetingCounter: 0, archived: false, createdAt: 1, updatedAt: 1 }],
        meetings: [],
        attendance: [],
        tasks: [],
        taskUpdates: [],
        decisions: [],
        registerItems: [],
        settings: [],
      },
    };
    await restoreBackup(backup, d);
    expect((await d.series.get('s'))!.exportSettings.visibleStatuses).toEqual(['not_started', 'in_progress', 'blocked']);
  });

  it('series file carries the setting; old series files get the default', async () => {
    const d = freshDb();
    const s = await createSeries({ ...emptySeriesDraft(), name: 'س', taskPrefix: 'S', exportSettings: { visibleStatuses: ['in_progress', 'done'] } }, d);
    const file = await exportSeriesFile(s.id, d);
    expect(file.series.exportSettings).toEqual({ visibleStatuses: ['in_progress', 'done'] });
    const d2 = freshDb();
    expect((await importSeriesFile(file, d2)).series.exportSettings.visibleStatuses).toEqual(['in_progress', 'done']);
    const { exportSettings: _x, ...oldSeries } = file.series;
    const imported = await importSeriesFile({ ...file, series: oldSeries }, d2);
    expect(imported.series.exportSettings.visibleStatuses).toEqual(['not_started', 'in_progress', 'blocked']);
  });
});
