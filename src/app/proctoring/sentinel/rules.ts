/**
 * Integrity Sentinel: the active-warning rule engine.
 *
 * Detect → Notify → Correct → Verify → Resolve (or escalate to a human).
 *
 * Pure and time-driven: `stepSentinel` takes the current observations and the
 * clock and returns the next state plus the actions to perform (show a
 * caption, speak, record an incident, notify the proctor, confirm a fix). No
 * single frame triggers anything: a condition must hold for `confirmMs`, and
 * must stay clear for `resolveMs` before it counts as corrected.
 *
 * Fairness: rules in the "technical" category (camera quality, microphone,
 * network) only ever produce help messages. They are never recorded as
 * incidents and never escalated. Attention rules (looking away) are warnings
 * only and are switched off entirely by an accessibility accommodation.
 * Nothing here can fail, pause or terminate an exam: a human decides.
 */

export type SentinelRuleId =
  | "phone"
  | "multiple_people"
  | "face_not_visible"
  | "study_material"
  | "looking_away"
  | "eyes_closed"
  | "head_tilted"
  | "mouth_movement"
  | "speech"
  | "background_noise"
  | "tab_switch"
  | "fullscreen_exit"
  | "camera_disconnected"
  | "camera_covered"
  | "camera_frozen"
  | "camera_blur"
  | "low_light"
  | "overexposed"
  | "low_resolution"
  | "mic_unavailable"
  | "network_unstable";

/** policy = exam rule; attention = gaze/head; technical = equipment or network. */
export type SentinelCategory = "policy" | "attention" | "technical";

export type LifecycleState =
  | "NORMAL"
  | "DETECTED"
  | "CONFIRMING"
  | "WARNING_SENT"
  | "AWAITING_CORRECTION"
  | "RESOLVED"
  | "PERSISTENT"
  | "ESCALATED"
  | "HUMAN_REVIEWED";

export interface SentinelRule {
  id: SentinelRuleId;
  category: SentinelCategory;
  enabled: boolean;
  /** Ignore observations below this detector confidence (0–1). */
  minConfidence: number;
  /** Level 1: the condition must hold this long before anything is shown. */
  confirmMs: number;
  /** Level 2: still present this long after detection → spoken warning. */
  voiceAfterMs: number;
  /** Still present this long after detection → PERSISTENT (and escalation, for policy rules). */
  persistMs: number;
  /** Condition must stay clear this long to count as corrected. */
  resolveMs: number;
  /** Minimum gap between two spoken warnings for this rule. */
  voiceCooldownMs: number;
  /** Level 3: this many confirmed occurrences within `repeatWindowMs` → recorded incident. */
  repeatThreshold: number;
  repeatWindowMs: number;
  severity: "low" | "medium" | "high";
  /** Level 4: may notify the live human proctor (policy rules only). */
  escalates: boolean;
  /** Switched off when the candidate has an accessibility accommodation. */
  accessibilityExempt: boolean;
  /** Voice priority: higher interrupts lower. */
  priority: number;
  /**
   * Camera problems that make proctoring impossible: held for `holdAfterMs`,
   * they put the exam on hold (blocking screen, clock frozen) until fixed.
   * Always technical, never misconduct.
   */
  blocksExam: boolean;
  /** Soft blockers (detector may be wrong) let the candidate continue after a while. */
  bypassable: boolean;
}

const S = 1000;

const rule = (id: SentinelRuleId, category: SentinelCategory, o: Partial<SentinelRule> = {}): SentinelRule => {
  const technical = category === "technical";
  return {
    id,
    category,
    enabled: true,
    minConfidence: 0.5,
    confirmMs: 3 * S,
    voiceAfterMs: 6 * S,
    persistMs: 45 * S,
    resolveMs: 3 * S,
    voiceCooldownMs: 30 * S,
    repeatThreshold: 3,
    repeatWindowMs: 10 * 60 * S,
    severity: technical ? "low" : "medium",
    escalates: category === "policy",
    accessibilityExempt: false,
    priority: category === "policy" ? 3 : category === "attention" ? 2 : 1,
    blocksExam: false,
    bypassable: false,
    ...o,
  };
};

/**
 * Default rules. Durations are starting points to be tuned on real sessions,
 * not validated thresholds.
 */
