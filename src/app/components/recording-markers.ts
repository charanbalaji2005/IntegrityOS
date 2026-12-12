/**
 * Markers for the faculty recording player: violation alerts plus the
 * proctoring timeline rows a reviewer needs to find in the video (Sentinel
 * warnings, escalations, talking segments, camera holds, AI proctor notices).
 */

export interface TimelineRow {
  event: string;
  details?: string | null;
  timestamp: string;
}

export interface ViolationRow {
  type: string;
  timestamp: string;
  severity?: string;
}

export type MarkerTone = "violation" | "warning" | "escalation" | "speech" | "technical";

export interface RecordingMarker {
  label: string;
  detail?: string;
  timestamp: string;
  t: number;
  tone: MarkerTone;
}

/** Only rows that mark the START of something worth watching. */
function toneOf(event: string): MarkerTone | null {
  if (event.startsWith("Sentinel escalation") || event.startsWith("Sentinel camera hold unresolved")) return "escalation";
  if (event.startsWith("Sentinel segment")) return "speech";
  if (event.startsWith("Sentinel camera hold:")) return "technical";
  if (event.startsWith("Sentinel warning") || event.startsWith("Sentinel incident")) return "warning";
  if (event === "AI PROCTOR WARNING" || event === "AI PROCTOR PAUSED EXAM") return "warning";
  return null; // corrected / hold ended / session bookkeeping: not a jump target
}

export function buildMarkers(violations: ViolationRow[], timeline: TimelineRow[], range: { start: number; end: number }): RecordingMarker[] {
  const inRange = (t: number) => Number.isFinite(t) && t >= range.start && t <= range.end;
  const out: RecordingMarker[] = [];
  for (const v of violations) {
    const t = new Date(v.timestamp).getTime();
    if (inRange(t)) out.push({ label: v.type.replace(/[-_]/g, " ").toLowerCase(), timestamp: v.timestamp, t, tone: "violation" });
  }
  for (const r of timeline) {
    const tone = toneOf(r.event);
    const t = new Date(r.timestamp).getTime();
    if (tone && inRange(t)) out.push({ label: r.event.replace(/^Sentinel /, ""), detail: r.details ?? undefined, timestamp: r.timestamp, t, tone });
  }
  return out.sort((a, b) => a.t - b.t);
}

export const MARKER_COLOR: Record<MarkerTone, { bar: string; text: string; hover: string }> = {
  violation: { bar: "bg-red-500", text: "text-red-700", hover: "hover:bg-rose-50" },
  escalation: { bar: "bg-rose-700", text: "text-rose-800", hover: "hover:bg-rose-50" },
  warning: { bar: "bg-amber-500", text: "text-amber-700", hover: "hover:bg-amber-50" },
  speech: { bar: "bg-violet-500", text: "text-violet-700", hover: "hover:bg-violet-50" },
  technical: { bar: "bg-zinc-400", text: "text-zinc-600", hover: "hover:bg-zinc-50" },
};
