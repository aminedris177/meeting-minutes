// «دعوة الاجتماع القادم»: تجميع البيانات (async) وبناء الملف (sync — علشان المشاركة تحصل في نفس اللمسة على الآيفون).
import { getSetting, setSetting, SETTING } from '../db/repos/settings';
import { displayName } from '../db/repos/people';
import { latestTextUpdate } from '../db/repos/tasks';
import { db, type AppDB } from '../db/schema';
import type { ID, Meeting, Series, TaskUpdate } from '../db/types';
import { isOpen } from '../domain/delay';
import { inviteDescription, inviteMailBody, mailtoHref, type InviteTask, type MailLevel } from '../domain/invite';
import { fmt, isRtl, t } from '../i18n';
import { formatDate, type ISODate } from '../lib/dates';
import { DEFAULT_CAL_OPTIONS, DEFAULT_TZ, inviteAttendees, knownTz, meetingInviteIcs, type InvitePerson } from './ics';
import { safeFileName } from './share';

/** إعدادات الدعوات (بتدخل في النسخة الاحتياطية) */
export interface InviteSettings {
  organizerName: string;
  organizerEmail: string;
  timeZone: string;
}

export async function getInviteSettings(d: AppDB = db): Promise<InviteSettings> {
  const [org, tz] = await Promise.all([
    getSetting<{ name?: string; email?: string }>(SETTING.organizer, d),
    getSetting<string>(SETTING.timeZone, d),
  ]);
  return { organizerName: org?.name ?? '', organizerEmail: org?.email ?? '', timeZone: knownTz(tz) };
}

export async function saveOrganizer(name: string, email: string, d: AppDB = db): Promise<void> {
  await setSetting(SETTING.organizer, { name: name.trim(), email: email.trim() }, d);
}

export async function saveTimeZone(tz: string, d: AppDB = db): Promise<void> {
  await setSetting(SETTING.timeZone, knownTz(tz), d);
}

export interface InviteData {
  meeting: Meeting;
  series: Series;
  orgName: string;
  settings: InviteSettings;
  /** أعضاء السلسلة الثابتين بالترتيب (الاسم المعروض والإيميل) */
  members: { name: string; email: string }[];
  tasks: InviteTask[];
  owners: Map<ID, string>;
}

export async function loadInviteData(meetingId: ID, d: AppDB = db): Promise<InviteData | null> {
  const meeting = await d.meetings.get(meetingId);
  if (!meeting) return null;
  const [series, org, settings, people, tasks] = await Promise.all([
    d.series.get(meeting.seriesId),
    d.org.get('org'),
    getInviteSettings(d),
    d.people.toArray(),
    d.tasks.where('seriesId').equals(meeting.seriesId).toArray(),
  ]);
  if (!series) return null;
  const pMap = new Map(people.map((p) => [p.id, p]));
  const open = tasks.filter(isOpen);
  const updates = open.length ? await d.taskUpdates.where('taskId').anyOf(open.map((x) => x.id)).toArray() : [];
  const byTask = new Map<ID, TaskUpdate[]>();
  for (const u of updates.sort((a, b) => b.createdAt - a.createdAt)) {
    if (!byTask.has(u.taskId)) byTask.set(u.taskId, []);
    byTask.get(u.taskId)!.push(u);
  }
  const owners = new Map<ID, string>();
  for (const x of open) if (x.ownerId && pMap.has(x.ownerId)) owners.set(x.ownerId, displayName(pMap.get(x.ownerId)!));
  return {
    meeting,
    series,
    orgName: org?.name ?? '',
    settings,
    members: series.memberIds.map((id) => pMap.get(id)).filter((p) => !!p).map((p) => ({ name: displayName(p!), email: p!.email ?? '' })),
    tasks: open.map((x) => ({ ...x, nextAction: latestTextUpdate(byTask.get(x.id) ?? [])?.nextAction })),
    owners,
  };
}

