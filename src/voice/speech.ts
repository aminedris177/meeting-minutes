// خدمة الإدخال بالصوت: Web Speech API المدمج في المتصفح (SpeechRecognition / webkitSpeechRecognition)، من غير أي مكتبة.
// - مايك واحد بس شغال في نفس الوقت: تشغيل جلسة جديدة بيوقف القديمة.
// - من غير نت: خطأ network على طول (الخدمة نفسها بتحتاج نت).
// - الاستماع بيقف لما الصفحة تتغير أو التطبيق يروح الخلفية. ومفيش أي تسجيل صوتي بيتخزن.

/** أخطاء مترجمة للواجهة. aborted مش من ضمنها (بيتجاهل). */
export type VoiceError = 'denied' | 'network' | 'noSpeech' | 'noMic' | 'other';

export interface VoiceHandlers {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (err: VoiceError) => void;
  onEnd: () => void;
}

interface RecognitionResultLike {
  isFinal: boolean;
  0: { transcript: string };
}
interface RecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<RecognitionResultLike>;
}
export interface RecognitionLike {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  maxAlternatives: number;
  onresult: ((e: RecognitionEventLike) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionCtor = new () => RecognitionLike;

function ctor(): RecognitionCtor | undefined {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
}

export function isSupported(): boolean {
  return !!ctor();
}

/** ترجمة كود الخطأ. null = يتجاهل (aborted). */
export function mapError(code: string): VoiceError | null {
  switch (code) {
    case 'aborted':
      return null;
    case 'not-allowed':
    case 'service-not-allowed':
      return 'denied';
    case 'network':
      return 'network';
    case 'no-speech':
      return 'noSpeech';
    case 'audio-capture':
      return 'noMic';
    default:
      return 'other';
  }
}

interface Session {
  rec: RecognitionLike;
  h: VoiceHandlers;
  ended: boolean;
}
let current: Session | null = null;

function finish(s: Session): void {
  if (s.ended) return;
  s.ended = true;
  if (current === s) current = null;
  s.h.onEnd();
}

/** يبدأ الاستماع. بيرجّع دالة توقف الجلسة دي بس (stop: النص النهائي بيوصل الأول). */
export function start(lang: string, h: VoiceHandlers): () => void {
  // مايك واحد بس: اقفل القديم
  abort();
  const C = ctor();
  if (!C) {
    h.onError('other');
    h.onEnd();
    return () => {};
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    h.onError('network');
    h.onEnd();
    return () => {};
  }
  const rec = new C();
  rec.lang = lang;
  rec.interimResults = true;
  rec.continuous = false; // بيقف لوحده بعد السكوت
  rec.maxAlternatives = 1;
  const s: Session = { rec, h, ended: false };
  rec.onresult = (e) => {
    let interim = '';
    let final = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) final += r[0].transcript;
      else interim += r[0].transcript;
    }
    if (final.trim()) h.onFinal(final.trim());
    h.onInterim(interim.trim());
  };
  rec.onerror = (e) => {
    const err = mapError(e.error);
    if (err) h.onError(err);
  };
  rec.onend = () => finish(s);
  current = s;
  try {
    rec.start();
  } catch {
    h.onError('other');
    finish(s);
  }
  return () => {
    if (current === s) stop();
  };
}

/** يوقف الجلسة الحالية (النص اللي اتقال بيكمل يوصل). */
export function stop(): void {
  const s = current;
  if (!s) return;
  try {
    s.rec.stop();
  } catch {
    finish(s);
  }
}

/** يقطع الجلسة الحالية من غير ما يستنى نتيجة. */
export function abort(): void {
  const s = current;
  if (!s) return;
  try {
    s.rec.abort();
  } catch {
    /* ignore */
  }
  finish(s);
}

export function isListening(): boolean {
  return current !== null;
}

// الصفحة اتغيرت أو التطبيق راح الخلفية → وقف
if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => abort());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') abort();
  });
}

/**
 * إضافة نص مكان المؤشر من غير ما يمسح المكتوب: مسافة قبله لو محتاج (ومسافة بعده لو اللي بعده حرف)،
 * والمؤشر بيروح بعده.
 */
export function insertAtCursor(value: string, startPos: number, endPos: number, text: string): { value: string; caret: number } {
  const t = text.trim();
  const a = Math.max(0, Math.min(startPos, value.length));
  const b = Math.max(a, Math.min(endPos, value.length));
  const before = value.slice(0, a);
  const after = value.slice(b);
  if (!t) return { value, caret: b };
  const lead = before && !/\s$/.test(before) ? ' ' : '';
  const trail = after && !/^\s/.test(after) ? ' ' : '';
  const inserted = lead + t + trail;
  return { value: before + inserted + after, caret: before.length + lead.length + t.length };
}

/** يكتب النص في الخانة مكان المؤشر ويبعت input event (علشان الحفظ التلقائي والـ state). */
export function applyToField(el: HTMLInputElement | HTMLTextAreaElement, text: string): void {
  const startPos = el.selectionStart ?? el.value.length;
  const endPos = el.selectionEnd ?? startPos;
  const r = insertAtCursor(el.value, startPos, endPos, text);
  if (r.value === el.value) return;
  el.value = r.value;
  try {
    el.setSelectionRange(r.caret, r.caret);
  } catch {
    /* بعض الأنواع مش بتدعم التحديد */
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
}
