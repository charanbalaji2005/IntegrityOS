import type { ViolationSeverity } from "./types";

/**
 * Durable warning log.
 *
 * Every warning a browser agent raises (tab switch, full-screen exit, network
 * drop, camera loss, …) is first written to a localStorage outbox and then
 * delivered to the backend. A warning is removed from the outbox only once
 * the server has stored it (or permanently rejected it), so warnings survive:
 *  - network drops (the "internet disconnected" warning itself is raised while
 *    offline and is delivered as soon as the connection returns);
 *  - page reloads, crashes and closed tabs (the outbox is drained the next
 *    time the app loads);
 *  - expired sessions (401 is retried after the student signs in again).
 *
 * Each entry carries the real time it happened (`occurredAt`); the server uses
 * it as the event timestamp and to ignore duplicate deliveries.
 */

const OUTBOX_KEY = "integrity.violation-outbox.v1";
/** Entries older than this are discarded (the server's late window is shorter). */
const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 500;
const MAX_BACKOFF_MS = 60_000;

interface OutboxEntry {
  id: string;
  attemptId: string;
  userId: string;
  type: string;
  severity: ViolationSeverity;
  description: string;
  occurredAt: number;
  tries: number;
}

type SendResult = "ok" | "drop" | "retry";

// In-memory fallback when localStorage is unavailable (private mode, quota).
let memoryOutbox: OutboxEntry[] = [];
let storageOk = true;

function readOutbox(): OutboxEntry[] {
  if (storageOk) {
    try {
      const raw = localStorage.getItem(OUTBOX_KEY);
      const parsed = raw ? (JSON.parse(raw) as OutboxEntry[]) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      storageOk = false;
    }
  }
  return memoryOutbox;
}

function writeOutbox(entries: OutboxEntry[]) {
  const cutoff = Date.now() - MAX_AGE_MS;
  const kept = entries.filter((e) => e.occurredAt >= cutoff).slice(-MAX_ENTRIES);
  memoryOutbox = kept;
  if (!storageOk) return;
  try {
    if (kept.length === 0) localStorage.removeItem(OUTBOX_KEY);
    else localStorage.setItem(OUTBOX_KEY, JSON.stringify(kept));
  } catch {
    storageOk = false;
  }
}

function updateOutbox(fn: (entries: OutboxEntry[]) => OutboxEntry[]) {
  writeOutbox(fn(readOutbox()));
}

function newId() {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

async function send(entry: OutboxEntry): Promise<SendResult> {
  try {
    const res = await fetch(`/api/assessments/attempts/${entry.attemptId}/violation`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        "x-user-id": entry.userId,
        "x-user-role": "user",
      },
      body: JSON.stringify({
        type: entry.type,
        severity: entry.severity,
        description: entry.description,
        occurredAt: entry.occurredAt,
      }),
    });
    if (res.ok) return "ok";
    // 401 = session expired / not signed in yet: keep it for later.
    // 408 / 429 / 5xx = transient.
    if (res.status === 401 || res.status === 408 || res.status === 429 || res.status >= 500) return "retry";
    console.error(`[proctoring] Warning "${entry.type}" rejected by the server (${res.status}).`);
    return "drop";
  } catch {
    return "retry";
  }
}

/** Delivery outcome for entries a reportViolation() call is waiting on. */
const awaiting = new Set<string>();
const outcomes = new Map<string, boolean>();
let flushing: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleRetry(tries: number) {
  if (retryTimer) return;
  const delay = Math.min(2000 * 2 ** Math.max(0, tries - 1), MAX_BACKOFF_MS);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void flushViolationOutbox();
  }, delay);
}

async function runFlush() {
  const attempted = new Set<string>();
  for (;;) {
    const next = readOutbox().find((e) => !attempted.has(e.id));
    if (!next) return;
    attempted.add(next.id);

    const result = await send(next);
    if (result === "retry") {
      const tries = next.tries + 1;
      updateOutbox((all) => all.map((e) => (e.id === next.id ? { ...e, tries } : e)));
      // The server/network is unavailable: stop this pass and back off.
      scheduleRetry(tries);
      return;
    }
    updateOutbox((all) => all.filter((e) => e.id !== next.id));
    if (awaiting.has(next.id)) outcomes.set(next.id, result === "ok");
  }
}

/** Delivers every queued warning, in order. Safe to call any time. */
export function flushViolationOutbox(): Promise<void> {
  if (!flushing) {
    flushing = runFlush().finally(() => {
      flushing = null;
    });
  }
  return flushing;
}

/** Number of warnings still waiting to be stored on the server. */
export function pendingViolationCount(): number {
  return readOutbox().length;
}

/**
 * Records a warning. Never throws. Resolves `true` once the server has stored
 * it during this call, `false` if it is still queued (it will be delivered
 * later) or was rejected.
 */
export async function reportViolation(
  attemptId: string,
  userId: string,
  type: string,
  severity: ViolationSeverity,
  description: string,
): Promise<boolean> {
  const entry: OutboxEntry = {
    id: newId(),
    attemptId,
    userId,
    type,
    severity,
    description,
    occurredAt: Date.now(),
    tries: 0,
  };
  awaiting.add(entry.id);
  updateOutbox((all) => [...all, entry]);
  try {
    await flushViolationOutbox();
    return outcomes.get(entry.id) === true;
  } finally {
    awaiting.delete(entry.id);
    outcomes.delete(entry.id);
  }
}

// Retry as soon as the browser reports the connection is back, and deliver
// anything left over from a previous page load.
if (typeof window !== "undefined") {
  window.addEventListener("online", () => void flushViolationOutbox());
  setTimeout(() => void flushViolationOutbox(), 1500);
}
