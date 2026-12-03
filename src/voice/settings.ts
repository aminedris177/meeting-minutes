// إعداد الإدخال بالصوت: settings.voiceInput = { enabled, lang, consentAt }.
// القيم الناقصة بتاخد الافتراضي وقت القراءة (من غير migration). الميزة شغالة فعلاً بس لو enabled ومعاها consentAt.
import { getSetting, setSetting, SETTING } from '../db/repos/settings';
import { db, type AppDB } from '../db/schema';

export const VOICE_LANGS = ['ar-EG', 'ar-SA', 'en-US'] as const;
export type VoiceLang = (typeof VOICE_LANGS)[number];

export interface VoiceSettings {
  enabled: boolean;
  lang: VoiceLang;
  /** تاريخ الموافقة على رسالة الخصوصية (ISO) — مش بيدخل في النسخة الاحتياطية */
  consentAt: string | null;
}

export const DEFAULT_VOICE: VoiceSettings = { enabled: false, lang: 'ar-EG', consentAt: null };

export function normalizeVoice(raw: unknown): VoiceSettings {
  const r = raw && typeof raw === 'object' ? (raw as Partial<VoiceSettings>) : {};
  return {
    enabled: r.enabled === true,
    lang: (VOICE_LANGS as readonly string[]).includes(r.lang as string) ? (r.lang as VoiceLang) : DEFAULT_VOICE.lang,
    consentAt: typeof r.consentAt === 'string' && r.consentAt ? r.consentAt : null,
  };
}

/** شغالة فعلاً: مفتوحة ومعاها موافقة */
export const voiceActive = (v: VoiceSettings) => v.enabled && !!v.consentAt;

export async function getVoiceSettings(d: AppDB = db): Promise<VoiceSettings> {
  return normalizeVoice(await getSetting(SETTING.voiceInput, d));
}

export async function saveVoiceSettings(patch: Partial<VoiceSettings>, d: AppDB = db): Promise<VoiceSettings> {
  const next = normalizeVoice({ ...(await getVoiceSettings(d)), ...patch });
  await setSetting(SETTING.voiceInput, next, d);
  return next;
}

/** للنسخة الاحتياطية: من غير consentAt (الموافقة بتتطلب تاني على الجهاز الجديد). */
export function voiceForBackup(raw: unknown): Omit<VoiceSettings, 'consentAt'> {
  const { consentAt: _c, ...rest } = normalizeVoice(raw);
  return rest;
}
