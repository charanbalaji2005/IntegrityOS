import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  Keyboard,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
  Pause,
  Play,
  PhoneOff,
  Send,
  Settings2,
  Signal,
  Wifi,
  WifiOff,
} from "lucide-react";
import { toast } from "sonner";
import { CodePanel } from "./CodePanel";
import { browserSpeechRecognition, type EngineState, useVoiceEngine } from "./useVoiceEngine";
import { VoiceOrb } from "./VoiceOrb";
import { VoiceReportView } from "./VoiceReportView";
import {
  LANGUAGES,
  type AssignedVoiceAssessment,
  type ProviderStatus,
  VoiceApiError,
  voiceApi,
  type VoiceSession,
} from "./voice-api";

const STATE_LABEL: Record<EngineState, string> = {
  idle: "Idle",
  connecting: "Connecting…",
  ready: "Ready",
  listening: "Listening…",
  processing: "Transcribing…",
  thinking: "Thinking…",
  speaking: "Speaking",
  interrupted: "Interrupted — go ahead",
  reconnecting: "Reconnecting…",
  mic_unavailable: "Microphone unavailable",
  paused: "Paused",
  completed: "Assessment completed",
};

const bcp = (code: string) => LANGUAGES.find((l) => l.code === code)?.bcp47 ?? "en-IN";

