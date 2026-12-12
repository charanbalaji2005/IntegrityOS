import React, { useCallback, useEffect, useState } from "react";
import { Activity, BrainCircuit, CheckCircle2, Database, FileJson, FileText, FlaskConical, Loader2, PlugZap, RefreshCw, RotateCcw, ShieldCheck, XCircle } from "lucide-react";
import { toast } from "sonner";
import { apiFetch, API_BASE_URL } from "../app/utils/api-client";

/**
 * Adaption AI: incident intelligence for proctoring. Every number here comes
 * from the backend (measured), never from sample data; empty states say so.
 */

const LABELS = ["normal_activity", "technical_interruption", "requires_human_review", "potential_policy_violation", "insufficient_evidence"] as const;
const LABEL_TEXT: Record<string, string> = {
  normal_activity: "Normal activity",
  technical_interruption: "Technical interruption",
  requires_human_review: "Requires human review",
  potential_policy_violation: "Potential policy violation",
  insufficient_evidence: "Insufficient evidence",
};
const BAND_CLS: Record<string, string> = {
  low: "bg-emerald-50 text-emerald-700 border-emerald-200",
  moderate: "bg-amber-50 text-amber-700 border-amber-200",
  elevated: "bg-orange-50 text-orange-700 border-orange-200",
  high: "bg-rose-50 text-rose-700 border-rose-200",
};

type Json = Record<string, any>;
const card = "rounded-2xl border border-[#dedede] bg-white p-5 shadow-sm";
const btn = "inline-flex items-center gap-1.5 rounded-xl border border-[#dedede] bg-white px-3 py-1.5 text-[12px] font-semibold hover:bg-zinc-50 disabled:opacity-50";
const btnDark = "inline-flex items-center gap-1.5 rounded-xl bg-zinc-950 px-3 py-1.5 text-[12px] font-semibold text-white hover:bg-black disabled:opacity-50";
const pct = (v: number | null | undefined) => (v == null ? "—" : `${Math.round(v * 1000) / 10}%`);
const num = (v: number | null | undefined, d = 3) => (v == null ? "—" : String(Math.round(v * 10 ** d) / 10 ** d));

async function call<T = Json>(path: string, init?: RequestInit): Promise<T> {
  const res = await apiFetch(`/api/adaption${path}`, init);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message || `Request failed (${res.status})`);
  return body.data as T;
}