export const DEFAULT_RULES: Record<SentinelRuleId, SentinelRule> = {
  phone: rule("phone", "policy", { confirmMs: 2.5 * S, voiceAfterMs: 2.5 * S, persistMs: 20 * S, severity: "high", priority: 5 }),
  multiple_people: rule("multiple_people", "policy", { confirmMs: 2.5 * S, voiceAfterMs: 2.5 * S, persistMs: 20 * S, severity: "high", priority: 5 }),
  study_material: rule("study_material", "policy", { confirmMs: 5 * S, voiceAfterMs: 5 * S, persistMs: 30 * S, minConfidence: 0.6 }),
  face_not_visible: rule("face_not_visible", "policy", { confirmMs: 5 * S, voiceAfterMs: 8 * S, persistMs: 60 * S, priority: 4 }),
  tab_switch: rule("tab_switch", "policy", { confirmMs: 1 * S, voiceAfterMs: 1 * S, persistMs: 30 * S, resolveMs: 1 * S, priority: 4 }),
  fullscreen_exit: rule("fullscreen_exit", "policy", { confirmMs: 1 * S, voiceAfterMs: 3 * S, persistMs: 30 * S, resolveMs: 1 * S, severity: "low", priority: 3 }),
  speech: rule("speech", "policy", { confirmMs: 4 * S, voiceAfterMs: 8 * S, persistMs: 60 * S, repeatThreshold: 4, severity: "low", accessibilityExempt: true }),
  // Gaze is never evidence by itself: a reminder only, never recorded or escalated.
  looking_away: rule("looking_away", "attention", { confirmMs: 5 * S, voiceAfterMs: 10 * S, persistMs: 120 * S, escalates: false, repeatThreshold: Number.POSITIVE_INFINITY, severity: "low", accessibilityExempt: true }),
  // Eyes / head (neck) / mouth: like looking_away these are reminders only (popup,
  // later a spoken reminder), never recorded or escalated, and switched off by an
  // accessibility accommodation. Normal sensitivity: the condition must hold for
  // 6 s (blinks, a quick stretch or a yawn never trigger) and stay clear 3 s.
  eyes_closed: rule("eyes_closed", "attention", { confirmMs: 6 * S, voiceAfterMs: 20 * S, voiceCooldownMs: 60 * S, persistMs: 120 * S, escalates: false, repeatThreshold: Number.POSITIVE_INFINITY, severity: "low", accessibilityExempt: true }),
  head_tilted: rule("head_tilted", "attention", { confirmMs: 6 * S, voiceAfterMs: 20 * S, voiceCooldownMs: 60 * S, persistMs: 120 * S, escalates: false, repeatThreshold: Number.POSITIVE_INFINITY, severity: "low", accessibilityExempt: true }),
  mouth_movement: rule("mouth_movement", "attention", { confirmMs: 6 * S, voiceAfterMs: 20 * S, voiceCooldownMs: 60 * S, persistMs: 120 * S, escalates: false, repeatThreshold: Number.POSITIVE_INFINITY, severity: "low", accessibilityExempt: true }),
  // Ordinary background noise is not the candidate's doing: off (no popup, no log).
  // Talking is still warned by `speech` (microphone) and `mouth_movement` (camera).
  // To turn noise popups on, set enabled: true (6 s to confirm keeps it at normal sensitivity).
  background_noise: rule("background_noise", "technical", { enabled: false, confirmMs: 6 * S, voiceAfterMs: 20 * S, voiceCooldownMs: 90 * S }),
  camera_disconnected: rule("camera_disconnected", "technical", { confirmMs: 1 * S, voiceAfterMs: 1 * S, priority: 4, voiceCooldownMs: 20 * S, blocksExam: true }),
  camera_covered: rule("camera_covered", "technical", { confirmMs: 3 * S, voiceAfterMs: 4 * S, priority: 4, blocksExam: true }),
  camera_frozen: rule("camera_frozen", "technical", { confirmMs: 5 * S, voiceAfterMs: 6 * S, blocksExam: true }),
  camera_blur: rule("camera_blur", "technical", { confirmMs: 8 * S, voiceAfterMs: 12 * S, voiceCooldownMs: 90 * S, blocksExam: true, bypassable: true }),
  low_light: rule("low_light", "technical", { confirmMs: 8 * S, voiceAfterMs: 12 * S, voiceCooldownMs: 90 * S, blocksExam: true, bypassable: true }),
  overexposed: rule("overexposed", "technical", { confirmMs: 8 * S, voiceAfterMs: 12 * S, voiceCooldownMs: 90 * S }),
  // Below the absolute minimum (see camera-analysis `minUsable*`); lower-but-usable cameras are only "Acceptable".
  low_resolution: rule("low_resolution", "technical", { confirmMs: 1 * S, voiceAfterMs: 2 * S, blocksExam: true }),
  mic_unavailable: rule("mic_unavailable", "technical", { confirmMs: 2 * S, voiceAfterMs: 3 * S, priority: 2 }),
  network_unstable: rule("network_unstable", "technical", { confirmMs: 5 * S, voiceAfterMs: 8 * S, voiceCooldownMs: 60 * S }),
};

