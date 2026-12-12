/**
 * On-device camera quality analysis for Integrity Sentinel. Runs in the
 * browser on a small grayscale copy of the webcam frame about once a second,
 * so quality warnings never wait on the network.
 *
 *   sharpness   variance of the Laplacian (low = blurry)
 *   brightness  mean intensity, plus the share of near-black / near-white pixels
 *   covered     very dark AND almost no contrast (a hand or cover on the lens)
 *   frozen      consecutive frames that are practically identical
 *
 * Thresholds are conservative starting points for a 320×240 analysis frame.
 * They have NOT been calibrated on a labelled set of webcams; tune them before
 * relying on them. Every result here is a technical problem, never evidence.
 */

export interface FrameStats {
  /** Mean intensity 0–255. */
  brightness: number;
  /** Standard deviation of intensity (global contrast). */
  contrast: number;
  /** Share of pixels ≥ 250. */
  brightFraction: number;
  /** Variance of the 4-neighbour Laplacian. */
  sharpness: number;
}

export type CameraQualityState = "Good" | "Acceptable" | "Poor" | "Unavailable";

export interface CameraIssues {
  covered: boolean;
  lowLight: boolean;
  overexposed: boolean;
  blurry: boolean;
  frozen: boolean;
  /** Below what is recommended (640×360): usable, shown as "Acceptable". */
  lowResolution: boolean;
  /** Below the absolute minimum (320×240): too little detail to proctor. */
  unusableResolution: boolean;
  lowFrameRate: boolean;
}

export interface CameraAssessment {
  state: CameraQualityState;
  issues: CameraIssues;
  stats: FrameStats | null;
  resolution: { width: number; height: number } | null;
  frameRate: number | null;
}

export const QUALITY_THRESHOLDS = {
  coveredBrightness: 28,
  coveredContrast: 12,
  lowLightBrightness: 55,
  overexposedFraction: 0.35,
  /** Below this the frame is too flat to judge sharpness at all. */
  minContrastForBlur: 18,
  blurSharpness: 25,
  /** Mean absolute difference below which two frames count as identical. */
  frozenDiff: 0.05,
  frozenMs: 4000,
  minWidth: 640,
  minHeight: 360,
  minUsableWidth: 320,
  minUsableHeight: 240,
  minFrameRate: 10,
};

/** Luma (BT.601) from RGBA pixel data. */
export function rgbaToGray(rgba: ArrayLike<number>, width: number, height: number): Uint8Array {
  const n = width * height;
  const out = new Uint8Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) out[i] = (rgba[j]! * 299 + rgba[j + 1]! * 587 + rgba[j + 2]! * 114) / 1000;
  return out;
}

export function frameStats(gray: ArrayLike<number>, width: number, height: number): FrameStats {
  const n = width * height;
  let sum = 0;
  let sumSq = 0;
  let bright = 0;
  for (let i = 0; i < n; i++) {
    const v = gray[i]!;
    sum += v;
    sumSq += v * v;
    if (v >= 250) bright++;
  }
  const mean = sum / n;
  const contrast = Math.sqrt(Math.max(0, sumSq / n - mean * mean));

  // Laplacian (4-neighbour) over the interior; variance of the response.
  let lSum = 0;
  let lSq = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y++) {
    const row = y * width;
    for (let x = 1; x < width - 1; x++) {
      const i = row + x;
      const lap = gray[i - width]! + gray[i + width]! + gray[i - 1]! + gray[i + 1]! - 4 * gray[i]!;
      lSum += lap;
      lSq += lap * lap;
      count++;
    }
  }
  const lMean = count ? lSum / count : 0;
  const sharpness = count ? lSq / count - lMean * lMean : 0;

  return { brightness: mean, contrast, brightFraction: bright / n, sharpness };
}

/** Mean absolute per-pixel difference between two equally sized gray frames. */
export function frameDifference(a: ArrayLike<number>, b: ArrayLike<number>): number {
  const n = Math.min(a.length, b.length);
  if (!n) return 0;
  let d = 0;
  for (let i = 0; i < n; i++) d += Math.abs(a[i]! - b[i]!);
  return d / n;
}

export function assessCamera(input: {
  stats: FrameStats | null;
  /** How long consecutive frames have been identical. */
  frozenForMs: number;
  resolution: { width: number; height: number } | null;
  frameRate: number | null;
  /** False when there is no live video track. */
  available: boolean;
  t?: typeof QUALITY_THRESHOLDS;
}): CameraAssessment {
  const t = input.t ?? QUALITY_THRESHOLDS;
  const s = input.stats;
  const none: CameraIssues = { covered: false, lowLight: false, overexposed: false, blurry: false, frozen: false, lowResolution: false, unusableResolution: false, lowFrameRate: false };
  if (!input.available || !s) return { state: "Unavailable", issues: none, stats: s, resolution: input.resolution, frameRate: input.frameRate };

  const covered = s.brightness < t.coveredBrightness && s.contrast < t.coveredContrast;
  const issues: CameraIssues = {
    covered,
    lowLight: !covered && s.brightness < t.lowLightBrightness,
    overexposed: s.brightFraction > t.overexposedFraction,
    blurry: !covered && s.contrast >= t.minContrastForBlur && s.sharpness < t.blurSharpness,
    frozen: input.frozenForMs >= t.frozenMs,
    lowResolution: Boolean(input.resolution && (input.resolution.width < t.minWidth || input.resolution.height < t.minHeight)),
    unusableResolution: Boolean(input.resolution && (input.resolution.width < t.minUsableWidth || input.resolution.height < t.minUsableHeight)),
    lowFrameRate: input.frameRate !== null && input.frameRate > 0 && input.frameRate < t.minFrameRate,
  };
  const poor = issues.covered || issues.frozen || issues.lowLight || issues.overexposed || issues.blurry || issues.unusableResolution;
  const state: CameraQualityState = poor ? "Poor" : issues.lowResolution || issues.lowFrameRate ? "Acceptable" : "Good";
  return { state, issues, stats: s, resolution: input.resolution, frameRate: input.frameRate };
}
