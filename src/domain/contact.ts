// الإيميل والموبايل: التحقق والتوحيد، وتحويل خلايا Excel لنص من غير ما الأرقام تضيع.

/** خلية من Excel أو من نص ملصوق */
export type RawCell = string | number | boolean | Date | null | undefined;

const EMAIL_RE = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[^\s@<>(),;:"]+$/;

export function isValidEmail(e: string | undefined): e is string {
  return !!e && EMAIL_RE.test(e.trim());
}

/** «mailto:» والمسافات بيتشالوا، و«الاسم <x@y>» بياخد اللي بين القوسين، وكله حروف صغيرة. */
export function normalizeEmail(raw: string | undefined): string {
  let s = (raw ?? '').trim();
  const angle = /<([^>]+)>/.exec(s);
  if (angle) s = angle[1];
  return s
    .replace(/^mailto:/i, '')
    .replace(/\s+/g, '')
    .toLowerCase();
}

/** أرقام عربي (٠-٩) وفارسي (۰-۹) → إنجليزي */
export const toLatinDigits = (s: string) =>
  s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

/**
 * قيمة خلية كنص. الأرقام: من غير «.0» ومن غير صيغة علمية (1.012345678E+09 → 1012345678).
 * التواريخ بتبقى YYYY-MM-DD.
 */
export function cellText(c: RawCell): string {
  if (c === null || c === undefined || typeof c === 'boolean') return '';
  if (typeof c === 'number') return Number.isFinite(c) ? (Number.isInteger(c) ? c.toFixed(0) : String(c)) : '';
  if (c instanceof Date) return Number.isNaN(c.getTime()) ? '' : c.toISOString().slice(0, 10);
  return String(c).replace(/\s+/g, ' ').trim();
}

/** كود الدولة وطول الرقم القومي (من غير الصفر) — من المنطقة الزمنية في الإعدادات. */
export interface CountryDialing {
  code: string;
  /** طول رقم الموبايل من غير الصفر اللي في الأول (مصر: 10 = 1XXXXXXXXX) */
  nsn: number;
}

export const TZ_COUNTRY: Record<string, CountryDialing> = {
  'Africa/Cairo': { code: '20', nsn: 10 },
};
export const DEFAULT_COUNTRY: CountryDialing = TZ_COUNTRY['Africa/Cairo'];

export function countryForTz(tz: string | undefined): CountryDialing {
  return (tz && TZ_COUNTRY[tz]) || DEFAULT_COUNTRY;
}

/**
 * توحيد الموبايل لصيغة دولية (+20…):
 * - أرقام عربي → إنجليزي، والمسافات والشرط والأقواس بتتشال.
 * - صيغة علمية أو «.0» في الآخر (من Excel) → الرقم كامل.
 * - 00… أو +… → دولي زي ما هو. 01xxxxxxxxx → +201xxxxxxxxx. 20 + 10 أرقام → +20….
 * - 10 أرقام من غير الصفر (Excel شاله) → +20….
 * ok=false: رقم مش واضح — بيتحفظ نظيف زي ما هو، ومعاه تنبيه.
 */
export function normalizePhone(raw: RawCell, country: CountryDialing = DEFAULT_COUNTRY): { phone: string; ok: boolean } {
  let s = toLatinDigits(cellText(raw));
  if (!s) return { phone: '', ok: true };
  // صيغة علمية أو رقم عشري جاي كنص من Excel
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(s) || /^\d+\.0+$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n) && Number.isInteger(n)) s = n.toFixed(0);
  }
  const plus = s.trim().startsWith('+');
  let digits = s.replace(/\D/g, '');
  if (!digits) return { phone: '', ok: false };
  const { code, nsn } = country;
  if (plus) return { phone: '+' + digits, ok: digits.length >= 8 && digits.length <= 15 };
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
    return { phone: '+' + digits, ok: digits.length >= 8 && digits.length <= 15 };
  }
  if (digits.startsWith(code) && digits.length === code.length + nsn) return { phone: '+' + digits, ok: true };
  if (digits.startsWith('0') && digits.length >= 8 && digits.length <= nsn + 1) return { phone: '+' + code + digits.slice(1), ok: true };
  // Excel شال الصفر: 1012345678 → +201012345678
  if (digits.length === nsn && !digits.startsWith('0')) return { phone: '+' + code + digits, ok: true };
  return { phone: digits, ok: false };
}
