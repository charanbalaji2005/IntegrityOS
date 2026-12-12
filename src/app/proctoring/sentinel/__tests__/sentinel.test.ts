import { describe, expect, it } from "vitest";
import { AudioActivityWindow, ambientBaseline, classifyBlock, rmsDb, spectrumFeatures } from "../audio-analysis";
import { assessCamera, frameDifference, frameStats } from "../camera-analysis";
import { MESSAGES } from "../messages";
import { buildObservations, type SentinelInputs } from "../observations";
import { blockingHold, createSentinel, currentWarning, markHumanReviewed, type Observations, RULE_IDS, type SentinelAction, type SentinelEngine, stepSentinel } from "../rules";
import { SentinelVoice, type SynthLike } from "../voice";

/** Drive the engine with the same observation every 500 ms from t0 to t1. */
function run(engine: SentinelEngine, obs: Observations, t0: number, t1: number) {
  const actions: (SentinelAction & { t: number })[] = [];
  let e = engine;
  for (let t = t0; t <= t1; t += 500) {
    const r = stepSentinel(e, obs, t);
    e = r.engine;
    actions.push(...r.actions.map((a) => ({ ...a, t })));
  }
  return { engine: e, actions };
}
const kinds = (a: { kind: string }[]) => a.map((x) => x.kind);

