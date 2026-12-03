// الإعدادات ← الإدخال بالصوت: تشغيل/إيقاف (بموافقة أول مرة)، واللغة، وإنه محتاج نت.
import { useState } from 'preact/hooks';
import { Toggle } from '../../components/fields';
import { Sheet } from '../../components/Sheet';
import { useLive } from '../../db/live';
import { t } from '../../i18n';
import { isSupported } from '../../voice/speech';
import { getVoiceSettings, saveVoiceSettings, VOICE_LANGS, voiceActive, type VoiceLang } from '../../voice/settings';

export function VoiceCard() {
  const m = t().voice;
  const v = useLive(() => getVoiceSettings(), []);
  const [asking, setAsking] = useState(false);
  const supported = isSupported();
  if (!v) return null;
  const on = voiceActive(v);

  const toggle = (want: boolean) => {
    if (!want) return void saveVoiceSettings({ enabled: false });
    // أول تفعيل (أو بعد استرجاع نسخة): لازم موافقة
    if (!v.consentAt) return setAsking(true);
    void saveVoiceSettings({ enabled: true });
  };

  return (
    <section class="card voice-card">
      <h2>{m.title}</h2>
      <Toggle label={m.enable} checked={on && supported} onChange={toggle} hint={supported ? m.needsNet : m.unsupported} disabled={!supported} />
      {supported && (
        <div class="field">
          <label for="voice-lang">{m.lang}</label>
          <select id="voice-lang" value={v.lang} onChange={(e) => void saveVoiceSettings({ lang: e.currentTarget.value as VoiceLang })}>
            {VOICE_LANGS.map((l) => (
              <option value={l}>{m.langs[l]}</option>
            ))}
          </select>
        </div>
      )}
      <p class="muted small">{m.hint}</p>
      {asking && (
        <Sheet
          title={m.consentTitle}
          onClose={() => setAsking(false)}
          footer={
            <>
              <button
                class="btn primary grow"
                onClick={() => {
                  void saveVoiceSettings({ enabled: true, consentAt: new Date().toISOString() });
                  setAsking(false);
                }}
              >
                {m.agree}
              </button>
              <button class="btn ghost" onClick={() => setAsking(false)}>
                {t().common.cancel}
              </button>
            </>
          }
        >
          <p class="voice-consent">{m.consent}</p>
        </Sheet>
      )}
    </section>
  );
}
