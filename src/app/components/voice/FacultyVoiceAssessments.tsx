import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, Download, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { FacultyVoiceAssignments } from "./FacultyVoiceAssignments";
import { VoiceReportView } from "./VoiceReportView";
import {
  type FacultySessionRow,
  LANGUAGES,
  UNDERSTANDING_LABEL,
  type Understanding,
  type VoiceAnalytics,
  voiceApi,
  type VoiceSession,
} from "./voice-api";

const REVIEW_BADGE: Record<string, string> = {
  pending: "text-amber-700 bg-amber-50 border-amber-200",
  approved: "text-emerald-700 bg-emerald-50 border-emerald-200",
  corrected: "text-sky-700 bg-sky-50 border-sky-200",
  not_required: "text-zinc-600 bg-zinc-50 border-zinc-200",
};

/** Voice assessments for faculty: real-data analytics, review queue and report review. */
export function FacultyVoiceAssessments() {
  const [rows, setRows] = useState<FacultySessionRow[]>([]);
  const [analytics, setAnalytics] = useState<VoiceAnalytics | null>(null);
  const [filter, setFilter] = useState<string>("pending");
  const [open, setOpen] = useState<VoiceSession | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [r, a] = await Promise.all([voiceApi.facultySessions(filter || undefined), voiceApi.facultyAnalytics()]);
      setRows(r);
      setAnalytics(a);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load voice assessments");
    } finally {
      setLoading(false);
    }
  }, [filter]);
  useEffect(() => {
    void load();
  }, [load]);

  const exportCsv = () => {
    const header = ["Student", "Roll number", "Agent", "Subject", "Language", "Status", "AI score", "Final score", "Review", "Date"];
    const lines = rows.map((r) =>
      [r.student.name, r.student.rollNumber ?? "", r.agentName, r.subject, r.spokenLanguage, r.status, r.aiScore ?? "", r.facultyScore ?? "", r.reviewStatus, r.createdAt]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(","),
    );
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([[header.join(","), ...lines].join("\n")], { type: "text/csv" }));
    a.download = "voice-assessments.csv";
    a.click();
  };

  if (open)
    return (
      <div className="max-w-4xl mx-auto">
        <button onClick={() => { setOpen(null); void load(); }} className="inline-flex items-center gap-1 text-[13px] font-semibold text-[#6b6b6b] hover:text-[#1a1917] mb-4">
          <ChevronLeft className="size-4" /> Voice assessments
        </button>
        <VoiceReportView session={open} mode="faculty" onChange={setOpen} />
      </div>
    );

  const a = analytics;
  const maxQ = Math.max(1, ...(a?.questionPerformance.map((q) => q.averageScore ?? 0) ?? [1]));
  const understandingTotal = Object.values(a?.understandingDistribution ?? {}).reduce((x, y) => x + y, 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-bold text-[#1a1917]">Voice Assessments</h2>
          <p className="text-[13px] text-[#6b6b6b] mt-1">VivaAI and CodeVerify AI vivas on your assessments. AI evaluations stay advisory until you approve or correct them.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={() => void load()} className="h-9 px-3 rounded-lg border border-[#dedede] text-[12.5px] font-semibold inline-flex items-center gap-1.5"><RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} /> Refresh</button>
          <button onClick={exportCsv} disabled={!rows.length} className="h-9 px-3 rounded-lg border border-[#dedede] text-[12.5px] font-semibold inline-flex items-center gap-1.5 disabled:opacity-40"><Download className="size-4" /> CSV</button>
        </div>
      </div>

      <FacultyVoiceAssignments onChanged={() => void load()} />

      {a && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Kpi label="Voice assessments" value={a.totalSessions} />
            <Kpi label="Completed" value={a.completedSessions} hint={a.completionRate != null ? `${a.completionRate}% completion` : undefined} />
            <Kpi label="Average AI score" value={a.averageAiScore ?? "—"} hint={a.averageFinalScore != null ? `final avg ${a.averageFinalScore}` : undefined} />
            <Kpi label="Needs your review" value={a.pendingReview} accent={a.pendingReview > 0} />
            <Kpi label="Code understanding" value={a.codeUnderstanding != null ? `${a.codeUnderstanding}/10` : "—"} hint="CodeVerify answers" />
            <Kpi label="Conceptual understanding" value={a.conceptualUnderstanding != null ? `${a.conceptualUnderstanding}/10` : "—"} hint="VivaAI answers" />
            <Kpi label="Examiner latency" value={a.averageAgentLatencyMs != null ? `${(a.averageAgentLatencyMs / 1000).toFixed(1)} s` : "—"} hint="avg per response" />
            <Kpi label="Transcript corrections" value={a.sttCorrectionRate != null ? `${a.sttCorrectionRate}%` : "—"} hint="voice answers edited" />
          </div>

          {a.totalSessions > 0 && (
            <div className="grid md:grid-cols-3 gap-4">
              <Card title="Average score by question">
                {a.questionPerformance.length === 0 ? <Empty /> : a.questionPerformance.map((q) => (
                  <Bar key={q.question} label={`Q${q.question}`} value={q.averageScore ?? 0} max={Math.max(10, maxQ)} text={`${q.averageScore ?? "—"}/10 · ${q.answers}`} />
                ))}
              </Card>
              <Card title="Demonstrated understanding">
                {understandingTotal === 0 ? <Empty /> : Object.entries(a.understandingDistribution).map(([k, v]) => (
                  <Bar key={k} label={UNDERSTANDING_LABEL[k as Understanding] ?? k} value={v} max={understandingTotal} text={`${v}`} />
                ))}
              </Card>
              <Card title="Languages used">
                {Object.entries(a.languages).map(([k, v]) => (
                  <Bar key={k} label={LANGUAGES.find((l) => l.code === k)?.label ?? k} value={v} max={a.totalSessions} text={`${v}`} />
                ))}
              </Card>
            </div>
          )}
          {a.timeline.length > 0 && (
            <Card title="Completed vivas per day">
              <div className="flex items-end gap-1 h-24" role="img" aria-label="Completed vivas per day">
                {a.timeline.slice(-30).map((d) => (
                  <div key={d.date} className="flex-1 bg-[#1a1917] rounded-t min-w-[4px]" style={{ height: `${(d.count / Math.max(...a.timeline.map((x) => x.count))) * 100}%` }} title={`${d.date}: ${d.count}`} />
                ))}
              </div>
            </Card>
          )}
        </>
      )}

      <div className="rounded-2xl border border-[#dedede] bg-white">
        <div className="flex flex-wrap items-center gap-2 px-5 py-3.5 border-b border-[#eee]">
          <span className="font-bold text-[14px] mr-auto">Sessions</span>
          {[["pending", "Needs review"], ["approved", "Approved"], ["corrected", "Corrected"], ["", "All"]].map(([k, l]) => (
            <button key={k} onClick={() => setFilter(k)} className={`h-8 px-3 rounded-lg text-[12px] font-semibold border ${filter === k ? "bg-[#1a1917] text-white border-[#1a1917]" : "border-[#dedede]"}`}>{l}</button>
          ))}
        </div>
        {rows.length === 0 ? (
          <p className="px-5 py-8 text-[13px] text-[#8a8a8a] text-center">{loading ? "Loading…" : "No voice assessments here yet. They appear when students start a viva on a submission to one of your assessments."}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead className="text-[11.5px] text-[#8a8a8a] text-left">
                <tr><th className="px-5 py-2">Student</th><th className="px-3">Viva</th><th className="px-3">AI</th><th className="px-3">Final</th><th className="px-3">Review</th><th className="px-3">Date</th></tr>
              </thead>
              <tbody className="divide-y divide-[#eee]">
                {rows.map((r) => (
                  <tr
                    key={r.id}
                    tabIndex={0}
                    className="hover:bg-[#fafafa] cursor-pointer"
                    onClick={async () => {
                      try { setOpen(await voiceApi.get(r.id)); } catch (e) { toast.error(e instanceof Error ? e.message : "Could not open"); }
                    }}
                    onKeyDown={async (e) => { if (e.key === "Enter") setOpen(await voiceApi.get(r.id)); }}
                  >
                    <td className="px-5 py-3"><div className="font-semibold">{r.student.name}</div><div className="text-[11.5px] text-[#8a8a8a]">{r.student.rollNumber ?? r.student.email}</div></td>
                    <td className="px-3 max-w-[280px]"><div className="truncate">{r.subject}</div><div className="text-[11.5px] text-[#8a8a8a]">{r.agentName} · {r.spokenLanguage}{r.status !== "completed" ? ` · ${r.status}` : ""}</div></td>
                    <td className="px-3 tabular-nums">{r.aiScore ?? "—"}</td>
                    <td className="px-3 tabular-nums">{r.facultyScore ?? "—"}</td>
                    <td className="px-3"><span className={`text-[11px] font-bold px-2 py-0.5 rounded-full border ${REVIEW_BADGE[r.reviewStatus]}`}>{r.reviewStatus.replace("_", " ")}</span></td>
                    <td className="px-3 text-[12px] text-[#6b6b6b] whitespace-nowrap">{new Date(r.createdAt).toLocaleDateString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function Kpi({ label, value, hint, accent }: { label: string; value: string | number; hint?: string; accent?: boolean }) {
  return (
    <div className={`rounded-2xl border bg-white p-4 ${accent ? "border-amber-300" : "border-[#dedede]"}`}>
      <div className="text-[11.5px] font-semibold text-[#8a8a8a]">{label}</div>
      <div className="text-2xl font-bold text-[#1a1917] mt-1 tabular-nums">{value}</div>
      {hint && <div className="text-[11px] text-[#8a8a8a] mt-0.5">{hint}</div>}
    </div>
  );
}
function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-[#dedede] bg-white p-4 space-y-2">
      <div className="text-[13px] font-bold mb-1">{title}</div>
      {children}
    </div>
  );
}
function Bar({ label, value, max, text }: { label: string; value: number; max: number; text: string }) {
  return (
    <div>
      <div className="flex justify-between text-[11.5px]"><span className="truncate pr-2">{label}</span><span className="tabular-nums text-[#6b6b6b]">{text}</span></div>
      <div className="h-2 rounded-full bg-[#f0f0f0] mt-0.5 overflow-hidden"><div className="h-full bg-[#1a1917] rounded-full" style={{ width: `${Math.min(100, (value / max) * 100)}%` }} /></div>
    </div>
  );
}
function Empty() {
  return <p className="text-[12px] text-[#8a8a8a]">No data yet.</p>;
}
