import { useEffect, useRef, useState } from "react";
import { useLatest } from "../types";
import { AudioActivityWindow, ambientBaseline, classifyBlock, rmsDb, spectrumFeatures } from "../sentinel/audio-analysis";

const BLOCK_MS = 100;
const CALIBRATION_MS = 3000;

export type NoiseLevel = "Quiet" | "Talking" | "Noise Detected";
export type MicState = "idle" | "calibrating" | "running" | "denied";

/**
 * Audio Agent (only when the assessment enables microphone analysis).
 *
 * Calibrates the room's ambient level for 3 s, then classifies 100 ms blocks
 * as speech / noise / quiet with a lightweight on-device heuristic (see
 * sentinel/audio-analysis.ts) and smooths them over 1.5 s. Blocks recorded
 * while Integrity Sentinel is speaking are ignored. It only reports live
 * state: warnings, captions and any recording of incidents are Sentinel's job,
 * and nothing here changes the integrity score. No audio is stored or sent.
 * Releases the microphone when the exam ends.
 */
export function useAudioAgent(params: {
  active: boolean;
  attemptId: string | null;
  userId: string;
  /** True while the system's own voice warning plays (playback-aware filtering). */
  isSystemSpeaking?: () => boolean;
}) {
  const { active, attemptId } = params;
  const [noise, setNoise] = useState<NoiseLevel>("Quiet");
  const [micState, setMicState] = useState<MicState>("idle");
  const [inputSilent, setInputSilent] = useState(false);
  const speakingRef = useLatest(params.isSystemSpeaking);
  const lastRef = useRef({ noise: "Quiet" as NoiseLevel, silent: false });

  useEffect(() => {
    if (!active || !attemptId) {
      setMicState("idle");
      setNoise("Quiet");
      setInputSilent(false);
      return;
    }

    let cancelled = false;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let sampler: ReturnType<typeof setInterval> | null = null;

    (async () => {
      try {
        // Echo cancellation helps against our own voice; AGC off keeps the baseline meaningful.
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false },
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        ctx = new AudioCtx();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.smoothingTimeConstant = 0.2;
        ctx.createMediaStreamSource(stream).connect(analyser);
        const time = new Float32Array(analyser.fftSize);
        const spectrum = new Float32Array(analyser.frequencyBinCount);
        const activity = new AudioActivityWindow();
        const calibration: number[] = [];
        const startedAt = Date.now();
        let baseline: number | null = null;
        setMicState("calibrating");

        sampler = setInterval(() => {
          analyser.getFloatTimeDomainData(time);
          analyser.getFloatFrequencyData(spectrum);
          const levelDb = rmsDb(time);
          const systemSpeaking = speakingRef.current?.() ?? false;

          if (baseline === null) {
            if (!systemSpeaking) calibration.push(levelDb);
            if (Date.now() - startedAt < CALIBRATION_MS) return;
            baseline = ambientBaseline(calibration);
            setMicState("running");
          }

          const kind = systemSpeaking ? null : classifyBlock({ levelDb, ...spectrumFeatures(spectrum, ctx!.sampleRate, analyser.fftSize) }, baseline);
          activity.push(kind);

          const next: NoiseLevel = activity.speechActive ? "Talking" : activity.noiseActive ? "Noise Detected" : "Quiet";
          if (next !== lastRef.current.noise) {
            lastRef.current.noise = next;
            setNoise(next);
          }
          if (activity.inputSilent !== lastRef.current.silent) {
            lastRef.current.silent = activity.inputSilent;
            setInputSilent(activity.inputSilent);
          }
        }, BLOCK_MS);
      } catch (err) {
        console.error("Microphone check failed:", err);
        if (!cancelled) setMicState("denied");
      }
    })();

    return () => {
      cancelled = true;
      if (sampler) clearInterval(sampler);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close().catch(() => {});
    };
  }, [active, attemptId, speakingRef]);

  return {
    noise,
    micState,
    speechActive: noise === "Talking",
    noiseActive: noise === "Noise Detected",
    inputSilent,
    /** Sentinel shows audio warnings as non-blocking captions; the old blocking popup is gone. */
    showAlert: false,
    dismissAlert: () => {},
  };
}