export interface InviteChoice {
  time: string;
  durationMin: number;
}

export interface InviteFile {
  text: string;
  fileName: string;
  attendees: InvitePerson[];
  /** أسماء أعضاء ملهمش إيميل */
  missing: string[];
}

export const inviteUid = (meetingId: ID) => `invite-${meetingId}@meeting-minutes`;

/** بيرجع null لو مفيش اجتماع قادم أو إيميل المنظم مش متسجل. */
export function buildInviteFile(data: InviteData, choice: InviteChoice, today: ISODate, now = new Date()): InviteFile | null {
  const date = data.meeting.nextDate;
  const email = data.settings.organizerEmail.trim();
  if (!date || !email) return null;
  const m = t().invite;
  const { attendees, missing } = inviteAttendees(data.members, email);
  const summary = `${data.series.name} — ${fmt(m.meetingN, { n: data.meeting.number + 1 })}`;
  const description = inviteDescription(
    data.tasks,
    data.owners,
    today,
    { title: m.descTitle, none: m.descNone, needed: m.needed, due: m.due, noDate: m.noDate, unassigned: t().task.unassigned, formatDate },
    isRtl(),
  );
  const text = meetingInviteIcs(
    {
      uid: inviteUid(data.meeting.id),
      // بيزيد مع كل إرسال (ثواني) — Outlook وGmail بيحدّثوا الحدث
      sequence: Math.floor(now.getTime() / 1000) - 1_700_000_000,
      date,
      time: choice.time,
      durationMin: choice.durationMin,
      timeZone: data.settings.timeZone || DEFAULT_TZ,
      summary,
      description,
      organizer: { name: data.settings.organizerName.trim() || data.orgName.trim() || email, email },
      attendees,
    },
    now,
  );
  return { text, fileName: `${safeFileName(`${m.filePrefix}_${data.series.name}_${date}`)}.ics`, attendees, missing };
}

/** الساعة والمدة المحفوظين في السلسلة (من «إضافة للتقويم») */
export function savedChoice(series: Series): InviteChoice {
  const c = series.calendar ?? DEFAULT_CAL_OPTIONS;
  return { time: c.time, durationMin: c.durationMin };
}

/** حفظ الساعة والمدة على السلسلة للمرة الجاية (التذكير زي ما هو) */
export async function rememberChoice(series: Series, choice: InviteChoice, d: AppDB = db): Promise<void> {
  const c = series.calendar ?? DEFAULT_CAL_OPTIONS;
  await d.series.update(series.id, { calendar: { ...c, time: choice.time, durationMin: choice.durationMin } });
}

/** إيميل جديد للحاضرين (mailto:) — العنوان، والنص (كامل أو ملخص لو طويل)، وكل الإيميلات في «إلى». */
export function buildInviteMail(data: InviteData, choice: InviteChoice, today: ISODate): { href: string; level: MailLevel; to: string[] } | null {
  const date = data.meeting.nextDate;
  if (!date) return null;
  const m = t().invite;
  const { attendees } = inviteAttendees(data.members, data.settings.organizerEmail || '');
  const to = attendees.map((a) => a.email);
  const when = `${formatDate(date)} ${choice.time}`;
  const subject = fmt(m.mailSubject, { series: data.series.name, n: data.meeting.number + 1, when });
  const { body, level } = inviteMailBody(
    data.tasks,
    data.owners,
    today,
    { date: formatDate(date), time: choice.time, min: choice.durationMin },
    {
      title: m.descTitle,
      none: m.descNone,
      needed: m.needed,
      due: m.due,
      noDate: m.noDate,
      unassigned: t().task.unassigned,
      formatDate,
      when: m.mailWhen,
      attach: m.mailAttach,
      owner: m.mailOwner,
      ownerLate: m.mailOwnerLate,
      total: m.mailTotal,
    },
    isRtl(),
  );
  return { href: mailtoHref(to, subject, body), level, to };
}