describe("Sentinel rule engine", () => {
  it("ignores a brief blip: nothing shown, back to NORMAL", () => {
    let { engine, actions } = run(createSentinel(), { phone: { active: true } }, 0, 1500);
    expect(actions).toEqual([]);
    expect(engine.states.phone.state).toBe("CONFIRMING");
    ({ engine, actions } = run(engine, { phone: { active: false } }, 2000, 2000));
    expect(engine.states.phone.state).toBe("NORMAL");
    expect(actions).toEqual([]);
  });

  it("detect → visual → voice → corrected (verified after resolveMs)", () => {
    let { engine, actions } = run(createSentinel(), { phone: { active: true } }, 0, 4000);
    expect(kinds(actions)).toEqual(["visual", "voice"]);
    expect(engine.states.phone.state).toBe("AWAITING_CORRECTION");
    expect(currentWarning(engine)).toBe("phone");

    // Phone put away: not resolved until it stays away for resolveMs (3 s).
    ({ engine, actions } = run(engine, { phone: { active: false } }, 4500, 6500));
    expect(actions).toEqual([]);
    ({ engine, actions } = run(engine, { phone: { active: false } }, 7000, 7500));
    expect(kinds(actions)).toEqual(["resolved"]);
    expect(actions[0]).toMatchObject({ afterWarning: true });
    expect(engine.states.phone.state).toBe("RESOLVED");
    expect(currentWarning(engine)).toBeNull();
  });

  it("re-appearing during verification keeps the same occurrence (no duplicate incident)", () => {
    let { engine } = run(createSentinel(), { phone: { active: true } }, 0, 4000);
    ({ engine } = run(engine, { phone: { active: false } }, 4500, 5500));
    const r = run(engine, { phone: { active: true } }, 6000, 8000);
    expect(r.actions.filter((a) => a.kind === "visual")).toHaveLength(0);
    expect(r.engine.states.phone.occurrences).toHaveLength(1);
  });

  it("persistent policy concern escalates to a human once; voice respects its cooldown", () => {
    const { engine, actions } = run(createSentinel(), { phone: { active: true } }, 0, 60_000);
    expect(actions.filter((a) => a.kind === "escalate")).toHaveLength(1);
    expect(engine.states.phone.state).toBe("ESCALATED");
    const voices = actions.filter((a) => a.kind === "voice").map((a) => a.t);
    for (let i = 1; i < voices.length; i++) expect(voices[i]! - voices[i - 1]!).toBeGreaterThanOrEqual(30_000);
  });

  it("repeated occurrences are recorded (level 3)", () => {
    let e = createSentinel();
    const recorded: string[] = [];
    for (let k = 0; k < 3; k++) {
      const t = k * 20_000;
      const a = run(e, { tab_switch: { active: true } }, t, t + 2000);
      const b = run(a.engine, { tab_switch: { active: false } }, t + 2500, t + 4500);
      e = b.engine;
      recorded.push(...[...a.actions, ...b.actions].filter((x) => x.kind === "record").map((x) => x.kind));
    }
    expect(recorded).toEqual(["record"]);
    expect(e.states.tab_switch.occurrences).toHaveLength(3);
  });

  it("technical issues are never recorded or escalated", () => {
    let e = createSentinel();
    const all: SentinelAction[] = [];
    for (let k = 0; k < 5; k++) {
      const t = k * 100_000;
      const a = run(e, { low_light: { active: true } }, t, t + 90_000);
      const b = run(a.engine, { low_light: { active: false } }, t + 90_500, t + 95_000);
      e = b.engine;
      all.push(...a.actions, ...b.actions);
    }
    expect(all.some((a) => a.kind === "record" || a.kind === "escalate")).toBe(false);
    expect(all.some((a) => a.kind === "voice")).toBe(true);
  });

  it("looking away is a reminder only, and an accessibility accommodation turns it off", () => {
    const plain = run(createSentinel(), { looking_away: { active: true } }, 0, 300_000);
    expect(kinds(plain.actions).filter((k) => k === "record" || k === "escalate")).toEqual([]);
    const accommodated = run(createSentinel({ accommodation: true }), { looking_away: { active: true }, speech: { active: true } }, 0, 60_000);
    expect(accommodated.actions).toEqual([]);
  });

  it("low-confidence detections are ignored", () => {
    const { actions } = run(createSentinel(), { phone: { active: true, confidence: 0.3 } }, 0, 10_000);
    expect(actions).toEqual([]);
  });

  it("a missing reading is not a correction", () => {
    let { engine } = run(createSentinel(), { phone: { active: true } }, 0, 4000);
    ({ engine } = run(engine, {}, 4500, 20_000));
    expect(engine.states.phone.state).toBe("AWAITING_CORRECTION");
  });

  it("after human review it stays quiet until the condition clears", () => {
    let { engine } = run(createSentinel(), { phone: { active: true } }, 0, 4000);
    engine = markHumanReviewed(engine, "phone");
    const still = run(engine, { phone: { active: true } }, 4500, 30_000);
    expect(still.actions).toEqual([]);
    const cleared = run(still.engine, { phone: { active: false } }, 30_500, 31_000);
    expect(cleared.engine.states.phone.state).toBe("NORMAL");
  });

  it("ordinary background noise is ignored; talking is warned", () => {
    expect(run(createSentinel(), { background_noise: { active: true } }, 0, 60_000).actions).toEqual([]);
    expect(kinds(run(createSentinel(), { speech: { active: true } }, 0, 9000).actions)).toEqual(["visual", "voice"]);
  });

  it("eyes closed, head tilted and mouth movement: popup after 6 s, reminders only", () => {
    for (const id of ["eyes_closed", "head_tilted", "mouth_movement"] as const) {
      // Blinks, a quick stretch or a yawn (under 6 s) never trigger anything.
      expect(run(createSentinel(), { [id]: { active: true } }, 0, 5500).actions).toEqual([]);
      expect(kinds(run(createSentinel(), { [id]: { active: true } }, 0, 6000).actions)).toEqual(["visual"]);
      const long = run(createSentinel(), { [id]: { active: true } }, 0, 600_000).actions;
      expect(long.some((a) => a.kind === "record" || a.kind === "escalate")).toBe(false);
      // Switched off by an accessibility accommodation.
      expect(run(createSentinel({ accommodation: true }), { [id]: { active: true } }, 0, 60_000).actions).toEqual([]);
    }
  });

  it("a talking segment reports when it started (for the recording timeline)", () => {
    const a = run(createSentinel(), { speech: { active: true } }, 1000, 6000);
    const b = run(a.engine, { speech: { active: false } }, 6500, 10_000);
    expect(b.actions.find((x) => x.kind === "resolved")).toMatchObject({ rule: "speech", startedAt: 1000 });
  });

  it("looking away for 5 s shows the reminder", () => {
    expect(run(createSentinel(), { looking_away: { active: true } }, 0, 4500).actions).toEqual([]);
    expect(kinds(run(createSentinel(), { looking_away: { active: true } }, 0, 5000).actions)).toEqual(["visual"]);
  });

  it("camera hold: only blocking camera problems, only after they last, hard before soft", () => {
    const covered = run(createSentinel(), { camera_covered: { active: true } }, 0, 7500).engine;
    expect(blockingHold(covered, 7500)).toBeNull(); // not yet sustained
    expect(blockingHold(covered, 8000)).toBe("camera_covered");
    const both = run(createSentinel(), { camera_covered: { active: true }, low_light: { active: true } }, 0, 20_000).engine;
    expect(blockingHold(both, 20_000)).toBe("camera_covered");
    // Policy problems never hold the exam.
    expect(blockingHold(run(createSentinel(), { phone: { active: true } }, 0, 60_000).engine, 60_000)).toBeNull();
    // Fixed → no hold.
    const fixed = run(covered, { camera_covered: { active: false } }, 8000, 11_500).engine;
    expect(blockingHold(fixed, 11_500)).toBeNull();
  });

  it("the highest-priority open warning is the current one", () => {
    const { engine } = run(createSentinel(), { phone: { active: true }, low_light: { active: true } }, 0, 15_000);
    expect(currentWarning(engine)).toBe("phone");
  });
});

