// v1.13.0: الإدخال بالصوت — بـ mock لـ SpeechRecognition.
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { exportBackup, restoreBackup } from '../src/db/backup';
import { db } from '../src/db/schema';
import { VoiceCard } from '../src/screens/settings/VoiceCard';
import { abort, applyToField, insertAtCursor, isListening, isSupported, mapError } from '../src/voice/speech';
import { getVoiceSettings, saveVoiceSettings, voiceActive } from '../src/voice/settings';
import { VoiceField } from '../src/voice/VoiceField';
import { freshDb } from './helpers';

// ===== mock =====
class MockRec {
  static all: MockRec[] = [];
  lang = '';
  interimResults = false;
  continuous = true;
  maxAlternatives = 0;
  started = false;
  stopped = false;
  aborted = false;
  onresult: ((e: unknown) => void) | null = null;
  onerror: ((e: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() {
    MockRec.all.push(this);
  }
  start() {
    this.started = true;
  }
  stop() {
    this.stopped = true;
    this.onend?.();
  }
  abort() {
    this.aborted = true;
    this.onend?.();
  }
  say(text: string, isFinal: boolean) {
    const r = { isFinal, 0: { transcript: text } };
    this.onresult?.({ resultIndex: 0, results: [r] });
  }
  fail(code: string) {
    this.onerror?.({ error: code });
    this.onend?.();
  }
}
const w = window as unknown as Record<string, unknown>;
const install = () => {
  w.webkitSpeechRecognition = MockRec;
  delete w.SpeechRecognition;
};
const uninstall = () => {
  delete w.webkitSpeechRecognition;
  delete w.SpeechRecognition;
};
const last = () => MockRec.all[MockRec.all.length - 1];
const setOnline = (v: boolean) => Object.defineProperty(navigator, 'onLine', { value: v, configurable: true });

const tick = () => new Promise<void>((r) => setTimeout(r, 15));
async function waitFor(fn: () => boolean, ms = 1500) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('timeout');
    await act(tick);
  }
}

let root: HTMLDivElement;
beforeEach(async () => {
  MockRec.all = [];
  install();
  setOnline(true);
  abort();
  await db.settings.delete('voiceInput');
  root = document.createElement('div');
  document.body.appendChild(root);
});
afterEach(() => {
  render(null, root);
  root.remove();
  abort();
});

const enableVoice = () => saveVoiceSettings({ enabled: true, consentAt: '2026-12-03T10:00:00Z', lang: 'ar-EG' });

/** خانتين بالمايك + سجل الـ input events */
async function mountFields(values = ['', '']) {
  const inputs: string[][] = [[], []];
  await act(async () => {
    render(
      h(
        'div',
        null,
        values.map((v, i) =>
          h(VoiceField as never, { key: i } as never, h('textarea', { id: `f${i}`, defaultValue: v, onInput: (e: Event) => inputs[i].push((e.currentTarget as HTMLTextAreaElement).value) })),
        ),
      ),
      root,
    );
  });
  await act(tick);
  return {
    inputs,
    field: (i: number) => root.querySelector<HTMLTextAreaElement>(`#f${i}`)!,
    mic: (i: number) => root.querySelectorAll<HTMLButtonElement>('.mic-btn')[i],
    box: (i: number) => root.querySelectorAll<HTMLDivElement>('.voice-field')[i],
  };
}

describe('inserting text at the cursor', () => {
  it('at the start, the middle and the end without erasing, with spaces and the caret after it', () => {
    expect(insertAtCursor('', 0, 0, 'كلام جديد')).toEqual({ value: 'كلام جديد', caret: 9 });
    expect(insertAtCursor('آخر الكلام', 0, 0, 'أول')).toEqual({ value: 'أول آخر الكلام', caret: 3 });
    expect(insertAtCursor('قبل بعد', 3, 3, 'وسط')).toEqual({ value: 'قبل وسط بعد', caret: 7 });
    expect(insertAtCursor('قبل ', 4, 4, 'وسط')).toEqual({ value: 'قبل وسط', caret: 7 });
    expect(insertAtCursor('نص موجود', 8, 8, 'زيادة')).toEqual({ value: 'نص موجود زيادة', caret: 14 });
    expect(insertAtCursor('نص', 2, 2, '   ')).toEqual({ value: 'نص', caret: 2 });
  });

  it('writes into the field, moves the caret and fires an input event', () => {
    const el = document.createElement('textarea');
    el.value = 'السطر الأول';
    document.body.appendChild(el);
    el.setSelectionRange(5, 5);
    const events: string[] = [];
    el.addEventListener('input', () => events.push(el.value));
    applyToField(el, 'المهم');
    expect(el.value).toBe('السطر المهم الأول');
    expect(el.selectionStart).toBe(11);
    expect(events).toEqual(['السطر المهم الأول']);
    el.remove();
  });

  it('maps recognition errors; aborted is ignored', () => {
    expect(mapError('not-allowed')).toBe('denied');
    expect(mapError('service-not-allowed')).toBe('denied');
    expect(mapError('network')).toBe('network');
    expect(mapError('no-speech')).toBe('noSpeech');
    expect(mapError('audio-capture')).toBe('noMic');
    expect(mapError('aborted')).toBeNull();
  });
});

