import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { type LiveSnapshot, type NetworkStatus, useLatest } from "../types";
import { assessCamera, type CameraAssessment, frameDifference, frameStats, rgbaToGray } from "./camera-analysis";
import { message, RULE_TITLES, type SentinelLang } from "./messages";
import { buildObservations } from "./observations";
import { blockingHold, createSentinel, currentWarning, type LifecycleState, OPEN_STATES, RULE_IDS, type SentinelAction, type SentinelEngine, type SentinelRuleId, stepSentinel } from "./rules";
import { type Caption, SentinelVoice } from "./voice";

const TICK_MS = 500;
const CAMERA_SAMPLE_MS = 1000;
const ANALYSIS_W = 320;
const ANALYSIS_H = 240;
const LANG_KEY = "sentinel-lang";
const MUTE_KEY = "sentinel-muted";
/** Faculty are alerted (and soft problems may be bypassed) after this long on hold. */
export const HOLD_ALERT_MS = 60_000;
/** Total time the exam clock may be frozen by camera holds in one exam. */
export const MAX_FROZEN_MS = 10 * 60_000;

export interface SentinelPopup {
  key: string;
  rule: SentinelRuleId;
  title: string;
  text: string;
  level: number;
}

export interface SentinelHold {
  rule: SentinelRuleId;
  title: string;
  text: string;
  startedAt: number;
  /** False once the 10-minute frozen-clock budget is used up. */
  clockFrozen: boolean;
  /** A soft problem the detector may have wrong: the candidate may continue. */
  canContinue: boolean;
}

export interface SentinelHistoryItem {
  key: string;
  rule: SentinelRuleId;
  title: string;
  at: number;
  outcome: "open" | "resolved" | "escalated";
  spoken: boolean;
}

export interface SentinelView {
  states: Record<SentinelRuleId, LifecycleState>;
  current: { rule: SentinelRuleId; title: string; text: string; level: number; state: LifecycleState } | null;
  history: SentinelHistoryItem[];
  camera: CameraAssessment | null;
}

/** One voice instance per exam page (audio monitoring needs `isSpeaking` before Sentinel runs). */
export function useSentinelVoice() {
  const voice = useMemo(() => new SentinelVoice(), []);
  useEffect(() => () => voice.stop(), [voice]);
  return voice;
}

function postEvent(attemptId: string, body: Record<string, unknown>) {
  void fetch("/api/ai-proctoring/sentinel-event", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ attemptId, ...body }),
  }).catch(() => {}); // best effort: the warning itself already reached the candidate
}

/** Samples the camera on-device about once a second (no extra getUserMedia). */
function useCameraQuality(active: boolean, stream: MediaStream | null) {
  const [assessment, setAssessment] = useState<CameraAssessment | null>(null);
  useEffect(() => {
    if (!active || !stream) {
      setAssessment(null);
      return;
    }
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    void video.play().catch(() => {});
    const canvas = document.createElement("canvas");
    canvas.width = ANALYSIS_W;
    canvas.height = ANALYSIS_H;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    let prev: Uint8Array | null = null;
    let frozenSince: number | null = null;

    const timer = setInterval(() => {
      const track = stream.getVideoTracks()[0];
      const settings = track?.getSettings();
      const available = Boolean(track && track.readyState === "live" && video.readyState >= 2 && ctx);
      if (!available || !ctx) {
        setAssessment(assessCamera({ stats: null, frozenForMs: 0, resolution: null, frameRate: null, available: false }));
        return;
      }
      ctx.drawImage(video, 0, 0, ANALYSIS_W, ANALYSIS_H);
      const gray = rgbaToGray(ctx.getImageData(0, 0, ANALYSIS_W, ANALYSIS_H).data, ANALYSIS_W, ANALYSIS_H);
      const now = Date.now();
      if (prev && frameDifference(prev, gray) < 0.05) frozenSince ??= now;
      else frozenSince = null;
      prev = gray;
      setAssessment(
        assessCamera({
          stats: frameStats(gray, ANALYSIS_W, ANALYSIS_H),
          frozenForMs: frozenSince ? now - frozenSince : 0,
          resolution: settings?.width && settings?.height ? { width: settings.width, height: settings.height } : null,
          frameRate: settings?.frameRate ?? null,
          available: true,
        }),
      );
    }, CAMERA_SAMPLE_MS);

    return () => {
      clearInterval(timer);
      video.pause();
      video.srcObject = null; // the stream itself belongs to the exam page
    };
  }, [active, stream]);
  return assessment;
}

/**
 * Integrity Sentinel, the active AI invigilator:
 *   Detect → Notify → Correct → Verify → Resolve (or escalate to a human).
 * Runs on top of the existing monitoring agents; it never pauses, fails or
 * scores a candidate.
 */