export function AdaptionPanel() {
  const [dash, setDash] = useState<Json | null>(null);
  const [incidents, setIncidents] = useState<Json[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [filter, setFilter] = useState<{ band: string; reviewed: string }>({ band: "", reviewed: "no" });

  const load = useCallback(async () => {
    try {
      const q = new URLSearchParams(Object.entries(filter).filter(([, v]) => v) as [string, string][]);
      const [d, inc] = await Promise.all([call("/dashboard"), call<Json[]>(`/incidents?${q}`)]);
      setDash(d);
      setIncidents(inc);
    } catch (e) {
      toast.error((e as Error).message);
    }
  }, [filter]);
  useEffect(() => {
    void load();
  }, [load]);

  const run = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      const r = await fn();
      if (ok) toast.success(ok);
      await load();
      return r;
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const post = (path: string, body: unknown = {}) => call(path, { method: "POST", body: JSON.stringify(body) });

  if (!dash) {
    return (
      <div className="flex items-center gap-2 p-8 text-sm text-zinc-500">
        <Loader2 className="size-4 animate-spin" /> Loading Adaption AI…
      </div>
    );
  }

  const conn = dash.connection;

  return (
    <div className="w-full space-y-6">
      <div className="flex flex-col gap-3 border-b border-[#dedede]/40 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="flex items-center gap-2 text-xl font-extrabold tracking-tight">
            <BrainCircuit className="size-5" /> Adaption AI · Incident intelligence
          </h2>
          <p className="text-xs text-[#686868]">Anonymized proctoring incidents → classification → human review → Adaptive Data → AutoScientist. Scores are review priority, never verdicts.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={btn} onClick={() => void run("analyze", () => post("/analyze-recent", { limit: 25 }), "Recent sessions analyzed")} disabled={!!busy}>
            {busy === "analyze" ? <Loader2 className="size-3.5 animate-spin" /> : <Activity className="size-3.5" />} Analyze recent sessions
          </button>
          <button className={btn} onClick={() => void load()} disabled={!!busy}>
            <RefreshCw className="size-3.5" /> Refresh
          </button>
        </div>
      </div>

      {/* Connection + headline numbers */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className={card}>
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-2 text-sm font-extrabold"><PlugZap className="size-4" /> Adaption API</span>
            {conn.ok ? (
              <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-700"><CheckCircle2 className="size-3" /> Connected</span>
            ) : (
              <span className="inline-flex items-center gap-1 rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-700"><XCircle className="size-3" /> {conn.configured ? "Unreachable" : "Not configured"}</span>
            )}
          </div>
          <p className="text-[12px] text-zinc-600">{conn.ok ? `${conn.models.length} hosted models available · ${conn.latencyMs} ms` : conn.error}</p>
          {!conn.configured && <p className="mt-2 text-[11px] text-zinc-500">Set ADAPTION_API_KEY and ADAPTION_MODEL in the backend environment. The local context engine keeps working meanwhile.</p>}
          <p className="mt-2 text-[11px] text-zinc-500">
            Active classifier: <b>{dash.activeVersion?.name ?? "—"}</b>
          </p>
          <button className={`${btn} mt-3`} onClick={() => void run("conn", () => post("/connection/test"), "Connection checked")} disabled={!!busy}>
            Test connection
          </button>
        </div>
        <div className={`${card} lg:col-span-2`}>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Sessions analyzed", dash.totals.sessionsAnalyzed],
              ["Human reviews", dash.totals.feedback],
              ["Approved for training", dash.totals.approvedForTraining],
              ["Observed false-positive rate", dash.observedFalsePositiveRate == null ? "—" : pct(dash.observedFalsePositiveRate)],
              ["API calls (7 days)", dash.api.calls7d],
              ["API error rate", pct(dash.api.errorRate)],
              ["API latency avg", dash.api.latencyMsAvg == null ? "—" : `${dash.api.latencyMsAvg} ms`],
              ["API latency p95", dash.api.latencyMsP95 == null ? "—" : `${dash.api.latencyMsP95} ms`],
            ].map(([k, v]) => (
              <div key={k as string} className="rounded-xl border border-zinc-100 bg-zinc-50/60 p-3">
                <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500">{k}</div>
                <div className="mt-1 text-lg font-extrabold">{v as React.ReactNode}</div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-[10.5px] text-zinc-500">Observed false-positive rate = share of flagged sessions that reviewers dismissed or marked technical ({dash.reviewedFlaggedCount} reviewed so far).</p>
        </div>
      </div>

      {/* Distribution */}
      <div className={card}>
        <h3 className="mb-3 text-sm font-extrabold">Classification distribution ({dash.primarySource === "adaption" ? "Adaption" : "local context engine"})</h3>
        {Object.keys(dash.distribution).length === 0 ? (
          <p className="text-xs text-zinc-500">No sessions analyzed yet. Use “Analyze recent sessions”.</p>
        ) : (
          <div className="space-y-2">
            {LABELS.map((l) => {
              const v = dash.distribution[l] ?? 0;
              const total = Object.values(dash.distribution as Record<string, number>).reduce((a, b) => a + b, 0);
              return (
                <div key={l} className="flex items-center gap-3 text-xs">
                  <span className="w-48 shrink-0 text-zinc-700">{LABEL_TEXT[l]}</span>
                  <div className="h-2.5 flex-1 overflow-hidden rounded-full bg-zinc-100">
                    <div className="h-full rounded-full bg-zinc-800" style={{ width: `${total ? (v / total) * 100 : 0}%` }} />
                  </div>
                  <span className="w-10 text-right font-mono">{v}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Review queue */}
      <div className={card}>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-extrabold">Human review queue</h3>
          <div className="flex gap-2 text-xs">
            <select aria-label="Filter by priority" className="rounded-lg border border-[#dedede] px-2 py-1" value={filter.band} onChange={(e) => setFilter((f) => ({ ...f, band: e.target.value }))}>
              <option value="">All priorities</option>
              <option value="high">High</option>
              <option value="elevated">Elevated</option>
              <option value="moderate">Moderate</option>
              <option value="low">Low</option>
            </select>
            <select aria-label="Filter by review state" className="rounded-lg border border-[#dedede] px-2 py-1" value={filter.reviewed} onChange={(e) => setFilter((f) => ({ ...f, reviewed: e.target.value }))}>
              <option value="no">Not reviewed</option>
              <option value="yes">Reviewed</option>
              <option value="">All</option>
            </select>
          </div>
        </div>
        {incidents.length === 0 ? (
          <p className="text-xs text-zinc-500">Nothing here.</p>
        ) : (
          <div className="space-y-3">
            {incidents.map((i) => (
              <IncidentRow key={i.predictionId} i={i} busy={busy} onReview={(b) => run(`fb-${i.predictionId}`, () => post(`/predictions/${i.predictionId}/feedback`, b), "Review saved")} />
            ))}
          </div>
        )}
      </div>

      {/* Evaluation: same cases for every system; two numbers that matter */}
      <EvaluationCard
        kind="scripted"
        title="Scripted pilot: 12 synthetic sessions (6 harmless/technical, 6 violations)"
        empty="Not run yet. Uses 12 synthetic sessions labelled before testing (no real student data)."
        bm={dash.scriptedPilot ?? undefined}
        busy={busy}
        onRun={() => run("scripted", () => post("/scripted-evaluation", { includeAdaption: true }), "Scripted pilot complete")}
      />
      <EvaluationCard
        kind="heldout"
        title="Held-out benchmark: reviewed real sessions"
        empty="Needs human-reviewed sessions in the held-out split; results are measured, never estimated."
        bm={(dash.benchmarks as Json[])[0]}
        busy={busy}
        onRun={() => run("bm", () => post("/benchmark", { includeAdaption: true }), "Benchmark complete")}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Datasets & training */}
        <div className={card}>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-extrabold"><Database className="size-4" /> Datasets & AutoScientist</h3>
            <button className={btn} onClick={() => void run("ds", () => post("/datasets"), "Dataset version built")} disabled={!!busy}>Build dataset version</button>
          </div>
          {dash.datasets.length === 0 && <p className="text-xs text-zinc-500">No datasets. Approve reviewed samples for training, then build a version.</p>}
          <div className="space-y-2">
            {dash.datasets.map((d: Json) => (
              <div key={d.id} className="rounded-xl border border-zinc-100 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <b>v{d.version}</b>
                  <span className="text-zinc-500">train {d.trainRows} · val {d.valRows} · test {d.testRows} · Adaption: {d.adaptionStatus}</span>
                </div>
                {d.error && <p className="mt-1 text-rose-600">{d.error}</p>}
                {d.validRows != null && <p className="mt-1 text-zinc-600">Validated rows after Adaptive Data: {d.validRows} valid, {d.invalidRows} invalid</p>}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {!d.adaptionDatasetId && <button className={btn} disabled={!!busy} onClick={() => void run(`up-${d.id}`, () => post(`/datasets/${d.id}/upload`), "Uploaded to Adaption")}>Upload to Adaption</button>}
                  {d.adaptionDatasetId && (
                    <>
                      <button
                        className={btn}
                        disabled={!!busy}
                        onClick={() =>
                          void run(`est-${d.id}`, async () => {
                            const r = await post(`/datasets/${d.id}/adapt`, { estimate: true });
                            toast.info(`Estimate: ${r.estimated_credits_consumed ?? r.estimatedCreditsConsumed ?? "?"} credits, ~${r.estimated_minutes ?? r.estimatedMinutes ?? "?"} min`);
                          })
                        }
                      >
                        Estimate Adaptive Data
                      </button>
                      <button className={btn} disabled={!!busy} onClick={() => void run(`ad-${d.id}`, () => post(`/datasets/${d.id}/adapt`, { estimate: false }), "Adaptive Data started (deduplication)")}>Run Adaptive Data</button>
                      <button className={btn} disabled={!!busy} onClick={() => void run(`rf-${d.id}`, () => post(`/datasets/${d.id}/refresh`))}>Refresh status</button>
                      <button className={btnDark} disabled={!!busy || d.adaptionStatus !== "succeeded"} title={`Needs ≥ ${dash.minTrainRows} rows`} onClick={() => void run(`tr-${d.id}`, () => post(`/datasets/${d.id}/train`), "AutoScientist run started")}>Start AutoScientist</button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
          {dash.jobs.length > 0 && (
            <div className="mt-4 space-y-1.5 text-xs">
              <div className="font-bold">Training runs</div>
              {dash.jobs.map((j: Json) => (
                <div key={j.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-zinc-50 px-3 py-2">
                  <span className="font-mono">{j.experimentId.slice(0, 10)}…</span>
                  <span>{j.status} · iter {j.iterations ?? 0}/{j.maxIterations ?? "?"} · best win-rate {j.bestWinRate ?? "—"}</span>
                  <button className={btn} disabled={!!busy} onClick={() => void run(`job-${j.id}`, () => post(`/jobs/${j.id}/refresh`))}>Refresh</button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Model versions */}
        <div className={card}>
          <div className="mb-3 flex items-center justify-between">
            <h3 className="flex items-center gap-2 text-sm font-extrabold"><ShieldCheck className="size-4" /> Model versions</h3>
            <button className={btn} disabled={!!busy} onClick={() => void run("rb", () => post("/versions/rollback"), "Rolled back")}><RotateCcw className="size-3.5" /> Roll back</button>
          </div>
          <div className="space-y-2 text-xs">
            {dash.versions.map((v: Json) => (
              <div key={v.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-100 p-3">
                <div>
                  <div className="font-semibold">{v.name}</div>
                  <div className="text-zinc-500">{v.kind} · {v.status}{v.activatedAt ? ` · active since ${new Date(v.activatedAt).toLocaleString()}` : ""}</div>
                </div>
                {v.status !== "active" && (
                  <button className={btnDark} disabled={!!busy} title="Requires a passing benchmark" onClick={() => void run(`act-${v.id}`, () => post(`/versions/${v.id}/activate`), "Activated")}>Activate</button>
                )}
              </div>
            ))}
          </div>
          <p className="mt-3 text-[10.5px] text-zinc-500">Activation gate: ≥ 20 held-out samples, macro-F1 not below the local engine, false-positive rate not more than 2 points higher. Nothing deploys automatically.</p>
          <SettingsBox settings={dash.settings} busy={!!busy} onSave={(s) => run("set", () => call("/settings", { method: "PUT", body: JSON.stringify(s) }), "Settings saved")} />
        </div>
      </div>
    </div>
  );
}

function IncidentRow({ i, busy, onReview }: { i: Json; busy: string | null; onReview: (b: Json) => Promise<unknown> }) {
  const [label, setLabel] = useState<string>(i.category);
  const [notes, setNotes] = useState("");
  const [approve, setApprove] = useState(true);
  const send = (action: string) => void onReview({ action, label: action === "correct" ? label : undefined, notes: notes || undefined, approvedForTraining: approve });
  const reportUrl = (ext: string) => `${API_BASE_URL}/api/adaption/attempts/${i.attemptId}/report.${ext}`;
  const openReport = async (ext: string) => {
    const res = await apiFetch(reportUrl(ext));
    if (!res.ok) return toast.error("Could not build the report.");
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(ext === "json" ? new Blob([JSON.stringify((await blob.text().then((t) => JSON.parse(t))).data, null, 2)], { type: "application/json" }) : blob);
    a.download = `integrity-report-${i.attemptId.slice(0, 8)}.${ext}`;
    a.click();
  };
  return (
    <div className="rounded-xl border border-zinc-100 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <span className="font-semibold">{i.student}</span> · <span className="text-zinc-500">{i.assessment}</span>
        </div>
        <div className="flex items-center gap-2">
          <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${BAND_CLS[i.priorityBand] ?? ""}`}>Priority {i.reviewPriority}/100</span>
          <span className="rounded-full border border-zinc-200 px-2 py-0.5 text-[10px] font-bold">{LABEL_TEXT[i.category]} · {Math.round(i.confidence * 100)}%</span>
          <span className="text-[10px] text-zinc-400">{i.source === "adaption" ? "Adaption" : "local"}</span>
        </div>
      </div>
      <p className="mt-1.5 text-zinc-700">{i.explanation}</p>
      {i.fallbackReason && <p className="mt-1 text-[10.5px] text-amber-700">Adaption fallback: {i.fallbackReason}</p>}
      {i.evidence.length > 0 && <ul className="mt-1 list-disc pl-5 text-zinc-600">{i.evidence.slice(0, 4).map((e: string) => <li key={e}>{e}</li>)}</ul>}
      {i.alternatives.length > 0 && <p className="mt-1 text-zinc-500">Alternative explanations: {i.alternatives.join(" ")}</p>}
      <p className="mt-1 text-zinc-500">Recommended: {i.recommendedAction}</p>
      {i.review ? (
        <p className="mt-2 rounded-lg bg-zinc-50 px-2 py-1 text-zinc-600">Reviewed by {i.review.reviewerName}: {i.review.action}{i.review.label ? ` → ${LABEL_TEXT[i.review.label]}` : ""}{i.review.notes ? ` · ${i.review.notes}` : ""}</p>
      ) : (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <button className={btn} disabled={!!busy} onClick={() => send("confirm")}>Confirm</button>
          <button className={btn} disabled={!!busy} onClick={() => send("dismiss")}>Dismiss (false positive)</button>
          <button className={btn} disabled={!!busy} onClick={() => send("technical")}>Technical issue</button>
          <select aria-label="Corrected label" className="rounded-lg border border-[#dedede] px-2 py-1" value={label} onChange={(e) => setLabel(e.target.value)}>
            {LABELS.map((l) => <option key={l} value={l}>{LABEL_TEXT[l]}</option>)}
          </select>
          <button className={btn} disabled={!!busy} onClick={() => send("correct")}>Correct</button>
          <input aria-label="Review note" className="min-w-[140px] flex-1 rounded-lg border border-[#dedede] px-2 py-1" placeholder="Note (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
          <label className="flex items-center gap-1 text-zinc-600"><input type="checkbox" checked={approve} onChange={(e) => setApprove(e.target.checked)} /> Use for training</label>
          {notes && <button className={btn} disabled={!!busy} onClick={() => send("note")}>Add note only</button>}
        </div>
      )}
      <div className="mt-2 flex gap-1.5">
        <button className={btn} onClick={() => void openReport("json")}><FileJson className="size-3.5" /> JSON report</button>
        <button className={btn} onClick={() => void openReport("pdf")}><FileText className="size-3.5" /> PDF report</button>
      </div>
    </div>
  );
}

function SettingsBox({ settings, busy, onSave }: { settings: Json; busy: boolean; onSave: (s: Json) => Promise<unknown> }) {
  const [s, setS] = useState(() => ({ liveClassification: settings.liveClassification, analyzeOnSubmit: settings.analyzeOnSubmit, retentionDays: settings.retentionDays, bands: settings.risk.bands }));
  return (
    <div className="mt-4 space-y-2 rounded-xl border border-zinc-100 p-3 text-xs">
      <div className="font-bold">Settings</div>
      <label className="flex items-center gap-2"><input type="checkbox" checked={s.liveClassification} onChange={(e) => setS({ ...s, liveClassification: e.target.checked })} /> Send anonymized incident records to Adaption for live classification</label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={s.analyzeOnSubmit} onChange={(e) => setS({ ...s, analyzeOnSubmit: e.target.checked })} /> Analyze automatically when an exam is submitted</label>
      <label className="flex items-center gap-2">Retention (days) <input type="number" min={7} max={3650} className="w-20 rounded border px-1" value={s.retentionDays} onChange={(e) => setS({ ...s, retentionDays: Number(e.target.value) })} /></label>
      <div className="flex flex-wrap items-center gap-2">
        Bands:
        {(["moderate", "elevated", "high"] as const).map((k) => (
          <label key={k} className="flex items-center gap-1">{k} ≥ <input type="number" className="w-14 rounded border px-1" value={s.bands[k]} onChange={(e) => setS({ ...s, bands: { ...s.bands, [k]: Number(e.target.value) } })} /></label>
        ))}
      </div>
      <button className={btnDark} disabled={busy} onClick={() => void onSave({ liveClassification: s.liveClassification, analyzeOnSubmit: s.analyzeOnSubmit, retentionDays: s.retentionDays, risk: { bands: s.bands } })}>Save settings</button>
    </div>
  );
}

const SYSTEM_ORDER: [string, string][] = [
  ["rules", "Original rules (before)"],
  ["context", "Local context engine"],
  ["adaption", "Adaption workflow"],
];

const KIND_TEXT: Record<string, string> = {
  multiple_faces: "Second person in frame",
  candidate_absent: "Candidate not visible",
  unauthorized_device: "Phone / device detected",
  tab_switch: "Left the exam tab",
  fullscreen_exit: "Exited full screen",
  possible_assistance: "Speech detected",
  identity_concern: "Identity check failed",
  browser_integrity: "Copy / dev-tools attempt",
  device_disconnect: "Camera/mic dropped",
  connectivity: "Network problem",
  interruption: "Session reconnected",
  gaze_or_head: "Looked away (context only)",
  background_noise: "Background noise (context only)",
  other: "Other signal",
};

const fmtSec = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Leads with false alarms and missed violations: the two numbers that decide whether the new workflow is better. */
function EvaluationCard({ kind, title, empty, bm, busy, onRun }: { kind: string; title: string; empty: string; bm?: Json; busy: string | null; onRun: () => Promise<unknown> }) {
  const [open, setOpen] = useState<string | null>(null);
  const r = bm?.results as Json | undefined;
  const rows = SYSTEM_ORDER.filter(([k]) => r?.[k]);
  return (
    <div className={card}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-extrabold"><FlaskConical className="size-4" /> {title}</h3>
        <button className={btnDark} onClick={() => void onRun()} disabled={!!busy}>
          {busy === (kind === "scripted" ? "scripted" : "bm") && <Loader2 className="size-3.5 animate-spin" />} {kind === "scripted" ? "Run scripted pilot" : "Run benchmark"}
        </button>
      </div>
      {!r ? (
        <p className="text-xs text-zinc-500">{empty}</p>
      ) : (
        <>
          <p className="mb-3 text-[11px] text-zinc-500">
            {new Date(bm!.createdAt).toLocaleString()} · {bm!.testSamples} sessions{r.adaptionModel ? ` · Adaption model ${r.adaptionModel}` : " · Adaption not run"}{bm!.notes ? ` · ${bm!.notes}` : ""}
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            {rows.map(([k, label]) => {
              const s = r[k];
              const errors = s.falseAlarms + s.missedViolations;
              return (
                <div key={k} className={`rounded-xl border p-3 ${errors === 0 ? "border-emerald-200 bg-emerald-50/40" : "border-zinc-200"}`}>
                  <div className="text-[11px] font-bold uppercase tracking-wider text-zinc-500">{label}</div>
                  <div className="mt-2 flex gap-4">
                    <div>
                      <div className="text-2xl font-extrabold">{s.falseAlarms}<span className="text-sm font-semibold text-zinc-400">/{s.benignTotal}</span></div>
                      <div className="text-[11px] text-zinc-600">false alarms<br />(innocent sent to review)</div>
                    </div>
                    <div>
                      <div className="text-2xl font-extrabold">{s.missedViolations}<span className="text-sm font-semibold text-zinc-400">/{s.violationTotal}</span></div>
                      <div className="text-[11px] text-zinc-600">missed violations<br />(never reached review)</div>
                    </div>
                  </div>
                  {k === "adaption" && (
                    <div className="mt-2 text-[11px] text-zinc-500">
                      {s.fallbacks} of {bm!.testSamples} answered by the local fallback
                      {s.fallbacks > 0 && r.fallbackReasons ? ` (${Object.keys(r.fallbackReasons).join("; ")})` : ""}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          {r.verdict && <p className="mt-3 rounded-xl bg-zinc-50 px-3 py-2 text-[12px] text-zinc-800">{r.verdict}</p>}
          {Array.isArray(r.perCase) && r.perCase.length > 0 && (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b text-zinc-500">
                    <th className="py-1.5">Case</th>
                    <th>Should reach review?</th>
                    {rows.map(([k, label]) => <th key={k}>{label}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {r.perCase.map((c: Json) => (
                    <React.Fragment key={c.key}>
                      <tr className="cursor-pointer border-b border-zinc-50 hover:bg-zinc-50" onClick={() => setOpen(open === c.key ? null : c.key)}>
                        <td className="py-1.5 font-semibold">{c.title ? `${c.key} · ${c.title}` : c.key.slice(0, 10)}</td>
                        <td>{c.violation ? "Yes" : "No"}</td>
                        {rows.map(([k]) => {
                          const p = c.predictions?.[k];
                          return (
                            <td key={k} className={p?.correct ? "text-emerald-700" : "font-semibold text-rose-600"}>
                              {p ? `${p.correct ? "✓" : "✗"} ${p.flagged ? "review" : "no review"}` : "—"}
                            </td>
                          );
                        })}
                      </tr>
                      {open === c.key && (
                        <tr className="bg-zinc-50/60">
                          <td colSpan={2 + rows.length} className="px-3 py-2">
                            {c.scenario && <p className="mb-1.5 text-zinc-700">{c.scenario}</p>}
                            {Array.isArray(c.timeline) && c.timeline.length > 0 ? (
                              <ol className="space-y-0.5 font-mono text-[11px] text-zinc-700">
                                {c.timeline.map((e: Json, i: number) => (
                                  <li key={i}>
                                    {fmtSec(e.startSec)} · {KIND_TEXT[e.kind] ?? e.kind} · ~{e.durationSec}s · {e.detections} detection{e.detections > 1 ? "s" : ""} · {e.severity}
                                  </li>
                                ))}
                              </ol>
                            ) : (
                              <p className="text-zinc-500">No timeline stored for this case.</p>
                            )}
                            <p className="mt-1.5 text-zinc-500">Labels: {rows.map(([k, label]) => `${label}: ${LABEL_TEXT[c.predictions?.[k]?.label] ?? "—"}`).join(" · ")}</p>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  ))}
                </tbody>
              </table>
              <p className="mt-1.5 text-[10.5px] text-zinc-500">Click a case for its evidence timeline. “Review” = sent to a human (requires review or potential violation); it is never a verdict.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
