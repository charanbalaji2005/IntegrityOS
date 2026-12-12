import type { LiveSnapshot, NetworkStatus } from "../types";
import type { CameraAssessment } from "./camera-analysis";
import type { Observation, Observations } from "./rules";

/** Server snapshots older than this are treated as "no reading". */
export const LIVE_STALE_MS = 10_000;

export interface SentinelInputs {
  live: LiveSnapshot | null;
  camera: CameraAssessment | null;
  cameraLost: boolean;
  hasStream: boolean;
  audio: { enabled: boolean; micState: string; speechActive: boolean; noiseActive: boolean; inputSilent: boolean; micLost: boolean };
  pageHidden: boolean;
  fullscreen: { watched: boolean; supported: boolean; isFullscreen: boolean };
  network: NetworkStatus;
}

const on = (active: boolean, confidence?: number): Observation => ({ active, confidence });

/**
 * Maps the raw monitoring signals to rule observations. A rule that has no
 * trustworthy reading this tick is left out (undefined), which the engine
 * treats as "no change", never as "corrected" or "violating".
 */
export function buildObservations(i: SentinelInputs, now: number): Observations {
  const o: Observations = {};

  // Camera: device first, then on-device quality.
  const cameraDown = i.cameraLost || !i.hasStream;
  o.camera_disconnected = on(cameraDown);
  const cam = cameraDown ? null : i.camera;
  if (cam && cam.state !== "Unavailable") {
    o.camera_covered = on(cam.issues.covered);
    o.camera_frozen = on(cam.issues.frozen);
    o.camera_blur = on(cam.issues.blurry);
    o.low_light = on(cam.issues.lowLight);
    o.overexposed = on(cam.issues.overexposed);
    o.low_resolution = on(cam.issues.unusableResolution);
  }

  // Vision rules need a working camera AND a fresh server reading. A covered or
  // frozen camera is a technical problem: it must not become "face not visible".
  const cameraBlocked = cameraDown || Boolean(cam?.issues.covered || cam?.issues.frozen);
  const live = i.live && now - i.live.at <= LIVE_STALE_MS ? i.live : null;
  if (live && !cameraBlocked) {
    if (live.faceObservable) {
      o.face_not_visible = on(live.faceCount === 0);
      o.multiple_people = on(live.faceCount > 1);
      o.looking_away = on(live.faceCount === 1 && live.lookingAway);
      // Older servers do not send these: leave the rule without a reading.
      const single = live.faceCount === 1;
      if (live.eyesClosed !== undefined) o.eyes_closed = on(single && live.eyesClosed);
      if (live.headTilted !== undefined) o.head_tilted = on(single && live.headTilted);
      if (live.mouthMoving !== undefined) o.mouth_movement = on(single && live.mouthMoving);
    }
    if (live.objectsObservable) {
      const best = (label: string) => live.objects.filter((x) => x.label === label).reduce((m, x) => Math.max(m, x.confidence), 0);
      const phone = best("Mobile Phone");
      const book = best("Book");
      o.phone = on(phone > 0, phone || undefined);
      o.study_material = on(book > 0, book || undefined);
    }
  }

  // Audio (only when the exam enables microphone analysis).
  if (i.audio.enabled) {
    const micDown = i.audio.micLost || i.audio.micState === "denied" || i.audio.inputSilent;
    o.mic_unavailable = on(micDown);
    if (i.audio.micState === "running" && !micDown) {
      o.speech = on(i.audio.speechActive);
      o.background_noise = on(i.audio.noiseActive);
    }
  }

  // Browser.
  o.tab_switch = on(i.pageHidden);
  if (i.fullscreen.watched && i.fullscreen.supported) o.fullscreen_exit = on(!i.fullscreen.isFullscreen);

  // Network.
  o.network_unstable = on(i.network === "Poor" || i.network === "Offline");

  return o;
}
