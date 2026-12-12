import { LANGUAGES, type SentinelLang } from "./messages";

/**
 * Spoken warnings through the browser's SpeechSynthesis API (no network, no
 * cost). One utterance at a time:
 *   - duplicates are dropped (the same warning queued or playing),
 *   - a higher-priority warning interrupts a lower one,
 *   - everything else waits in a priority queue.
 * Every warning is also published as a caption, so it works muted or for a
 * candidate who can't hear it. `isSpeaking()` lets the audio monitor ignore
 * the system's own voice (playback-aware filtering).
 */

export interface VoiceRequest {
  id: string;
  text: string;
  /** English text, spoken instead when the device has no voice for `lang`. */
  fallbackText: string;
  lang: SentinelLang;
  priority: number;
}

export interface Caption {
  id: string;
  text: string;
  spoken: boolean;
}

/** The subset of SpeechSynthesis used here (injectable for tests). */
export interface SynthLike {
  speak(u: SpeechSynthesisUtterance): void;
  cancel(): void;
  getVoices(): SpeechSynthesisVoice[];
}

type UtteranceFactory = (text: string) => SpeechSynthesisUtterance;

/** Audio monitor ignores this long after the voice stops (room echo). */
export const PLAYBACK_TAIL_MS = 800;

export class SentinelVoice {
  private queue: VoiceRequest[] = [];
  private current: VoiceRequest | null = null;
  private lastEndedAt = 0;
  private listeners = new Set<(c: Caption) => void>();
  muted = false;

  constructor(
    private synth: SynthLike | null = typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null,
    private makeUtterance: UtteranceFactory = (text) => new SpeechSynthesisUtterance(text),
    private clock: () => number = () => Date.now(),
  ) {}

  get supported() {
    return this.synth !== null;
  }

  onCaption(fn: (c: Caption) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** True while speaking and for a short tail after, so our own voice is not "speech". */
  isSpeaking() {
    return this.current !== null || this.clock() - this.lastEndedAt < PLAYBACK_TAIL_MS;
  }

  say(req: VoiceRequest) {
    if (this.current?.id === req.id || this.queue.some((q) => q.id === req.id)) return;
    if (this.muted || !this.synth) {
      this.emit({ id: req.id, text: req.text, spoken: false });
      return;
    }
    if (this.current && req.priority > this.current.priority) {
      // Interrupt: the lower-priority warning goes back to the queue.
      this.queue.unshift(this.current);
      this.current = null;
      this.synth.cancel();
    }
    this.queue.push(req);
    this.queue.sort((a, b) => b.priority - a.priority);
    if (!this.current) this.next();
  }

  /** Drop a queued (not yet spoken) warning, e.g. because it was already corrected. */
  withdraw(id: string) {
    this.queue = this.queue.filter((q) => q.id !== id);
  }

  stop() {
    this.queue = [];
    this.current = null;
    this.synth?.cancel();
  }

  private voiceFor(lang: SentinelLang) {
    const tag = LANGUAGES.find((l) => l.code === lang)?.bcp47 ?? "en-IN";
    const voices = this.synth?.getVoices() ?? [];
    return voices.find((v) => v.lang === tag) ?? voices.find((v) => v.lang.toLowerCase().startsWith(lang));
  }

  private next() {
    const req = this.queue.shift();
    if (!req || !this.synth) return;
    this.current = req;
    let voice = this.voiceFor(req.lang);
    let text = req.text;
    if (!voice && req.lang !== "en") {
      voice = this.voiceFor("en");
      text = req.fallbackText; // caption keeps the chosen language
    }
    const u = this.makeUtterance(text);
    if (voice) {
      u.voice = voice;
      u.lang = voice.lang;
    }
    u.rate = 0.95;
    const done = () => {
      if (this.current !== req) return; // interrupted: already replaced
      this.current = null;
      this.lastEndedAt = this.clock();
      this.next();
    };
    u.onend = done;
    u.onerror = done;
    this.emit({ id: req.id, text: req.text, spoken: true });
    this.synth.speak(u);
  }

  private emit(c: Caption) {
    for (const fn of this.listeners) fn(c);
  }
}
