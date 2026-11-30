// v1.9.0: «دعوة الاجتماع القادم» (.ics METHOD:REQUEST) — الصيغة، تقسيم السطور، العربي، والحاضرين.
import { describe, expect, it } from 'vitest';
import { exportBackup } from '../src/db/backup';
import { createMeeting } from '../src/db/repos/meetings';
import { addPerson } from '../src/db/repos/people';
import { createSeries } from '../src/db/repos/series';
import { addTaskUpdate, createTask, setTaskStatus } from '../src/db/repos/tasks';
import { inviteDescription, inviteMailBody, MAIL_BODY_MAX, mailtoHref, type InviteLabels } from '../src/domain/invite';
import { emptySeriesDraft } from '../src/domain/series';
import { foldLine, inviteAttendees, meetingInviteIcs, type MeetingInviteInput } from '../src/export/ics';
import { buildInviteFile, buildInviteMail, inviteUid, loadInviteData, saveOrganizer } from '../src/export/invite';
import { freshDb } from './helpers';

const now = new Date('2026-12-01T08:00:00Z');
const unfold = (s: string) => s.replace(/\r\n /g, '');
const RLM = '‏';
const LRM = '‎';
const strip = (s: string) => s.replace(/[‎‏]/g, '');

const base: MeetingInviteInput = {
  uid: 'invite-m1@meeting-minutes',
  sequence: 7,
  date: '2026-12-08',
  time: '10:30',
  durationMin: 90,
  timeZone: 'Africa/Cairo',
  summary: 'اجتماع الجودة — الاجتماع 5',
  description: 'المهام المفتوحة:\nسطر تاني',
  organizer: { name: 'م/ منظم, تجريبي', email: 'organizer@example.com' },
  attendees: [
    { name: 'شخص أول', email: 'one@example.com' },
    { name: 'Second; Person', email: 'two@example.com' },
  ],
};