describe('mic button', () => {
  it('is hidden when the feature is off, when consent is missing, or when the browser has no support', async () => {
    let f = await mountFields();
    expect(f.mic(0)).toBeUndefined();
    await saveVoiceSettings({ enabled: true }); // من غير موافقة
    await act(tick);
    expect(root.querySelector('.mic-btn')).toBeNull();
    await enableVoice();
    await waitFor(() => !!root.querySelector('.mic-btn'));
    uninstall();
    expect(isSupported()).toBe(false);
    render(null, root);
    f = await mountFields();
    expect(f.mic(0)).toBeUndefined();
  });

  it('is accessible and keeps focus in the field', async () => {
    await enableVoice();
    const f = await mountFields();
    await waitFor(() => !!f.mic(0));
    expect(f.mic(0).getAttribute('aria-label')).toBeTruthy();
    expect(f.mic(0).getAttribute('aria-pressed')).toBe('false');
    const down = new Event('pointerdown', { bubbles: true, cancelable: true });
    f.mic(0).dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
  });

  it('shows interim text faintly, then inserts the final text at the cursor and fires input (autosave)', async () => {
    await enableVoice();
    const f = await mountFields(['أول آخر', '']);
    await waitFor(() => !!f.mic(0));
    f.field(0).focus();
    f.field(0).setSelectionRange(3, 3);
    await act(async () => f.mic(0).click());
    const rec = last();
    expect(rec.started).toBe(true);
    expect(rec.lang).toBe('ar-EG');
    expect(rec.interimResults).toBe(true);
    expect(f.mic(0).getAttribute('aria-pressed')).toBe('true');
    expect(f.box(0).classList.contains('listening')).toBe(true);
    await act(async () => rec.say('نص مؤقت', false));
    expect(root.querySelector('.voice-interim')?.textContent).toBe('نص مؤقت');
    expect(f.field(0).value).toBe('أول آخر'); // المؤقت مش بيتكتب
    await act(async () => rec.say('وسط', true));
    expect(f.field(0).value).toBe('أول وسط آخر');
    expect(f.inputs[0]).toEqual(['أول وسط آخر']);
    await act(async () => rec.stop());
    expect(root.querySelector('.voice-interim')).toBeNull();
    expect(f.box(0).classList.contains('listening')).toBe(false);
  });

  for (const code of ['network', 'not-allowed', 'no-speech']) {
    it(`error “${code}” shows the message and the field keeps working`, async () => {
      await enableVoice();
      const f = await mountFields(['مكتوب', '']);
      await waitFor(() => !!f.mic(0));
      await act(async () => f.mic(0).click());
      await act(async () => last().fail(code));
      expect(root.querySelector('.voice-toast')).not.toBeNull();
      expect(root.querySelector('.voice-toast')!.textContent).toContain('الإدخال بالصوت مش متاح دلوقتي، استخدم مايك الكيبورد');
      if (code === 'not-allowed') expect(root.querySelector('.voice-toast')!.textContent).toContain('إعدادات');
      expect(f.field(0).disabled).toBe(false);
      expect(f.field(0).value).toBe('مكتوب');
      expect(f.box(0).classList.contains('listening')).toBe(false);
    });
  }

  it('“aborted” shows no message', async () => {
    await enableVoice();
    const f = await mountFields();
    await waitFor(() => !!f.mic(0));
    await act(async () => f.mic(0).click());
    await act(async () => last().fail('aborted'));
    expect(root.querySelector('.voice-toast')).toBeNull();
  });

  it('offline: a network error at once, without starting', async () => {
    await enableVoice();
    const f = await mountFields();
    await waitFor(() => !!f.mic(0));
    setOnline(false);
    await act(async () => f.mic(0).click());
    expect(MockRec.all).toHaveLength(0);
    expect(root.querySelector('.voice-toast')).not.toBeNull();
    setOnline(true);
  });

  it('starting a second mic stops the first', async () => {
    await enableVoice();
    const f = await mountFields();
    await waitFor(() => !!f.mic(1));
    await act(async () => f.mic(0).click());
    const first = last();
    await act(async () => f.mic(1).click());
    expect(first.aborted || first.stopped).toBe(true);
    expect(MockRec.all).toHaveLength(2);
    expect(f.box(0).classList.contains('listening')).toBe(false);
    expect(f.box(1).classList.contains('listening')).toBe(true);
  });

  it('stops on blur and when the page changes', async () => {
    await enableVoice();
    const f = await mountFields();
    await waitFor(() => !!f.mic(0));
    await act(async () => f.mic(0).click());
    const a = last();
    await act(async () => void f.field(0).dispatchEvent(new Event('blur')));
    expect(a.stopped).toBe(true);
    expect(isListening()).toBe(false);
    await act(async () => f.mic(0).click());
    const b = last();
    await act(async () => void window.dispatchEvent(new Event('hashchange')));
    expect(b.aborted).toBe(true);
    expect(f.box(0).classList.contains('listening')).toBe(false);
  });
});

