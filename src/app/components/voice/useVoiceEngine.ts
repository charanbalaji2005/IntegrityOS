import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Browser half of the voice pipeline:
 *  - microphone capture (echo cancellation + noise suppression + AGC where supported)
 *  - Web Audio analyser → real input level / waveform (drives the orb)
 *  - energy-based voice activity detection with an adaptive noise floor
 *  - utterance capture with MediaRecorder (sent to server STT) or the Web Speech
 *    API as a fallback when server STT is unavailable
 *  - speech synthesis with per-language voice selection and barge-in
 *  - device selection and automatic microphone reconnection
 * The microphone is only open while a viva is running; nothing listens in the background.
 */

export type EngineState =
  | "idle"
  | "connecting"
  | "ready"
  | "listening"
  | "processing"
  | "thinking"
  | "speaking"
  | "interrupted"
  | "reconnecting"
  | "mic_unavailable"
  | "paused"
  | "completed";

export type TalkMode = "hands_free" | "push_to_talk";
export type SttMode = "server" | "browser";

export interface EngineOptions {
  /** Called with a finished utterance (audio for server STT, text for browser STT). */
  onUtterance: (u: { audio?: Blob; text?: string }) => void;
  silenceMs?: number;
}

const MAX_UTTERANCE_MS = 90_000;
const MIN_SPEECH_MS = 350;
const BARGE_IN_MS = 280;

