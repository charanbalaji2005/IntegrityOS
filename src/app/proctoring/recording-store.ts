/**
 * Recording store: durable local buffer + uploader for exam recording segments.
 *
 * Every 30-second segment the recording agent produces is written to the
 * browser's IndexedDB first, then uploaded to the backend, which keeps the
 * footage on its local disk (RECORDINGS_DIR, default backend/storage/recordings).
 * A segment is deleted from the browser only after the server has stored it
 * (or permanently rejected it), so footage is not lost when:
 *  - the network drops (segments wait locally and upload when it returns);
 *  - the page is reloaded, crashes or the tab is closed (uploads resume the
 *    next time the app is opened, within the server's late-upload window);
 *  - the session expires (401 is retried after the student signs in again).
 *
 * Sequence numbers are assigned once per segment and persisted with it, so a
 * retried upload is idempotent on the server (write-once per sequence) and
 * segments recorded before and after a reload never collide.
 *
 * Falls back to an in-memory queue when IndexedDB is unavailable.
 */

const DB_NAME = "integrity-recordings";
const STORE = "segments";
const MAX_BACKOFF_MS = 30_000;
/** Local segments older than this are discarded (the server window is far shorter). */
const MAX_LOCAL_AGE_MS = 3 * 24 * 60 * 60 * 1000;

export interface StoredSegment {
  key: string;
  attemptId: string;
  /** Server sequence number; null until the attempt's sequence base is known. */
  sequence: number | null;
  startedAt: number;
  durationMs: number;
  hasAudio: boolean;
  blob: Blob;
  tries: number;
  createdAt: number;
}

type SegmentMeta = Omit<StoredSegment, "blob">;

interface Backend {
  getAll(): Promise<StoredSegment[]>;
  get(key: string): Promise<StoredSegment | undefined>;
  put(seg: StoredSegment): Promise<void>;
  delete(key: string): Promise<void>;
}

// ───────────── storage backends ─────────────

function memoryBackend(seed: StoredSegment[] = []): Backend {
  const map = new Map(seed.map((s) => [s.key, s]));
  return {
    getAll: async () => [...map.values()],
    get: async (key) => map.get(key),
    put: async (seg) => void map.set(seg.key, seg),
    delete: async (key) => void map.delete(key),
  };
}

/**
 * Durable storage first; if a write fails (quota exceeded, storage error) the
 * segment is held in memory for the rest of the page session instead.
 */
function withMemoryOverflow(primary: Backend): Backend {
  const overflow = memoryBackend();
  return {
    getAll: async () => [...(await primary.getAll()), ...(await overflow.getAll())],
    get: async (key) => (await overflow.get(key)) ?? primary.get(key),
    put: async (seg) => {
      if (await overflow.get(seg.key)) return overflow.put(seg);
      try {
        await primary.put(seg);
      } catch (err) {
        console.warn("[recording] Could not buffer segment on disk; holding it in memory.", err);
        await overflow.put(seg);
      }
    },
    delete: async (key) => {
      await overflow.delete(key);
      await primary.delete(key).catch(() => undefined);
    },
  };
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbBackend(): Promise<Backend> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) {
        req.result.createObjectStore(STORE, { keyPath: "key" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("IndexedDB open blocked"));
  });
  const tx = (mode: IDBTransactionMode) => db.transaction(STORE, mode).objectStore(STORE);
  return {
    getAll: () => reqToPromise(tx("readonly").getAll() as IDBRequest<StoredSegment[]>),
    get: (key) => reqToPromise(tx("readonly").get(key) as IDBRequest<StoredSegment | undefined>),
    put: async (seg) => void (await reqToPromise(tx("readwrite").put(seg))),
    delete: async (key) => void (await reqToPromise(tx("readwrite").delete(key))),
  };
}

// ───────────── state ─────────────

let backendPromise: Promise<Backend> | null = null;
/** Metadata of every locally buffered segment (blobs stay in storage). */
const index = new Map<string, SegmentMeta>();
/** Next sequence number per attempt, once known. */
const nextSeq = new Map<string, number>();
const uploadedCount = new Map<string, number>();
const failedCount = new Map<string, number>();
const listeners = new Set<() => void>();