export const RULE_IDS = Object.keys(DEFAULT_RULES) as SentinelRuleId[];

/** One detector reading. `confidence` defaults to 1 for deterministic browser signals. */
export interface Observation {
  active: boolean;
  confidence?: number;
}
export type Observations = Partial<Record<SentinelRuleId, Observation>>;

export interface RuleState {
  state: LifecycleState;
  /** When the current continuous condition started (DETECTED). */
  since: number | null;
  /** When the condition was last seen clear while a warning was open. */
  clearSince: number | null;
  /** Timestamps of confirmed occurrences (for repetition). */
  occurrences: number[];
  lastVoiceAt: number | null;
  /** Highest escalation level reached for the current occurrence (0–4). */
  level: 0 | 1 | 2 | 3 | 4;
  recorded: boolean;
}

export type SentinelAction =
  | { kind: "visual"; rule: SentinelRuleId; level: 1 | 3 }
  | { kind: "voice"; rule: SentinelRuleId }
  | { kind: "record"; rule: SentinelRuleId; occurrences: number; durationMs: number }
  | { kind: "escalate"; rule: SentinelRuleId; durationMs: number; occurrences: number }
  | { kind: "resolved"; rule: SentinelRuleId; durationMs: number; afterWarning: boolean; startedAt: number };

export interface SentinelEngine {
  rules: Record<SentinelRuleId, SentinelRule>;
  states: Record<SentinelRuleId, RuleState>;
  accommodation: boolean;
}

const fresh = (): RuleState => ({ state: "NORMAL", since: null, clearSince: null, occurrences: [], lastVoiceAt: null, level: 0, recorded: false });

export function createSentinel(opts: { rules?: Partial<Record<SentinelRuleId, Partial<SentinelRule>>>; accommodation?: boolean } = {}): SentinelEngine {
  const rules = Object.fromEntries(RULE_IDS.map((id) => [id, { ...DEFAULT_RULES[id], ...opts.rules?.[id], id }])) as Record<SentinelRuleId, SentinelRule>;
  const states = Object.fromEntries(RULE_IDS.map((id) => [id, fresh()])) as Record<SentinelRuleId, RuleState>;
  return { rules, states, accommodation: Boolean(opts.accommodation) };
}

export const isRuleActive = (r: SentinelRule, accommodation: boolean) => r.enabled && !(accommodation && r.accessibilityExempt);

/** States in which a warning is open and the engine is waiting for a fix. */
export const OPEN_STATES: ReadonlySet<LifecycleState> = new Set(["WARNING_SENT", "AWAITING_CORRECTION", "PERSISTENT", "ESCALATED"]);

function present(rule: SentinelRule, o: Observation | undefined) {
  return Boolean(o?.active) && (o?.confidence ?? 1) >= rule.minConfidence;
}

/**
 * Advances every rule by one tick. Rules without an observation this tick
 * keep their state (a missing reading is not evidence either way).
 */
