/**
 * Lightweight voice-activity heuristic for Integrity Sentinel (no model
 * download, runs on the Web Audio analyser in the browser).
 *
 * This is NOT Silero or WebRTC VAD. Per 100 ms block it uses:
 *   - loudness relative to an ambient baseline calibrated before the exam,
 *   - the share of energy in the speech band (300–3400 Hz),
 *   - spectral flatness (speech is tonal; fans, hiss and keyboard clicks are
 *     flat / broadband).
 * Decisions are then smoothed over a window, so a cough or a key press does
 * not count. It cannot identify speakers or understand conversation, and its
 * thresholds are starting points that have not been validated on labelled
 * recordings. No audio is stored or sent anywhere.
 */

export interface AudioBlock {
  /** RMS level in dBFS (≤ 0; -Infinity for digital silence). */
  levelDb: number;
  /** Share of 100–8000 Hz power that falls in 300–3400 Hz. */
  speechRatio: number;
  /** Spectral flatness 0 (pure tone) – 1 (white noise), over 100–4000 Hz. */
  flatness: number;
}

export const AUDIO_THRESHOLDS = {
  /** Speech must be this much louder than the calibrated room. */
  speechAboveBaselineDb: 12,
  minSpeechRatio: 0.55,
  maxSpeechFlatness: 0.45,
  /** Loud non-speech sound (noise) above the baseline. */
  noiseAboveBaselineDb: 20,
  /** Share of blocks in the window that must qualify. */
  windowShare: 0.5,
  /** Blocks per decision window (100 ms each). */
  windowBlocks: 15,
  /** Digital silence for this many blocks = input failure / muted mic. */
  silentBlocks: 50,
};

export function rmsDb(samples: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i]! * samples[i]!;
  const rms = Math.sqrt(sum / Math.max(1, samples.length));
  return rms > 0 ? 20 * Math.log10(rms) : Number.NEGATIVE_INFINITY;
}

/** From an analyser's dB spectrum (getFloatFrequencyData). */
export function spectrumFeatures(spectrumDb: ArrayLike<number>, sampleRate: number, fftSize: number): Pick<AudioBlock, "speechRatio" | "flatness"> {
  const hz = sampleRate / fftSize;
  let band = 0;
  let total = 0;
  let logSum = 0;
  let linSum = 0;
  let n = 0;
  for (let i = 0; i < spectrumDb.length; i++) {
    const f = i * hz;
    if (f < 100 || f > 8000) continue;
    const db = spectrumDb[i]!;
    const p = Number.isFinite(db) ? 10 ** (db / 10) : 0;
    total += p;
    if (f >= 300 && f <= 3400) band += p;
    if (f <= 4000) {
      const pp = Math.max(p, 1e-12);
      logSum += Math.log(pp);
      linSum += pp;
      n++;
    }
  }
  const flatness = n && linSum > 0 ? Math.exp(logSum / n) / (linSum / n) : 1;
  return { speechRatio: total > 0 ? band / total : 0, flatness: Math.min(1, flatness) };
}

export type BlockKind = "speech" | "noise" | "quiet" | "silent";

export function classifyBlock(b: AudioBlock, baselineDb: number, t = AUDIO_THRESHOLDS): BlockKind {
  if (!Number.isFinite(b.levelDb)) return "silent";
  const above = b.levelDb - baselineDb;
  if (above >= t.speechAboveBaselineDb && b.speechRatio >= t.minSpeechRatio && b.flatness <= t.maxSpeechFlatness) return "speech";
  if (above >= t.noiseAboveBaselineDb) return "noise";
  return "quiet";
}

/**
 * Sliding-window smoother. Blocks recorded while the system's own voice is
 * playing are pushed as `null` and ignored, so warnings never trigger "speech".
 */
export class AudioActivityWindow {
  private blocks: (BlockKind | null)[] = [];
  private silentRun = 0;
  constructor(private t = AUDIO_THRESHOLDS) {}

  push(kind: BlockKind | null) {
    this.blocks.push(kind);
    if (this.blocks.length > this.t.windowBlocks) this.blocks.shift();
    this.silentRun = kind === "silent" ? this.silentRun + 1 : kind === null ? this.silentRun : 0;
  }

  private share(kind: BlockKind) {
    const known = this.blocks.filter((b): b is BlockKind => b !== null);
    if (known.length < this.t.windowBlocks / 2) return 0;
    return known.filter((b) => b === kind).length / known.length;
  }

  get speechActive() {
    return this.share("speech") >= this.t.windowShare;
  }

  get noiseActive() {
    return !this.speechActive && this.share("noise") + this.share("speech") >= this.t.windowShare;
  }

  /** Long digital silence: the input is muted or has failed. */
  get inputSilent() {
    return this.silentRun >= this.t.silentBlocks;
  }
}

/** Median of the calibration levels (robust to a single cough). */
export function ambientBaseline(levelsDb: number[]): number {
  const finite = levelsDb.filter(Number.isFinite).sort((a, b) => a - b);
  if (!finite.length) return -60;
  return finite[Math.floor(finite.length / 2)]!;
}