// ════════════════════════════════════════════════════════════════════════════
export function VoiceVivaStudio() {
  const [view, setView] = useState<{ kind: "home" } | { kind: "session"; id: string; autoStart?: boolean } | { kind: "report"; session: VoiceSession }>({ kind: "home" });
  const [status, setStatus] = useState<ProviderStatus | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [history, setHistory] = useState<VoiceSession[]>([]);

  const refresh = useCallback(() => {
    voiceApi.listMine().then(setHistory).catch(() => undefined);
  }, []);
  useEffect(() => {
    voiceApi.status().then(setStatus).catch(() => setStatusError(true));
    refresh();
  }, [refresh]);

  if (view.kind === "session")
    return (
      <VoiceSessionRoom
        sessionId={view.id}
        autoStart={view.autoStart}
        status={status}
        onExit={(s) => {
          refresh();
          setView(s?.status === "completed" ? { kind: "report", session: s } : { kind: "home" });
        }}
      />
    );
  if (view.kind === "report")
    return (
      <div className="max-w-4xl mx-auto">
        <button onClick={() => setView({ kind: "home" })} className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#6b6b6b] hover:text-[#1a1917] mb-4">
          <ChevronLeft className="size-4" /> Voice Viva
        </button>
        <VoiceReportView session={view.session} mode="student" onChange={(s) => setView({ kind: "report", session: s })} />
      </div>
    );

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div>
        <h2 className="text-2xl font-bold text-[#1a1917]">Voice Viva</h2>
        <p className="text-[13.5px] text-[#6b6b6b] mt-1">Type a topic or paste code. The AI asks you questions out loud and analyses your answers.</p>
      </div>
      {statusError && <Banner tone="rose">The voice service could not be reached. Check your connection and reload.</Banner>}
      {status && !status.voiceAvailable && (
        <Banner tone="amber">Voice AI isn't configured on this server (no language-model provider). Ask your administrator to set GROQ_API_KEY.</Banner>
      )}
      {status && status.voiceAvailable && status.stt === "browser" && (
        <Banner tone="sky">Server speech recognition is off; your browser's built-in recognition will be used where supported, or you can type answers.</Banner>
      )}
      <AssignedList
        disabled={!status?.voiceAvailable}
        onStart={(s) => setView({ kind: "session", id: s.id, autoStart: true })}
        onOpenReport={(s) => setView({ kind: "report", session: s })}
      />
      <div className="text-[12px] font-bold uppercase tracking-wider text-[#8a8a8a] pt-2">Practice viva</div>
      <PromptStart disabled={!status?.voiceAvailable} onCreated={(s) => setView({ kind: "session", id: s.id, autoStart: true })} />

      <div className="rounded-2xl border border-[#dedede] bg-white">
        <div className="px-5 py-4 border-b border-[#eee] font-bold text-[14px]">Your vivas</div>
        {history.length === 0 ? (
          <p className="px-5 py-6 text-[13px] text-[#8a8a8a]">No vivas yet.</p>
        ) : (
          <ul className="divide-y divide-[#eee]">
            {history.map((s) => (
              <li key={s.id}>
                <button
                  className="w-full text-left px-5 py-3.5 hover:bg-[#fafafa] flex flex-wrap items-center gap-x-4 gap-y-1"
                  onClick={async () => {
                    if (s.status !== "completed") return setView({ kind: "session", id: s.id });
                    try {
                      setView({ kind: "report", session: await voiceApi.get(s.id) });
                    } catch (e) {
                      toast.error(e instanceof Error ? e.message : "Could not open report");
                    }
                  }}
                >
                  <span className="text-[13px] font-semibold text-[#1a1917] flex-1 min-w-[200px] truncate">{s.subject}</span>
                  <span className="text-[12px] text-[#6b6b6b]">{s.agentName}</span>
                  <span className="text-[12px] text-[#6b6b6b]">{new Date(s.createdAt).toLocaleDateString()}</span>
                  <span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${s.status === "completed" ? "text-emerald-700 bg-emerald-50 border-emerald-200" : "text-sky-700 bg-sky-50 border-sky-200"}`}>
                    {s.status === "completed" ? (s.reviewStatus === "pending" ? "Awaiting review" : s.reviewStatus === "not_required" ? "Completed" : "Reviewed") : "Resume"}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function Banner({ tone, children }: { tone: "rose" | "amber" | "sky"; children: React.ReactNode }) {
  const cls = { rose: "bg-rose-50 border-rose-200 text-rose-800", amber: "bg-amber-50 border-amber-200 text-amber-900", sky: "bg-sky-50 border-sky-200 text-sky-900" }[tone];
  return <div className={`rounded-xl border px-4 py-3 text-[13px] ${cls}`}>{children}</div>;
}

// ── setup: one prompt ────────────────────────────────────────────────────────
/** Faculty-assigned voice assessments for this student. */
function AssignedList({
  disabled,
  onStart,
  onOpenReport,
}: {
  disabled: boolean;
  onStart: (s: VoiceSession) => void;
  onOpenReport: (s: VoiceSession) => void;
}) {
  const [items, setItems] = useState<AssignedVoiceAssessment[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    voiceApi.assigned().then(setItems).catch(() => setItems([]));
  }, []);
  if (!items || items.length === 0) return null;

  const start = async (a: AssignedVoiceAssessment) => {
    if (!a.attempt && !window.confirm(`Start "${a.title}" now? You get one attempt: ${a.maxQuestions} questions, ${a.durationMinutes} minutes.`)) return;
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
    setBusy(a.id);
    try {
      onStart(await voiceApi.create({ source: { type: "assessment", voiceAssessmentId: a.id }, spokenLanguage: a.spokenLanguage, config: {}, consent: true }));
    } catch (e) {
      if (document.fullscreenElement) void document.exitFullscreen();
      toast.error(e instanceof Error ? e.message : "Could not start");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-2">
      <div className="text-[12px] font-bold uppercase tracking-wider text-[#8a8a8a]">Assigned to you</div>
      {items.map((a) => {
        const done = a.attempt?.status === "completed";
        return (
          <div key={a.id} className="rounded-2xl border border-[#dedede] bg-white p-4 sm:p-5 flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-[220px]">
              <div className="text-[14.5px] font-bold text-[#1a1917]">{a.title}</div>
              <div className="text-[12px] text-[#6b6b6b] mt-0.5">
                {a.facultyName} · {a.maxQuestions} questions · {a.durationMinutes} min · {a.difficulty}
                {a.dueAt && <span className={a.overdue && !done ? "text-rose-700 font-semibold" : ""}> · due {new Date(a.dueAt).toLocaleString()}</span>}
              </div>
            </div>
            {done ? (
              <button
                onClick={async () => a.attempt && onOpenReport(await voiceApi.get(a.attempt.sessionId))}
                className="h-10 px-4 rounded-xl border border-[#dedede] text-[13px] font-semibold"
              >
                {a.attempt?.finalScore != null ? `Score ${a.attempt.finalScore} · View` : a.attempt?.reviewStatus === "pending" ? "Submitted · awaiting review" : "View result"}
              </button>
            ) : a.overdue && !a.attempt ? (
              <span className="text-[12.5px] font-semibold text-rose-700">Past due</span>
            ) : (
              <button
                disabled={disabled || busy === a.id}
                onClick={() => void start(a)}
                className="h-10 px-5 rounded-xl bg-[#1a1917] text-white text-[13px] font-semibold disabled:opacity-40 inline-flex items-center gap-2"
              >
                <Mic className="size-4" /> {busy === a.id ? "Preparing…" : a.attempt ? "Resume" : "Start"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Multi-line text with code punctuation is treated as code (→ CodeVerify AI). */
function looksLikeCode(text: string): boolean {
  const lines = text.trim().split("\n");
  return lines.length >= 3 && /[{};=()]|^\s*(def|class|for|while|if|#include|import|public)\b/m.test(text);
}

function PromptStart({ disabled, onCreated }: { disabled: boolean; onCreated: (s: VoiceSession) => void }) {
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);

  const start = async () => {
    const text = prompt.trim();
    if (text.length < 3) return;
    // Full screen needs the click gesture, so request it before any await.
    void document.documentElement.requestFullscreen?.().catch(() => undefined);
    setBusy(true);
    try {
      const isCode = looksLikeCode(text);
      const s = await voiceApi.create({
        source: isCode
          ? { type: "custom", subject: "Explain the code I wrote", code: text }
          : { type: "custom", subject: text },
        spokenLanguage: "en",
        config: {},
        consent: true,
      });
      onCreated(s);
    } catch (e) {
      if (document.fullscreenElement) void document.exitFullscreen();
      toast.error(e instanceof Error ? e.message : "Could not start the viva");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-2xl border border-[#dedede] bg-white p-5 sm:p-6 space-y-3">
      <textarea
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void start();
        }}
        rows={4}
        maxLength={8000}
        autoFocus
        aria-label="What should the viva be about?"
        placeholder={"What should the viva be about?\ne.g. \"Binary search trees\", \"Unit 3 of Operating Systems: deadlocks\", or paste your code"}
        className="w-full rounded-xl border border-[#dedede] px-4 py-3 text-[14px] leading-relaxed resize-y focus:outline-none focus:border-[#1a1917]"
      />
      <div className="flex flex-wrap items-center gap-3">
        <button
          disabled={disabled || busy || prompt.trim().length < 3}
          onClick={() => void start()}
          className="h-11 px-6 rounded-xl bg-[#1a1917] text-white text-[14px] font-semibold disabled:opacity-40 inline-flex items-center gap-2"
        >
          <Mic className="size-4" /> {busy ? "Preparing questions…" : "Start viva"}
        </button>
        <span className="text-[11.5px] text-[#8a8a8a] flex-1 min-w-[220px]">
          The AI prepares questions from your prompt and analyses each answer. Starting means you agree your answers are transcribed and saved (audio isn't stored).
        </span>
      </div>
    </div>
  );
}

// ── live session ─────────────────────────────────────────────────────────────
function VoiceSessionRoom({ sessionId, autoStart, status, onExit }: { sessionId: string; autoStart?: boolean; status: ProviderStatus | null; onExit: (s: VoiceSession | null) => void }) {
  const [session, setSession] = useState<VoiceSession | null>(null);
  const [textMode, setTextMode] = useState(false);
  const [draft, setDraft] = useState("");
  const [draftFromVoice, setDraftFromVoice] = useState<string | null>(null);
  const [reviewTranscript, setReviewTranscript] = useState(false);
  const [lang, setLang] = useState("en");
  const [lastLatency, setLastLatency] = useState<number | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [showSettings, setShowSettings] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [liveStudent, setLiveStudent] = useState<string>("");
  const [started, setStarted] = useState(false);
  /** Server voice (Orpheus) name; "" = use browser voices. */
  const [serverVoice, setServerVoice] = useState<string>("");
  const serverVoiceRef = useRef(serverVoice);
  serverVoiceRef.current = serverVoice;
  const serverTtsFailed = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const sessionRef = useRef<VoiceSession | null>(null);
  sessionRef.current = session;
  const langRef = useRef(lang);
  langRef.current = lang;
  const textModeRef = useRef(textMode);
  textModeRef.current = textMode;
  const reviewRef = useRef(reviewTranscript);
  reviewRef.current = reviewTranscript;
  const endingRef = useRef(false);
  /** "Analysing your answers…" screen while IntegrityAI builds the report. */
  const [analysing, setAnalysing] = useState(false);
  const onExitRef = useRef(onExit);
  onExitRef.current = onExit;
  const exitedRef = useRef(false);
  /** Leave the room for the analysis page exactly once. */
  const goToAnalysis = useCallback((s: VoiceSession) => {
    if (exitedRef.current) return;
    exitedRef.current = true;
    engineRef.current.cancelSpeech();
    engineRef.current.releaseMic();
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    onExitRef.current(s);
  }, []);

  const engine = useVoiceEngine({ onUtterance: (u) => void handleUtterance(u) });
  const engineRef = useRef(engine);
  engineRef.current = engine;

  const lastAgent = useMemo(() => [...(session?.turns ?? [])].reverse().find((t) => t.role === "agent") ?? null, [session]);
  const codeRef = useMemo(() => [...(session?.turns ?? [])].reverse().find((t) => t.role === "agent" && t.codeRef)?.codeRef ?? null, [session]);

  // Load / resume
  useEffect(() => {
    voiceApi
      .get(sessionId)
      .then((s) => {
        setSession(s);
        setLang(s.spokenLanguage);
        engine.setLanguage(bcp(s.spokenLanguage));
        if (s.status === "completed") onExit(s);
      })
      .catch((e) => {
        toast.error(e instanceof Error ? e.message : "Could not load viva");
        onExit(null);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (status?.tts === "groq-orpheus") setServerVoice((v) => v || status.ttsDefaultVoice);
  }, [status?.tts, status?.ttsDefaultVoice]);

  useEffect(() => {
    if (status?.stt === "browser") engine.setSttMode("browser");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status?.stt]);

  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    const t = setInterval(() => setNow(Date.now()), 1000);
    const fs = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", fs);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
      clearInterval(t);
      document.removeEventListener("fullscreenchange", fs);
    };
  }, []);

  const remainingSec = session?.startedAt
    ? Math.max(0, Math.round((new Date(session.startedAt).getTime() + session.config.durationMinutes * 60000 - now) / 1000))
    : (session?.config.durationMinutes ?? 0) * 60;

  /** Network-tolerant API call: retries transient network failures with a reconnecting state. */
  const withRetry = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fn();
      } catch (e) {
        if (e instanceof VoiceApiError && e.status === 0 && attempt < 3) {
          engineRef.current.setState("reconnecting");
          await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
          continue;
        }
        throw e;
      }
    }
  }, []);

  /** Natural server voice when available for this language, otherwise the best browser voice. */
  const speakTurn = useCallback(
    async (s: VoiceSession, turn: VoiceSession["turns"][number]): Promise<boolean> => {
      const e = engineRef.current;
      const useServer =
        Boolean(serverVoiceRef.current) &&
        !serverTtsFailed.current &&
        status?.tts === "groq-orpheus" &&
        status.ttsLanguages.includes(langRef.current);
      if (useServer) {
        try {
          return await e.speakAudio((i) => voiceApi.speakPart(s.id, turn.index, i, serverVoiceRef.current));
        } catch (err) {
          serverTtsFailed.current = true;
          toast(`Natural voice unavailable — using your browser's voice. (${err instanceof Error ? err.message.slice(0, 140) : "error"})`);
        }
      }
      return e.speak(turn.text);
    },
    [status],
  );

  /** Speak the examiner's latest line, then hand the floor to the student. */
  const presentAgent = useCallback(async (s: VoiceSession) => {
    const e = engineRef.current;
    const agentTurn = [...s.turns].reverse().find((t) => t.role === "agent");
    if (!agentTurn) return;
    if (s.status === "completed") {
      endingRef.current = true;
      e.stopListening(false);
      // The report was generated with this final turn; never wait more than ~8 s on speech.
      await Promise.race([speakTurn(s, agentTurn), new Promise((r) => setTimeout(r, 8000))]);
      e.setState("completed");
      goToAnalysis(s);
      return;
    }
    const finished = await speakTurn(s, agentTurn);
    const st = e.stateRef.current;
    if (st === "paused" || endingRef.current) return;
    if (textModeRef.current || st === "mic_unavailable") {
      e.setState("ready");
      return;
    }
    if (e.talkMode === "push_to_talk") e.setState("ready");
    else if (finished || st === "interrupted") e.startListening();
    else e.setState("ready");
  }, [speakTurn, goToAnalysis]);

  const applySession = useCallback(
    (s: VoiceSession) => {
      setSession(s);
      void presentAgent(s);
    },
    [presentAgent],
  );

  /** Deterministic voice commands handled locally (AssistAI subset) — never sent to the examiner. */
  const handleCommand = useCallback((text: string): boolean => {
    const t = text.toLowerCase().trim().replace(/[.!?]/g, "");
    const e = engineRef.current;
    const s = sessionRef.current;
    if (/^(please )?(can you )?(repeat|say (that|it) again)( the question)?( please)?$/.test(t) && s) {
      void presentAgent(s);
      return true;
    }
    if (/^(how much|what'?s the|show( my)?) (time|remaining time)|time (left|remaining)$/.test(t)) {
      const m = Math.floor(remainingSec / 60);
      void e.speak(`You have ${m} minute${m === 1 ? "" : "s"} and ${remainingSec % 60} seconds left.`).then(() => e.startListening());
      return true;
    }
    if (/^(pause|pause the (viva|conversation))$/.test(t)) {
      e.cancelSpeech();
      e.setState("paused");
      return true;
    }
    return false;
  }, [presentAgent, remainingSec]);

  const submitAnswer = useCallback(
    async (text: string, inputMode: "voice" | "voice_edited" | "text") => {
      const s = sessionRef.current;
      if (!s || !text.trim()) return;
      if (handleCommand(text)) return;
      const e = engineRef.current;
      e.setState("thinking");
      setLiveStudent(text);
      const t0 = performance.now();
      try {
        const updated = await withRetry(() => voiceApi.turn(s.id, text, inputMode, langRef.current));
        setLastLatency(Math.round(performance.now() - t0));
        setLiveStudent("");
        setDraft("");
        setDraftFromVoice(null);
        if (updated.status === "completed") setAnalysing(true);
        applySession(updated);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "The examiner could not respond");
        // Keep the answer on screen (voice answers too) so it can be resent.
        setDraft(text);
        if (inputMode !== "text") setDraftFromVoice(text);
        e.setState("ready");
      }
    },
    [applySession, handleCommand, withRetry],
  );

  async function handleUtterance(u: { audio?: Blob; text?: string }) {
    const s = sessionRef.current;
    const e = engineRef.current;
    if (!s || e.stateRef.current === "paused") return;
    if (u.text) {
      if (reviewRef.current) {
        setDraft(u.text);
        setDraftFromVoice(u.text);
        e.setState("ready");
      } else void submitAnswer(u.text, "voice");
      return;
    }
    if (!u.audio) return;
    e.setState("processing");
    try {
      const r = await withRetry(() => voiceApi.transcribe(s.id, u.audio as Blob, langRef.current));
      if (!r.text) {
        toast("Didn't catch that — please say it again.");
        if (e.talkMode === "hands_free") e.startListening();
        else e.setState("ready");
        return;
      }
      if (reviewRef.current || r.lowConfidence) {
        setDraft(r.text);
        setDraftFromVoice(r.text);
        e.setState("ready");
        if (r.lowConfidence)
          toast("I'm not sure I heard that right. Check the text below, fix it or say it again, then send.");
      } else void submitAnswer(r.text, "voice");
    } catch (err) {
      if (err instanceof VoiceApiError && err.status === 503) {
        if (browserSpeechRecognition()) {
          e.setSttMode("browser");
          toast("Server speech recognition is unavailable — switched to your browser's recognition.");
          e.startListening();
        } else {
          setTextMode(true);
          toast("Speech recognition is unavailable — please type your answer.");
          e.setState("ready");
        }
      } else {
        toast.error(err instanceof Error ? err.message : "Transcription failed");
        e.setState("ready");
      }
    }
  }

  const begin = async (useVoice: boolean) => {
    if (!session) return;
    setStarted(true);
    const e = engineRef.current;
    e.setState("connecting");
    if (useVoice) {
      const ok = await e.openMic();
      if (!ok) setTextMode(true);
    } else setTextMode(true);
    try {
      const s = session.status === "created" ? await withRetry(() => voiceApi.start(session.id)) : await voiceApi.get(session.id);
      applySession(s);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start the viva");
      e.setState("ready");
    }
  };

  const end = useCallback(async (confirmFirst = true) => {
    const s = sessionRef.current;
    if (!s || exitedRef.current) return;
    const e = engineRef.current;
    if (s.status === "completed") {
      // Already finished (the examiner concluded): just open the analysis.
      setAnalysing(true);
      try {
        goToAnalysis(await voiceApi.get(s.id));
      } catch {
        goToAnalysis(s);
      }
      return;
    }
    if (endingRef.current) return;
    if (confirmFirst && !window.confirm("End the viva now? Your answers so far will be analysed and you cannot continue afterwards.")) return;
    endingRef.current = true;
    e.cancelSpeech();
    e.stopListening(false);
    e.setState("thinking");
    setAnalysing(true);
    try {
      goToAnalysis(await withRetry(() => voiceApi.end(s.id)));
    } catch (err) {
      endingRef.current = false;
      setAnalysing(false);
      toast.error(err instanceof Error ? err.message : "Could not end the viva");
      e.setState("ready");
    }
  }, [goToAnalysis, withRetry]);

  // Auto-end at the time limit.
  useEffect(() => {
    if (session?.status === "active" && session.startedAt && remainingSec === 0) void end(false);
  }, [remainingSec, session?.status, session?.startedAt, end]);


  // Space bar = push-to-talk.
  useEffect(() => {
    if (engine.talkMode !== "push_to_talk" || textMode) return;
    const isTyping = (el: EventTarget | null) => el instanceof HTMLElement && /input|textarea|select/i.test(el.tagName);
    const down = (ev: KeyboardEvent) => {
      if (ev.code === "Space" && !ev.repeat && !isTyping(ev.target)) {
        ev.preventDefault();
        engine.pttDown();
      }
    };
    const up = (ev: KeyboardEvent) => {
      if (ev.code === "Space" && !isTyping(ev.target)) {
        ev.preventDefault();
        engine.pttUp();
      }
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [engine.talkMode, engine.pttDown, engine.pttUp, textMode]);

  const togglePause = () => {
    if (engine.state === "paused") {
      if (textMode) engine.setState("ready");
      else engine.startListening();
    } else {
      engine.cancelSpeech();
      engine.stopListening(false);
      engine.setState("paused");
    }
  };

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void containerRef.current?.requestFullscreen?.();
  };

  const changeLang = (code: string) => {
    setLang(code);
    engine.setLanguage(bcp(code));
  };

  // Started from the prompt box: go straight into the voice viva.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (autoStart && session && !autoStarted.current && session.status !== "completed") {
      autoStarted.current = true;
      void begin(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoStart, session?.id]);

  if (!session) return <div className="fixed inset-0 z-50 bg-white grid place-items-center text-sm text-[#8a8a8a]">Loading viva…</div>;

  const progress = Math.min(100, Math.round(((Math.max(0, session.questionCount - 1) + (engine.state === "completed" ? 1 : 0)) / session.config.maxQuestions) * 100));
  const quality = !online ? "offline" : lastLatency == null ? "good" : lastLatency < 2500 ? "good" : lastLatency < 6000 ? "fair" : "poor";
  const hasCode = Boolean(session.sourceCode);
  const busy = ["thinking", "processing", "connecting", "reconnecting"].includes(engine.state);
  const studentTurns = session.turns.filter((t) => t.role === "student");

  // ── pre-start: mic check ──
  if (!started && !autoStart) {
    return (
      <div className="max-w-xl mx-auto rounded-2xl border border-[#dedede] bg-white p-6 text-center space-y-4">
        <button onClick={() => onExit(null)} className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#6b6b6b] hover:text-[#1a1917] float-left">
          <ChevronLeft className="size-4" /> Back
        </button>
        <div className="clear-both" />
        <div className="text-[11px] font-bold uppercase tracking-wider text-[#8a8a8a]">{session.agentName}</div>
        <h3 className="text-lg font-bold">{session.subject}</h3>
        <p className="text-[13px] text-[#6b6b6b]">
          Up to {session.config.maxQuestions} questions · {session.config.durationMinutes} minutes. The examiner speaks each question aloud; answer naturally and pause when you're done. You can interrupt it at any time.
        </p>
        <div className="flex flex-col sm:flex-row gap-2 justify-center pt-2">
          <button onClick={() => begin(true)} className="h-11 px-5 rounded-xl bg-[#1a1917] text-white text-[13.5px] font-semibold inline-flex items-center justify-center gap-2">
            <Mic className="size-4" /> {session.status === "active" ? "Resume with voice" : "Start with voice"}
          </button>
          <button onClick={() => begin(false)} className="h-11 px-5 rounded-xl border border-[#dedede] text-[13.5px] font-semibold inline-flex items-center justify-center gap-2">
            <Keyboard className="size-4" /> Use text instead
          </button>
        </div>
        <p className="text-[11.5px] text-[#8a8a8a]">Your browser will ask for microphone permission. Use headphones to stop the examiner's voice being picked up.</p>
      </div>
    );
  }

  return (
    <div ref={containerRef} className="fixed inset-0 z-50 bg-white p-4 sm:p-8 overflow-auto">
      {analysing && (
        <div className="fixed inset-0 z-[60] bg-white/95 grid place-items-center" role="status" aria-live="polite">
          <div className="text-center space-y-3">
            <div className="mx-auto size-12 rounded-full border-4 border-[#e5e5e5] border-t-[#1a1917] animate-spin" />
            <div className="text-[16px] font-bold text-[#1a1917]">Analysing your answers…</div>
            <div className="text-[13px] text-[#6b6b6b]">Preparing scores, strengths and what to improve.</div>
          </div>
        </div>
      )}
      {/* header */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <div className="flex-1 min-w-[200px]">
          <div className="text-[11px] font-bold uppercase tracking-wider text-[#8a8a8a]">Adaptive voice examination · {session.status === "active" ? "In session" : "Starting"}</div>
          <div className="text-[15px] font-bold text-[#1a1917] truncate">{session.subject}</div>
        </div>
        <div className={`text-[13px] font-bold tabular-nums px-3 py-1.5 rounded-lg border ${remainingSec < 60 ? "text-rose-700 border-rose-200 bg-rose-50" : "border-[#dedede]"}`} aria-label="Time remaining">
          {String(Math.floor(remainingSec / 60)).padStart(2, "0")}:{String(remainingSec % 60).padStart(2, "0")}
        </div>
        <span className={`inline-flex items-center gap-1 text-[12px] font-semibold ${quality === "good" ? "text-emerald-700" : quality === "fair" ? "text-amber-700" : "text-rose-700"}`} title={lastLatency ? `Last response ${lastLatency} ms` : undefined}>
          {quality === "offline" ? <WifiOff className="size-4" /> : quality === "good" ? <Wifi className="size-4" /> : <Signal className="size-4" />}
          {quality === "offline" ? "Offline" : `Connection ${quality}`}
        </span>
        <button onClick={toggleFullscreen} className="size-9 grid place-items-center rounded-lg border border-[#dedede] hover:bg-[#f5f5f5]" aria-label={fullscreen ? "Exit full screen" : "Full screen"}>
          {fullscreen ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />}
        </button>
      </div>

      <div className={`grid gap-4 ${hasCode ? "lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]" : ""}`}>
        {hasCode && (
          <div className="h-[420px] lg:h-[calc(100vh-220px)] lg:min-h-[560px]">
            <CodePanel code={session.sourceCode as string} language={session.programmingLanguage} highlight={codeRef} functions={session.codeAnalysis?.functions} />
          </div>
        )}

        {/* examiner */}
        <div className="rounded-2xl border border-[#dedede] bg-white p-4 sm:p-6 flex flex-col gap-4 min-w-0">
          <div className="flex items-center gap-3">
            <div className="size-10 rounded-full bg-[#1a1917] text-white grid place-items-center text-[13px] font-bold" aria-hidden>{hasCode ? "CV" : "V"}</div>
            <div className="min-w-0">
              <div className="text-[15px] font-bold">{session.agentName}</div>
              <div className="text-[12px] text-[#6b6b6b]">{hasCode ? "Code verification examiner" : "Your intelligent assessment examiner"}</div>
            </div>
            <span className="ml-auto text-[12px] font-semibold px-2.5 py-1 rounded-full bg-[#f5f5f5]" aria-live="polite">{STATE_LABEL[engine.state]}</span>
          </div>

          <div className="flex justify-center">
            <VoiceOrb state={engine.state} analyserRef={engine.analyserRef} speakingPulseRef={engine.speakingPulseRef} outputAnalyserRef={engine.outputAnalyserRef} size={hasCode ? 200 : 240} />
          </div>

          {engine.error && <Banner tone="amber">{engine.error}</Banner>}
          {engine.speechProblem && (
            <Banner tone="amber">
              Your browser isn't playing the examiner's voice, so read each question below. Check your sound output, or use Chrome or Edge (Brave often has no speech voices).
            </Banner>
          )}

          <div className="rounded-xl bg-[#fafafa] border border-[#eee] p-4">
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#8a8a8a]">
              Question {String(Math.max(1, session.questionCount)).padStart(2, "0")} / {String(session.config.maxQuestions).padStart(2, "0")}
            </div>
            <p className="text-[15px] font-semibold text-[#1a1917] mt-1 leading-snug" aria-live="polite">
              {lastAgent?.text ?? (busy ? "Preparing your first question…" : "")}
            </p>
          </div>

          {/* live student transcript */}
          {(engine.interim || liveStudent || engine.state === "listening") && (
            <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-3 text-[13px] text-[#333]" aria-live="polite">
              <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-700 block mb-0.5">You</span>
              {engine.interim || liveStudent || <span className="text-[#8a8a8a]">Listening{engine.talkMode === "push_to_talk" ? " — release to send" : " — pause when you're done"}…</span>}
            </div>
          )}

          <div>
            <div className="flex justify-between text-[11.5px] font-semibold text-[#6b6b6b]"><span>Assessment progress</span><span>{progress}%</span></div>
            <div className="h-1.5 rounded-full bg-[#eee] mt-1 overflow-hidden"><div className="h-full bg-[#1a1917] transition-all" style={{ width: `${progress}%` }} /></div>
          </div>

          {/* answer input */}
          {(textMode || draftFromVoice !== null) && (
            <div className="flex gap-2 items-end">
              <textarea
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                rows={3}
                placeholder="Type your answer…"
                aria-label="Your answer"
                className="flex-1 rounded-xl border border-[#dedede] px-3 py-2 text-[13px]"
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void submitAnswer(draft, draftFromVoice === null ? "text" : draft === draftFromVoice ? "voice" : "voice_edited");
                }}
              />
              <button
                disabled={!draft.trim() || busy}
                onClick={() => void submitAnswer(draft, draftFromVoice === null ? "text" : draft === draftFromVoice ? "voice" : "voice_edited")}
                className="h-11 px-4 rounded-xl bg-[#1a1917] text-white disabled:opacity-40"
                aria-label="Send answer"
              >
                <Send className="size-4" />
              </button>
            </div>
          )}

          {/* controls */}
          <div className="flex flex-wrap items-center justify-center gap-2">
            {!textMode && engine.talkMode === "push_to_talk" && (
              <button
                onPointerDown={engine.pttDown}
                onPointerUp={engine.pttUp}
                onPointerLeave={engine.pttUp}
                disabled={busy || engine.muted}
                className={`h-12 px-5 rounded-full text-[13px] font-semibold select-none touch-none ${engine.state === "listening" ? "bg-emerald-600 text-white" : "bg-[#1a1917] text-white"} disabled:opacity-40`}
              >
                {engine.state === "listening" ? "Release to send" : "Hold to talk (Space)"}
              </button>
            )}
            {!textMode && engine.talkMode === "hands_free" && engine.state === "listening" && (
              <button onClick={() => engine.stopListening(true)} className="h-12 px-4 rounded-full border border-[#dedede] text-[13px] font-semibold">I'm done</button>
            )}
            {!textMode && engine.talkMode === "hands_free" && engine.state === "ready" && (
              <button onClick={() => engine.startListening()} className="h-12 px-4 rounded-full bg-[#1a1917] text-white text-[13px] font-semibold">Answer now</button>
            )}
            {!textMode && (
              <IconBtn label={engine.muted ? "Unmute microphone" : "Mute microphone"} onClick={() => engine.setMuted(!engine.muted)} active={engine.muted}>
                {engine.muted ? <MicOff className="size-5" /> : <Mic className="size-5" />}
              </IconBtn>
            )}
            <IconBtn label={engine.state === "paused" ? "Resume" : "Pause"} onClick={togglePause}>
              {engine.state === "paused" ? <Play className="size-5" /> : <Pause className="size-5" />}
            </IconBtn>
            <IconBtn
              label={textMode ? "Switch to voice" : "Switch to text"}
              onClick={async () => {
                if (textMode) {
                  const ok = engine.analyserRef.current ? true : await engine.openMic();
                  if (ok) {
                    setTextMode(false);
                    engine.startListening();
                  }
                } else {
                  engine.stopListening(false);
                  setTextMode(true);
                  engine.setState("ready");
                }
              }}
            >
              {textMode ? <Mic className="size-5" /> : <Keyboard className="size-5" />}
            </IconBtn>
            <IconBtn label="Voice settings" onClick={() => setShowSettings((v) => !v)} active={showSettings}>
              <Settings2 className="size-5" />
            </IconBtn>
            <button onClick={() => void end(true)} className="h-12 px-4 rounded-full bg-rose-600 text-white text-[13px] font-semibold inline-flex items-center gap-2" aria-label="End session">
              <PhoneOff className="size-4" /> {session.status === "completed" ? "View analysis" : "End"}
            </button>
          </div>

          {showSettings && (
            <div className="rounded-xl border border-[#eee] p-4 grid sm:grid-cols-2 gap-3 text-[12px]">
              <label className="font-semibold">
                Microphone
                <select value={engine.deviceId} onChange={(e) => void engine.selectDevice(e.target.value)} className="mt-1 w-full h-9 rounded-lg border border-[#dedede] px-2 bg-white">
                  {engine.devices.length === 0 && <option value="">Default</option>}
                  {engine.devices.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}
                </select>
              </label>
              <label className="font-semibold">
                Language
                <select value={lang} onChange={(e) => changeLang(e.target.value)} className="mt-1 w-full h-9 rounded-lg border border-[#dedede] px-2 bg-white">
                  {LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                </select>
              </label>
              <label className="font-semibold">
                Mode
                <select value={engine.talkMode} onChange={(e) => { engine.stopListening(false); engine.setTalkMode(e.target.value as "hands_free" | "push_to_talk"); engine.setState("ready"); }} className="mt-1 w-full h-9 rounded-lg border border-[#dedede] px-2 bg-white">
                  <option value="hands_free">Hands-free (auto turn-taking)</option>
                  <option value="push_to_talk">Push-to-talk</option>
                </select>
              </label>
              <label className="font-semibold">
                Examiner voice
                <select
                  value={serverVoice ? `server:${serverVoice}` : engine.voiceName}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v.startsWith("server:")) {
                      serverTtsFailed.current = false;
                      setServerVoice(v.slice(7));
                    } else {
                      setServerVoice("");
                      engine.setVoiceName(v);
                    }
                  }}
                  className="mt-1 w-full h-9 rounded-lg border border-[#dedede] px-2 bg-white"
                >
                  {status?.tts === "groq-orpheus" && status.ttsLanguages.includes(lang) && (
                    <optgroup label="Natural voices (server)">
                      {status.ttsVoices.map((v) => <option key={v} value={`server:${v}`}>{v[0].toUpperCase() + v.slice(1)}</option>)}
                    </optgroup>
                  )}
                  <option value="">Browser voice — automatic</option>
                  {engine.voices.filter((v) => v.lang.slice(0, 2) === bcp(lang).slice(0, 2)).map((v) => <option key={v.name} value={v.name}>{v.name}</option>)}
                </select>
              </label>
              <MicTest engine={engine} />
              <button
                type="button"
                onClick={() => lastAgent && session && void speakTurn(session, lastAgent).then(() => engine.setState("ready"))}
                className="self-end h-9 rounded-lg border border-[#dedede] font-semibold hover:bg-[#f5f5f5]"
              >
                Preview voice (repeat question)
              </button>
              <label className="font-semibold">
                Speaking rate (browser voices): {engine.speechRate.toFixed(1)}×
                <input type="range" min={0.7} max={1.4} step={0.1} value={engine.speechRate} onChange={(e) => engine.setSpeechRate(Number(e.target.value))} className="mt-2 w-full" />
              </label>
              <label className="font-semibold">
                Recognition
                <select value={engine.sttMode} onChange={(e) => engine.setSttMode(e.target.value as "server" | "browser")} className="mt-1 w-full h-9 rounded-lg border border-[#dedede] px-2 bg-white">
                  <option value="server" disabled={status?.stt !== "groq-whisper"}>Server (Whisper)</option>
                  <option value="browser" disabled={!browserSpeechRecognition()}>Browser built-in</option>
                </select>
              </label>
              <label className="flex items-center gap-2 font-semibold sm:col-span-2">
                <input type="checkbox" checked={reviewTranscript} onChange={(e) => setReviewTranscript(e.target.checked)} />
                Let me review and correct the transcript before sending (works well with Wispr Flow or other dictation tools too)
              </label>
              {engine.voices.length > 0 && !engine.voices.some((v) => v.lang.slice(0, 2) === bcp(lang).slice(0, 2)) && (
                <p className="sm:col-span-2 text-amber-700">Your device has no {LANGUAGES.find((l) => l.code === lang)?.label} voice installed; questions will be read in a fallback voice and shown on screen.</p>
              )}
            </div>
          )}

          {/* conversation history */}
          <details className="rounded-xl border border-[#eee]">
            <summary className="cursor-pointer px-4 py-2.5 text-[12.5px] font-semibold">Conversation ({session.turns.length})</summary>
            <div className="max-h-64 overflow-auto px-4 pb-3 space-y-2">
              {session.turns.map((t) => (
                <div key={t.index} className={`text-[12.5px] ${t.role === "agent" ? "text-[#1a1917]" : "text-emerald-800"}`}>
                  <b>{t.role === "agent" ? session.agentName : "You"}:</b> {t.text}
                </div>
              ))}
              {studentTurns.length === 0 && <div className="text-[12px] text-[#8a8a8a]">No answers yet.</div>}
            </div>
          </details>
          <p className="text-[11px] text-center text-[#8a8a8a]">
            {LANGUAGES.find((l) => l.code === lang)?.label} · Secure assessment session · Try saying "repeat the question" or "how much time is left"
          </p>
        </div>
      </div>
    </div>
  );
}

