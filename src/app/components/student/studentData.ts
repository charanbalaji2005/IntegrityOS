import { useEffect, useMemo, useState } from "react";
import { apiFetch } from "../../utils/api-client";
import type { CandidateAttemptView } from "./AnswerEvaluationList";

/**
 * Shared data helpers for the student dashboard tabs (AI Insights, History).
 * Everything here is derived from real API data:
 *  - GET /api/assessments                      (list + attempt summary, passed in as `dbAssessments`)
 *  - GET /api/assessments/attempts/:attemptId  (the student's view of one attempt: marks + AI answer evaluation)
 *
 * Proctoring evidence (warnings, timeline, recording) is faculty-only and is
 * not returned to students.
 */

export type StudentAttemptDetail = CandidateAttemptView;

// ───────────── per-assessment helpers ─────────────

export function hasAttempt(a: any) {
  return Boolean(a?.attemptId) && a.attemptStatus && a.attemptStatus !== "not_started";
}

export function isFinished(a: any) {
  return hasAttempt(a) && a.attemptStatus !== "started";
}

export function scorePercent(a: any): number | null {
  if (typeof a?.attemptScore !== "number" || !(a.totalPoints > 0)) return null;
  return Math.round(Math.min(100, (a.attemptScore / a.totalPoints) * 100));
}

export function integrityOf(a: any): number | null {
  return typeof a?.attemptIntegrity === "number" ? Math.round(a.attemptIntegrity) : null;
}

/** Best date we have for an attempt: submittedAt, else detail.startedAt. */
export function attemptDate(a: any, d?: StudentAttemptDetail): Date | null {
  const raw = a?.attemptSubmittedAt || d?.submittedAt || d?.startedAt;
  if (!raw) return null;
  const dt = new Date(raw);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

export function durationMinutes(d?: StudentAttemptDetail): number | null {
  if (!d?.startedAt || !d?.submittedAt) return null;
  const ms = new Date(d.submittedAt).getTime() - new Date(d.startedAt).getTime();
  if (!Number.isFinite(ms) || ms < 0) return null;
  return Math.max(1, Math.round(ms / 60000));
}

export function formatDate(dt: Date | null, withTime = false) {
  if (!dt) return "—";
  return dt.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
}

export type StatusKey = "in_progress" | "submitted" | "review" | "graded";

export function statusOf(a: any): { key: StatusKey; label: string; className: string } {
  const s = String(a?.attemptStatus || "");
  if (s === "started") return { key: "in_progress", label: "In progress", className: "bg-amber-50 text-amber-700 border-amber-200" };
  if (s === "graded") return { key: "graded", label: "Graded", className: "bg-emerald-50 text-emerald-700 border-emerald-200" };
  if (s.toLowerCase().includes("review")) return { key: "review", label: "Under review", className: "bg-violet-50 text-violet-700 border-violet-200" };
  return { key: "submitted", label: "Submitted", className: "bg-zinc-50 text-zinc-700 border-zinc-200" };
}

// ───────────── data hooks ─────────────

const detailCache = new Map<string, StudentAttemptDetail>();
const MAX_DETAILS = 30;

/** Loads the student's view of each attempt (marks, answers, AI evaluation). Cached across tab switches. */
export function useAttemptDetails(assessments: any[]) {
  const ids = useMemo(
    () => assessments.filter(hasAttempt).map((a) => String(a.attemptId)).slice(0, MAX_DETAILS),
    [assessments],
  );
  const key = ids.join(",");
  const [details, setDetails] = useState<Record<string, StudentAttemptDetail>>(() => {
    const init: Record<string, StudentAttemptDetail> = {};
    ids.forEach((id) => {
      const c = detailCache.get(id);
      if (c) init[id] = c;
    });
    return init;
  });
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (ids.length === 0) {
      setDetails({});
      return;
    }
    setLoading(true);
    Promise.all(
      ids.map(async (id) => {
        try {
          const res = await apiFetch(`/api/assessments/attempts/${id}`);
          if (!res.ok) return [id, null] as const;
          const json = await res.json();
          const d = json?.data as StudentAttemptDetail | undefined;
          if (d) detailCache.set(id, d);
          return [id, d ?? null] as const;
        } catch {
          return [id, null] as const;
        }
      }),
    ).then((rows) => {
      if (cancelled) return;
      const next: Record<string, StudentAttemptDetail> = {};
      let miss = 0;
      rows.forEach(([id, d]) => {
        if (d) next[id] = d;
        else {
          const c = detailCache.get(id);
          if (c) next[id] = c;
          else miss += 1;
        }
      });
      setDetails(next);
      setFailed(miss);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return { details, loading, failed };
}
