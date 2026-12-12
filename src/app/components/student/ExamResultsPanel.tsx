import { useEffect, useRef, useState } from "react";
import { Award, Loader2, Sparkles, ArrowRight, RefreshCw } from "lucide-react";
import { apiFetch } from "../../utils/api-client";
import { AnswerEvaluationList, evaluationRows, type CandidateAttemptView } from "./AnswerEvaluationList";

const POLL_MS = 3000;
/** After this long we stop polling; the results stay available in History. */
const MAX_WAIT_MS = 4 * 60 * 1000;

/**
 * On-the-spot results shown right after submission: the AI examiner grades
 * every answer in the background (evaluation queue) and this panel fills in
 * each verdict and explanation as it lands, then the final score.
 */
export function ExamResultsPanel({ attemptId, assessmentTitle, onContinue }: { attemptId: string; assessmentTitle?: string; onContinue: () => void }) {
  const [view, setView] = useState<CandidateAttemptView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [timedOut, setTimedOut] = useState(false);
  const startedAt = useRef(Date.now());
  const [pollKey, setPollKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    startedAt.current = Date.now();
    setTimedOut(false);

    const tick = async () => {
      try {
        const res = await apiFetch(`/api/assessments/attempts/${attemptId}`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        if (cancelled) return;
        const data = body?.data as CandidateAttemptView | undefined;
        if (data) {
          setView(data);
          setError(null);
          if (data.evaluationComplete) return;
        }
      } catch {
        if (!cancelled) setError("Couldn't reach the server. Retrying…");
      }
      if (cancelled) return;
      if (Date.now() - startedAt.current > MAX_WAIT_MS) {
        setTimedOut(true);
        return;
      }
      timer = setTimeout(tick, POLL_MS);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [attemptId, pollKey]);

  const rows = view ? evaluationRows(view) : [];
  const done = rows.filter((r) => r.verdict !== "pending").length;
  const correct = rows.filter((r) => r.verdict === "correct").length;
  const complete = Boolean(view?.evaluationComplete);
  const liveScore = rows.reduce((s, r) => s + (r.verdict !== "pending" && typeof r.awarded === "number" ? r.awarded : 0), 0);
  const score = complete && view?.score !== null && view?.score !== undefined ? view.score : liveScore;
  const total = view?.totalPoints ?? 0;
  const pct = total > 0 ? Math.round((Math.max(0, score) / total) * 100) : null;

  return (
    <div className="fixed inset-0 z-[70] bg-[#f6f6f6] text-[#1a1917] overflow-y-auto">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 py-6 sm:py-10 pb-[max(2rem,env(safe-area-inset-bottom))] space-y-5">
        <header className="bg-white border border-[#dedede] rounded-2xl p-5 sm:p-6 shadow-sm">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="min-w-0">
              <span className="inline-flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-wider text-[#8a8a8a]">
                <Sparkles className="size-3.5" aria-hidden /> AI evaluation
              </span>
              <h2 className="text-lg sm:text-xl font-bold mt-1 break-words">{view?.assessment.title || assessmentTitle || "Your results"}</h2>
              <p className="text-xs text-[#676767] mt-1" aria-live="polite">
                {!view
                  ? "Loading your answers…"
                  : complete
                  ? `Evaluated · ${correct} of ${rows.length} correct`
                  : `The AI examiner is checking your answers (${done}/${rows.length})…`}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <div className="text-right">
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-[#8a8a8a]">{complete ? "Score" : "So far"}</div>
                <div className="text-2xl font-extrabold tabular-nums">
                  {view ? `${Math.max(0, Math.round(score * 100) / 100)}` : "—"}
                  <span className="text-sm font-semibold text-[#8a8a8a]"> / {total || "—"}</span>
                </div>
                {pct !== null && complete && <div className="text-xs font-semibold text-[#676767]">{pct}%</div>}
              </div>
              {complete ? <Award className="size-9 text-[#1a1917]" aria-hidden /> : <Loader2 className="size-8 animate-spin text-[#8a8a8a]" aria-hidden />}
            </div>
          </div>
          {!complete && view && rows.length > 0 && (
            <div className="mt-4 h-1.5 rounded-full bg-[#ececec] overflow-hidden" aria-hidden>
              <div className="h-full bg-[#1a1917] transition-all duration-500" style={{ width: `${Math.round((done / rows.length) * 100)}%` }} />
            </div>
          )}
          {error && <p className="mt-3 text-xs text-amber-700">{error}</p>}
          {timedOut && !complete && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-[#676767]">
              <span>Evaluation is taking longer than usual. Your results will also appear in History.</span>
              <button
                type="button"
                onClick={() => setPollKey((k) => k + 1)}
                className="inline-flex items-center gap-1 font-semibold text-[#1a1917] underline cursor-pointer"
              >
                <RefreshCw className="size-3" aria-hidden /> Check again
              </button>
            </div>
          )}
        </header>

        {view ? (
          <AnswerEvaluationList view={view} />
        ) : (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-[#8a8a8a]">
            <Loader2 className="size-5 animate-spin" aria-hidden /> Loading…
          </div>
        )}

        <div className="flex justify-end">
          <button
            type="button"
            onClick={onContinue}
            className="inline-flex items-center gap-2 min-h-11 px-5 rounded-xl bg-[#1a1917] text-white text-sm font-semibold hover:bg-black transition cursor-pointer"
          >
            Continue <ArrowRight className="size-4" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}