let draining = false;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let lock: Promise<unknown> = Promise.resolve();

/** Serialises sequence assignment so concurrent adds/drains never reuse a number. */
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = lock.then(fn, fn);
  lock = run.catch(() => undefined);
  return run;
}

function notify() {
  listeners.forEach((l) => l());
}

function metaOf(seg: StoredSegment): SegmentMeta {
  const { blob: _blob, ...meta } = seg;
  return meta;
}

function bump(map: Map<string, number>, attemptId: string) {
  map.set(attemptId, (map.get(attemptId) ?? 0) + 1);
}

function getBackend(): Promise<Backend> {
  if (!backendPromise) {
    backendPromise = (async () => {
      let backend: Backend;
      try {
        if (typeof indexedDB === "undefined") throw new Error("no IndexedDB");
        backend = withMemoryOverflow(await idbBackend());
      } catch (err) {
        console.warn("[recording] IndexedDB unavailable; buffering segments in memory only.", err);
        backend = memoryBackend();
      }
      try {
        const cutoff = Date.now() - MAX_LOCAL_AGE_MS;
        for (const seg of await backend.getAll()) {
          if (seg.createdAt < cutoff) await backend.delete(seg.key);
          else index.set(seg.key, metaOf(seg));
        }
      } catch (err) {
        console.warn("[recording] Could not read buffered segments:", err);
      }
      notify();
      return backend;
    })();
  }
  return backendPromise;
}

// ───────────── server calls ─────────────

type Outcome = "ok" | "retry" | "drop";

const isTransient = (status: number) => status === 401 || status === 408 || status === 429 || status >= 500;

async function fetchServerNextSequence(attemptId: string): Promise<number | "retry" | "drop"> {
  try {
    const res = await fetch(`/api/proctoring/recordings/${attemptId}/status`, {
      cache: "no-store",
      credentials: "include",
    });
    if (!res.ok) return isTransient(res.status) ? "retry" : "drop";
    const body = await res.json();
    const n = Number(body?.data?.nextSequence);
    return Number.isInteger(n) && n >= 0 ? n : "retry";
  } catch {
    return "retry";
  }
}

/**
 * Makes sure the attempt's sequence counter is known (server max + 1, and past
 * anything already assigned locally), then gives `key` a sequence if it has none.
 */
async function ensureSequence(backend: Backend, key: string): Promise<Outcome> {
  return withLock(async () => {
    const meta = index.get(key);
    if (!meta) return "drop";
    if (meta.sequence !== null) return "ok";

    const attemptId = meta.attemptId;
    if (!nextSeq.has(attemptId)) {
      const server = await fetchServerNextSequence(attemptId);
      if (server === "retry" || server === "drop") return server;
      let maxLocal = -1;
      index.forEach((m) => {
        if (m.attemptId === attemptId && m.sequence !== null) maxLocal = Math.max(maxLocal, m.sequence);
      });
      nextSeq.set(attemptId, Math.max(server, maxLocal + 1));
    }

    // Number every unnumbered segment of this attempt in recording order.
    const unnumbered = [...index.values()]
      .filter((m) => m.attemptId === attemptId && m.sequence === null)
      .sort((a, b) => a.startedAt - b.startedAt);
    for (const m of unnumbered) {
      const seg = await backend.get(m.key);
      if (!seg) {
        index.delete(m.key);
        continue;
      }
      const sequence = nextSeq.get(attemptId)!;
      nextSeq.set(attemptId, sequence + 1);
      seg.sequence = sequence;
      await backend.put(seg);
      index.set(seg.key, metaOf(seg));
    }
    return index.has(key) ? "ok" : "drop";
  });
}

async function uploadSegment(seg: StoredSegment): Promise<Outcome> {
  const form = new FormData();
  const ext = seg.blob.type.includes("mp4") ? "mp4" : "webm";
  form.append("sequence", String(seg.sequence));
  form.append("startedAt", String(seg.startedAt));
  form.append("durationMs", String(seg.durationMs));
  form.append("hasAudio", String(seg.hasAudio));
  form.append("segment", seg.blob, `segment-${seg.sequence}.${ext}`);
  try {
    const res = await fetch(`/api/proctoring/recordings/${seg.attemptId}/segments`, {
      method: "POST",
      body: form,
      credentials: "include",
    });
    if (res.ok) return "ok";
    if (isTransient(res.status)) return "retry";
    console.error(`[recording] Segment ${seg.sequence} rejected by the server (${res.status}).`);
    return "drop";
  } catch {
    return "retry";
  }
}

