import { useState } from "react";
import { Download, FileText, ShieldCheck, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  LANGUAGES,
  UNDERSTANDING_CLS,
  UNDERSTANDING_LABEL,
  voiceApi,
  type VoiceSession,
} from "./voice-api";

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const REVIEW_LABEL: Record<VoiceSession["reviewStatus"], string> = {
  not_required: "Practice — no review required",
  pending: "Awaiting faculty review",
  approved: "Approved by faculty",
  corrected: "Reviewed and corrected by faculty",
};

function groupQuestions(s: VoiceSession) {
  const map = new Map<number, { question: string; codeRef: VoiceSession["turns"][number]["codeRef"]; answers: VoiceSession["turns"] }>();
  for (const t of s.turns) {
    const q = map.get(t.questionNumber) ?? { question: "", codeRef: null, answers: [] };
    if (t.role === "agent") {
      if (!q.question) {
        q.question = t.text;
        q.codeRef = t.codeRef;
      } else q.answers.push(t); // clarification / closing remark
    } else q.answers.push(t);
    map.set(t.questionNumber, q);
  }
  return [...map.entries()].sort((a, b) => a[0] - b[0]);
}

export function downloadJson(s: VoiceSession) {
  const blob = new Blob(
    [JSON.stringify({ report: s.report, review: { status: s.reviewStatus, facultyScore: s.facultyScore, notes: s.facultyNotes, reviewedAt: s.reviewedAt }, turns: s.turns }, null, 2)],
    { type: "application/json" },
  );
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `voice-viva-${s.id}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/** Opens a print-ready report; the browser's "Save as PDF" produces the PDF. */
export function printPdf(s: VoiceSession) {
  const r = s.report;
  if (!r) return;
  const w = window.open("", "_blank", "width=900,height=1100");
  if (!w) {
    toast.error("Allow pop-ups to export the PDF.");
    return;
  }
  const qs = groupQuestions(s)
    .map(
      ([n, q]) => `<div class="q"><h3>Q${n}. ${esc(q.question)}</h3>${q.codeRef ? `<div class="muted">Code lines ${q.codeRef.start}–${q.codeRef.end}</div>` : ""}
      ${q.answers
        .map((a) =>
          a.role === "student"
            ? `<p><b>Student (${esc(a.inputMode)}):</b> ${esc(a.text)}</p>${a.translatedText ? `<p class="muted"><b>English translation:</b> ${esc(a.translatedText)}</p>` : ""}${
                a.evaluation?.score != null ? `<p class="ev">Score ${a.evaluation.score}/10 · ${esc(UNDERSTANDING_LABEL[a.evaluation.understanding!] ?? "")} — ${esc(a.evaluation.rationale)}</p>` : ""
              }`
            : `<p class="muted"><b>Examiner:</b> ${esc(a.text)}</p>`,
        )
        .join("")}</div>`,
    )
    .join("");
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Voice viva report — ${esc(r.student.name)}</title>
  <style>body{font:13px/1.5 system-ui,sans-serif;color:#1a1917;max-width:780px;margin:32px auto;padding:0 16px}h1{font-size:22px;margin:0}h2{font-size:15px;margin:24px 0 8px;border-bottom:1px solid #ddd;padding-bottom:4px}h3{font-size:13px;margin:0 0 4px}.muted{color:#666}.q{border:1px solid #e5e5e5;border-radius:8px;padding:10px 12px;margin:8px 0;break-inside:avoid}.ev{background:#f6f6f6;padding:4px 8px;border-radius:4px}table{border-collapse:collapse;width:100%}td,th{border:1px solid #e5e5e5;padding:4px 8px;text-align:left}.disc{font-size:11px;color:#666;margin-top:24px}</style></head><body>
  <h1>${esc(r.agent)} — Voice Assessment Report</h1>
  <p class="muted">Assessment Integrity OS · generated ${esc(new Date(r.generatedAt).toLocaleString())}</p>
  <table><tr><th>Student</th><td>${esc(r.student.name)} ${r.student.rollNumber ? `(${esc(r.student.rollNumber)})` : ""}</td></tr>
  <tr><th>Assessment</th><td>${esc(r.assessment?.title ?? "Self-practice")}</td></tr><tr><th>Subject</th><td>${esc(r.subject)}</td></tr>
  <tr><th>Language</th><td>${esc(LANGUAGES.find((l) => l.code === r.spokenLanguage)?.label ?? r.spokenLanguage)}</td></tr>
  <tr><th>Duration</th><td>${Math.round(r.durationSeconds / 60)} min · ${r.questionsAsked} questions</td></tr>
  <tr><th>AI-suggested score</th><td>${r.aiScore ?? "—"} / 100</td></tr>
  <tr><th>Faculty review</th><td>${esc(REVIEW_LABEL[s.reviewStatus])}${s.facultyScore != null ? ` · final score ${s.facultyScore}` : ""}${s.facultyNotes ? ` — ${esc(s.facultyNotes)}` : ""}</td></tr></table>
  ${r.summary ? `<h2>Summary</h2><p>${esc(r.summary)}</p>` : ""}
  ${r.rubricScores.length ? `<h2>Rubric</h2><table><tr><th>Criterion</th><th>Score</th><th>Justification</th></tr>${r.rubricScores.map((x) => `<tr><td>${esc(x.criterion)}</td><td>${x.score}/10</td><td>${esc(x.justification)}</td></tr>`).join("")}</table>` : ""}
  <h2>Observations (IntegrityAI)</h2>${r.observations.map((o) => `<p><b>${esc(UNDERSTANDING_LABEL[o.category])}</b> — ${esc(o.statement)} <span class="muted">${o.evidence.length ? `(Q${o.evidence.join(", Q")})` : ""}</span></p>`).join("") || "<p class='muted'>None.</p>"}
  ${r.strengths.length ? `<h2>Strengths</h2><ul>${r.strengths.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
  ${r.improvements.length ? `<h2>Areas to improve</h2><ul>${r.improvements.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}
  ${r.facultyFollowUp ? `<h2>Recommended faculty follow-up</h2><p>${esc(r.facultyFollowUp)}</p>` : ""}
  <h2>Questions and responses</h2>${s.transcriptDeleted ? "<p class='muted'>Transcript deleted under the retention policy.</p>" : qs}
  <p class="disc">${esc(r.disclaimer)}</p><script>window.onload=()=>setTimeout(()=>window.print(),300)</script></body></html>`);
  w.document.close();
}

export function VoiceReportView({
  session,
  mode,
  onChange,
}: {
  session: VoiceSession;
  mode: "student" | "faculty";
  onChange?: (s: VoiceSession) => void;
}) {
  const r = session.report;
  const [score, setScore] = useState<string>(session.facultyScore?.toString() ?? session.aiScore?.toString() ?? "");
  const [notes, setNotes] = useState(session.facultyNotes ?? "");
  const [busy, setBusy] = useState(false);

  const review = async (decision: "approve" | "correct") => {
    setBusy(true);
    try {
      const updated = await voiceApi.review(session.id, {
        decision,
        facultyScore: score === "" ? null : Number(score),
        notes,
      });
      toast.success(decision === "approve" ? "Evaluation approved" : "Correction saved");
      onChange?.(updated);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Review failed");
    } finally {
      setBusy(false);
    }
  };

  const del = async () => {
    if (!window.confirm("Delete this transcript permanently? The report summary and scores are kept.")) return;
    try {
      onChange?.(await voiceApi.deleteTranscript(session.id));
      toast.success("Transcript deleted");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Delete failed");
    }
  };

  if (!r)
    return <div className="rounded-2xl border border-[#dedede] bg-white p-8 text-sm text-[#6b6b6b]">The report is generated when the viva ends.</div>;

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-[#dedede] bg-white p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="text-[11px] font-bold uppercase tracking-wider text-[#8a8a8a]">{r.agent} report</div>
            <h3 className="text-lg font-bold text-[#1a1917] mt-0.5">{r.assessment?.title ?? r.subject}</h3>
            <div className="text-[12.5px] text-[#6b6b6b] mt-1">
              {r.student.name} · {Math.max(1, Math.round(r.durationSeconds / 60))} min · {r.questionsAsked} questions ·{" "}
              {LANGUAGES.find((l) => l.code === r.spokenLanguage)?.label ?? r.spokenLanguage}
            </div>
          </div>
          <div className="flex gap-2">
            <button onClick={() => downloadJson(session)} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[#dedede] text-[12.5px] font-semibold hover:bg-[#f5f5f5]">
              <Download className="size-4" /> JSON
            </button>
            <button onClick={() => printPdf(session)} className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-[#dedede] text-[12.5px] font-semibold hover:bg-[#f5f5f5]">
              <FileText className="size-4" /> PDF
            </button>
          </div>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mt-5">
          <Stat label="AI-suggested score" value={r.aiScore != null ? `${r.aiScore}` : "—"} hint="advisory" />
          <Stat label="Final score" value={session.facultyScore != null ? `${session.facultyScore}` : "—"} hint={session.reviewStatus === "pending" ? "awaiting review" : "faculty"} />
          <Stat label="Review status" value={REVIEW_LABEL[session.reviewStatus]} small />
        </div>
        {r.summary && <p className="mt-4 text-[13.5px] leading-relaxed text-[#333]">{r.summary}</p>}
        <p className="mt-3 text-[11.5px] text-[#8a8a8a] flex gap-1.5"><ShieldCheck className="size-3.5 mt-0.5 shrink-0" />{r.disclaimer}</p>
      </div>

      {r.rubricScores.length > 0 && (
        <div className="rounded-2xl border border-[#dedede] bg-white p-5 sm:p-6">
          <h4 className="text-[14px] font-bold mb-3">Rubric</h4>
          <div className="space-y-3">
            {r.rubricScores.map((x) => (
              <div key={x.criterion}>
                <div className="flex justify-between text-[12.5px] font-semibold"><span>{x.criterion}</span><span>{x.score}/10</span></div>
                <div className="h-2 rounded-full bg-[#f0f0f0] mt-1 overflow-hidden" role="meter" aria-valuenow={x.score} aria-valuemin={0} aria-valuemax={10} aria-label={x.criterion}>
                  <div className="h-full rounded-full bg-[#1a1917]" style={{ width: `${x.score * 10}%` }} />
                </div>
                <p className="text-[12px] text-[#6b6b6b] mt-1">{x.justification}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="rounded-2xl border border-[#dedede] bg-white p-5 sm:p-6">
        <h4 className="text-[14px] font-bold">IntegrityAI observations</h4>
        <p className="text-[12px] text-[#8a8a8a] mb-3">Evidence-backed and advisory. Never based on accent, voice, fluency or nervousness.</p>
        {!r.integrityAnalysisAvailable && <p className="text-[12.5px] text-amber-700 mb-2">Detailed analysis was unavailable when this viva ended; only basic observations are shown.</p>}
        <div className="space-y-2">
          {r.observations.map((o, i) => (
            <div key={i} className="flex flex-col sm:flex-row sm:items-start gap-2 rounded-xl border border-[#eee] p-3">
              <span className={`shrink-0 text-[11px] font-bold px-2 py-0.5 rounded-full border ${UNDERSTANDING_CLS[o.category]}`}>{UNDERSTANDING_LABEL[o.category]}</span>
              <span className="text-[13px] text-[#333]">
                {o.statement}
                {o.evidence.length > 0 && <span className="text-[#8a8a8a]"> · Q{o.evidence.join(", Q")}</span>}
              </span>
            </div>
          ))}
          {r.observations.length === 0 && <p className="text-[13px] text-[#8a8a8a]">No observations.</p>}
        </div>
        {(r.strengths.length > 0 || r.improvements.length > 0) && (
          <div className="grid sm:grid-cols-2 gap-4 mt-4">
            <List title="Strengths" items={r.strengths} />
            <List title="Areas to improve" items={r.improvements} />
          </div>
        )}
        {mode === "faculty" && r.facultyFollowUp && (
          <p className="mt-4 text-[13px]"><b>Recommended follow-up:</b> {r.facultyFollowUp}</p>
        )}
      </div>

      <div className="rounded-2xl border border-[#dedede] bg-white p-5 sm:p-6">
        <div className="flex items-center justify-between mb-3">
          <h4 className="text-[14px] font-bold">Questions and responses</h4>
          {!session.transcriptDeleted && (mode === "faculty" || session.reviewStatus !== "pending") ? (
            <button onClick={del} className="inline-flex items-center gap-1 text-[12px] font-semibold text-rose-700 hover:underline">
              <Trash2 className="size-3.5" /> Delete transcript
            </button>
          ) : null}
        </div>
        {session.transcriptDeleted ? (
          <p className="text-[13px] text-[#8a8a8a]">The transcript was deleted. Scores and observations are kept.</p>
        ) : (
          <div className="space-y-3">
            {groupQuestions(session).map(([n, q]) => (
              <div key={n} className="rounded-xl border border-[#eee] p-3.5">
                <div className="text-[13px] font-bold">Q{n}. {q.question}</div>
                {q.codeRef && <div className="text-[11.5px] text-amber-700 mt-0.5">Code lines {q.codeRef.start}–{q.codeRef.end}</div>}
                {q.answers.map((a) =>
                  a.role === "student" ? (
                    <div key={a.index} className="mt-2">
                      <p className="text-[13px] text-[#333]"><span className="font-semibold">Answer</span> <span className="text-[11px] text-[#8a8a8a]">({a.inputMode?.replace("_", " ")})</span>: {a.text}</p>
                      {a.translatedText && <p className="text-[12.5px] text-[#6b6b6b] mt-0.5"><span className="font-semibold">English:</span> {a.translatedText}</p>}
                      {a.evaluation?.score != null && (
                        <p className="text-[12px] mt-1 bg-[#f7f7f7] rounded-lg px-2.5 py-1.5">
                          <b>{a.evaluation.score}/10</b> · {a.evaluation.understanding ? UNDERSTANDING_LABEL[a.evaluation.understanding] : ""} — {a.evaluation.rationale}
                        </p>
                      )}
                    </div>
                  ) : (
                    <p key={a.index} className="mt-2 text-[12.5px] text-[#6b6b6b] italic">{a.text}</p>
                  ),
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {mode === "faculty" && (
        <div className="rounded-2xl border border-[#1a1917] bg-white p-5 sm:p-6">
          <h4 className="text-[14px] font-bold">Faculty review</h4>
          <p className="text-[12px] text-[#6b6b6b] mb-3">Approve the AI evaluation as is, or correct the score with a note. Nothing is final until you act.</p>
          <div className="grid sm:grid-cols-[160px_1fr] gap-3">
            <label className="text-[12px] font-semibold">
              Final score (0–100)
              <input type="number" min={0} max={100} value={score} onChange={(e) => setScore(e.target.value)} className="mt-1 w-full h-10 rounded-lg border border-[#dedede] px-3 text-[13px]" />
            </label>
            <label className="text-[12px] font-semibold">
              Notes
              <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className="mt-1 w-full rounded-lg border border-[#dedede] px-3 py-2 text-[13px]" placeholder="Required when correcting the evaluation" />
            </label>
          </div>
          <div className="flex flex-wrap gap-2 mt-3">
            <button disabled={busy} onClick={() => review("approve")} className="h-10 px-4 rounded-lg bg-[#1a1917] text-white text-[13px] font-semibold disabled:opacity-50">Approve evaluation</button>
            <button disabled={busy} onClick={() => review("correct")} className="h-10 px-4 rounded-lg border border-[#dedede] text-[13px] font-semibold disabled:opacity-50">Save correction</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, hint, small }: { label: string; value: string; hint?: string; small?: boolean }) {
  return (
    <div className="rounded-xl border border-[#eee] bg-[#fafafa] p-3">
      <div className="text-[11px] font-semibold text-[#8a8a8a]">{label}</div>
      <div className={`${small ? "text-[13px]" : "text-2xl"} font-bold text-[#1a1917] mt-0.5`}>{value}</div>
      {hint && <div className="text-[11px] text-[#8a8a8a]">{hint}</div>}
    </div>
  );
}

function List({ title, items }: { title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <div>
      <div className="text-[12.5px] font-bold mb-1">{title}</div>
      <ul className="list-disc pl-5 text-[13px] text-[#333] space-y-0.5">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}