type SpeechRecognitionCtor = new () => {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null;
  onend: (() => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

export function browserSpeechRecognition(): SpeechRecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

function pickRecorderMime(): string {
  const options = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  return options.find((m) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(m)) ?? "";
}

export function useVoiceEngine({ onUtterance, silenceMs = 1800 }: EngineOptions) {
  const [state, setState] = useState<EngineState>("idle");
  const [level, setLevel] = useState(0);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string>("");
  const [muted, setMutedState] = useState(false);
  const [talkMode, setTalkMode] = useState<TalkMode>("hands_free");
  const [sttMode, setSttMode] = useState<SttMode>("server");
  const [interim, setInterim] = useState("");
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [voiceName, setVoiceName] = useState<string>("");
  const [speechRate, setSpeechRate] = useState(1);
  const [error, setError] = useState<string | null>(null);
  /** True when the browser could not speak (no voice / blocked). Questions stay on screen. */
  const [speechProblem, setSpeechProblem] = useState(false);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  /** Analyser on the examiner's audio output (server TTS), for the orb. */
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number>(0);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const recognitionRef = useRef<InstanceType<SpeechRecognitionCtor> | null>(null);
  const stateRef = useRef<EngineState>("idle");
  const onUtteranceRef = useRef(onUtterance);
  const speakingPulseRef = useRef(0);
  const langRef = useRef("en-IN");
  const vad = useRef({ floor: 0.01, speechSince: 0, silentSince: 0, heard: false, recStart: 0, bargeSince: 0 });
  const deviceRef = useRef("");
  const reconnectTries = useRef(0);
  const lastLevelAt = useRef(0);

  onUtteranceRef.current = onUtterance;
  const set = useCallback((s: EngineState) => {
    stateRef.current = s;
    setState(s);
  }, []);

  // ── voices ──
  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    const load = () => setVoices(window.speechSynthesis.getVoices());
    load();
    window.speechSynthesis.addEventListener("voiceschanged", load);
    return () => window.speechSynthesis.removeEventListener("voiceschanged", load);
  }, []);

  const refreshDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      setDevices(all.filter((d) => d.kind === "audioinput"));
    } catch {
      /* ignore */
    }
  }, []);

  // ── recording ──
  const stopRecorder = useCallback((deliver: boolean) => {
    const rec = recorderRef.current;
    recorderRef.current = null;
    if (!rec || rec.state === "inactive") return;
    rec.onstop = () => {
      const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
      chunksRef.current = [];
      if (deliver && blob.size > 1500) onUtteranceRef.current({ audio: blob });
    };
    rec.stop();
  }, []);

  const startRecorder = useCallback(() => {
    const stream = streamRef.current;
    if (!stream || recorderRef.current) return;
    const mime = pickRecorderMime();
    // 128 kbps opus: noticeably better recognition than the browser default (~32 kbps).
    const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 128000 });
    chunksRef.current = [];
    rec.ondataavailable = (e) => e.data.size && chunksRef.current.push(e.data);
    rec.start(250);
    recorderRef.current = rec;
    vad.current.recStart = performance.now();
    vad.current.heard = false;
    vad.current.speechSince = 0;
    vad.current.silentSince = 0;
  }, []);

  // ── browser STT fallback ──
  const startBrowserRecognition = useCallback(() => {
    const Ctor = browserSpeechRecognition();
    if (!Ctor || recognitionRef.current) return;
    const rec = new Ctor();
    rec.lang = langRef.current;
    rec.continuous = talkMode === "push_to_talk";
    rec.interimResults = true;
    let finalText = "";
    rec.onresult = (e) => {
      let live = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += `${r[0].transcript} `;
        else live += r[0].transcript;
      }
      setInterim(`${finalText}${live}`.trim());
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed") set("mic_unavailable");
    };
    rec.onend = () => {
      recognitionRef.current = null;
      setInterim("");
      const text = finalText.trim();
      if (text) onUtteranceRef.current({ text });
      else if (stateRef.current === "listening" && talkMode === "hands_free") startBrowserRecognition();
    };
    rec.start();
    recognitionRef.current = rec;
  }, [talkMode, set]);

  const stopBrowserRecognition = useCallback((deliver: boolean) => {
    const rec = recognitionRef.current;
    if (!rec) return;
    if (deliver) rec.stop();
    else {
      rec.onend = null;
      rec.abort();
      recognitionRef.current = null;
      setInterim("");
    }
  }, []);

  // ── speech synthesis ──
  const pickVoice = useCallback(
    (bcp47: string) => {
      const all = window.speechSynthesis?.getVoices() ?? [];
      if (voiceName) {
        const chosen = all.find((v) => v.name === voiceName);
        if (chosen && chosen.lang.slice(0, 2) === bcp47.slice(0, 2)) return chosen;
      }
      // Neural/online voices (Edge "Natural", Chrome "Google") sound far less robotic.
      const natural = (v: SpeechSynthesisVoice) => /natural|neural|online|google|premium|enhanced/i.test(v.name);
      const lang2 = bcp47.slice(0, 2);
      return (
        all.find((v) => v.lang === bcp47 && natural(v)) ||
        all.find((v) => v.lang.startsWith(lang2) && natural(v)) ||
        all.find((v) => v.lang === bcp47) ||
        all.find((v) => v.lang.startsWith(bcp47.slice(0, 2))) ||
        all.find((v) => v.lang.startsWith("en")) ||
        null
      );
    },
    [voiceName],
  );

  const stopAudio = useCallback(() => {
    const a = audioRef.current;
    audioRef.current = null;
    if (a) {
      a.onended = null;
      a.onerror = null;
      a.pause();
      a.dispatchEvent(new Event("voice-cancel"));
    }
  }, []);

  const cancelSpeech = useCallback(() => {
    window.speechSynthesis?.cancel();
    stopAudio();
  }, [stopAudio]);

  /**
   * Plays server-synthesised speech part by part (the next part is fetched while the
   * current one plays). Resolves true when finished, false if interrupted; rejects if
   * the first part cannot be fetched so the caller can fall back to browser speech.
   */
  const speakAudio = useCallback(
    async (fetchPart: (i: number) => Promise<{ blob: Blob; parts: number }>): Promise<boolean> => {
      window.speechSynthesis?.cancel();
      stopAudio();
      let current = await fetchPart(0);
      vad.current.bargeSince = 0;
      set("speaking");
      for (let i = 0; ; i++) {
        const next = i + 1 < current.parts ? fetchPart(i + 1).catch(() => null) : Promise.resolve(null);
        const url = URL.createObjectURL(current.blob);
        const audio = new Audio(url);
        audioRef.current = audio;
        const ctx = ctxRef.current;
        if (ctx) {
          try {
            const src = ctx.createMediaElementSource(audio);
            const an = ctx.createAnalyser();
            an.fftSize = 1024;
            src.connect(an);
            an.connect(ctx.destination);
            outputAnalyserRef.current = an;
          } catch {
            /* plays normally without the visualiser */
          }
        }
        const finished = await new Promise<boolean>((resolve) => {
          audio.onended = () => resolve(true);
          audio.onerror = () => resolve(false);
          audio.addEventListener("voice-cancel", () => resolve(false));
          audio.play().catch(() => resolve(false));
        });
        URL.revokeObjectURL(url);
        outputAnalyserRef.current = null;
        if (!finished || stateRef.current !== "speaking") return false;
        const n = await next;
        if (!n) return true;
        current = n;
      }
    },
    [set, stopAudio],
  );

  /** Waits (briefly) for the browser's voice list, which loads asynchronously. */
  const voicesReady = useCallback(
    () =>
      new Promise<void>((resolve) => {
        const synth = window.speechSynthesis;
        if (synth.getVoices().length) return resolve();
        const done = () => {
          synth.removeEventListener("voiceschanged", done);
          resolve();
        };
        synth.addEventListener("voiceschanged", done);
        setTimeout(done, 1500);
      }),
    [],
  );

  /**
   * Speaks text with the browser voice. Resolves true if finished, false if
   * interrupted. Works around Chromium/Brave bugs: speak() right after cancel() is
   * dropped, an utterance that is garbage-collected never fires onend, and long
   * speech can stall — a watchdog guarantees the viva never hangs on silence.
   */
  const speak = useCallback(
    async (text: string): Promise<boolean> => {
      if (!("speechSynthesis" in window)) {
        setSpeechProblem(true);
        return true;
      }
      const synth = window.speechSynthesis;
      synth.cancel();
      stopAudio();
      await voicesReady();
      await new Promise((r) => setTimeout(r, 80)); // let cancel() settle
      vad.current.bargeSince = 0;
      set("speaking");
      return new Promise<boolean>((resolve) => {
        const u = new SpeechSynthesisUtterance(text);
        const v = pickVoice(langRef.current);
        if (v) u.voice = v;
        // A language with no installed voice can make Chromium stay silent: use the voice's own.
        u.lang = v?.lang ?? "en-US";
        u.rate = speechRate;
        utteranceRef.current = u; // keep a reference so onend is not lost to GC
        let started = false;
        let settled = false;
        const timers: number[] = [];
        const finish = (ok: boolean) => {
          if (settled) return;
          settled = true;
          timers.forEach(clearTimeout);
          clearInterval(keepAlive);
          utteranceRef.current = null;
          resolve(ok);
        };
        u.onstart = () => {
          started = true;
          setSpeechProblem(false);
        };
        u.onboundary = () => {
          speakingPulseRef.current = performance.now();
        };
        u.onend = () => finish(stateRef.current === "speaking");
        u.onerror = (e) => {
          if (e.error !== "interrupted" && e.error !== "canceled") setSpeechProblem(true);
          finish(false);
        };
        synth.speak(u);
        // Chromium sometimes queues in a paused state.
        if (synth.paused) synth.resume();
        // Long utterances stall in Chromium after ~15 s unless nudged.
        const keepAlive = window.setInterval(() => {
          if (synth.speaking && !synth.paused) {
            synth.pause();
            synth.resume();
          }
        }, 10_000);
        // Never started → the browser can't speak; continue with on-screen text.
        timers.push(
          window.setTimeout(() => {
            if (!started) {
              setSpeechProblem(true);
              synth.cancel();
              finish(stateRef.current === "speaking");
            }
          }, 4000),
        );
        // Hard cap (~ reading time + margin) in case onend never fires.
        timers.push(window.setTimeout(() => finish(stateRef.current === "speaking"), 6000 + text.length * 90));
      });
    },
    [pickVoice, speechRate, set, voicesReady, stopAudio],
  );

  // ── analyser loop: level, VAD, barge-in ──
  const loop = useCallback(() => {
    const analyser = analyserRef.current;
    if (!analyser) return;
    const buf = new Float32Array(analyser.fftSize);
    const tick = () => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const rms = Math.sqrt(sum / buf.length);
      const now = performance.now();
      // React state only ~8×/s; the orb reads the analyser directly every frame.
      if (now - lastLevelAt.current > 120) {
        lastLevelAt.current = now;
        setLevel(rms);
      }
      const v = vad.current;
      const s = stateRef.current;

      // Adaptive noise floor: follows quiet input, rises slowly.
      if (s !== "speaking") v.floor = rms < v.floor ? v.floor * 0.9 + rms * 0.1 : v.floor * 0.999 + rms * 0.001;
      const threshold = Math.max(0.018, v.floor * 3);
      const isSpeech = rms > threshold;

      if (s === "listening" && talkModeRef.current === "hands_free" && sttModeRef.current === "server") {
        if (isSpeech) {
          v.silentSince = 0;
          if (!v.speechSince) v.speechSince = now;
          if (now - v.speechSince > MIN_SPEECH_MS) v.heard = true;
        } else {
          v.speechSince = 0;
          if (!v.silentSince) v.silentSince = now;
          if (v.heard && now - v.silentSince > silenceMsRef.current) {
            set("processing");
            stopRecorder(true);
          }
        }
        // Long silence with nothing said: restart the clip so it stays small.
        if (!v.heard && now - v.recStart > 30_000) {
          stopRecorder(false);
          startRecorder();
        }
        if (now - v.recStart > MAX_UTTERANCE_MS) {
          set("processing");
          stopRecorder(true);
        }
      }

      // Barge-in: the student starts talking over the examiner. A higher bar than
      // normal VAD because echo cancellation is imperfect on some laptops.
      if (s === "speaking" && talkModeRef.current === "hands_free" && !mutedRef.current) {
        if (rms > Math.max(0.05, v.floor * 6)) {
          if (!v.bargeSince) v.bargeSince = now;
          if (now - v.bargeSince > BARGE_IN_MS) {
            v.bargeSince = 0;
            set("interrupted");
            window.speechSynthesis?.cancel();
            const a = audioRef.current;
            if (a) {
              audioRef.current = null;
              a.pause();
              a.dispatchEvent(new Event("voice-cancel"));
            }
          }
        } else v.bargeSince = 0;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [set, startRecorder, stopRecorder]);

  const talkModeRef = useRef(talkMode);
  const sttModeRef = useRef(sttMode);
  const mutedRef = useRef(muted);
  const silenceMsRef = useRef(silenceMs);
  talkModeRef.current = talkMode;
  sttModeRef.current = sttMode;
  mutedRef.current = muted;
  silenceMsRef.current = silenceMs;

  // ── microphone lifecycle ──
  const releaseMic = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    stopRecorder(false);
    stopBrowserRecognition(false);
    streamRef.current?.getTracks().forEach((t) => {
      t.onended = null;
      t.stop();
    });
    streamRef.current = null;
    analyserRef.current = null;
    ctxRef.current?.close().catch(() => undefined);
    ctxRef.current = null;
    setLevel(0);
  }, [stopRecorder, stopBrowserRecognition]);

  const openMic = useCallback(
    async (id?: string): Promise<boolean> => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError("This browser cannot access a microphone. Use text mode instead.");
        set("mic_unavailable");
        return false;
      }
      if (!window.isSecureContext) {
        setError("Microphone access needs HTTPS (or localhost). Use text mode instead.");
        set("mic_unavailable");
        return false;
      }
      releaseMic();
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            deviceId: id ? { exact: id } : undefined,
            echoCancellation: true,
            // Browser noise suppression garbles speech on many laptop mics; Whisper
            // handles background noise better on its own.
            noiseSuppression: false,
            autoGainControl: true,
            sampleRate: 48000,
            channelCount: 1,
          },
        });
        streamRef.current = stream;
        const ctx = new AudioContext();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.6;
        src.connect(analyser);
        ctxRef.current = ctx;
        analyserRef.current = analyser;
        const track = stream.getAudioTracks()[0];
        deviceRef.current = track.getSettings().deviceId ?? id ?? "";
        setDeviceId(deviceRef.current);
        track.enabled = !mutedRef.current;
        // Unplugged headset / revoked permission → try to reconnect.
        track.onended = () => void reconnect();
        reconnectTries.current = 0;
        setError(null);
        await refreshDevices();
        loop();
        return true;
      } catch (err) {
        const name = err instanceof DOMException ? err.name : "";
        setError(
          name === "NotAllowedError"
            ? "Microphone permission was denied. Allow it in the browser's site settings, or continue in text mode."
            : name === "NotFoundError"
              ? "No microphone was found. Connect one, or continue in text mode."
              : "The microphone could not be started. Continue in text mode or try another device.",
        );
        set("mic_unavailable");
        return false;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [releaseMic, refreshDevices, loop, set],
  );

  const reconnect = useCallback(async () => {
    if (reconnectTries.current >= 3) {
      set("mic_unavailable");
      return;
    }
    reconnectTries.current++;
    const prev = stateRef.current;
    set("reconnecting");
    await new Promise((r) => setTimeout(r, 800 * reconnectTries.current));
    // Fall back to the default device if the chosen one disappeared.
    const ok = await openMic(reconnectTries.current > 1 ? undefined : deviceRef.current || undefined);
    if (ok) set(prev === "listening" ? "ready" : prev === "reconnecting" ? "ready" : prev);
  }, [openMic, set]);

  useEffect(() => {
    const onChange = () => void refreshDevices();
    navigator.mediaDevices?.addEventListener?.("devicechange", onChange);
    return () => navigator.mediaDevices?.removeEventListener?.("devicechange", onChange);
  }, [refreshDevices]);

  useEffect(() => () => {
    releaseMic();
    window.speechSynthesis?.cancel();
    stopAudio();
  }, [releaseMic, stopAudio]);

  /** Records a short sample from the live mic so the student can hear what the server receives. */
  const recordSample = useCallback(async (ms = 3000): Promise<Blob | null> => {
    const stream = streamRef.current;
    if (!stream) return null;
    const mime = pickRecorderMime();
    const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), audioBitsPerSecond: 128000 });
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const done = new Promise<Blob>((resolve) => {
      rec.onstop = () => resolve(new Blob(chunks, { type: rec.mimeType || "audio/webm" }));
    });
    rec.start(250);
    setTimeout(() => rec.state !== "inactive" && rec.stop(), ms);
    return done;
  }, []);

  // ── public controls ──
  const startListening = useCallback(() => {
    if (mutedRef.current) {
      set("ready");
      return;
    }
    set("listening");
    if (sttModeRef.current === "browser") startBrowserRecognition();
    else if (talkModeRef.current === "hands_free") startRecorder();
  }, [set, startBrowserRecognition, startRecorder]);

  const stopListening = useCallback(
    (deliver: boolean) => {
      if (sttModeRef.current === "browser") stopBrowserRecognition(deliver);
      else stopRecorder(deliver);
      if (deliver) set("processing");
    },
    [set, stopBrowserRecognition, stopRecorder],
  );

  /** Push-to-talk: press. */
  const pttDown = useCallback(() => {
    if (mutedRef.current || !streamRef.current) return;
    if (stateRef.current === "speaking") cancelSpeech();
    set("listening");
    if (sttModeRef.current === "browser") startBrowserRecognition();
    else startRecorder();
  }, [set, startBrowserRecognition, startRecorder, cancelSpeech]);

  /** Push-to-talk: release. */
  const pttUp = useCallback(() => {
    if (stateRef.current !== "listening") return;
    stopListening(true);
  }, [stopListening]);

  const setMuted = useCallback(
    (m: boolean) => {
      setMutedState(m);
      mutedRef.current = m;
      streamRef.current?.getAudioTracks().forEach((t) => (t.enabled = !m));
      if (m && stateRef.current === "listening") {
        stopListening(false);
        set("ready");
      }
    },
    [set, stopListening],
  );

  const selectDevice = useCallback(
    async (id: string) => {
      const prev = stateRef.current;
      const ok = await openMic(id);
      if (ok) {
        set(prev === "mic_unavailable" ? "ready" : prev === "listening" ? "ready" : prev);
        if (prev === "listening") startListening();
      }
    },
    [openMic, set, startListening],
  );

  const setLanguage = useCallback((bcp47: string) => {
    langRef.current = bcp47;
  }, []);

  return {
    state,
    setState: set,
    level,
    analyserRef,
    speakingPulseRef,
    devices,
    deviceId,
    selectDevice,
    muted,
    setMuted,
    talkMode,
    setTalkMode,
    sttMode,
    setSttMode,
    interim,
    voices,
    voiceName,
    setVoiceName,
    speechRate,
    setSpeechRate,
    error,
    openMic,
    releaseMic,
    speak,
    recordSample,
    speechProblem,
    speakAudio,
    outputAnalyserRef,
    cancelSpeech,
    startListening,
    stopListening,
    pttDown,
    pttUp,
    setLanguage,
    stateRef,
  };
}