describe('meeting invite .ics', () => {
  it('is a REQUEST with organizer, attendees, a fixed UID and Cairo time zone, and no reminder', () => {
    const ics = meetingInviteIcs(base, now);
    const u = unfold(ics);
    expect(ics.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(ics.split('\r\n').every((l, i, a) => i === a.length - 1 || !l.includes('\n'))).toBe(true);
    expect(u).toContain('METHOD:REQUEST');
    expect(u).toContain('UID:invite-m1@meeting-minutes');
    expect(u).toContain('SEQUENCE:7');
    expect(u).toContain('BEGIN:VTIMEZONE\r\nTZID:Africa/Cairo');
    expect(u).toContain('RRULE:FREQ=YEARLY;BYMONTH=4;BYDAY=-1FR');
    expect(u).toContain('DTSTART;TZID=Africa/Cairo:20261208T103000');
    expect(u).toContain('DTEND;TZID=Africa/Cairo:20261208T120000');
    expect(u).not.toContain('RRULE:FREQ=WEEKLY'); // حدث واحد مش متكرر
    expect(u).toContain('ORGANIZER;CN="م/ منظم, تجريبي":mailto:organizer@example.com');
    expect(u).toContain('ATTENDEE;CN="شخص أول";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:one@example.com');
    expect(u).toContain('ATTENDEE;CN="Second; Person";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:two@example.com');
    expect(u).not.toContain('VALARM');
    expect(u).toContain('DESCRIPTION:المهام المفتوحة:\\nسطر تاني');
  });

  it('folds long Arabic lines at 75 bytes without breaking characters', () => {
    const long = 'وصف طويل جداً للمهمة بالعربي '.repeat(20);
    const ics = meetingInviteIcs({ ...base, description: long }, now);
    const enc = new TextEncoder();
    for (const line of ics.split('\r\n')) expect(enc.encode(line).length).toBeLessThanOrEqual(75);
    // بعد فك الطي: نفس النص بالظبط
    expect(unfold(ics)).toContain(`DESCRIPTION:${long}`);
    expect(new TextDecoder('utf-8', { fatal: true }).decode(enc.encode(ics))).toBe(ics);
    expect(foldLine('ع'.repeat(100)).split('\r\n ').join('')).toBe('ع'.repeat(100));
  });

  it('drops people without a (valid) email, the organizer and duplicates', () => {
    const { attendees, missing } = inviteAttendees(
      [
        { name: 'أ', email: 'a@example.com' },
        { name: 'ب', email: '' },
        { name: 'ج' },
        { name: 'د', email: 'not-an-email' },
        { name: 'أنا', email: 'Organizer@Example.com' },
        { name: 'أ تاني', email: 'A@example.com' },
      ],
      'organizer@example.com',
    );
    expect(attendees).toEqual([{ name: 'أ', email: 'a@example.com' }]);
    expect(missing).toEqual(['ب', 'ج', 'د']);
  });
});

describe('invite description', () => {
  const L: InviteLabels = { title: 'المهام المفتوحة:', none: 'مفيش', needed: 'المطلوب', due: 'الموعد', noDate: 'من غير موعد', unassigned: 'يُحدَّد', formatDate: (d) => d.split('-').reverse().join('/') };
  const owners = new Map([
    ['p1', 'ألف تجريبي'],
    ['p2', 'باسم تجريبي'],
    ['p3', 'شخص من غير مهام'],
  ]);
  const tasks = [
    { code: 'Q-01', description: 'مهمة لباسم في الميعاد', status: 'in_progress' as const, targetDate: '2026-12-20', ownerId: 'p2' },
    { code: 'Q-02', description: 'مهمة متأخرة لباسم', status: 'not_started' as const, targetDate: '2026-11-20', ownerId: 'p2', nextAction: 'عرض الخطة' },
    { code: 'Q-03', description: 'مهمة لألف', status: 'blocked' as const, ownerId: 'p1' },
    { code: 'Q-04', description: 'من غير مسؤول', status: 'not_started' as const, ownerId: null },
    { code: 'Q-05', description: 'مقفولة', status: 'done' as const, ownerId: 'p3' },
    { code: 'Q-06', description: 'ط'.repeat(120), status: 'not_started' as const, ownerId: 'p1', targetDate: '2026-12-31' },
  ];

  it('groups by owner: late owners first, late tasks first with a mark, unassigned last; owners without open tasks are skipped', () => {
    const text = inviteDescription(tasks, owners, '2026-12-01', L, true);
    const lines = text.split('\n');
    expect(lines.every((l) => !l || l.startsWith(RLM))).toBe(true);
    const plain = lines.map(strip);
    expect(plain[0]).toBe('المهام المفتوحة:');
    const heads = plain.filter((l) => /\(\d+\)$/.test(l));
    expect(heads).toEqual(['باسم تجريبي (2)', 'ألف تجريبي (2)', 'يُحدَّد (1)']);
    expect(text).not.toContain('شخص من غير مهام');
    expect(text).not.toContain('Q-05');
    const basem = plain.indexOf('باسم تجريبي (2)');
    expect(plain[basem + 1]).toBe('⚠️ Q-02 · مهمة متأخرة لباسم · المطلوب: عرض الخطة · الموعد: 20/11/2026');
    expect(plain[basem + 2]).toBe('• Q-01 · مهمة لباسم في الميعاد · الموعد: 20/12/2026');
    expect(text).toContain(`${LRM}Q-02${LRM}`);
    // الوصف المختصر
    expect(plain.find((l) => l.includes('Q-06'))).toContain('ط'.repeat(79) + '…');
    expect(plain.find((l) => l.includes('Q-03'))).toContain('الموعد: من غير موعد');
  });

  it('says so when nothing is open', () => {
    expect(strip(inviteDescription([], owners, '2026-12-01', L, true))).toBe('مفيش');
  });
});

describe('invite file from the database', () => {
  it('uses series members with emails, the latest “needed for next meeting”, and a stable UID', async () => {
    const d = freshDb();
    const p1 = await addPerson({ name: 'شخص أول', title: '', position: '', email: 'one@example.com' }, d);
    const p2 = await addPerson({ name: 'شخص تاني', title: '', position: '', email: '' }, d);
    const s = await createSeries({ ...emptySeriesDraft(), name: 'الجودة', taskPrefix: 'Q', memberIds: [p1.id, p2.id] }, d);
    const m = await createMeeting(s.id, '2026-12-01', d);
    await d.meetings.update(m.id, { nextDate: '2026-12-08' });
    const task = await createTask({ seriesId: s.id, description: 'مهمة', topic: '', ownerId: p1.id, createdDate: '2026-11-01', targetDate: '2026-11-15', priority: 'medium' }, d);
    await addTaskUpdate(task.id, { text: 'تحديث', nextAction: 'المطلوب الجديد', date: '2026-12-01' }, d);
    const closed = await createTask({ seriesId: s.id, description: 'مقفولة', topic: '', ownerId: p2.id, createdDate: '2026-11-01', priority: 'medium' }, d);
    await setTaskStatus(closed.id, 'done', '2026-12-01', {}, d);

    expect(buildInviteFile((await loadInviteData(m.id, d))!, { time: '10:00', durationMin: 60 }, '2026-12-01', now)).toBeNull(); // من غير إيميل منظم
    await saveOrganizer('', 'me@example.com', d);
    const data = (await loadInviteData(m.id, d))!;
    const a = buildInviteFile(data, { time: '10:00', durationMin: 60 }, '2026-12-01', now)!;
    const b = buildInviteFile(data, { time: '11:00', durationMin: 60 }, '2026-12-01', new Date(now.getTime() + 60_000))!;
    expect(a.attendees).toEqual([{ name: 'شخص أول', email: 'one@example.com' }]);
    expect(a.missing).toEqual(['شخص تاني']);
    const ua = unfold(a.text);
    const ub = unfold(b.text);
    expect(ua).toContain(`UID:${inviteUid(m.id)}`);
    expect(ub).toContain(`UID:${inviteUid(m.id)}`);
    const seq = (x: string) => Number(/SEQUENCE:(\d+)/.exec(x)![1]);
    expect(seq(ub)).toBeGreaterThan(seq(ua));
    expect(strip(ua)).toContain('المطلوب: المطلوب الجديد');
    expect(ua).not.toContain('مقفولة');
    expect(ua).toContain('SUMMARY:الجودة — الاجتماع 2');
    expect(ua).toContain('ORGANIZER;CN="me@example.com":mailto:me@example.com'); // من غير اسم ولا جهة
    expect(a.fileName).toBe('دعوة_الجودة_2026-12-08.ics');
  });

  it('organizer and time zone are part of the backup', async () => {
    const d = freshDb();
    await saveOrganizer('اسم تجريبي', 'me@example.com', d);
    await d.settings.put({ key: 'timeZone', value: 'Africa/Cairo' });
    const keys = ((await exportBackup('t', d)).tables.settings as { key: string }[]).map((r) => r.key);
    expect(keys).toEqual(expect.arrayContaining(['organizer', 'timeZone']));
  });
});

describe('invite email (mailto:)', () => {
  const L = {
    title: 'المهام المفتوحة:',
    none: 'مفيش مهام مفتوحة.',
    needed: 'المطلوب',
    due: 'الموعد',
    noDate: 'من غير موعد',
    unassigned: 'يُحدَّد',
    formatDate: (d: string) => d.split('-').reverse().join('/'),
    when: 'الميعاد: {date} الساعة {time} ({min} دقيقة)',
    attach: 'مرفق ملف الدعوة، افتحه علشان تضيف الميعاد لتقويمك.',
    owner: '{name}: {n} مهمة',
    ownerLate: '{name}: {n} مهمة، منها {late} متأخرة',
    total: 'المهام المفتوحة: {n}، منها {late} متأخرة',
  };
  const owners = new Map([
    ['p1', 'شخص أول'],
    ['p2', 'شخص تاني'],
  ]);
  const when = { date: '08/12/2026', time: '10:00', min: 60 };
  const task = (i: number, ownerId: string | null, targetDate?: string) => ({ code: `Q-${i}`, description: `مهمة رقم ${i} ` + 'وصف '.repeat(12), status: 'in_progress' as const, ownerId, targetDate });

  it('puts every attendee in “To”, an encoded Arabic subject and body with CRLF', () => {
    const href = mailtoHref(['one@example.com', 'two@example.com'], 'دعوة: الجودة — الاجتماع 5 — 08/12/2026 10:00', 'سطر أول\nسطر تاني');
    expect(href.startsWith('mailto:one@example.com,two@example.com?subject=')).toBe(true);
    const u = new URL(href);
    expect(u.searchParams.get('subject')).toBe('دعوة: الجودة — الاجتماع 5 — 08/12/2026 10:00');
    expect(u.searchParams.get('body')).toBe('سطر أول\r\nسطر تاني');
    expect(href).toContain('%0D%0A');
    expect(href).not.toMatch(/[\u0600-\u06FF]/); // العربي متشفّر
  });

  it('full body: the time, the same description as the invite, and the attachment line', () => {
    const { body, level } = inviteMailBody([task(1, 'p1', '2026-11-01'), task(2, 'p2')], owners, '2026-12-01', when, L, true);
    expect(level).toBe('full');
    const plain = strip(body);
    expect(plain.split('\n')[0]).toBe('الميعاد: 08/12/2026 الساعة 10:00 (60 دقيقة)');
    expect(plain).toContain('⚠️ Q-1');
    expect(plain).toContain('شخص تاني (1)');
    expect(plain.trim().endsWith('مرفق ملف الدعوة، افتحه علشان تضيف الميعاد لتقويمك.')).toBe(true);
  });

  it('shortens long bodies to a per-owner summary, then to the total; the limit is on the readable text', () => {
    const many = Array.from({ length: 40 }, (_, i) => task(i + 1, i % 2 ? 'p1' : 'p2', i % 3 ? undefined : '2026-11-01'));
    const s = inviteMailBody(many, owners, '2026-12-01', when, L, true);
    expect(s.level).toBe('summary');
    expect(s.body.length).toBeLessThanOrEqual(MAIL_BODY_MAX);
    const plain = strip(s.body);
    expect(plain).toContain('المهام المفتوحة: 40، منها 14 متأخرة');
    expect(plain).toMatch(/شخص (أول|تاني): 20 مهمة، منها 7 متأخرة/);
    expect(plain).toContain('مرفق ملف الدعوة');
    const t = inviteMailBody(many, owners, '2026-12-01', when, L, true, 120);
    expect(t.level).toBe('total');
    expect(strip(t.body)).toContain('المهام المفتوحة: 40');
    // الإيميلات كاملة حتى مع الملخص
    const to = Array.from({ length: 30 }, (_, i) => `person${i}@example.com`);
    const href = mailtoHref(to, 's', s.body);
    expect(href.split('?')[0]).toBe('mailto:' + to.join(','));
  });

  it('buildInviteMail uses the members with emails and the next meeting', async () => {
    const d = freshDb();
    const p1 = await addPerson({ name: 'شخص أول', title: '', position: '', email: 'one@example.com' }, d);
    const p2 = await addPerson({ name: 'شخص تاني', title: '', position: '', email: '' }, d);
    const s = await createSeries({ ...emptySeriesDraft(), name: 'الجودة', taskPrefix: 'Q', memberIds: [p1.id, p2.id] }, d);
    const m = await createMeeting(s.id, '2026-12-01', d);
    await d.meetings.update(m.id, { nextDate: '2026-12-08' });
    const mail = buildInviteMail((await loadInviteData(m.id, d))!, { time: '10:00', durationMin: 60 }, '2026-12-01')!;
    expect(mail.to).toEqual(['one@example.com']);
    expect(new URL(mail.href).searchParams.get('subject')).toBe('دعوة: الجودة — الاجتماع 2 — 08/12/2026 10:00');
  });
});
