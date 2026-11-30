// استيراد دليل الأشخاص (من Excel أو من «لصق قائمة» — نفس الكود):
// جدول ← ربط الأعمدة ← صفوف ← خطة (جديد / تحديث / تعارض / مرفوض / موجود من غير جديد).
// مفيش مسح لأي شخص، ومفيش تكرار.
import type { Person } from '../db/types';
import { cellText, countryForTz, toLatinDigits, isValidEmail, normalizeEmail, normalizePhone, type CountryDialing, type RawCell } from './contact';
import { nameKey, normalizeTitle, splitTitle, type Title } from './names';

export type PField = 'name' | 'title' | 'position' | 'email' | 'phone';
export const P_FIELDS: PField[] = ['name', 'title', 'position', 'email', 'phone'];
/** رقم العمود لكل خانة (undefined = مش موجود) */
export type ColumnMap = Partial<Record<PField, number>>;

const ALIASES: Record<PField, string[]> = {
  name: ['الاسم', 'اسم', 'الاسم بالكامل', 'الاسم الكامل', 'اسم الموظف', 'name', 'full name', 'fullname', 'employee', 'employee name'],
  title: ['اللقب', 'لقب', 'title', 'salutation', 'prefix'],
  position: ['المسمى', 'المسمى الوظيفي', 'المسمى/القسم', 'القسم', 'الوظيفة', 'الإدارة', 'الاداره', 'position', 'job title', 'job', 'department', 'dept', 'role'],
  email: ['الإيميل', 'الايميل', 'البريد', 'البريد الإلكتروني', 'البريد الالكتروني', 'ايميل', 'email', 'e-mail', 'mail', 'email address'],
  phone: ['الموبايل', 'موبايل', 'المحمول', 'التليفون', 'تليفون', 'الهاتف', 'هاتف', 'رقم الموبايل', 'رقم التليفون', 'mobile', 'phone', 'tel', 'telephone', 'cell', 'mobile number', 'phone number', 'whatsapp'],
};

const headerKey = (s: string) => nameKey(s.replace(/[:*()]/g, ' ')).replace(/\s*\/\s*/g, '/');
const ALIAS_KEYS: Record<PField, Set<string>> = Object.fromEntries(P_FIELDS.map((f) => [f, new Set(ALIASES[f].map(headerKey))])) as Record<PField, Set<string>>;

/** أول صف عناوين؟ بيرجع الربط لو لقى عمود الاسم (أو عمودين معروفين على الأقل). */
export function detectHeader(row: RawCell[]): ColumnMap | null {
  const map: ColumnMap = {};
  row.forEach((c, i) => {
    const k = headerKey(cellText(c));
    if (!k) return;
    for (const f of P_FIELDS) if (map[f] === undefined && ALIAS_KEYS[f].has(k)) map[f] = i;
  });
  const n = Object.keys(map).length;
  return map.name !== undefined || n >= 2 ? map : null;
}

const looksEmail = (s: string) => /@/.test(s) || /^mailto:/i.test(s);
const looksPhone = (s: string) => {
  const l = toLatinDigits(s);
  return /^[+\d\s\-().]+$/.test(l) && l.replace(/\D/g, '').length >= 8;
};

/** من غير عناوين (لصق): الأعمدة بتتعرف من المحتوى — @ إيميل، أرقام موبايل، وأول نص اسم وتاني نص قسم. */
export function guessByContent(rows: RawCell[][]): ColumnMap {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const map: ColumnMap = {};
  const texts: number[] = [];
  for (let i = 0; i < width; i++) {
    const vals = rows.map((r) => cellText(r[i])).filter(Boolean);
    if (!vals.length) continue;
    const share = (fn: (s: string) => boolean) => vals.filter(fn).length / vals.length;
    if (map.email === undefined && share(looksEmail) >= 0.5) map.email = i;
    else if (map.phone === undefined && share(looksPhone) >= 0.5) map.phone = i;
    else texts.push(i);
  }
  if (texts[0] !== undefined) map.name = texts[0];
  if (texts[1] !== undefined) map.position = texts[1];
  return map;
}

/** جدول ← ربط: أول صف لو عناوين، وإلا من المحتوى. */
export function autoMap(table: RawCell[][]): { map: ColumnMap; hasHeader: boolean } {
  const header = table.length ? detectHeader(table[0]) : null;
  return header ? { map: header, hasHeader: true } : { map: guessByContent(table), hasHeader: false };
}

/** ناتج read-excel-file (كل الشيتات [{sheet, data}] أو صفوف شيت واحد) ← صفوف أول شيت */
export function firstSheet(result: unknown): RawCell[][] {
  const arr = result as unknown[];
  if (!Array.isArray(arr) || !arr.length) return [];
  const first = arr[0] as { data?: RawCell[][] };
  return first && !Array.isArray(first) && Array.isArray(first.data) ? first.data : (arr as RawCell[][]);
}

/** نص ملصوق ← جدول (Tab بين الأعمدة) */
export function pastedTable(text: string): string[][] {
  return text.split(/\r?\n/).map((line) => line.split('\t'));
}

export interface ImportRow {
  /** رقم الصف في الملف (من 1) */
  line: number;
  name: string;
  title: Title | string;
  position: string;
  /** بعد التوحيد */
  email: string;
  /** الإيميل زي ما هو في الملف (لو غلط) */
  rawEmail: string;
  phone: string;
  /** الموبايل مش واضح — اتحفظ نظيف زي ما هو */
  phoneWarn: boolean;
}

