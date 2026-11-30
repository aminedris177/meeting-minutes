// ملفات التقويم (.ics — RFC 5545): الاجتماعات المتكررة لسلسلة، ومواعيد المهام.
// التقويم (آيفون/جوجل/Outlook) هو اللي بيبعت التذكير في معاده — من غير سيرفر وحتى والتطبيق مقفول.
// الوقت بالمنطقة الزمنية المختارة في الإعدادات (TZID + VTIMEZONE)؛ مواعيد المهام أيام كاملة من غير وقت.
import type { Recurrence } from '../db/types';
import { addDays, parseISODate, type ISODate } from '../lib/dates';

export type ReminderKey = 'none' | '15m' | '1h' | '1d' | '1d1h';

export interface MeetingCalendarOptions {
  /** "HH:MM" */
  time: string;
  durationMin: number;
  reminder: ReminderKey;
}

export const DEFAULT_CAL_OPTIONS: MeetingCalendarOptions = { time: '10:00', durationMin: 60, reminder: '1d1h' };

// ===== المناطق الزمنية المتاحة (دلوقتي القاهرة بس) =====

export const DEFAULT_TZ = 'Africa/Cairo';

/**
 * تعريف VTIMEZONE لكل منطقة متاحة. مصر: +2، والتوقيت الصيفي +3 من آخر جمعة في أبريل (00:00)
 * لآخر خميس في أكتوبر (نهاية اليوم) — نفس تعريف Windows «Egypt Standard Time».
 */
export const TIMEZONES: Record<string, string[]> = {
  'Africa/Cairo': [
    'BEGIN:VTIMEZONE',
    'TZID:Africa/Cairo',
    'BEGIN:STANDARD',
    'DTSTART:19701029T235959',
    'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1TH',
    'TZOFFSETFROM:+0300',
    'TZOFFSETTO:+0200',
    'TZNAME:EET',
    'END:STANDARD',
    'BEGIN:DAYLIGHT',
    'DTSTART:19700424T000000',
    'RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=-1FR',
    'TZOFFSETFROM:+0200',
    'TZOFFSETTO:+0300',
    'TZNAME:EEST',
    'END:DAYLIGHT',
    'END:VTIMEZONE',
  ],
};

export function knownTz(tz: string | undefined): string {
  return tz && TIMEZONES[tz] ? tz : DEFAULT_TZ;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const CRLF = '\r\n';

/** هروب النصوص حسب RFC 5545: \ ; , وسطر جديد */
export function icsEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
}

/** طي السطور على 75 بايت (UTF-8) من غير ما نقطع حرف عربي في النص. */
export function foldLine(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const parts: string[] = [];
  let cur = '';
  let curBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (curBytes + b > limit) {
      parts.push(cur);
      cur = '';
      curBytes = 0;
      limit = 74; // السطر المكمّل بيبدأ بمسافة
    }
    cur += ch;
    curBytes += b;
  }
  parts.push(cur);
  return parts.join(`${CRLF} `);
}

function dateTime(date: ISODate, time: string): string {
  const [y, m, d] = date.split('-');
  const [hh, mm] = time.split(':');
  return `${y}${m}${d}T${pad(Number(hh))}${pad(Number(mm))}00`;
}

function addMinutes(date: ISODate, time: string, minutes: number): string {
  const d = parseISODate(date);
  const [hh, mm] = time.split(':').map(Number);
  d.setHours(hh, mm + minutes, 0, 0);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
}

const dateOnly = (date: ISODate) => date.replace(/-/g, '');

function stampUtc(now: Date): string {
  return `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}T${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}Z`;
}

export function rrule(r: Recurrence): string {
  switch (r.kind) {
    case 'weekly':
      return 'FREQ=WEEKLY;INTERVAL=1';
    case 'biweekly':
      return 'FREQ=WEEKLY;INTERVAL=2';
    case 'monthly':
      return 'FREQ=MONTHLY;INTERVAL=1';
    case 'custom':
      return `FREQ=DAILY;INTERVAL=${r.everyDays ?? 1}`;
  }
}