describe("messages", () => {
  it("every rule has a message in every language", () => {
    for (const lang of Object.keys(MESSAGES) as (keyof typeof MESSAGES)[]) {
      for (const id of RULE_IDS) expect(MESSAGES[lang][id], `${lang}.${id}`).toBeTruthy();
      expect(MESSAGES[lang].resolved).toBeTruthy();
    }
  });
});

describe("camera analysis", () => {
  const W = 64;
  const H = 48;
  const img = (f: (x: number, y: number) => number) => {
    const g = new Uint8Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) g[y * W + x] = Math.max(0, Math.min(255, Math.round(f(x, y))));
    return g;
  };
  const checker = img((x, y) => (((x >> 2) + (y >> 2)) % 2 ? 200 : 60));
  const smooth = img((x) => 60 + (140 * x) / W); // same range, no edges
  const assess = (g: Uint8Array, frozenForMs = 0) => assessCamera({ stats: frameStats(g, W, H), frozenForMs, resolution: { width: 1280, height: 720 }, frameRate: 30, available: true });

  it("sharp texture scores higher than a blur of the same scene", () => {
    expect(frameStats(checker, W, H).sharpness).toBeGreaterThan(frameStats(smooth, W, H).sharpness * 10);
    expect(assess(checker).issues.blurry).toBe(false);
    expect(assess(smooth).issues.blurry).toBe(true);
  });

  it("detects covered, dark and overexposed frames", () => {
    expect(assess(img(() => 8)).issues.covered).toBe(true);
    const dark = assess(img((x, y) => (((x >> 2) + (y >> 2)) % 2 ? 70 : 10)));
    expect([dark.issues.lowLight, dark.issues.covered]).toEqual([true, false]);
    expect(assess(img((x) => (x < W * 0.6 ? 255 : 120))).issues.overexposed).toBe(true);
    expect(assess(checker).state).toBe("Good");
  });

  it("frozen feed, low resolution and unavailable camera", () => {
    expect(frameDifference(checker, checker)).toBe(0);
    expect(assess(checker, 5000).issues.frozen).toBe(true);
    const low = assessCamera({ stats: frameStats(checker, W, H), frozenForMs: 0, resolution: { width: 320, height: 240 }, frameRate: 30, available: true });
    expect(low.state).toBe("Acceptable");
    expect(low.issues.unusableResolution).toBe(false);
    const tiny = assessCamera({ stats: frameStats(checker, W, H), frozenForMs: 0, resolution: { width: 160, height: 120 }, frameRate: 30, available: true });
    expect([tiny.state, tiny.issues.unusableResolution]).toEqual(["Poor", true]);
    expect(assessCamera({ stats: null, frozenForMs: 0, resolution: null, frameRate: null, available: false }).state).toBe("Unavailable");
  });
});

describe("audio analysis", () => {
  const sr = 48000;
  const fft = 2048;
  const bins = fft / 2;
  /** dB spectrum with energy concentrated around one frequency (tonal) or spread flat. */
  const tonal = (hz: number) => Float32Array.from({ length: bins }, (_, i) => (Math.abs(i * (sr / fft) - hz) < 60 ? -20 : -100));
  const flat = Float32Array.from({ length: bins }, () => -40);

  it("speech-like tonal energy is speech; broadband is noise; quiet stays quiet", () => {
    const voiced = { levelDb: -30, ...spectrumFeatures(tonal(800), sr, fft) };
    expect(classifyBlock(voiced, -50)).toBe("speech");
    expect(classifyBlock({ levelDb: -25, ...spectrumFeatures(flat, sr, fft) }, -50)).toBe("noise");
    expect(classifyBlock({ ...voiced, levelDb: -45 }, -50)).toBe("quiet");
    expect(classifyBlock({ levelDb: rmsDb(new Float32Array(256)), speechRatio: 0, flatness: 1 }, -50)).toBe("silent");
  });

  it("smooths over a window and ignores blocks while the system is speaking", () => {
    const w = new AudioActivityWindow();
    for (let i = 0; i < 15; i++) w.push(null); // our own voice warning
    expect(w.speechActive).toBe(false);
    for (let i = 0; i < 3; i++) w.push("speech"); // a cough-length burst
    for (let i = 0; i < 12; i++) w.push("quiet");
    expect(w.speechActive).toBe(false);
    for (let i = 0; i < 15; i++) w.push("speech");
    expect(w.speechActive).toBe(true);
  });

  it("baseline is the median (robust to one loud block)", () => {
    expect(ambientBaseline([-60, -58, -59, -10, -61])).toBe(-59);
  });
});

