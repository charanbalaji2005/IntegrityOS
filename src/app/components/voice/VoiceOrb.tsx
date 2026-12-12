import { useEffect, useRef, type MutableRefObject } from "react";
import type { EngineState } from "./useVoiceEngine";

const STATE_COLOR: Record<EngineState, [string, string]> = {
  idle: ["#d4d4d8", "#a1a1aa"],
  connecting: ["#c7d2fe", "#818cf8"],
  ready: ["#bfdbfe", "#3b82f6"],
  listening: ["#a7f3d0", "#10b981"],
  processing: ["#fde68a", "#f59e0b"],
  thinking: ["#ddd6fe", "#8b5cf6"],
  speaking: ["#bae6fd", "#0284c7"],
  interrupted: ["#fecdd3", "#f43f5e"],
  reconnecting: ["#fed7aa", "#f97316"],
  mic_unavailable: ["#e4e4e7", "#71717a"],
  paused: ["#e4e4e7", "#52525b"],
  completed: ["#bbf7d0", "#16a34a"],
};

/**
 * Central voice orb. While listening, radius and the outer ring are driven by the
 * real microphone waveform (Web Audio analyser). While the examiner speaks, the
 * pulse follows the synthesiser's word-boundary events. No synthetic waveform.
 */
export function VoiceOrb({
  state,
  analyserRef,
  speakingPulseRef,
  outputAnalyserRef,
  size = 260,
}: {
  state: EngineState;
  analyserRef: MutableRefObject<AnalyserNode | null>;
  speakingPulseRef: MutableRefObject<number>;
  outputAnalyserRef?: MutableRefObject<AnalyserNode | null>;
  size?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    let smooth = 0;
    const buf = new Float32Array(1024);

    const draw = () => {
      const s = stateRef.current;
      const [light, strong] = STATE_COLOR[s];
      // Speaking with server audio: visualise the examiner's actual voice.
      const out = s === "speaking" ? outputAnalyserRef?.current : null;
      const analyser = out ?? analyserRef.current;
      let rms = 0;
      let hasWave = false;
      if (analyser && (out || s === "listening" || s === "interrupted" || s === "ready")) {
        analyser.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        rms = Math.sqrt(sum / buf.length);
        hasWave = true;
      }
      let energy = Math.min(1, rms * 9);
      if (s === "speaking" && !out) {
        // Decays from the last spoken word boundary.
        const since = performance.now() - speakingPulseRef.current;
        energy = Math.max(0.15, Math.exp(-since / 220) * 0.8);
      }
      smooth = reduced ? energy * 0.3 : smooth * 0.8 + energy * 0.2;

      const c = size / 2;
      const base = size * 0.27;
      ctx.clearRect(0, 0, size, size);

      // glow
      const glow = ctx.createRadialGradient(c, c, base * 0.6, c, c, size / 2);
      glow.addColorStop(0, `${strong}55`);
      glow.addColorStop(1, `${strong}00`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(c, c, base * (1.35 + smooth * 0.5), 0, Math.PI * 2);
      ctx.fill();

      // waveform ring from the actual audio samples
      if (hasWave) {
        ctx.beginPath();
        const points = 128;
        for (let i = 0; i <= points; i++) {
          const a = (i / points) * Math.PI * 2;
          const sample = buf[Math.floor((i % points) * (buf.length / points))] || 0;
          const r = base * 1.18 + sample * base * 1.6;
          const x = c + Math.cos(a) * r;
          const y = c + Math.sin(a) * r;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = `${strong}aa`;
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      // core
      const r = base * (1 + smooth * 0.22);
      const core = ctx.createRadialGradient(c - r * 0.35, c - r * 0.35, r * 0.1, c, c, r);
      core.addColorStop(0, "#ffffff");
      core.addColorStop(0.45, light);
      core.addColorStop(1, strong);
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(c, c, r, 0, Math.PI * 2);
      ctx.fill();

      // thinking / processing spinner arc
      if (s === "thinking" || s === "processing" || s === "connecting" || s === "reconnecting") {
        const t = performance.now() / (reduced ? 2000 : 600);
        ctx.beginPath();
        ctx.arc(c, c, base * 1.3, t, t + Math.PI * 0.6);
        ctx.strokeStyle = strong;
        ctx.lineWidth = 3;
        ctx.lineCap = "round";
        ctx.stroke();
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [size, analyserRef, speakingPulseRef, outputAnalyserRef]);

  return (
    <canvas
      ref={canvasRef}
      style={{ width: size, height: size }}
      role="img"
      aria-label={`Voice examiner is ${state.replace("_", " ")}`}
    />
  );
}