export function useSentinel(params: {
  active: boolean;
  attemptId: string | null;
  cameraStream: MediaStream | null;
  voice: SentinelVoice;
  live: LiveSnapshot | null;
  cameraLost: boolean;
  micLost: boolean;
  audio: { enabled: boolean; micState: string; speechActive: boolean; noiseActive: boolean; inputSilent: boolean };
  fullscreen: { watched: boolean; supported: boolean; isFullscreen: boolean };
  network: NetworkStatus;
  accommodation?: boolean;
}) {
  const { active, attemptId, voice } = params;
  const camera = useCameraQuality(active, params.cameraStream);
  const inputsRef = useLatest({ ...params, camera });

  const [lang, setLangState] = useState<SentinelLang>(() => (localStorage.getItem(LANG_KEY) as SentinelLang) || "en");
  const [muted, setMutedState] = useState(() => localStorage.getItem(MUTE_KEY) === "1");
  const langRef = useLatest(lang);
  const [caption, setCaption] = useState<Caption | null>(null);
  const [view, setView] = useState<SentinelView>({
    states: Object.fromEntries(RULE_IDS.map((id) => [id, "NORMAL"])) as Record<SentinelRuleId, LifecycleState>,
    current: null,
    history: [],
    camera: null,
  });
  const engineRef = useRef<SentinelEngine>(createSentinel({ accommodation: params.accommodation }));
  const historyRef = useRef<SentinelHistoryItem[]>([]);

  useEffect(() => {
    voice.muted = muted;
    localStorage.setItem(MUTE_KEY, muted ? "1" : "0");
  }, [voice, muted]);
  useEffect(() => localStorage.setItem(LANG_KEY, lang), [lang]);
  useEffect(() => voice.onCaption(setCaption) as () => void, [voice]);

  // Corrective popup (auto-dismissed by the UI after 5 s) and the camera hold.
  const [popup, setPopup] = useState<SentinelPopup | null>(null);
  const [hold, setHold] = useState<SentinelHold | null>(null);
  const bypassRef = useRef<Set<SentinelRuleId>>(new Set());
  const holdRef = useRef<{ rule: SentinelRuleId; startedAt: number; alerted: boolean } | null>(null);
  const frozenMsRef = useRef(0);

  useEffect(() => {
    if (!active || !attemptId) return;
    engineRef.current = createSentinel({ accommodation: inputsRef.current.accommodation });
    bypassRef.current = new Set();
    holdRef.current = null;
    // The frozen-clock budget survives reloads of the same attempt.
    const budgetKey = `sentinel-frozen-ms:${attemptId}`;
    frozenMsRef.current = Number(localStorage.getItem(budgetKey)) || 0;

    const act = (a: SentinelAction, eng: SentinelEngine) => {
      const r = eng.rules[a.rule];
      const s = eng.states[a.rule];
      const title = RULE_TITLES[a.rule];
      const l = langRef.current;
      const text = message(l, a.rule);
      const base = { rule: a.rule, category: r.category, language: l };
      const hist = historyRef.current;
      const open = hist.find((h) => h.rule === a.rule && h.outcome === "open");
      const show = (level: number) => setPopup({ key: `${a.rule}-${Date.now()}`, rule: a.rule, title, text, level });

      switch (a.kind) {
        case "visual":
          if (!open) historyRef.current = [{ key: `${a.rule}-${Date.now()}`, rule: a.rule, title, at: Date.now(), outcome: "open" as const, spoken: false }, ...hist].slice(0, 12);
          show(a.level);
          break;
        case "voice":
          voice.say({ id: a.rule, text, fallbackText: message("en", a.rule), lang: l, priority: r.priority });
          if (open) open.spoken = true;
          show(Math.max(2, s.level));
          postEvent(attemptId, { ...base, kind: "warning", durationMs: Date.now() - (s.since ?? Date.now()), occurrences: s.occurrences.length, startedAt: s.since ?? undefined });
          break;
        case "record":
          postEvent(attemptId, { ...base, kind: "record", durationMs: a.durationMs, occurrences: a.occurrences });
          break;
        case "escalate":
          // The candidate keeps the instruction they already have; only the proctor is told.
          if (open) open.outcome = "escalated";
          postEvent(attemptId, { ...base, kind: "escalate", durationMs: a.durationMs, occurrences: a.occurrences });
          break;
        case "resolved":
          voice.withdraw(a.rule);
          bypassRef.current.delete(a.rule);
          if (open) open.outcome = "resolved";
          setPopup((p) => (p?.rule === a.rule ? null : p));
          if (a.afterWarning) toast.success(message(l, "resolved"), { duration: 2500 });
          if (a.rule === "speech") {
            // Every talking segment goes to the timeline at its real start, so reviewers can find it in the recording.
            postEvent(attemptId, { ...base, kind: "segment", durationMs: a.durationMs, occurrences: 0, startedAt: a.startedAt });
          } else if (a.afterWarning) {
            postEvent(attemptId, { ...base, kind: "resolved", durationMs: a.durationMs, occurrences: 0 });
          }
          break;
      }
    };

    let signature = "";
    let lastTick = Date.now();
    const timer = setInterval(() => {
      const i = inputsRef.current;
      const now = Date.now();
      const dt = now - lastTick;
      lastTick = now;
      const obs = buildObservations(
        {
          live: i.live,
          camera: i.camera,
          cameraLost: i.cameraLost,
          hasStream: Boolean(i.cameraStream),
          audio: { ...i.audio, micLost: i.micLost },
          pageHidden: document.hidden,
          fullscreen: i.fullscreen,
          network: i.network,
        },
        now,
      );
      const { engine, actions } = stepSentinel(engineRef.current, obs, now);
      engineRef.current = engine;
      for (const a of actions) act(a, engine);

      // Camera hold: start, end, faculty alert, frozen-clock budget.
      const holdRule = blockingHold(engine, now);
      const effective = holdRule && !bypassRef.current.has(holdRule) ? holdRule : null;
      const prev = holdRef.current;
      const category = "technical";
      if (prev && (!effective || effective !== prev.rule)) {
        postEvent(attemptId, { rule: prev.rule, category, language: langRef.current, kind: "hold_end", durationMs: now - prev.startedAt, occurrences: 0 });
        holdRef.current = null;
      }
      if (effective && !holdRef.current) {
        holdRef.current = { rule: effective, startedAt: now, alerted: false };
        postEvent(attemptId, { rule: effective, category, language: langRef.current, kind: "hold", durationMs: 0, occurrences: 0, startedAt: now });
      }
      const h = holdRef.current;
      let clockFrozen = false;
      if (h) {
        if (frozenMsRef.current < MAX_FROZEN_MS) {
          clockFrozen = true;
          frozenMsRef.current += dt;
          localStorage.setItem(budgetKey, String(Math.round(frozenMsRef.current)));
        }
        if (!h.alerted && now - h.startedAt >= HOLD_ALERT_MS) {
          h.alerted = true;
          postEvent(attemptId, { rule: h.rule, category, language: langRef.current, kind: "hold_alert", durationMs: now - h.startedAt, occurrences: 0 });
        }
        const nextHold: SentinelHold = {
          rule: h.rule,
          title: RULE_TITLES[h.rule],
          text: message(langRef.current, h.rule),
          startedAt: h.startedAt,
          clockFrozen,
          canContinue: engine.rules[h.rule].bypassable && now - h.startedAt >= HOLD_ALERT_MS,
        };
        setHold((cur) =>
          cur && cur.rule === nextHold.rule && cur.clockFrozen === nextHold.clockFrozen && cur.canContinue === nextHold.canContinue && cur.text === nextHold.text ? cur : nextHold,
        );
      } else {
        setHold((cur) => (cur ? null : cur));
      }

      const cur = currentWarning(engine);
      const sig = `${RULE_IDS.map((id) => engine.states[id].state).join(",")}|${cur}|${actions.length}|${langRef.current}|${i.camera?.state}`;
      if (sig === signature) return;
      signature = sig;
      setView({
        states: Object.fromEntries(RULE_IDS.map((id) => [id, engine.states[id].state])) as Record<SentinelRuleId, LifecycleState>,
        current: cur
          ? { rule: cur, title: RULE_TITLES[cur], text: message(langRef.current, cur), level: engine.states[cur].level, state: engine.states[cur].state }
          : null,
        history: [...historyRef.current],
        camera: i.camera,
      });
    }, TICK_MS);

    return () => {
      clearInterval(timer);
      voice.stop();
      const h = holdRef.current;
      if (h) postEvent(attemptId, { rule: h.rule, category: "technical", language: langRef.current, kind: "hold_end", durationMs: Date.now() - h.startedAt, occurrences: 0 });
      holdRef.current = null;
      setHold(null);
    };
  }, [active, attemptId, voice, inputsRef, langRef]);

  const dismissPopup = useCallback(() => setPopup(null), []);
  const anyOpen = RULE_IDS.some((id) => OPEN_STATES.has(view.states[id]));
  return {
    ...view,
    camera,
    caption: anyOpen ? caption : null,
    popup,
    dismissPopup,
    hold,
    /** Soft camera problems only (the detector may be wrong): continue and let faculty review. */
    continueAnyway: () => {
      const h = holdRef.current;
      if (!h || !engineRef.current.rules[h.rule].bypassable) return;
      bypassRef.current.add(h.rule);
      postEvent(attemptId ?? "", { rule: h.rule, category: "technical", language: lang, kind: "hold_alert", durationMs: Date.now() - h.startedAt, occurrences: 0 });
    },
    lang,
    setLang: setLangState,
    muted,
    setMuted: setMutedState,
    voiceSupported: voice.supported,
  };
}
