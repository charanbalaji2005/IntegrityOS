import React, { useMemo, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { History as HistoryIcon, Search, ChevronDown, Clock, CalendarDays, Loader2, FileText, Award, X, Sparkles } from "lucide-react";
import {
  hasAttempt,
  scorePercent,
  integrityOf,
  attemptDate,
  durationMinutes,
  formatDate,
  statusOf,
  useAttemptDetails,
  type StudentAttemptDetail,
} from "./studentData";
import { AnswerEvaluationList, evaluationRows } from "./AnswerEvaluationList";

interface StudentHistoryProps {
  dbAssessments: any[];
  onNavigate: (tab: string) => void;
  onDownloadCertificate?: (assessment: any) => void;
}

type FilterKey = "all" | "completed" | "in_progress";
const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "All" },
  { key: "completed", label: "Completed" },
  { key: "in_progress", label: "In progress" },
];

const card = "bg-white border border-[#dedede] rounded-2xl shadow-[0_4px_20px_rgba(128,128,128,0.04)]";
const focusRing = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1a1917] focus-visible:ring-offset-2";

function integrityClass(n: number | null) {
  if (n === null) return "text-[#8a8a8a]";
  return n >= 90 ? "text-emerald-700" : n >= 75 ? "text-amber-700" : "text-red-700";
}

/**
 * Attempt details for the student: marks and the AI examiner's per-answer
 * evaluation. Proctoring evidence (warnings, timeline, recording) is shown to
 * faculty only and is not part of the student's data.
 */
function AttemptDetailPanel({ a, d, onDownloadCertificate }: { a: any; d?: StudentAttemptDetail; onDownloadCertificate?: (a: any) => void }) {
  const rows = d ? evaluationRows(d) : [];
  const correct = rows.filter((r) => r.verdict === "correct").length;
  const answered = d ? d.answers.filter((x) => (x.response ?? "").trim() && x.response !== "[]").length : null;
  const submitted = Boolean(d?.submittedAt || a.attemptSubmittedAt);
  const facts: { label: string; value: string }[] = [
    { label: "Submitted", value: submitted ? formatDate(new Date(d?.submittedAt || a.attemptSubmittedAt), true) : "Not yet" },
    { label: "Answered", value: answered !== null && rows.length ? `${answered} / ${rows.length}` : a.questionsCount ? `${a.questionsCount} questions` : "—" },
    { label: "Correct", value: d?.evaluationComplete ? `${correct} / ${rows.length}` : submitted ? "Evaluating…" : "—" },
  ];

  return (
    <div className="p-4 sm:p-5 bg-[#fafafa] border-t border-[#dedede]/70 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <dl className="grid grid-cols-3 gap-3 flex-1 min-w-[260px]">
          {facts.map((f) => (
            <div key={f.label} className="bg-white border border-[#dedede]/70 rounded-xl p-3">
              <dt className="text-[10.5px] font-bold uppercase tracking-wider text-[#8a8a8a]">{f.label}</dt>
              <dd className="mt-1 text-[13px] font-semibold text-[#1a1917]">{f.value}</dd>
            </div>
          ))}
        </dl>
        {onDownloadCertificate && a.attemptStatus !== "started" && (
          <button
            type="button"
            onClick={() => onDownloadCertificate(a)}
            className={`inline-flex items-center gap-2 min-h-11 px-4 rounded-xl border border-[#dedede] bg-white text-xs font-semibold text-[#1a1917] hover:bg-[#f6f6f6] transition cursor-pointer ${focusRing}`}
          >
            <Award className="size-4" aria-hidden /> Download certificate
          </button>
        )}
      </div>

      <div>
        <h4 className="text-xs font-bold text-[#1a1917] flex items-center gap-1.5">
          <Sparkles className="size-3.5" aria-hidden /> AI evaluation of your answers
        </h4>
        {!d ? (
          <p className="mt-2 text-xs text-[#8a8a8a]">Answer details are unavailable for this attempt.</p>
        ) : !submitted ? (
          <p className="mt-2 text-xs text-[#8a8a8a]">Submit the exam to see the AI evaluation of your answers.</p>
        ) : (
          <div className="mt-2">
            <AnswerEvaluationList view={d} />
          </div>
        )}
      </div>
    </div>
  );
}

