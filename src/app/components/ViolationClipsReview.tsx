import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Scissors, Play, Loader2, ShieldCheck, ShieldX, RotateCcw, ListVideo, X } from "lucide-react";
import { toast } from "sonner";
import { apiFetch } from "../utils/api-client";

/**
 * Faculty review of repeated violations.
 *
 * The continuous recording is stored as 30-second segments. For every
 * violation that happened more than once, this panel cuts a short clip out of
 * the recording around each occurrence (5 s before to 10 s after) so the
 * reviewer can watch just those scenes — one by one or back to back — and then
 * decide whether the student may write the exam again.
 */

interface Segment {
  sequence: number;
  startedAt: string;
  durationMs: number;
}

interface Violation {
  id?: string;
  type: string;
  timestamp: string;
  severity?: string;
  description?: string;
}

interface TimelineRow {
  id: string;
  event: string;
  timestamp: string;
  details: string | null;
}

interface Clip {
  key: string;
  label: string;
  at: number;
  severity: string;
  description?: string;
  sequence: number;
  /** Offsets within the segment, in seconds. */
  from: number;
  to: number;
}

const BEFORE_MS = 5000;
const AFTER_MS = 10000;

const label = (type: string) =>
  type
    .replace(/^PROHIBITED_OBJECT:?/i, "Prohibited object ")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/^\w/, (c) => c.toUpperCase());

const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

// Connection problems are not misconduct, so they never become review clips.
const NON_CONDUCT = new Set(["internet-reconnect", "internet-disconnect", "slow-network"]);

function decisionFrom(timeline: TimelineRow[]) {
  const row = [...timeline].reverse().find((t) => /^FACULTY REVIEW: RE-ATTEMPT (ALLOWED|DENIED)$/i.test(t.event.trim()));
  if (!row) return null;
  let by = "Faculty";
  let note: string | null = null;
  try {
    const d = JSON.parse(row.details || "{}");
    by = d.by || by;
    note = d.note || null;
  } catch {
    // details not JSON
  }
  return { allowed: /ALLOWED/i.test(row.event), at: row.timestamp, by, note };
}

