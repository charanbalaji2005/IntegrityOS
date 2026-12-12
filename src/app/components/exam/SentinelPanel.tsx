import { useEffect } from "react";
import { AlertTriangle, Camera, Volume2, VolumeX } from "lucide-react";
import { LANGUAGES, type SentinelLang } from "../../proctoring/sentinel/messages";
import type { SentinelRuleId } from "../../proctoring/sentinel/rules";
import type { SentinelHold, SentinelPopup as Popup } from "../../proctoring/sentinel/use-sentinel";

/** How long a corrective popup stays up. */
export const POPUP_MS = 5000;

/**
 * Corrective instruction from Integrity Sentinel. Non-blocking (the exam
 * stays usable underneath), announced to screen readers, closes after 5 s.
 */
export function SentinelPopup({ popup, onDismiss }: { popup: Popup | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!popup) return;
    const t = setTimeout(onDismiss, POPUP_MS);
    return () => clearTimeout(t);
  }, [popup, onDismiss]);
  if (!popup) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 top-16 z-[80] flex justify-center px-4">
      <div
        key={popup.key}
        role="alert"
        className={`pointer-events-auto max-w-md w-full rounded-2xl border px-4 py-3 shadow-2xl backdrop-blur animate-in fade-in slide-in-from-top-2 duration-200 ${
          popup.level >= 3 ? "bg-rose-950/90 border-rose-500/60 text-rose-50" : "bg-zinc-900/95 border-amber-500/60 text-zinc-50"
        }`}
      >
        <p className="flex items-center gap-2 text-sm font-extrabold">
          <AlertTriangle className={`size-4 shrink-0 ${popup.level >= 3 ? "text-rose-300" : "text-amber-400"}`} />
          {popup.text}
        </p>
        <button type="button" onClick={onDismiss} className="mt-1 text-[11px] text-zinc-400 underline cursor-pointer">
          OK
        </button>
      </div>
    </div>
  );
}

const FIX_STEPS: Partial<Record<SentinelRuleId, string[]>> = {
  camera_disconnected: ["Reconnect your webcam or plug its cable back in.", "If the browser asks, allow camera access."],
  camera_covered: ["Remove anything covering the camera lens.", "Open the privacy shutter if your camera has one."],
  camera_frozen: ["Close other apps that may be using the camera.", "Unplug and reconnect the webcam."],
  camera_blur: ["Wipe the camera lens.", "Sit about an arm's length from the camera."],
  low_light: ["Turn on a room light or face a window.", "Avoid a bright light directly behind you."],
  low_resolution: ["Use a different webcam if you have one.", "Close other apps that may be limiting the camera."],
};

/**
 * Blocking screen while the camera picture is too poor to proctor. The exam
 * (and, within the per-exam budget, its clock) is on hold; answers are kept.
 * It lifts by itself when the picture is good again.
 */
export function SentinelHoldOverlay({ hold, onContinue }: { hold: SentinelHold | null; onContinue: () => void }) {
  if (!hold) return null;
  const steps = FIX_STEPS[hold.rule] ?? [];
  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="sentinel-hold-title" className="fixed inset-0 z-[95] flex items-center justify-center bg-black/95 p-6 select-none">
      <div className="max-w-md w-full rounded-3xl border border-amber-500/50 bg-[#1f1f1f] p-6 sm:p-8 text-center space-y-4 shadow-2xl">
        <Camera className="size-12 text-amber-400 mx-auto" />
        <h2 id="sentinel-hold-title" className="text-lg font-extrabold text-white">
          Exam on hold: {hold.title.toLowerCase()}
        </h2>
        <p className="text-sm text-zinc-200">{hold.text}</p>
        {steps.length > 0 && (
          <ul className="text-left text-[13px] text-zinc-300 space-y-1.5 rounded-2xl bg-zinc-900/70 border border-zinc-800 p-4">
            {steps.map((s) => (
              <li key={s}>• {s}</li>
            ))}
          </ul>
        )}
        <p className="text-[12px] text-zinc-400">
          Your answers are saved.{" "}
          {hold.clockFrozen ? "The timer is paused." : "The paused-time allowance for this exam is used up, so the timer is running."} The exam continues automatically
          as soon as the camera picture is good again. This is treated as a technical issue, not misconduct.
        </p>
        {hold.canContinue && (
          <button
            type="button"
            onClick={onContinue}
            className="w-full min-h-11 rounded-xl border border-zinc-600 text-zinc-200 text-xs font-bold hover:bg-zinc-800 cursor-pointer"
          >
            My camera looks fine: continue and let faculty review
          </button>
        )}
      </div>
    </div>
  );
}

/** Compact language / voice switch for the exam header. */
export function SentinelVoiceControls(p: { lang: SentinelLang; onLang: (l: SentinelLang) => void; muted: boolean; onMuted: (m: boolean) => void; voiceSupported: boolean }) {
  return (
    <div className="hidden sm:flex items-center gap-1.5">
      <select
        aria-label="Language for proctoring instructions"
        title="Language for proctoring instructions"
        value={p.lang}
        onChange={(e) => p.onLang(e.target.value as SentinelLang)}
        className="bg-zinc-900 border border-zinc-700 rounded-lg text-[11px] text-zinc-200 px-1.5 py-1 cursor-pointer"
      >
        {LANGUAGES.map((l) => (
          <option key={l.code} value={l.code}>
            {l.label}
          </option>
        ))}
      </select>
      {p.voiceSupported && (
        <button
          type="button"
          onClick={() => p.onMuted(!p.muted)}
          aria-pressed={!p.muted}
          aria-label={p.muted ? "Turn spoken instructions on" : "Turn spoken instructions off (popups stay on)"}
          title={p.muted ? "Spoken instructions off" : "Spoken instructions on"}
          className="min-h-8 min-w-8 inline-flex items-center justify-center rounded-lg border border-zinc-700 text-zinc-300 cursor-pointer"
        >
          {p.muted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
        </button>
      )}
    </div>
  );
}