export function StudentHistory({ dbAssessments, onNavigate, onDownloadCertificate }: StudentHistoryProps) {
  const { details, loading } = useAttemptDetails(dbAssessments);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);

  const rows = useMemo(
    () =>
      dbAssessments
        .filter(hasAttempt)
        .map((a) => {
          const d = details[a.attemptId] as StudentAttemptDetail | undefined;
          return { a, d, date: attemptDate(a, d), status: statusOf(a), duration: durationMinutes(d) };
        })
        .sort((x, y) => (y.date?.getTime() ?? 0) - (x.date?.getTime() ?? 0)),
    [dbAssessments, details],
  );

  const counts: Record<FilterKey, number> = {
    all: rows.length,
    completed: rows.filter((r) => r.status.key !== "in_progress").length,
    in_progress: rows.filter((r) => r.status.key === "in_progress").length,
  };

  const q = query.trim().toLowerCase();
  const visible = rows.filter((r) => {
    if (filter === "completed" && r.status.key === "in_progress") return false;
    if (filter === "in_progress" && r.status.key !== "in_progress") return false;
    if (q && !`${r.a.title} ${r.a.facultyName || ""}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const toggle = (id: string) => setExpanded((cur) => (cur === id ? null : id));

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold tracking-tight flex items-center gap-2">
          <HistoryIcon className="size-5" aria-hidden /> History
        </h2>
        <p className="text-xs text-[#8a8a8a] mt-1">Every assessment attempt you've made, with your score and the AI evaluation of each answer.</p>
      </div>

      {rows.length === 0 ? (
        <div className={`${card} p-8 sm:p-12 text-center`}>
          <div className="mx-auto size-12 rounded-2xl bg-[#f6f6f6] flex items-center justify-center">
            <FileText className="size-5 text-[#676767]" aria-hidden />
          </div>
          <h3 className="mt-4 text-base font-bold text-[#1a1917]">No attempts yet</h3>
          <p className="mt-1.5 text-sm text-[#676767] max-w-md mx-auto">When you start or submit an assessment it will appear here with its score and the AI evaluation of your answers.</p>
          <button
            type="button"
            onClick={() => onNavigate("Live Sessions")}
            className={`mt-5 min-h-11 px-5 rounded-xl bg-[#1a1917] text-white text-sm font-semibold hover:bg-black transition cursor-pointer ${focusRing}`}
          >
            View available exams
          </button>
        </div>
      ) : (
        <div className={card}>
          {/* Controls */}
          <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center gap-3 border-b border-[#dedede]/70">
            <div role="group" aria-label="Filter attempts" className="flex gap-2 overflow-x-auto -mx-1 px-1 pb-1 lg:pb-0">
              {FILTERS.map((f) => {
                const active = filter === f.key;
                return (
                  <button
                    key={f.key}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setFilter(f.key)}
                    className={`shrink-0 min-h-11 sm:min-h-9 px-3.5 rounded-full border text-xs font-semibold transition cursor-pointer ${focusRing} ${
                      active ? "bg-[#1a1917] text-white border-[#1a1917]" : "bg-white text-[#676767] border-[#dedede] hover:bg-[#f6f6f6] hover:text-[#1a1917]"
                    }`}
                  >
                    {f.label}
                    <span className={`ml-1.5 ${active ? "text-white/70" : "text-[#a2a2a2]"}`}>{counts[f.key]}</span>
                  </button>
                );
              })}
            </div>
            <div className="relative lg:ml-auto lg:w-72">
              <label htmlFor="history-search" className="sr-only">Search attempts</label>
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 size-4 text-[#8a8a8a] pointer-events-none" aria-hidden />
              <input
                id="history-search"
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by title or faculty"
                className="w-full min-h-11 bg-[#f6f6f6] border border-[#dedede]/60 rounded-xl pl-10 pr-9 text-base sm:text-[13px] placeholder:text-[#a2a2a2] text-[#1a1917] focus:outline-none focus:border-[#b2b2b2] focus:ring-1 focus:ring-[#b2b2b2]"
              />
              {query && (
                <button type="button" onClick={() => setQuery("")} aria-label="Clear search" className={`absolute right-1 top-1/2 -translate-y-1/2 size-9 flex items-center justify-center rounded-lg text-[#8a8a8a] hover:text-[#1a1917] cursor-pointer ${focusRing}`}>
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </div>
          </div>

          {loading && Object.keys(details).length === 0 && (
            <div className="px-5 py-2 text-[11.5px] text-[#8a8a8a] flex items-center gap-1.5 border-b border-[#dedede]/50">
              <Loader2 className="size-3.5 animate-spin" aria-hidden /> Loading attempt details…
            </div>
          )}

          {visible.length === 0 ? (
            <div className="p-10 text-center text-sm text-[#8a8a8a]">
              No attempts match {q ? `"${query}"` : "this filter"}.
              <button type="button" onClick={() => { setFilter("all"); setQuery(""); }} className={`ml-1 font-semibold text-[#1a1917] underline cursor-pointer rounded ${focusRing}`}>
                Reset
              </button>
            </div>
          ) : (
            <>
              {/* Desktop table */}
              <div className="hidden md:block overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="text-[10.5px] font-bold uppercase tracking-wider text-[#8a8a8a] border-b border-[#dedede]/70">
                      <th scope="col" className="px-5 py-3">Assessment</th>
                      <th scope="col" className="px-3 py-3">Date</th>
                      <th scope="col" className="px-3 py-3">Status</th>
                      <th scope="col" className="px-3 py-3">Score</th>
                      <th scope="col" className="px-3 py-3">Integrity</th>
                      <th scope="col" className="px-3 py-3">Duration</th>
                      <th scope="col" className="px-5 py-3"><span className="sr-only">Details</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map(({ a, d, date, status, duration }) => {
                      const open = expanded === a.attemptId;
                      const pct = scorePercent(a);
                      const integ = integrityOf(a);
                      return (
                        <React.Fragment key={a.attemptId}>
                          <tr className={`border-b border-[#dedede]/50 transition-colors ${open ? "bg-[#fafafa]" : "hover:bg-[#fafafa]"}`}>
                            <td className="px-5 py-3.5">
                              <div className="text-sm font-semibold text-[#1a1917]">{a.title}</div>
                              <div className="text-[11.5px] text-[#8a8a8a] mt-0.5">{a.facultyName ? `Faculty: ${a.facultyName}` : `${a.questionsCount} questions`}</div>
                            </td>
                            <td className="px-3 py-3.5 text-[13px] text-[#1a1917] whitespace-nowrap">{formatDate(date)}</td>
                            <td className="px-3 py-3.5">
                              <span className={`text-[10.5px] font-bold px-2 py-0.5 rounded-full border whitespace-nowrap ${status.className}`}>{status.label}</span>
                            </td>
                            <td className="px-3 py-3.5 text-[13px] text-[#1a1917] whitespace-nowrap">
                              {pct !== null ? `${a.attemptScore}/${a.totalPoints}` : status.key === "in_progress" ? "—" : "Pending"}
                              {pct !== null && <span className="text-[#8a8a8a] text-[11.5px] ml-1">({pct}%)</span>}
                            </td>
                            <td className={`px-3 py-3.5 text-[13px] font-semibold ${integrityClass(integ)}`}>{integ ?? "—"}</td>
                            <td className="px-3 py-3.5 text-[13px] text-[#1a1917] whitespace-nowrap">{duration !== null ? `${duration} min` : "—"}</td>
                            <td className="px-5 py-3.5 text-right">
                              <button
                                type="button"
                                onClick={() => toggle(a.attemptId)}
                                aria-expanded={open}
                                aria-controls={`attempt-${a.attemptId}`}
                                className={`inline-flex items-center gap-1 min-h-9 px-3 rounded-lg border border-[#dedede] bg-white text-xs font-semibold text-[#1a1917] hover:bg-[#f6f6f6] cursor-pointer ${focusRing}`}
                              >
                                {open ? "Hide" : "Details"}
                                <ChevronDown className={`size-3.5 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
                              </button>
                            </td>
                          </tr>
                          {open && (
                            <tr id={`attempt-${a.attemptId}`}>
                              <td colSpan={7} className="p-0">
                                <AttemptDetailPanel a={a} d={d} onDownloadCertificate={onDownloadCertificate} />
                              </td>
                            </tr>
                          )}
                        </React.Fragment>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Mobile cards */}
              <ul className="md:hidden divide-y divide-[#dedede]/60">
                {visible.map(({ a, d, date, status, duration }) => {
                  const open = expanded === a.attemptId;
                  const pct = scorePercent(a);
                  const integ = integrityOf(a);
                  return (
                    <li key={a.attemptId}>
                      <button
                        type="button"
                        onClick={() => toggle(a.attemptId)}
                        aria-expanded={open}
                        aria-controls={`attempt-m-${a.attemptId}`}
                        className={`w-full text-left p-4 cursor-pointer ${focusRing} focus-visible:ring-offset-0 focus-visible:ring-inset`}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-[#1a1917]">{a.title}</p>
                            <p className="mt-0.5 text-[11.5px] text-[#8a8a8a] flex items-center gap-1">
                              <CalendarDays className="size-3" aria-hidden /> {formatDate(date)}
                              {duration !== null && (
                                <>
                                  <span aria-hidden>·</span> <Clock className="size-3" aria-hidden /> {duration} min
                                </>
                              )}
                            </p>
                          </div>
                          <ChevronDown className={`size-4 mt-1 shrink-0 text-[#8a8a8a] transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
                        </div>
                        <div className="mt-3 flex flex-wrap items-center gap-2">
                          <span className={`text-[10.5px] font-bold px-2 py-0.5 rounded-full border ${status.className}`}>{status.label}</span>
                        </div>
                        <div className="mt-3 grid grid-cols-2 gap-2">
                          <div className="rounded-xl bg-[#f6f6f6] px-3 py-2">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-[#8a8a8a]">Score</p>
                            <p className="text-sm font-semibold text-[#1a1917]">{pct !== null ? `${a.attemptScore}/${a.totalPoints} (${pct}%)` : status.key === "in_progress" ? "—" : "Pending"}</p>
                          </div>
                          <div className="rounded-xl bg-[#f6f6f6] px-3 py-2">
                            <p className="text-[10px] font-bold uppercase tracking-wider text-[#8a8a8a]">Integrity</p>
                            <p className={`text-sm font-semibold ${integrityClass(integ)}`}>{integ ?? "—"}</p>
                          </div>
                        </div>
                      </button>
                      <AnimatePresence initial={false}>
                        {open && (
                          <motion.div
                            id={`attempt-m-${a.attemptId}`}
                            initial={{ height: 0, opacity: 0 }}
                            animate={{ height: "auto", opacity: 1 }}
                            exit={{ height: 0, opacity: 0 }}
                            transition={{ duration: 0.2 }}
                            className="overflow-hidden"
                          >
                            <AttemptDetailPanel a={a} d={d} onDownloadCertificate={onDownloadCertificate} />
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}