export function ViolationClipsReview({
  attemptId,
  attemptStatus,
  violations,
  onDecision,
}: {
  attemptId: string;
  attemptStatus: string;
  violations: Violation[];
  onDecision?: (decision: "allow_retake" | "deny_retake") => void;
}) {
  const [segments, setSegments] = useState<Segment[] | null>(null);
  const [timeline, setTimeline] = useState<TimelineRow[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [queue, setQueue] = useState<Clip[]>([]);
  const [current, setCurrent] = useState(0);
  const [loadingClip, setLoadingClip] = useState(false);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const blobs = useRef(new Map<number, string>());

  const loadTimeline = useCallback(async () => {
    const res = await apiFetch(`/api/ai-proctoring/report/${attemptId}`, { cache: "no-store" });
    if (!res.ok) return;
    const body = await res.json().catch(() => null);
    if (Array.isArray(body?.data?.timeline)) setTimeline(body.data.timeline);
  }, [attemptId]);

  useEffect(() => {
    let cancelled = false;
    setSegments(null);
    setLoadError(null);
    apiFetch(`/api/proctoring/recordings/${attemptId}/segments`, { cache: "no-store" })
      .then(async (res) => {
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error(body?.message || `HTTP ${res.status}`);
        if (!cancelled) setSegments(body?.data?.segments ?? []);
      })
      .catch((e) => !cancelled && setLoadError(e instanceof Error ? e.message : "Could not load the recording."));
    void loadTimeline().catch(() => {});
    const cache = blobs.current;
    return () => {
      cancelled = true;
      cache.forEach((u) => URL.revokeObjectURL(u));
      cache.clear();
    };
  }, [attemptId, loadTimeline]);

  /** Clips for every occurrence of every violation type, grouped; repeated groups first. */
  const groups = useMemo(() => {
    const segs = (segments ?? []).map((s) => ({ ...s, start: new Date(s.startedAt).getTime() }));
    const toClip = (v: Violation, i: number): Clip | null => {
      const at = new Date(v.timestamp).getTime();
      const seg = segs.find((s) => at >= s.start && at < s.start + s.durationMs);
      if (!seg) return null;
      const offset = at - seg.start;
      return {
        key: `${v.id ?? i}-${at}`,
        label: label(v.type),
        at,
        severity: (v.severity || "low").toLowerCase(),
        description: v.description,
        sequence: seg.sequence,
        from: Math.max(0, offset - BEFORE_MS) / 1000,
        to: Math.min(seg.durationMs, offset + AFTER_MS) / 1000,
      };
    };
    const byLabel = new Map<string, { label: string; total: number; clips: Clip[]; high: boolean }>();
    violations
      .filter((v) => !NON_CONDUCT.has(v.type))
      .forEach((v, i) => {
        const key = label(v.type);
        const g = byLabel.get(key) ?? { label: key, total: 0, clips: [], high: false };
        g.total += 1;
        g.high ||= ["high", "critical"].includes((v.severity || "").toLowerCase());
        const clip = toClip(v, i);
        if (clip) g.clips.push(clip);
        byLabel.set(key, g);
      });
    const all = [...byLabel.values()].map((g) => ({ ...g, clips: g.clips.sort((a, b) => a.at - b.at) }));
    return {
      repeated: all.filter((g) => g.total >= 2).sort((a, b) => b.total - a.total),
      singleHigh: all.filter((g) => g.total === 1 && g.high),
    };
  }, [segments, violations]);

  const playing = queue[current] ?? null;

  const segmentUrl = useCallback(
    async (sequence: number) => {
      const cached = blobs.current.get(sequence);
      if (cached) return cached;
      const res = await apiFetch(`/api/proctoring/recordings/${attemptId}/segments/${sequence}`);
      if (!res.ok) throw new Error(`Recording segment could not be loaded (HTTP ${res.status}).`);
      const url = URL.createObjectURL(await res.blob());
      blobs.current.set(sequence, url);
      return url;
    },
    [attemptId],
  );

  // Load + play the current clip, stopping at its end (then auto-advance).
  useEffect(() => {
    const clip = queue[current];
    const v = videoRef.current;
    if (!clip || !v) return;
    let cancelled = false;
    setLoadingClip(true);
    segmentUrl(clip.sequence)
      .then((url) => {
        if (cancelled) return;
        const start = () => {
          v.currentTime = clip.from;
          void v.play().catch(() => {});
        };
        if (v.src !== url) {
          v.src = url;
          v.onloadedmetadata = start;
        } else start();
        v.ontimeupdate = () => {
          if (v.currentTime >= clip.to) {
            v.pause();
            v.ontimeupdate = null;
            if (current < queue.length - 1) setCurrent((i) => i + 1);
          }
        };
      })
      .catch((e) => !cancelled && toast.error(e instanceof Error ? e.message : "Could not play the clip."))
      .finally(() => !cancelled && setLoadingClip(false));
    // Prefetch the next clip's segment.
    const next = queue[current + 1];
    if (next) void segmentUrl(next.sequence).catch(() => {});
    return () => {
      cancelled = true;
      v.ontimeupdate = null;
    };
  }, [queue, current, segmentUrl]);

  const playClips = (clips: Clip[], start = 0) => {
    if (clips.length === 0) return;
    setQueue(clips);
    setCurrent(start);
  };

  const decision = decisionFrom(timeline);
  const canDecide = attemptStatus !== "started" && attemptStatus !== "reset" && !decision;

  const decide = async (d: "allow_retake" | "deny_retake") => {
    setSaving(true);
    try {
      const res = await apiFetch(`/api/assessments/attempts/${attemptId}/review-decision`, {
        method: "POST",
        body: JSON.stringify({ decision: d, note: note.trim() || undefined }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.message || `HTTP ${res.status}`);
      toast.success(d === "allow_retake" ? "Re-attempt allowed. The student has been notified." : "Re-attempt denied. The student has been notified.");
      setNote("");
      await loadTimeline().catch(() => {});
      onDecision?.(d);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save the decision.");
    } finally {
      setSaving(false);
    }
  };

  const groupList = (title: string, list: typeof groups.repeated) =>
    list.length > 0 && (
      <div className="space-y-2">
        <p className="text-[10.5px] font-bold uppercase tracking-wider text-[#8a8a8a]">{title}</p>
        {list.map((g) => (
          <div key={g.label} className="border border-[#dedede] rounded-xl p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#1a1917]">
                {g.label} <span className="font-semibold text-rose-600">×{g.total}</span>
              </span>
              <button
                type="button"
                disabled={g.clips.length === 0}
                onClick={() => playClips(g.clips)}
                className="inline-flex items-center gap-1 text-[10.5px] font-bold px-2.5 py-1 rounded-lg bg-[#1a1917] text-white disabled:opacity-40 cursor-pointer"
              >
                <ListVideo className="size-3.5" aria-hidden /> Play all clips
              </button>
            </div>
            {g.clips.length === 0 ? (
              <p className="text-[11px] text-[#8a8a8a]">No recording covers these moments.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {g.clips.map((c, i) => {
                  const active = playing?.key === c.key;
                  return (
                    <button
                      key={c.key}
                      type="button"
                      title={c.description}
                      onClick={() => playClips(g.clips, i)}
                      className={`inline-flex items-center gap-1 text-[10.5px] font-mono px-2 py-1 rounded-md border cursor-pointer ${
                        active ? "bg-rose-50 border-rose-300 text-rose-700" : "bg-[#f6f6f6] border-[#dedede] text-[#1a1917] hover:bg-[#ececec]"
                      }`}
                    >
                      <Play className="size-3" aria-hidden /> {clock(c.at)}
                    </button>
                  );
                })}
              </div>
            )}
            {g.total > g.clips.length && g.clips.length > 0 && (
              <p className="text-[10.5px] text-[#8a8a8a]">{g.total - g.clips.length} occurrence(s) fall outside the recorded footage.</p>
            )}
          </div>
        ))}
      </div>
    );

  return (
    <div className="bg-white border border-[#dedede] rounded-2xl p-5 shadow-sm space-y-4">
      <h4 className="text-sm font-bold flex items-center gap-2 border-b pb-2">
        <Scissors className="size-4 text-[#676767]" aria-hidden /> Violation Clips & Review
      </h4>

      {loadError ? (
        <p className="text-xs text-rose-600">{loadError}</p>
      ) : segments === null ? (
        <p className="flex items-center gap-2 text-xs text-[#8a8a8a]">
          <Loader2 className="size-4 animate-spin" aria-hidden /> Loading recording…
        </p>
      ) : groups.repeated.length === 0 && groups.singleHigh.length === 0 ? (
        <p className="text-xs text-[#8a8a8a]">No repeated or high-severity violations were recorded for this attempt.</p>
      ) : (
        <>
          {playing && (
            <div className="space-y-1.5">
              <div className="relative rounded-xl overflow-hidden bg-black aspect-video">
                <video ref={videoRef} controls playsInline className="w-full h-full object-contain" />
                {loadingClip && (
                  <div className="absolute inset-0 flex items-center justify-center bg-black/40">
                    <Loader2 className="size-6 animate-spin text-white" aria-hidden />
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    videoRef.current?.pause();
                    setQueue([]);
                  }}
                  aria-label="Close clip"
                  className="absolute top-2 right-2 size-7 rounded-full bg-black/60 text-white flex items-center justify-center cursor-pointer"
                >
                  <X className="size-4" aria-hidden />
                </button>
              </div>
              <div className="flex justify-between text-[11px] text-[#676767]">
                <span className="font-semibold text-[#1a1917]">
                  {playing.label} · {clock(playing.at)}
                </span>
                <span>
                  Clip {current + 1}/{queue.length} · {Math.round(playing.to - playing.from)} s
                </span>
              </div>
              {playing.description && <p className="text-[11px] text-[#676767]">{playing.description}</p>}
            </div>
          )}
          {!playing && <video ref={videoRef} className="hidden" />}
          {groupList("Repeated violations", groups.repeated)}
          {groupList("Single high-severity events", groups.singleHigh)}
        </>
      )}

      {/* Faculty decision */}
      <div className="border-t pt-3 space-y-2">
        <p className="text-[10.5px] font-bold uppercase tracking-wider text-[#8a8a8a]">Re-attempt decision</p>
        {decision ? (
          <div
            className={`flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
              decision.allowed ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-rose-50 border-rose-200 text-rose-800"
            }`}
          >
            {decision.allowed ? <RotateCcw className="size-4 shrink-0" aria-hidden /> : <ShieldX className="size-4 shrink-0" aria-hidden />}
            <span>
              <strong>{decision.allowed ? "Re-attempt allowed" : "Re-attempt denied"}</strong> by {decision.by} on{" "}
              {new Date(decision.at).toLocaleString()}.{decision.note ? ` Note: ${decision.note}` : ""}
            </span>
          </div>
        ) : attemptStatus === "started" ? (
          <p className="text-xs text-[#8a8a8a]">The student is still writing this exam. Decide after submission.</p>
        ) : attemptStatus === "reset" ? (
          <p className="text-xs text-[#8a8a8a]">This attempt was reset; the student may write the exam again.</p>
        ) : (
          <>
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value.slice(0, 500))}
              rows={2}
              placeholder="Note to the student (optional)"
              className="w-full bg-[#f6f6f6] border border-[#dedede] rounded-lg px-3 py-2 text-[12.5px] resize-none focus:outline-none focus:border-[#b2b2b2]"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={!canDecide || saving}
                onClick={() => void decide("allow_retake")}
                className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 cursor-pointer"
              >
                <ShieldCheck className="size-4" aria-hidden /> Allow re-attempt
              </button>
              <button
                type="button"
                disabled={!canDecide || saving}
                onClick={() => void decide("deny_retake")}
                className="inline-flex items-center gap-1.5 text-xs font-bold px-3 py-2 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 disabled:opacity-50 cursor-pointer"
              >
                <ShieldX className="size-4" aria-hidden /> Deny re-attempt
              </button>
              {saving && <Loader2 className="size-4 animate-spin text-[#8a8a8a] self-center" aria-hidden />}
            </div>
            <p className="text-[10.5px] text-[#8a8a8a]">
              Allowing a re-attempt retires this attempt so the student can write the exam again. The student is notified either way.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
