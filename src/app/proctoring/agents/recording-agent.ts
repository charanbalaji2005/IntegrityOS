import { useEffect, useState } from "react";
import { addRecordingSegment, getRecordingStats, subscribeRecordingStats } from "../recording-store";

/** Each segment is a complete, independently playable file. */
export const SEGMENT_MS = 30_000;
const VIDEO_BITS_PER_SECOND = 300_000;
const AUDIO_BITS_PER_SECOND = 32_000;

export type RecordingStatus = "idle" | "starting" | "recording" | "unsupported" | "error";

function pickMimeType(withAudio: boolean): string | null {
  if (typeof MediaRecorder === "undefined") return null;
  const candidates = withAudio
    ? ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"]
    : ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm", "video/mp4"];
  return candidates.find((t) => MediaRecorder.isTypeSupported(t)) ?? null;
}

/**
 * Recording Agent.
 * Records the WHOLE exam session (not only rule violations) from the moment
 * the exam starts until it ends. The camera (and, when the assessment enables
 * microphone analysis, the microphone) is recorded in 30-second segments; each
 * segment is a standalone file. Segments are handed to the recording store,
 * which buffers them in IndexedDB and uploads them to the backend (stored on
 * the server's local disk). Buffered segments survive network drops, reloads
 * and closed tabs, and keep uploading after submit until the queue drains.
 */
export function useRecordingAgent(params: {
  active: boolean;
  attemptId: string | null;
  stream: MediaStream | null;
  includeAudio: boolean;
}) {
  const { active, attemptId, stream, includeAudio } = params;
  const [status, setStatus] = useState<RecordingStatus>("idle");
  const [recordedMs, setRecordedMs] = useState(0);
  const [stats, setStats] = useState(() => getRecordingStats(attemptId));

  useEffect(() => {
    setStats(getRecordingStats(attemptId));
    return subscribeRecordingStats(() => setStats(getRecordingStats(attemptId)));
  }, [attemptId]);

  useEffect(() => {
    if (!active || !attemptId || !stream) {
      setStatus((s) => (s === "unsupported" ? s : "idle"));
      return;
    }
    const videoTrack = stream.getVideoTracks()[0];
    if (!videoTrack) return;

    let cancelled = false;
    let recorder: MediaRecorder | null = null;
    let segmentTimer: ReturnType<typeof setTimeout> | null = null;
    let micStream: MediaStream | null = null;

    const enqueue = (seg: { blob: Blob; startedAt: number; durationMs: number; hasAudio: boolean }) => {
      setRecordedMs((ms) => ms + seg.durationMs);
      void addRecordingSegment({ attemptId, ...seg }).catch((err) =>
        console.error("[recording] Could not save segment:", err),
      );
    };

    const start = async () => {
      setStatus("starting");

      if (includeAudio) {
        try {
          micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        } catch {
          micStream = null; // record video only
        }
      }
      if (cancelled) {
        micStream?.getTracks().forEach((t) => t.stop());
        return;
      }

      const tracks: MediaStreamTrack[] = [videoTrack, ...(micStream?.getAudioTracks() ?? [])];
      const hasAudio = tracks.length > 1;
      const recStream = new MediaStream(tracks);
      const mimeType = pickMimeType(hasAudio);
      if (!mimeType) {
        setStatus("unsupported");
        return;
      }

      const startSegment = () => {
        if (cancelled) return;
        if (videoTrack.readyState !== "live") {
          setStatus("idle"); // camera gone: resumes when a new stream arrives
          micStream?.getTracks().forEach((t) => t.stop());
          return;
        }
        const chunks: Blob[] = [];
        const startedAt = Date.now();
        let rec: MediaRecorder;
        try {
          rec = new MediaRecorder(recStream, {
            mimeType,
            videoBitsPerSecond: VIDEO_BITS_PER_SECOND,
            audioBitsPerSecond: hasAudio ? AUDIO_BITS_PER_SECOND : undefined,
          });
        } catch (err) {
          console.error("[recording] MediaRecorder failed to start:", err);
          setStatus("error");
          return;
        }
        rec.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) chunks.push(e.data);
        };
        rec.onerror = (e) => console.error("[recording] Recorder error:", e);
        rec.onstop = () => {
          if (segmentTimer) clearTimeout(segmentTimer);
          const blob = new Blob(chunks, { type: (rec.mimeType || mimeType).split(";")[0] });
          if (blob.size > 0) enqueue({ blob, startedAt, durationMs: Date.now() - startedAt, hasAudio });
          if (cancelled) micStream?.getTracks().forEach((t) => t.stop());
          else startSegment(); // seamless roll-over to the next segment
        };
        // A timeslice flushes data every second, so an abrupt stop loses < 1s.
        rec.start(1000);
        recorder = rec;
        setStatus("recording");
        segmentTimer = setTimeout(() => {
          if (rec.state !== "inactive") rec.stop();
        }, SEGMENT_MS);
      };

      startSegment();
    };

    void start();

    return () => {
      cancelled = true;
      if (segmentTimer) clearTimeout(segmentTimer);
      if (recorder && recorder.state !== "inactive") recorder.stop(); // final partial segment
      else micStream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, attemptId, stream, includeAudio]);

  return { status, uploaded: stats.uploaded, pending: stats.pending, failed: stats.failed, recordedMs };
}
