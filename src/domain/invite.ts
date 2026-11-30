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
