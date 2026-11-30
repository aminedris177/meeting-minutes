// وصف دعوة الاجتماع القادم: المهام المفتوحة متجمّعة حسب المسؤول، والمتأخر الأول بعلامة.
// نص عادي (Outlook وGmail)، وفي العربي كل سطر بيبدأ بعلامة يمين-لشمال، والأكواد والتواريخ معزولة.
import type { ID, Task } from '../db/types';
import { compareTaskCodes } from './numbering';
import { delayDays, isOpen } from './delay';
import type { ISODate } from '../lib/dates';

const RLM = '‏';
const LRM = '‎';

export const INVITE_DESC_MAX = 80;

export interface InviteTask extends Pick<Task, 'code' | 'description' | 'status' | 'targetDate' | 'ownerId'> {
  /** «المطلوب للاجتماع القادم» من آخر تحديث */
  nextAction?: string;
}

export interface InviteLabels {
  title: string;
  none: string;
  needed: string;
  due: string;
  noDate: string;
  unassigned: string;
  formatDate: (d: ISODate) => string;
}

export function shorten(s: string, max = INVITE_DESC_MAX): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > max ? one.slice(0, max - 1).trimEnd() + '…' : one;
}

/**
 * المسؤولين اللي عندهم متأخر الأول، وبعدهم الباقيين أبجدياً، و«يُحدَّد» في الآخر.
 * جوه كل مسؤول: المتأخر الأول (الأكتر تأخير)، وبعده حسب الموعد. اللي ملوش مهام مفتوحة مش بيتكتب.
 */
export function inviteDescription(tasks: InviteTask[], ownerNames: Map<ID, string>, today: ISODate, L: InviteLabels, rtl: boolean): string {
  const ltr = (s: string) => (rtl ? LRM + s + LRM : s);
  const open = tasks.filter(isOpen);
  if (!open.length) return (rtl ? RLM : '') + L.none;

  const groups = new Map<string, InviteTask[]>();
  for (const t of open) {
    const key = t.ownerId && ownerNames.has(t.ownerId) ? t.ownerId : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(t);
  }
  const late = (list: InviteTask[]) => list.some((t) => delayDays(t, today) > 0);
  const order = [...groups.entries()].sort(([ka, a], [kb, b]) => {
    if (!ka !== !kb) return ka ? -1 : 1; // «يُحدَّد» في الآخر
    if (late(a) !== late(b)) return late(a) ? -1 : 1;
    return (ownerNames.get(ka) ?? '').localeCompare(ownerNames.get(kb) ?? '', 'ar');
  });

  const lines: string[] = [L.title];
  for (const [key, list] of order) {
    list.sort(
      (a, b) =>
        delayDays(b, today) - delayDays(a, today) ||
        (a.targetDate ?? '9999').localeCompare(b.targetDate ?? '9999') ||
        compareTaskCodes(a.code, b.code),
    );
    lines.push('', `${key ? ownerNames.get(key)! : L.unassigned} (${list.length})`);
    for (const t of list) {
      const parts = [`${delayDays(t, today) > 0 ? '⚠️' : '•'} ${ltr(t.code)}`, shorten(t.description)];
      if (t.nextAction?.trim()) parts.push(`${L.needed}: ${shorten(t.nextAction)}`);
      parts.push(`${L.due}: ${t.targetDate ? ltr(L.formatDate(t.targetDate)) : L.noDate}`);
      lines.push(parts.join(' · '));
    }
  }
  return lines.map((x) => (rtl && x ? RLM + x : x)).join('\n');
}

// ===== إيميل الدعوة (mailto:) =====

export interface InviteMailLabels {
  when: string; // «الميعاد: {date} {time} ({min} دقيقة)»
  attach: string;
  owner: string; // «{name}: {n} مهمة»
  ownerLate: string; // «{name}: {n} مهمة، منها {late} متأخرة»
  total: string; // «المهام المفتوحة: {n}، منها {late} متأخرة»
}

const fillIn = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k] ?? ''));

/** الحد الأقصى لنص الإيميل المقري (مش الرابط) — أطول من كده بيتقصّر لملخص. */
export const MAIL_BODY_MAX = 1800;

export type MailLevel = 'full' | 'summary' | 'total';

/**
 * نص إيميل الدعوة على 3 مستويات: كامل (نفس وصف الدعوة) ← ملخص بعدد المهام لكل مسؤول ← الإجمالي بس.
 * بياخد أول مستوى نصه في حدود max. الميعاد وسطر المرفق موجودين دايماً.
 */
export function inviteMailBody(
  tasks: InviteTask[],
  ownerNames: Map<ID, string>,
  today: ISODate,
  when: { date: string; time: string; min: number },
  L: InviteLabels & InviteMailLabels,
  rtl: boolean,
  max = MAIL_BODY_MAX,
): { body: string; level: MailLevel } {
  const mark = (x: string) => (rtl && x ? RLM + x : x);
  const ltr = (s: string) => (rtl ? LRM + s + LRM : s);
  const head = mark(fillIn(L.when, { date: ltr(when.date), time: ltr(when.time), min: when.min }));
  const tail = mark(L.attach);
  const open = tasks.filter(isOpen);
  const lateOf = (list: InviteTask[]) => list.filter((t) => delayDays(t, today) > 0).length;

  const full = [head, '', inviteDescription(tasks, ownerNames, today, L, rtl), '', tail].join('\n');
  // ملخص: سطر لكل مسؤول بنفس ترتيب الوصف
  const groups = new Map<string, InviteTask[]>();
  for (const t of open) {
    const key = t.ownerId && ownerNames.has(t.ownerId) ? t.ownerId : '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(t);
  }
  const ordered = [...groups.entries()].sort(([ka, a], [kb, b]) => {
    if (!ka !== !kb) return ka ? -1 : 1;
    if (!!lateOf(a) !== !!lateOf(b)) return lateOf(a) ? -1 : 1;
    return (ownerNames.get(ka) ?? '').localeCompare(ownerNames.get(kb) ?? '', 'ar');
  });
  const total = mark(fillIn(L.total, { n: open.length, late: lateOf(open) }));
  const summaryLines = ordered.map(([k, list]) => {
    const late = lateOf(list);
    return mark(fillIn(late ? L.ownerLate : L.owner, { name: k ? ownerNames.get(k)! : L.unassigned, n: list.length, late }));
  });
  const summary = [head, '', total, ...summaryLines, '', tail].join('\n');
  const totalOnly = [head, '', open.length ? total : mark(L.none), '', tail].join('\n');

  if (full.length <= max) return { body: full, level: 'full' };
  if (summary.length <= max) return { body: summary, level: 'summary' };
  return { body: totalOnly, level: 'total' };
}

/** رابط mailto: الإيميلات كاملة في «إلى» (مفصولة بفاصلة)، والعنوان والنص متشفّرين، والسطور CRLF. */
export function mailtoHref(to: string[], subject: string, body: string): string {
  const enc = (s: string) => encodeURIComponent(s.replace(/\r?\n/g, '\r\n'));
  return `mailto:${to.join(',')}?subject=${enc(subject)}&body=${enc(body)}`;
}