describe('one session at a time (service)', () => {
  it('starting again aborts the previous session', async () => {
    const { start } = await import('../src/voice/speech');
    const ends: string[] = [];
    const hs = (n: string) => ({ onInterim: () => {}, onFinal: () => {}, onError: () => {}, onEnd: () => ends.push(n) });
    start('ar-EG', hs('a'));
    const a = last();
    start('ar-EG', hs('b'));
    expect(a.aborted).toBe(true);
    expect(ends).toEqual(['a']);
    expect(isListening()).toBe(true);
    abort();
    expect(ends).toEqual(['a', 'b']);
  });
});

describe('settings and consent', () => {
  const toggle = () => root.querySelector<HTMLInputElement>('.voice-card input[role=switch]')!;
  const sheetButton = (cls: string) => document.querySelector<HTMLButtonElement>(`.sheet-footer .btn.${cls}`);

  it('asks for consent on the first activation only; cancelling keeps it off', async () => {
    await act(async () => render(h(VoiceCard, null), root));
    await waitFor(() => !!root.querySelector('.voice-card'));
    expect(toggle().checked).toBe(false);
    await act(async () => toggle().click());
    await waitFor(() => !!sheetButton('ghost'));
    expect(document.querySelector('.voice-consent')!.textContent).toContain('Google أو Apple');
    await act(async () => sheetButton('ghost')!.click());
    await act(tick);
    expect(voiceActive(await getVoiceSettings())).toBe(false);
    expect(toggle().checked).toBe(false);
    // موافقة
    await act(async () => toggle().click());
    await waitFor(() => !!sheetButton('primary'));
    await act(async () => sheetButton('primary')!.click());
    await waitFor(() => toggle().checked);
    const v = await getVoiceSettings();
    expect(v.enabled).toBe(true);
    expect(v.consentAt).toBeTruthy();
    // إيقاف وتشغيل تاني: من غير رسالة
    await act(async () => toggle().click());
    await waitFor(() => !toggle().checked);
    await act(async () => toggle().click());
    await waitFor(() => toggle().checked);
    expect(document.querySelector('.voice-consent')).toBeNull();
  });

  it('unsupported browser: the switch is disabled with a note', async () => {
    uninstall();
    await act(async () => render(h(VoiceCard, null), root));
    await waitFor(() => !!root.querySelector('.voice-card'));
    expect(toggle().disabled).toBe(true);
    expect(root.textContent).toContain('المتصفح ده مش داعم الإدخال بالصوت');
  });

  it('backup has voiceInput without consentAt; after restore it stays off until consent', async () => {
    const d = freshDb();
    await saveVoiceSettings({ enabled: true, lang: 'en-US', consentAt: '2026-12-03T10:00:00Z' }, d);
    const b = await exportBackup('t', d);
    const row = (b.tables.settings as { key: string; value: Record<string, unknown> }[]).find((r) => r.key === 'voiceInput')!;
    expect(row.value).toEqual({ enabled: true, lang: 'en-US' });
    const d2 = freshDb();
    await restoreBackup(b, d2);
    const v = await getVoiceSettings(d2);
    expect(v).toEqual({ enabled: true, lang: 'en-US', consentAt: null });
    expect(voiceActive(v)).toBe(false);
  });

  it('missing values take the defaults', async () => {
    const d = freshDb();
    expect(await getVoiceSettings(d)).toEqual({ enabled: false, lang: 'ar-EG', consentAt: null });
    await d.settings.put({ key: 'voiceInput', value: { lang: 'xx' } });
    expect(await getVoiceSettings(d)).toEqual({ enabled: false, lang: 'ar-EG', consentAt: null });
  });
});
