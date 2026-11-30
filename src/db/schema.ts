// قاعدة البيانات ونظام الترقية (migrations).
//
// قواعد إضافة نسخة جديدة:
// 1. ضيف عنصر جديد في آخر SCHEMA_VERSIONS برقم أكبر. متعدّلش نسخة قديمة أبداً.
// 2. لو فيه تحويل بيانات، اكتبه في upgrade، وخلّيه يحافظ على كل البيانات القديمة.
// 3. ضيف اختبار في tests/migrations.test.ts: افتح على النسخة القديمة، ضيف بيانات، افتح على الجديدة، اتأكد إنها سليمة.
import Dexie, { type EntityTable, type Transaction } from 'dexie';
import { DEFAULT_VISIBLE_STATUSES } from '../domain/exportStatuses';
import type {
  Attendance,
  Decision,
  Meeting,
  Org,
  Person,
  RegisterItem,
  Series,
  SettingRow,
  Task,
  TaskUpdate,
} from './types';

export interface SchemaVersion {
  version: number;
  stores: Record<string, string | null>;
  upgrade?: (tx: Transaction) => Promise<void> | void;
}

export const SCHEMA_VERSIONS: SchemaVersion[] = [
  {
    version: 1,
    stores: {
      org: 'id',
      people: 'id, name',
      series: 'id, name',
      meetings: 'id, seriesId, [seriesId+number], date',
      attendance: 'id, meetingId, personId',
      tasks: 'id, seriesId, ownerId, status, meetingId, [seriesId+number]',
      taskUpdates: 'id, taskId, meetingId',
      decisions: 'id, meetingId, taskId',
      registerItems: 'id, seriesId, meetingId',
      settings: 'key',
    },
  },
  {
    // v1.8.0: إعدادات تصدير المتابعة، والاجتماع اللي المهمة اتقفلت فيه، وآخر حالة قبل الإغلاق
    version: 2,
    stores: {
      org: 'id',
      people: 'id, name',
      series: 'id, name',
      meetings: 'id, seriesId, [seriesId+number], date',
      attendance: 'id, meetingId, personId',
      tasks: 'id, seriesId, ownerId, status, meetingId, [seriesId+number]',
      taskUpdates: 'id, taskId, meetingId',
      decisions: 'id, meetingId, taskId',
      registerItems: 'id, seriesId, meetingId',
      settings: 'key',
    },
    upgrade: upgradeToV2,
  },
  {
    // v1.10.0: خانة الموبايل في دليل الأشخاص
    version: 3,
    stores: {
      org: 'id',
      people: 'id, name',
      series: 'id, name',
      meetings: 'id, seriesId, [seriesId+number], date',
      attendance: 'id, meetingId, personId',
      tasks: 'id, seriesId, ownerId, status, meetingId, [seriesId+number]',
      taskUpdates: 'id, taskId, meetingId',
      decisions: 'id, meetingId, taskId',
      registerItems: 'id, seriesId, meetingId',
      settings: 'key',
    },
    upgrade: async (tx) => {
      await tx
        .table('people')
        .toCollection()
        .modify((p: { phone?: string }) => {
          if (typeof p.phone !== 'string') p.phone = '';
        });
    },
  },
];

/**
 * v1 → v2:
 * - كل سلسلة من غير إعداد تصدير بتاخد الافتراضي.
 * - المهام المقفولة: الاجتماع وآخر حالة قبل الإغلاق من آخر تحديث غيّر الحالة للحالة الحالية.
 *   لو مش واضح (مفيش تحديث كده، أو من غير اجتماع) بيفضل فاضي — مفيش تخمين.
 */
async function upgradeToV2(tx: Transaction): Promise<void> {
  await tx
    .table('series')
    .toCollection()
    .modify((s: { exportSettings?: { visibleStatuses?: unknown[] } }) => {
      if (!s.exportSettings?.visibleStatuses?.length) s.exportSettings = { visibleStatuses: [...DEFAULT_VISIBLE_STATUSES] };
    });
  const updates = (await tx.table('taskUpdates').toArray()) as TaskUpdate[];
  const byTask = new Map<string, TaskUpdate[]>();
  for (const u of updates) {
    if (!u.status) continue;
    if (!byTask.has(u.taskId)) byTask.set(u.taskId, []);
    byTask.get(u.taskId)!.push(u);
  }
  await tx
    .table('tasks')
    .toCollection()
    .modify((task: Task) => {
      if (task.status !== 'done' && task.status !== 'cancelled') return;
      const last = (byTask.get(task.id) ?? []).sort((a, b) => b.createdAt - a.createdAt)[0];
      if (!last || last.status !== task.status) return;
      if (last.meetingId) task.closedInMeetingId = last.meetingId;
      if (last.prevStatus && last.prevStatus !== 'done' && last.prevStatus !== 'cancelled') task.statusBeforeClose = last.prevStatus;
    });
}

export const LATEST_VERSION = SCHEMA_VERSIONS[SCHEMA_VERSIONS.length - 1].version;
export const DB_NAME = 'meeting-minutes';

export class AppDB extends Dexie {
  org!: EntityTable<Org, 'id'>;
  people!: EntityTable<Person, 'id'>;
  series!: EntityTable<Series, 'id'>;
  meetings!: EntityTable<Meeting, 'id'>;
  attendance!: EntityTable<Attendance, 'id'>;
  tasks!: EntityTable<Task, 'id'>;
  taskUpdates!: EntityTable<TaskUpdate, 'id'>;
  decisions!: EntityTable<Decision, 'id'>;
  registerItems!: EntityTable<RegisterItem, 'id'>;
  settings!: EntityTable<SettingRow, 'key'>;

  /** upTo: للاختبارات فقط — فتح القاعدة على نسخة قديمة. */
  constructor(name = DB_NAME, upTo = LATEST_VERSION) {
    super(name);
    for (const v of SCHEMA_VERSIONS) {
      if (v.version > upTo) break;
      const s = this.version(v.version).stores(v.stores);
      if (v.upgrade) s.upgrade(v.upgrade);
    }
  }
}

export const db = new AppDB();

export function newId(): string {
  return crypto.randomUUID();
}