// ───────────── uploader ─────────────

function scheduleRetry(tries: number) {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void drainRecordingUploads();
  }, Math.min(2000 * 2 ** Math.max(0, tries - 1), MAX_BACKOFF_MS));
}

function nextToUpload(skip: Set<string>): SegmentMeta | undefined {
  return [...index.values()]
    .filter((m) => !skip.has(m.key))
    .sort((a, b) => a.createdAt - b.createdAt || a.startedAt - b.startedAt)[0];
}

async function remove(backend: Backend, key: string) {
  await backend.delete(key).catch(() => undefined);
  index.delete(key);
}

/** Uploads every buffered segment, oldest first. Safe to call any time. */
export async function drainRecordingUploads(): Promise<void> {
  if (draining) return;
  draining = true;
  try {
    const backend = await getBackend();
    const skip = new Set<string>();
    for (;;) {
      const meta = nextToUpload(skip);
      if (!meta) return;
      skip.add(meta.key);

      const seq = await ensureSequence(backend, meta.key);
      if (seq === "drop") {
        await remove(backend, meta.key);
        bump(failedCount, meta.attemptId);
        notify();
        continue;
      }
      const seg = seq === "ok" ? await backend.get(meta.key) : undefined;
      if (seq === "ok" && !seg) {
        index.delete(meta.key);
        notify();
        continue;
      }

      const outcome = seq === "retry" ? "retry" : await uploadSegment(seg!);
      if (outcome === "retry") {
        const tries = meta.tries + 1;
        if (seg) {
          seg.tries = tries;
          await backend.put(seg).catch(() => undefined);
          index.set(seg.key, metaOf(seg));
        } else {
          index.set(meta.key, { ...meta, tries });
        }
        scheduleRetry(tries); // network/server unavailable: back off
        return;
      }
      await remove(backend, meta.key);
      bump(outcome === "ok" ? uploadedCount : failedCount, meta.attemptId);
      notify();
    }
  } finally {
    draining = false;
  }
}

// ───────────── public API ─────────────

/** Buffers a finished segment locally and starts uploading it. */
export async function addRecordingSegment(params: {
  attemptId: string;
  blob: Blob;
  startedAt: number;
  durationMs: number;
  hasAudio: boolean;
}): Promise<void> {
  const backend = await getBackend();
  await withLock(async () => {
    const seq = nextSeq.get(params.attemptId);
    const seg: StoredSegment = {
      ...params,
      key: `${params.attemptId}:${params.startedAt}:${Math.random().toString(36).slice(2, 10)}`,
      sequence: seq ?? null,
      tries: 0,
      createdAt: Date.now(),
    };
    if (seq !== undefined) nextSeq.set(params.attemptId, seq + 1);
    await backend.put(seg);
    index.set(seg.key, metaOf(seg));
  });
  notify();
  void drainRecordingUploads();
}

export interface RecordingUploadStats {
  /** Segments buffered locally, not yet stored on the server. */
  pending: number;
  /** Segments stored on the server during this page session. */
  uploaded: number;
  /** Segments the server permanently rejected during this page session. */
  failed: number;
}

export function getRecordingStats(attemptId: string | null): RecordingUploadStats {
  if (!attemptId) return { pending: 0, uploaded: 0, failed: 0 };
  let pending = 0;
  index.forEach((m) => {
    if (m.attemptId === attemptId) pending += 1;
  });
  return {
    pending,
    uploaded: uploadedCount.get(attemptId) ?? 0,
    failed: failedCount.get(attemptId) ?? 0,
  };
}

export function subscribeRecordingStats(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Resumes uploading segments left over from earlier page loads. */
export function resumeRecordingUploads(): void {
  void drainRecordingUploads();
}

if (typeof window !== "undefined") {
  window.addEventListener("online", () => void drainRecordingUploads());
}