export function stepSentinel(engine: SentinelEngine, obs: Observations, now: number): { engine: SentinelEngine; actions: SentinelAction[] } {
  const actions: SentinelAction[] = [];
  const states = { ...engine.states };

  for (const id of RULE_IDS) {
    const r = engine.rules[id];
    let s = states[id];
    if (!isRuleActive(r, engine.accommodation)) {
      if (s.state !== "NORMAL") states[id] = { ...fresh(), occurrences: s.occurrences };
      continue;
    }
    const o = obs[id];
    if (o === undefined) continue;
    const on = present(r, o);
    s = { ...s, occurrences: s.occurrences.filter((t) => now - t <= r.repeatWindowMs) };

    if (!OPEN_STATES.has(s.state)) {
      // NORMAL / RESOLVED / HUMAN_REVIEWED / DETECTED / CONFIRMING
      if (!on) {
        // A blip ends with nothing shown; a reviewed condition re-arms once it clears.
        if (s.state === "DETECTED" || s.state === "CONFIRMING" || s.state === "HUMAN_REVIEWED") s = { ...s, state: "NORMAL", since: null };
        states[id] = s;
        continue;
      }
      if (s.state === "HUMAN_REVIEWED") {
        states[id] = s; // a proctor already reviewed this continuous condition: stay quiet until it clears
        continue;
      }
      const since = s.state === "DETECTED" || s.state === "CONFIRMING" ? (s.since ?? now) : now;
      if (now - since < r.confirmMs) {
        states[id] = { ...s, state: since === now ? "DETECTED" : "CONFIRMING", since };
        continue;
      }
      // Confirmed: one continuous condition = one occurrence.
      const occurrences = [...s.occurrences, now];
      s = { ...s, state: "WARNING_SENT", since, clearSince: null, occurrences, level: 1, recorded: false };
      const repeated = occurrences.length >= r.repeatThreshold && r.category !== "technical";
      if (repeated) {
        s = { ...s, level: 3, recorded: true };
        actions.push({ kind: "visual", rule: id, level: 3 });
        actions.push({ kind: "record", rule: id, occurrences: occurrences.length, durationMs: now - since });
      } else {
        actions.push({ kind: "visual", rule: id, level: 1 });
      }
    } else if (!on) {
      // Verify the correction: it has to stay fixed for resolveMs.
      const clearSince = s.clearSince ?? now;
      if (now - clearSince >= r.resolveMs) {
        actions.push({ kind: "resolved", rule: id, durationMs: clearSince - (s.since ?? clearSince), afterWarning: s.level >= 2, startedAt: s.since ?? clearSince });
        s = { ...s, state: "RESOLVED", since: null, clearSince: null, level: 0, recorded: false };
      } else {
        s = { ...s, clearSince };
      }
      states[id] = s;
      continue;
    } else {
      s = { ...s, clearSince: null };
    }

    // Open warning and the condition is still present.
    const held = now - (s.since ?? now);
    if (held >= r.voiceAfterMs && (s.lastVoiceAt === null || now - s.lastVoiceAt >= r.voiceCooldownMs)) {
      actions.push({ kind: "voice", rule: id });
      s = { ...s, lastVoiceAt: now, level: Math.max(s.level, 2) as RuleState["level"], state: s.state === "WARNING_SENT" ? "AWAITING_CORRECTION" : s.state };
    }
    if (held >= r.persistMs && s.state !== "PERSISTENT" && s.state !== "ESCALATED") {
      s = { ...s, state: "PERSISTENT" };
      if (r.escalates) {
        s = { ...s, state: "ESCALATED", level: 4 };
        actions.push({ kind: "escalate", rule: id, durationMs: held, occurrences: s.occurrences.length });
      }
    }
    states[id] = s;
  }

  return { engine: { ...engine, states }, actions };
}

/** A proctor reviewed this rule's open incident: stop warning until it recurs. */
export function markHumanReviewed(engine: SentinelEngine, id: SentinelRuleId): SentinelEngine {
  return { ...engine, states: { ...engine.states, [id]: { ...engine.states[id], state: "HUMAN_REVIEWED", since: null, clearSince: null, level: 0 } } };
}

/** The single most important open warning, if any (for the warning card). */
export function currentWarning(engine: SentinelEngine): SentinelRuleId | null {
  let best: SentinelRuleId | null = null;
  for (const id of RULE_IDS) {
    const s = engine.states[id];
    if (!OPEN_STATES.has(s.state)) continue;
    if (!best || engine.rules[id].priority > engine.rules[best].priority || (engine.rules[id].priority === engine.rules[best].priority && s.level > engine.states[best].level)) best = id;
  }
  return best;
}

/** Delay before a blocking camera problem puts the exam on hold. */
export const HOLD_AFTER_MS = 8000;

/**
 * The camera problem that should hold the exam right now, if any: a
 * `blocksExam` rule whose warning is open and whose condition has lasted
 * `holdAfterMs`. Most urgent first.
 */
export function blockingHold(engine: SentinelEngine, now: number, holdAfterMs = HOLD_AFTER_MS): SentinelRuleId | null {
  let best: SentinelRuleId | null = null;
  for (const id of RULE_IDS) {
    const r = engine.rules[id];
    const s = engine.states[id];
    if (!r.blocksExam || !isRuleActive(r, engine.accommodation) || !OPEN_STATES.has(s.state) || s.since === null) continue;
    if (now - s.since < holdAfterMs) continue;
    if (!best || r.priority > engine.rules[best].priority || (!r.bypassable && engine.rules[best].bypassable)) best = id;
  }
  return best;
}