// ترقيم أو نقط في أول الاسم: «1. » «2) » «- » «• » «١- »
const BULLET_RE = /^\s*(?:[-*•▪◦·]+|[0-9٠-٩]+\s*[.)\-:،])\s*/;

/** الصفوف من الجدول بالربط. الصفوف الفاضية تماماً بتتخطّى (مش بتتعد مرفوضة). */
export function tableRows(table: RawCell[][], map: ColumnMap, hasHeader: boolean, country: CountryDialing = countryForTz(undefined)): ImportRow[] {
  const out: ImportRow[] = [];
  table.forEach((r, i) => {
    if (hasHeader && i === 0) return;
    if (r.every((c) => !cellText(c))) return;
    const get = (f: PField) => (map[f] === undefined ? '' : cellText(r[map[f]!]));
    const rawName = get('name').replace(BULLET_RE, '');
    const split = splitTitle(rawName);
    const titleCell = get('title');
    const rawEmail = get('email');
    const ph = normalizePhone(map.phone === undefined ? '' : r[map.phone], country);
    out.push({
      line: i + 1,
      name: split.name,
      title: titleCell ? normalizeTitle(titleCell) : split.title,
      position: get('position'),
      email: normalizeEmail(rawEmail),
      rawEmail,
      phone: ph.phone,
      phoneWarn: !ph.ok,
    });
  });
  return out;
}

export type RejectReason = 'noName' | 'badEmail' | 'duplicate';
export interface Conflict {
  field: 'email' | 'phone';
  current: string;
  incoming: string;
}
export type PlanItem =
  | { kind: 'new'; row: ImportRow }
  | { kind: 'update'; row: ImportRow; person: Person; fills: Partial<Pick<Person, 'title' | 'position' | 'email' | 'phone'>> }
  | { kind: 'conflict'; row: ImportRow; person: Person; fills: Partial<Pick<Person, 'title' | 'position' | 'email' | 'phone'>>; conflicts: Conflict[] }
  | { kind: 'same'; row: ImportRow; person: Person }
  | { kind: 'rejected'; row: ImportRow; reason: RejectReason };

/** مفتاح الاسم من غير اللقب */
export const personKey = (name: string) => nameKey(splitTitle(name).name || name);

/** المطابقة: بالإيميل الأول، وبعدين بالاسم (من غير لقب، وبعد توحيد الحروف). */
export function planImport(rows: ImportRow[], existing: Person[]): PlanItem[] {
  const byEmail = new Map<string, Person>();
  const byName = new Map<string, Person>();
  for (const p of existing) {
    const e = normalizeEmail(p.email);
    if (e && !byEmail.has(e)) byEmail.set(e, p);
    const k = personKey(p.name);
    if (k && !byName.has(k)) byName.set(k, p);
  }
  const seenEmail = new Set<string>();
  const seenName = new Set<string>();
  return rows.map((row): PlanItem => {
    if (!row.name) return { kind: 'rejected', row, reason: 'noName' };
    if (row.rawEmail && !isValidEmail(row.email)) return { kind: 'rejected', row, reason: 'badEmail' };
    const key = personKey(row.name);
    if ((row.email && seenEmail.has(row.email)) || seenName.has(key)) return { kind: 'rejected', row, reason: 'duplicate' };
    if (row.email) seenEmail.add(row.email);
    seenName.add(key);

    const person = (row.email && byEmail.get(row.email)) || byName.get(key);
    if (!person) return { kind: 'new', row };
    const fills: Partial<Pick<Person, 'title' | 'position' | 'email' | 'phone'>> = {};
    if (!person.title && row.title) fills.title = row.title;
    if (!person.position.trim() && row.position) fills.position = row.position;
    if (!person.email.trim() && row.email) fills.email = row.email;
    if (!(person.phone ?? '').trim() && row.phone) fills.phone = row.phone;
    const conflicts: Conflict[] = [];
    if (person.email.trim() && row.email && normalizeEmail(person.email) !== row.email) conflicts.push({ field: 'email', current: person.email, incoming: row.email });
    if ((person.phone ?? '').trim() && row.phone && person.phone !== row.phone) conflicts.push({ field: 'phone', current: person.phone!, incoming: row.phone });
    if (conflicts.length) return { kind: 'conflict', row, person, fills, conflicts };
    if (Object.keys(fills).length) return { kind: 'update', row, person, fills };
    return { kind: 'same', row, person };
  });
}

/** اختيارات المستخدم في المعاينة (بترتيب الصفوف في الخطة) */
export interface ImportChoices {
  /** لقب متعدّل للجديد */
  titles?: Record<number, Title>;
  /** «خد الجديد» في التعارض: `${index}:email` أو `${index}:phone` */
  takeNew?: Set<string>;
  /** «تفعيل» لشخص غير نشط */
  activate?: Set<number>;
}

export interface PlanCounts {
  new: number;
  update: number;
  conflict: number;
  same: number;
  rejected: number;
}

export function planCounts(plan: PlanItem[]): PlanCounts {
  const c: PlanCounts = { new: 0, update: 0, conflict: 0, same: 0, rejected: 0 };
  for (const p of plan) c[p.kind]++;
  return c;
}