function alarms(reminder: ReminderKey, text: string): string[] {
  const triggers: Record<ReminderKey, string[]> = {
    none: [],
    '15m': ['-PT15M'],
    '1h': ['-PT1H'],
    '1d': ['-P1D'],
    '1d1h': ['-P1D', '-PT1H'],
  };
  return triggers[reminder].flatMap((tr) => ['BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${icsEscape(text)}`, `TRIGGER:${tr}`, 'END:VALARM']);
}

function wrap(lines: string[], calName: string, method: 'PUBLISH' | 'REQUEST' = 'PUBLISH', tz?: string): string {
  return (
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//meeting-minutes//PWA//AR',
      'CALSCALE:GREGORIAN',
      `METHOD:${method}`,
      `X-WR-CALNAME:${icsEscape(calName)}`,
      ...(tz ? TIMEZONES[tz] : []),
      ...lines,
      'END:VCALENDAR',
    ]
      .map(foldLine)
      .join(CRLF) + CRLF
  );
}

export interface SeriesEventInput {
  seriesId: string;
  seriesName: string;
  /** أول اجتماع في الحدث المتكرر (الاجتماع القادم) */
  start: ISODate;
  recurrence: Recurrence;
  description: string;
  /** بيزيد مع كل تعديل — علشان Outlook يحدّث الحدث بدل ما يكرره */
  sequence: number;
}

/** حدث متكرر واحد لاجتماعات السلسلة (بالتذكير المختار)، بالمنطقة الزمنية. */
export function seriesMeetingsIcs(e: SeriesEventInput, opt: MeetingCalendarOptions, now = new Date(), timeZone: string = DEFAULT_TZ): string {
  const tz = knownTz(timeZone);
  return wrap(
    [
      'BEGIN:VEVENT',
      `UID:series-${e.seriesId}@meeting-minutes`,
      `DTSTAMP:${stampUtc(now)}`,
      `SEQUENCE:${e.sequence}`,
      `DTSTART;TZID=${tz}:${dateTime(e.start, opt.time)}`,
      `DTEND;TZID=${tz}:${addMinutes(e.start, opt.time, opt.durationMin)}`,
      `RRULE:${rrule(e.recurrence)}`,
      `SUMMARY:${icsEscape(e.seriesName)}`,
      `DESCRIPTION:${icsEscape(e.description)}`,
      ...alarms(opt.reminder, e.seriesName),
      'END:VEVENT',
    ],
    e.seriesName,
    'PUBLISH',
    tz,
  );
}

// ===== دعوة الاجتماع القادم (METHOD:REQUEST) =====

export interface InvitePerson {
  name: string;
  email: string;
}

export interface MeetingInviteInput {
  /** ثابت لكل اجتماع — الإرسال التاني بيحدّث نفس الحدث */
  uid: string;
  /** بيزيد مع كل إرسال */
  sequence: number;
  date: ISODate;
  /** "HH:MM" */
  time: string;
  durationMin: number;
  timeZone: string;
  summary: string;
  description: string;
  organizer: InvitePerson;
  attendees: InvitePerson[];
}

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;
export function isValidEmail(e: string | undefined): e is string {
  return !!e && EMAIL_RE.test(e.trim());
}

/** CN بين علامتين تنصيص (علشان الفاصلة و; و:)، من غير علامات تنصيص جوه الاسم. */
function cn(name: string): string {
  return `"${name.replace(/["\r\n]/g, ' ').trim()}"`;
}

/**
 * الحاضرين: اللي ليهم إيميل صحيح بس، من غير تكرار، ومن غير المنظم نفسه.
 * بيرجع كمان اللي اتشالوا علشان ملهمش إيميل (للتنبيه).
 */
export function inviteAttendees(people: { name: string; email?: string }[], organizerEmail: string): { attendees: InvitePerson[]; missing: string[] } {
  const seen = new Set([organizerEmail.trim().toLowerCase()]);
  const attendees: InvitePerson[] = [];
  const missing: string[] = [];
  for (const p of people) {
    const email = p.email?.trim() ?? '';
    if (!isValidEmail(email)) {
      missing.push(p.name);
      continue;
    }
    if (seen.has(email.toLowerCase())) continue;
    seen.add(email.toLowerCase());
    attendees.push({ name: p.name, email });
  }
  return { attendees, missing };
}

/** حدث واحد (مش متكرر) للاجتماع القادم، كدعوة: ORGANIZER وATTENDEE، من غير تذكير (المستلم بيحدده). */
export function meetingInviteIcs(e: MeetingInviteInput, now = new Date()): string {
  const tz = knownTz(e.timeZone);
  return wrap(
    [
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTAMP:${stampUtc(now)}`,
      `SEQUENCE:${e.sequence}`,
      `DTSTART;TZID=${tz}:${dateTime(e.date, e.time)}`,
      `DTEND;TZID=${tz}:${addMinutes(e.date, e.time, e.durationMin)}`,
      `SUMMARY:${icsEscape(e.summary)}`,
      `DESCRIPTION:${icsEscape(e.description)}`,
      `ORGANIZER;CN=${cn(e.organizer.name)}:mailto:${e.organizer.email.trim()}`,
      ...e.attendees.map((a) => `ATTENDEE;CN=${cn(a.name)};ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${a.email}`),
      'STATUS:CONFIRMED',
      'TRANSP:OPAQUE',
      'END:VEVENT',
    ],
    e.summary,
    'REQUEST',
    tz,
  );
}

export interface TaskEventInput {
  id: string;
  code: string;
  description: string;
  owner: string;
  target: ISODate;
  sequence: number;
}

/**
 * مواعيد المهام: حدث يوم كامل لكل مهمة في يوم الاستحقاق،
 * بتذكير الساعة 9 الصبح في نفس اليوم (TRIGGER بعد بداية اليوم بـ 9 ساعات).
 */
export function taskDeadlinesIcs(calName: string, tasks: TaskEventInput[], now = new Date()): string {
  const lines = tasks.flatMap((t) => [
    'BEGIN:VEVENT',
    `UID:task-${t.id}@meeting-minutes`,
    `DTSTAMP:${stampUtc(now)}`,
    `SEQUENCE:${t.sequence}`,
    `DTSTART;VALUE=DATE:${dateOnly(t.target)}`,
    `DTEND;VALUE=DATE:${dateOnly(addDays(t.target, 1))}`,
    `SUMMARY:${icsEscape(`${t.code} · ${t.description}`)}`,
    `DESCRIPTION:${icsEscape(t.owner)}`,
    'TRANSP:TRANSPARENT',
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    `DESCRIPTION:${icsEscape(`${t.code} · ${t.description}`)}`,
    'TRIGGER;RELATED=START:PT9H',
    'END:VALARM',
    'END:VEVENT',
  ]);
  return wrap(lines, calName);
}
