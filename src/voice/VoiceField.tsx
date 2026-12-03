// زرار المايك 🎤 جنب أي خانة كتابة. VoiceField بيلف الخانة ويلاقي الـ input/textarea اللي جواه.
// مش بيظهر خالص لو الميزة مقفولة أو المتصفح مش داعم. النص النهائي بيتضاف مكان المؤشر ويبعت input event
// (فالحفظ التلقائي بيشتغل عادي)، والنص المؤقت بيظهر في سطر باهت تحت الخانة ومش بيتحفظ.
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { useLive } from '../db/live';
import { t } from '../i18n';
import { applyToField, isSupported, start, stop, type VoiceError } from './speech';
import { getVoiceSettings, voiceActive } from './settings';

type Field = HTMLInputElement | HTMLTextAreaElement;

export function MicIcon() {
  return (
    <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8" />
    </svg>
  );
}

export function VoiceField({ children }: { children: ComponentChildren }) {
  const settings = useLive(() => getVoiceSettings(), []);
  const box = useRef<HTMLDivElement>(null);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<VoiceError | null>(null);
  const stopRef = useRef<(() => void) | null>(null);
  const field = () => box.current?.querySelector<Field>('textarea, input:not([type=checkbox]):not([type=radio])') ?? null;

  // رسالة الخطأ بتختفي لوحدها
  useEffect(() => {
    if (!error) return;
    const timer = setTimeout(() => setError(null), error === 'denied' ? 8000 : 5000);
    return () => clearTimeout(timer);
  }, [error]);

  // الخانة فقدت التركيز → وقف
  useEffect(() => {
    if (!listening) return;
    const el = field();
    if (!el) return;
    const onBlur = () => stopRef.current?.();
    el.addEventListener('blur', onBlur);
    return () => el.removeEventListener('blur', onBlur);
  }, [listening]);

  // الخانة اتشالت من الشاشة → وقف
  useEffect(() => () => stopRef.current?.(), []);

  const enabled = !!settings && voiceActive(settings) && isSupported();
  if (!enabled) return <>{children}</>;

  const toggle = () => {
    if (listening) {
      stop();
      return;
    }
    const el = field();
    if (!el) return;
    el.focus();
    setError(null);
    setListening(true);
    stopRef.current = start(settings!.lang, {
      onInterim: setInterim,
      onFinal: (text) => {
        const target = field();
        if (target) applyToField(target, text);
      },
      onError: (e) => setError(e),
      onEnd: () => {
        setListening(false);
        setInterim('');
        stopRef.current = null;
      },
    });
  };

  const m = t().voice;
  return (
    <div class={`voice-field ${listening ? 'listening' : ''}`} ref={box}>
      {children}
      <button
        type="button"
        class="mic-btn"
        aria-label={listening ? m.stop : m.start}
        aria-pressed={listening}
        // التركيز يفضل في الخانة (لمسة الزرار نفسها مش بتعمل blur)
        onPointerDown={(e) => e.preventDefault()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={toggle}
      >
        <MicIcon />
      </button>
      {interim && (
        <div class="voice-interim" aria-live="polite">
          {interim}
        </div>
      )}
      {error && (
        <div class="toast voice-toast" role="alert">
          <span class="toast-text">
            {m.unavailable}
            {error === 'denied' && (
              <>
                <br />
                {m.deniedHint}
              </>
            )}
          </span>
          <button type="button" class="btn ghost sm" onClick={() => setError(null)}>
            {t().update.ok}
          </button>
        </div>
      )}
    </div>
  );
}