describe("voice queue", () => {
  function fakeSynth() {
    const spoken: string[] = [];
    let cancels = 0;
    const synth: SynthLike = { speak: (u) => spoken.push(u.text), cancel: () => cancels++, getVoices: () => [] };
    return { synth, spoken, cancels: () => cancels };
  }
  const utter = (text: string) => ({ text }) as SpeechSynthesisUtterance;
  const req = (id: string, priority: number) => ({ id, text: id, fallbackText: `${id}-en`, lang: "en" as const, priority });

  it("drops duplicates, queues by priority, interrupts lower priority", () => {
    const f = fakeSynth();
    const v = new SentinelVoice(f.synth, utter);
    v.say(req("blur", 1));
    v.say(req("blur", 1));
    expect(f.spoken).toEqual(["blur"]);
    v.say(req("phone", 5));
    expect(f.cancels()).toBe(1);
    expect(f.spoken).toEqual(["blur", "phone"]);
    expect(v.isSpeaking()).toBe(true);
  });

  it("muted: captions only, nothing spoken", () => {
    const f = fakeSynth();
    const v = new SentinelVoice(f.synth, utter);
    const captions: string[] = [];
    v.onCaption((c) => captions.push(`${c.text}:${c.spoken}`));
    v.muted = true;
    v.say(req("phone", 5));
    expect(f.spoken).toEqual([]);
    expect(captions).toEqual(["phone:false"]);
  });
});

describe("observations", () => {
  const base: SentinelInputs = {
    live: { faceObservable: true, faceCount: 1, lookingAway: false, objectsObservable: true, objects: [], at: 1000 },
    camera: assessCamera({ stats: { brightness: 120, contrast: 50, brightFraction: 0, sharpness: 300 }, frozenForMs: 0, resolution: { width: 1280, height: 720 }, frameRate: 30, available: true }),
    cameraLost: false,
    hasStream: true,
    audio: { enabled: true, micState: "running", speechActive: false, noiseActive: false, inputSilent: false, micLost: false },
    pageHidden: false,
    fullscreen: { watched: true, supported: true, isFullscreen: true },
    network: "Good",
  };

  it("maps a phone with its confidence and a missing face", () => {
    const o = buildObservations({ ...base, live: { ...base.live!, faceCount: 0, objects: [{ label: "Mobile Phone", confidence: 0.8 }] } }, 2000);
    expect(o.phone).toEqual({ active: true, confidence: 0.8 });
    expect(o.face_not_visible?.active).toBe(true);
  });

  it("a covered camera is a technical issue, not 'face not visible'", () => {
    const covered = assessCamera({ stats: { brightness: 5, contrast: 2, brightFraction: 0, sharpness: 0 }, frozenForMs: 0, resolution: null, frameRate: null, available: true });
    const o = buildObservations({ ...base, camera: covered, live: { ...base.live!, faceCount: 0 } }, 2000);
    expect(o.camera_covered?.active).toBe(true);
    expect(o.face_not_visible).toBeUndefined();
  });

  it("stale or unobservable server readings give no vision observation", () => {
    expect(buildObservations(base, 60_000).phone).toBeUndefined();
    expect(buildObservations({ ...base, live: { ...base.live!, faceObservable: false } }, 2000).face_not_visible).toBeUndefined();
  });

  it("audio is only judged when the exam monitors it and the mic is calibrated", () => {
    expect(buildObservations({ ...base, audio: { ...base.audio, enabled: false } }, 2000).speech).toBeUndefined();
    expect(buildObservations({ ...base, audio: { ...base.audio, micState: "calibrating" } }, 2000).speech).toBeUndefined();
    expect(buildObservations({ ...base, audio: { ...base.audio, micState: "denied" } }, 2000).mic_unavailable?.active).toBe(true);
  });
});
