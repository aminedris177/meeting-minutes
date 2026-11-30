// الأرشيف ← المهام المغلقة: فلتر بالسلسلة والحالة، والنتيجة وآخر تحديث وتاريخ الإغلاق، و«إعادة فتح».
// مفيش أي حاجة بتتمسح: الرقم وسجل التحديثات بيفضلوا زي ما هم.
import { useState } from 'preact/hooks';
import { EmptyState } from '../../components/Screen';
import { useLive } from '../../db/live';
import { displayName } from '../../db/repos/people';
import { latestTextUpdate, reopenTask } from '../../db/repos/tasks';
import { db } from '../../db/schema';
import type { Meeting, Person, Series, Task, TaskUpdate } from '../../db/types';
import { isOpen } from '../../domain/delay';
import { fmt, t } from '../../i18n';
import { formatDate, todayISO } from '../../lib/dates';

type StatusFilter = 'all' | 'done' | 'cancelled';

interface Props {
  tasks: Task[];
  series: Series[];
  people: Person[];
  meetings: Meeting[];
}

export function ClosedTasks({ tasks, series, people, meetings }: Props) {
  const a = t().archive;
  const st = t().task.statusesShort;
  const [seriesId, setSeriesId] = useState('all');
  const [status, setStatus] = useState<StatusFilter>('all');

  const closed = tasks.filter((x) => !isOpen(x)).sort((x, y) => (y.closedDate ?? '').localeCompare(x.closedDate ?? '') || y.updatedAt - x.updatedAt);
  const ids = closed.map((x) => x.id);
  // آخر تحديث لكل مهمة مغلقة
  const latest = useLive(async () => {
    const ups = await db.taskUpdates.where('taskId').anyOf(ids).toArray();
    const by = new Map<string, TaskUpdate[]>();
    for (const u of ups.sort((p, q) => q.createdAt - p.createdAt)) {
      if (!by.has(u.taskId)) by.set(u.taskId, []);
      by.get(u.taskId)!.push(u);
    }
    return new Map([...by].map(([k, list]) => [k, latestTextUpdate(list)]));
  }, [ids.join(',')]);

  if (!closed.length) return <EmptyState text={a.noClosed} />;

  const pMap = new Map(people.map((p) => [p.id, p]));
  const sMap = new Map(series.map((s) => [s.id, s]));
  const mMap = new Map(meetings.map((m) => [m.id, m]));
  const seriesWithClosed = series.filter((s) => closed.some((x) => x.seriesId === s.id));
  const shown = closed.filter((x) => (seriesId === 'all' || x.seriesId === seriesId) && (status === 'all' || x.status === status));
  const n = (s: StatusFilter) => closed.filter((x) => (seriesId === 'all' || x.seriesId === seriesId) && (s === 'all' || x.status === s)).length;

  const reopen = async (task: Task) => {
    const back = task.statusBeforeClose && isOpen({ status: task.statusBeforeClose }) ? task.statusBeforeClose : 'in_progress';
    if (!confirm(fmt(a.confirmReopen, { code: task.code, status: t().task.statuses[back] }))) return;
    await reopenTask(task.id, todayISO(), a.reopenedNote);
  };

  return (
    <>
      <div class="filter-row">
        <select aria-label={t().task.series} value={seriesId} onChange={(e) => setSeriesId(e.currentTarget.value)} class={seriesId !== 'all' ? 'active' : ''}>
          <option value="all">{t().followup.allSeries}</option>
          {seriesWithClosed.map((s) => (
            <option value={s.id}>{s.name}</option>
          ))}
        </select>
      </div>
      <div class="chips" role="tablist">
        {(['all', 'done', 'cancelled'] as const).map((s) => (
          <button type="button" role="tab" aria-selected={status === s} class={`chip ${status === s ? 'on' : ''}`} onClick={() => setStatus(s)}>
            {s === 'all' ? t().followup.filters.all : st[s]} <span class="chip-n">{n(s)}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <EmptyState text={a.noClosed} />
      ) : (
        <ul class="list card flush">
          {shown.map((x) => {
            const owner = x.ownerId ? pMap.get(x.ownerId) : undefined;
            const up = latest?.get(x.id);
            const closedIn = x.closedInMeetingId ? mMap.get(x.closedInMeetingId) : undefined;
            return (
              <li key={x.id} class="list-row closed-task">
                <a class="list-row" href={`#/task/${x.id}`}>
                  <span class="code" dir="ltr">
                    {x.code}
                  </span>
                  <span class="list-main">
                    <span class="list-title">{x.description}</span>
                    <span class="list-sub">
                      {sMap.get(x.seriesId)?.name} · {owner ? displayName(owner) : t().task.unassigned}
                      {x.closedDate && (
                        <>
                          {' · '}
                          {t().task.closedDate}: <span dir="ltr">{formatDate(x.closedDate)}</span>
                        </>
                      )}
                      {closedIn && <> · {fmt(a.closedIn, { n: closedIn.number })}</>}
                    </span>
                  </span>
                  <span class={`status s-${x.status}`}>{st[x.status]}</span>
                </a>
                {up && (
                  <p class="closed-latest">
                    <b>{a.latest}:</b> {up.text || up.nextAction}
                  </p>
                )}
                <div class="closed-actions">
                  <button class="btn ghost sm" onClick={() => void reopen(x)}>
                    {a.reopen}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
