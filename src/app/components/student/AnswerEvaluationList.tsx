import { CheckCircle2, XCircle, MinusCircle, Loader2, Clock } from "lucide-react";

/**
 * Per-answer AI evaluation for the student: their answer, the verdict, the AI
 * examiner's explanation of why it is right or wrong, and the correct answer.
 * Data comes from the candidate view of GET /api/assessments/attempts/:id.
 */

export type Verdict = "correct" | "incorrect" | "unanswered" | "unavailable" | "pending";

export interface CandidateQuestion {
  id: string;
  text: string;
  type: string;
  points: number;
  order?: number | null;
  options?: string | null;
  correctAnswer?: string | null;
  explanation?: string | null;
}

export interface CandidateAnswer {
  id: string;
  questionId: string;
  response: string;
  aiGrade: number | null;
  manualGrade: number | null;
  feedback: string | null;
  question: CandidateQuestion | null;
  evaluation: { verdict: Verdict; explanation: string | null; needsReview: boolean } | null;
}

export interface CandidateAttemptView {
  id: string;
  status: string;
  score: number | null;
  totalPoints: number;
  integrityScore: number;
  riskLevel?: string | null;
  studentName: string;
  startedAt: string;
  submittedAt: string | null;
  certificateNumber?: string | null;
  verificationCode?: string | null;
  evaluationComplete: boolean;
  assessment: {
    id: string;
    title: string;
    duration: number;
    institutionName?: string | null;
    facultyName?: string | null;
    gradingScheme?: string | null;
    questions: CandidateQuestion[];
  };
  answers: CandidateAnswer[];
}

/** One row per question (unanswered questions included), in exam order. */
export function evaluationRows(view: CandidateAttemptView) {
  const byQuestion = new Map(view.answers.map((a) => [a.questionId, a]));
  return [...view.assessment.questions]
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((q) => {
      const answer = byQuestion.get(q.id) ?? null;
      const verdict: Verdict = answer?.evaluation?.verdict ?? (answer ? "pending" : "unanswered");
      const awarded = answer ? answer.manualGrade ?? answer.aiGrade : 0;
      return { question: answer?.question ?? q, answer, verdict, awarded };
    });
}

/** Readable form of a stored answer / answer key (JSON arrays for multi-select, fill-blank, …). */
export function formatAnswer(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  const text = String(raw).trim();
  if (!text) return "";
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed
        .map((v) => (Array.isArray(v) ? v.join(" / ") : String(v ?? "")))
        .filter(Boolean)
        .join(", ");
    }
    if (typeof parsed === "string" || typeof parsed === "number" || typeof parsed === "boolean") return String(parsed);
  } catch {
    // plain text
  }
  return text;
}

const VERDICT_UI: Record<Verdict, { label: string; className: string; Icon: typeof CheckCircle2 }> = {
  correct: { label: "Correct", className: "bg-emerald-50 text-emerald-700 border-emerald-200", Icon: CheckCircle2 },
  incorrect: { label: "Incorrect", className: "bg-rose-50 text-rose-700 border-rose-200", Icon: XCircle },
  unanswered: { label: "Not answered", className: "bg-zinc-50 text-zinc-600 border-zinc-200", Icon: MinusCircle },
  unavailable: { label: "Faculty will grade", className: "bg-amber-50 text-amber-700 border-amber-200", Icon: Clock },
  pending: { label: "Evaluating…", className: "bg-sky-50 text-sky-700 border-sky-200", Icon: Loader2 },
};

export function AnswerEvaluationList({ view }: { view: CandidateAttemptView }) {
  const rows = evaluationRows(view);
  return (
    <ol className="space-y-3">
      {rows.map(({ question, answer, verdict, awarded }, idx) => {
        const ui = VERDICT_UI[verdict];
        const given = formatAnswer(answer?.response);
        const key = formatAnswer(question.correctAnswer);
        const isCoding = question.type === "coding";
        return (
          <li key={question.id} className="border border-[#dedede] rounded-xl bg-white overflow-hidden">
            <div className="px-4 py-3 bg-[#fafafa] border-b border-[#dedede]/70 flex items-start justify-between gap-3">
              <div className="min-w-0">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#8a8a8a]">Question {idx + 1}</span>
                <p className="text-[13px] font-semibold text-[#1a1917] leading-relaxed whitespace-pre-line break-words">{question.text}</p>
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <span className={`inline-flex items-center gap-1 text-[10.5px] font-bold px-2 py-0.5 rounded-full border ${ui.className}`}>
                  <ui.Icon className={`size-3 ${verdict === "pending" ? "animate-spin" : ""}`} aria-hidden /> {ui.label}
                </span>
                <span className="text-[11px] font-semibold text-[#676767]">
                  {awarded !== null && awarded !== undefined && verdict !== "pending" ? `${awarded} / ${question.points}` : `— / ${question.points}`}
                </span>
              </div>
            </div>
            <div className="px-4 py-3 space-y-2.5 text-[12.5px]">
              <div>
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#8a8a8a]">Your answer</span>
                <p className={`mt-0.5 leading-relaxed whitespace-pre-wrap break-words ${given ? "text-[#1a1917]" : "text-[#a2a2a2] italic"} ${isCoding ? "font-mono text-[11.5px] max-h-40 overflow-y-auto" : ""}`}>
                  {given || "No answer given"}
                </p>
              </div>
              {key && verdict !== "correct" && !isCoding && (
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#8a8a8a]">Correct answer</span>
                  <p className="mt-0.5 text-emerald-800 leading-relaxed whitespace-pre-wrap break-words">{key}</p>
                </div>
              )}
              {verdict === "pending" ? (
                <p className="text-[12px] text-sky-700 flex items-center gap-1.5">
                  <Loader2 className="size-3.5 animate-spin" aria-hidden /> The AI examiner is evaluating this answer…
                </p>
              ) : answer?.evaluation?.explanation || question.explanation ? (
                <div className="rounded-lg bg-[#f6f6f6] border border-[#dedede]/70 px-3 py-2">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#8a8a8a]">Why</span>
                  <p className="mt-0.5 text-[#1a1917] leading-relaxed">{answer?.evaluation?.explanation || question.explanation}</p>
                </div>
              ) : null}
              {answer?.feedback && answer.feedback !== answer.evaluation?.explanation && (
                <p className="text-[12px] text-[#676767]">
                  <span className="font-semibold text-[#1a1917]">Faculty feedback:</span> {answer.feedback}
                </p>
              )}
              {answer?.evaluation?.needsReview && verdict !== "unavailable" && (
                <p className="text-[11px] text-amber-700">Your faculty may review this mark.</p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