function IconBtn({ label, onClick, children, active }: { label: string; onClick: () => void; children: React.ReactNode; active?: boolean }) {
  return (
    <button onClick={onClick} aria-label={label} title={label} className={`size-12 grid place-items-center rounded-full border ${active ? "bg-[#1a1917] text-white border-[#1a1917]" : "border-[#dedede] hover:bg-[#f5f5f5]"}`}>
      {children}
    </button>
  );
}

/** Records 3 s and plays it back: shows the student exactly what the examiner hears. */
function MicTest({ engine }: { engine: ReturnType<typeof useVoiceEngine> }) {
  const [phase, setPhase] = useState<"idle" | "recording" | "playing">("idle");
  const run = async () => {
    const prev = engine.stateRef.current;
    engine.cancelSpeech();
    if (prev === "listening") engine.stopListening(false);
    engine.setState("paused");
    setPhase("recording");
    const blob = await engine.recordSample(3000);
    if (!blob) {
      toast.error("Microphone isn't on. Switch to voice mode first.");
      setPhase("idle");
      engine.setState("ready");
      return;
    }
    setPhase("playing");
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    audio.onended = () => {
      URL.revokeObjectURL(url);
      setPhase("idle");
      engine.setState("ready");
    };
    void audio.play();
  };
  return (
    <div className="sm:col-span-2 rounded-lg border border-[#eee] p-3 flex flex-wrap items-center gap-3">
      <button type="button" onClick={() => void run()} disabled={phase !== "idle"} className="h-9 px-3 rounded-lg bg-[#1a1917] text-white font-semibold disabled:opacity-50">
        {phase === "recording" ? "Recording… speak now" : phase === "playing" ? "Playing back…" : "Test microphone (3 s)"}
      </button>
      <span className="flex-1 min-w-[200px] text-[#6b6b6b] font-normal">
        Say a sentence, then listen. If it sounds muffled, quiet or crackly, pick another microphone above or move closer. Bluetooth headsets often sound poor while their mic is on.
      </span>
      <span className="h-2 w-24 rounded-full bg-[#eee] overflow-hidden" aria-label="Input level">
        <span className="block h-full bg-emerald-500 transition-all" style={{ width: `${Math.min(100, engine.level * 600)}%` }} />
      </span>
    </div>
  );
}
