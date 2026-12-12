/**
 * Incident normalisation, risk scoring and the two local classifiers.
 * Pure functions (no I/O) so they are unit-testable and run when Adaption is
 * unavailable.
 *
 * Fairness rules: gaze/head/eye-closure, facial expression and background
 * noise are context only, never violations on their own. Technical problems
 * (network, camera/mic drop-outs, interruptions) lower review priority.
 * The score is REVIEW PRIORITY, not a probability of cheating, and nothing
 * here disqualifies a candidate.
 */

export const LABELS = ["normal_activity", "technical_interruption", "requires_human_review", "potential_policy_violation", "insufficient_evidence"] as const;
export type Label = (typeof LABELS)[number];

export type Kind =
	| "multiple_faces"
	| "candidate_absent"
	| "unauthorized_device"
	| "tab_switch"
	| "fullscreen_exit"
	| "possible_assistance"
	| "identity_concern"
	| "browser_integrity"
	| "device_disconnect"
	| "connectivity"
	| "interruption"
	| "gaze_or_head"
	| "background_noise"
	| "other";

/** Raw proctoring types (ViolationAlert.type / timeline events) → canonical kinds. */
const KIND_MAP: [RegExp, Kind][] = [
	[/MULTIPLE_INDIVIDUALS|multiple[-_ ]?faces?|multiple[-_ ]?people/i, "multiple_faces"],
	[/ABSENT_CANDIDATE|no[-_ ]?face|face[-_ ]?missing|candidate[-_ ]?absent/i, "candidate_absent"],
	[/PROHIBITED_OBJECT|phone|device[-_ ]?detected|unauthori[sz]ed[-_ ]?device/i, "unauthorized_device"],
	[/BROWSER_UNFOCUSED|WINDOW_BLUR|tab[-_ ]?switch|visibility/i, "tab_switch"],
	[/FULLSCREEN/i, "fullscreen_exit"],
	[/SUSPECTED_SPEECH|talking|whisper|assistance/i, "possible_assistance"],
	[/IDENTITY_MISMATCH|LIVENESS_FAILURE|identity/i, "identity_concern"],
	[/DEVTOOLS|CLIPBOARD|copy|paste/i, "browser_integrity"],
	[/CAMERA_DEGRADATION|camera[-_ ]?(off|lost|disconnect)|mic(rophone)?[-_ ]?(off|lost|disconnect)/i, "device_disconnect"],
	[/slow[-_ ]?network|offline|network|latency|connection/i, "connectivity"],
	[/resume|reconnect|interrupt|crash|restart/i, "interruption"],
	[/HEAD_DEVIATION|EYE_CLOSURE|gaze|looking[-_ ]?away|eye/i, "gaze_or_head"],
	[/background[-_ ]?noise|noise/i, "background_noise"],
];

export function kindOf(rawType: string): Kind {
	for (const [re, k] of KIND_MAP) if (re.test(rawType)) return k;
	return "other";
}

/** Kinds that may indicate a policy issue on their own (with enough evidence). */
const POLICY_KINDS = new Set<Kind>(["multiple_faces", "unauthorized_device", "identity_concern", "possible_assistance", "browser_integrity", "tab_switch", "fullscreen_exit", "candidate_absent"]);
const TECHNICAL_KINDS = new Set<Kind>(["device_disconnect", "connectivity", "interruption"]);
/** Context only: never a violation (fairness). */
export const CONTEXT_ONLY_KINDS = new Set<Kind>(["gaze_or_head", "background_noise"]);

export interface RawEvent {
	type: string;
	timestamp: Date;
	severity?: string | null;
	riskScore?: number | null;
	/** 0–1 detector confidence when known. */
	confidence?: number | null;
}

export interface Episode {
	kind: Kind;
	rawTypes: string[];
	startSec: number;
	durationSec: number;
	detections: number;
	confidence: number;
	severity: "low" | "medium" | "high";
}

export interface IncidentRecord {
	/** Pseudonymous session id (HMAC). No names, ids, images, audio or answers. */
	session: string;
	examDurationMin: number | null;
	totalEvents: number;
	episodes: Episode[];
	countsByKind: Partial<Record<Kind, number>>;
	technicalEpisodes: number;
	contextOnlyEpisodes: number;
	corroborations: string[];
	policy: { webcam: boolean; browserLockdown: boolean; tabSwitchDetection: boolean; faceVerification: boolean };
}

const SEVERITY_CONF: Record<string, number> = { low: 0.55, medium: 0.7, high: 0.85 };

/** Duplicate detections of the same kind within `windowSec` merge into one episode. */
export function buildEpisodes(events: RawEvent[], startedAt: Date, windowSec = 15): Episode[] {
	const sorted = [...events].sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime());
	const open = new Map<Kind, Episode & { lastSec: number }>();
	const done: Episode[] = [];
	for (const e of sorted) {
		const kind = kindOf(e.type);
		const sec = Math.max(0, Math.round((e.timestamp.getTime() - startedAt.getTime()) / 1000));
		const sev = (["low", "medium", "high"].includes(String(e.severity)) ? e.severity : "medium") as Episode["severity"];
		// ViolationAlert.riskScore is a small points increment (2–15), not a
		// probability, so it is NOT used as confidence. Severity is the proxy
		// unless the detector supplied a real confidence.
		const conf = e.confidence ?? SEVERITY_CONF[sev]!;
		const cur = open.get(kind);
		if (cur && sec - cur.lastSec <= windowSec) {
			cur.detections += 1;
			cur.lastSec = sec;
			cur.durationSec = Math.max(cur.durationSec, sec - cur.startSec + 1);
			cur.confidence = Math.max(cur.confidence, conf);
			if (sev === "high" || (sev === "medium" && cur.severity === "low")) cur.severity = sev;
			if (!cur.rawTypes.includes(e.type)) cur.rawTypes.push(e.type);
			continue;
		}
		if (cur) done.push(stripLast(cur));
		open.set(kind, { kind, rawTypes: [e.type], startSec: sec, durationSec: 1, detections: 1, confidence: conf, severity: sev, lastSec: sec });
	}
	for (const cur of open.values()) done.push(stripLast(cur));
	return done.sort((a, b) => a.startSec - b.startSec);
}
const stripLast = ({ lastSec: _l, ...ep }: Episode & { lastSec: number }): Episode => ({ ...ep, confidence: Math.round(ep.confidence * 100) / 100 });

/** Policy-relevant episodes that co-occur (within 60s) corroborate each other. */
function corroborations(episodes: Episode[]): string[] {
	const out = new Set<string>();
	const strong = episodes.filter((e) => POLICY_KINDS.has(e.kind));
	for (let i = 0; i < strong.length; i++)
		for (let j = i + 1; j < strong.length; j++) {
			const a = strong[i]!;
			const b = strong[j]!;
			if (a.kind !== b.kind && Math.abs(a.startSec - b.startSec) <= 60) out.add([a.kind, b.kind].sort().join("+"));
		}
	return [...out];
}

export function buildIncident(args: {
	session: string;
	events: RawEvent[];
	startedAt: Date;
	examDurationMin: number | null;
	policy: IncidentRecord["policy"];
	windowSec?: number;
}): IncidentRecord {
	const episodes = buildEpisodes(args.events, args.startedAt, args.windowSec);
	const countsByKind: Partial<Record<Kind, number>> = {};
	for (const e of episodes) countsByKind[e.kind] = (countsByKind[e.kind] ?? 0) + 1;
	return {
		session: args.session,
		examDurationMin: args.examDurationMin,
		totalEvents: args.events.length,
		episodes,
		countsByKind,
		technicalEpisodes: episodes.filter((e) => TECHNICAL_KINDS.has(e.kind)).length,
		contextOnlyEpisodes: episodes.filter((e) => CONTEXT_ONLY_KINDS.has(e.kind)).length,
		corroborations: corroborations(episodes),
		policy: args.policy,
	};
}

/* ───────── Risk scoring (configurable) ───────── */

export interface RiskConfig {
	weights: Partial<Record<Kind, number>>;
	repeatFactor: number;
	corroborationBonus: number;
	technicalDiscount: number;
	bands: { moderate: number; elevated: number; high: number };
	minConfidence: number;
}

export const DEFAULT_RISK_CONFIG: RiskConfig = {
	weights: {
		multiple_faces: 24,
		unauthorized_device: 26,
		identity_concern: 26,
		possible_assistance: 12,
		candidate_absent: 10,
		tab_switch: 9,
		fullscreen_exit: 7,
		browser_integrity: 10,
		other: 3,
		gaze_or_head: 0,
		background_noise: 0,
		device_disconnect: 0,
		connectivity: 0,
		interruption: 0,
	},
	repeatFactor: 0.6,
	corroborationBonus: 12,
	technicalDiscount: 0.15,
	bands: { moderate: 26, elevated: 51, high: 76 },
	minConfidence: 0.5,
};

const SEV_MULT = { low: 0.6, medium: 1, high: 1.35 } as const;

export function priorityBand(score: number, cfg: RiskConfig = DEFAULT_RISK_CONFIG) {
	return score >= cfg.bands.high ? "high" : score >= cfg.bands.elevated ? "elevated" : score >= cfg.bands.moderate ? "moderate" : "low";
}

/** 0–100 review priority with a per-kind breakdown (repeat episodes add with diminishing weight). */
export function reviewPriority(inc: IncidentRecord, cfg: RiskConfig = DEFAULT_RISK_CONFIG) {
	const byKind = new Map<Kind, Episode[]>();
	for (const e of inc.episodes) if (e.confidence >= cfg.minConfidence) byKind.set(e.kind, [...(byKind.get(e.kind) ?? []), e]);
	let score = 0;
	const contributions: { kind: Kind; points: number }[] = [];
	for (const [kind, eps] of byKind) {
		const w = cfg.weights[kind] ?? 0;
		if (!w) continue;
		let pts = 0;
		eps
			.sort((a, b) => b.confidence - a.confidence)
			.forEach((e, i) => {
				const durationFactor = Math.min(1.5, 0.75 + Math.log10(1 + e.durationSec) / 2);
				pts += w * e.confidence * SEV_MULT[e.severity] * durationFactor * cfg.repeatFactor ** i;
			});
		contributions.push({ kind, points: Math.round(pts * 10) / 10 });
		score += pts;
	}
	score += inc.corroborations.length * cfg.corroborationBonus;
	// Technical trouble explains a lot of anomalies; it reduces, never adds.
	if (inc.technicalEpisodes > 0) score *= 1 - Math.min(0.45, inc.technicalEpisodes * cfg.technicalDiscount);
	const value = Math.max(0, Math.min(100, Math.round(score)));
	return { score: value, band: priorityBand(value, cfg), contributions: contributions.sort((a, b) => b.points - a.points) };
}

export interface Classification {
	category: Label;
	confidence: number;
	reviewPriority: number;
	priorityBand: string;
	evidence: string[];
	explanation: string;
	alternatives: string[];
	recommendedAction: string;
}

const ACTION: Record<Label, string> = {
	normal_activity: "No action needed.",
	technical_interruption: "Note the technical issue; consider allowing a resume or retake if work was lost.",
	requires_human_review: "A reviewer should check the timeline and evidence before any decision.",
	potential_policy_violation: "Prioritise for human review with the evidence; contact the candidate before any decision.",
	insufficient_evidence: "Keep on record; no action unless more evidence appears.",
};

const evidenceOf = (inc: IncidentRecord) =>
	inc.episodes
		.filter((e) => !CONTEXT_ONLY_KINDS.has(e.kind))
		.slice(0, 8)
		.map((e) => `${e.kind} at ${e.startSec}s for ~${e.durationSec}s (${e.detections} detection${e.detections > 1 ? "s" : ""}, conf ${e.confidence})`);

/**
 * Baseline: the platform's pre-existing behaviour, where any high-severity
 * alert is treated as a violation and any alert at all needs review.
 * Used for before/after benchmarking.
 */
export function classifyRules(inc: IncidentRecord): Classification {
	const any = inc.episodes.length > 0;
	const high = inc.episodes.some((e) => e.severity === "high");
	const category: Label = high ? "potential_policy_violation" : any ? "requires_human_review" : "normal_activity";
	const score = Math.min(100, inc.episodes.reduce((s, e) => s + (e.severity === "high" ? 30 : e.severity === "medium" ? 15 : 5), 0));
	return {
		category,
		confidence: high ? 0.8 : any ? 0.6 : 0.9,
		reviewPriority: score,
		priorityBand: priorityBand(score),
		evidence: evidenceOf(inc),
		explanation: high ? "A high-severity alert was raised." : any ? "Proctoring alerts were raised." : "No proctoring alerts.",
		alternatives: [],
		recommendedAction: ACTION[category],
	};
}

/** Context-aware local engine (also the fallback when Adaption is unavailable). */
export function classifyContext(inc: IncidentRecord, cfg: RiskConfig = DEFAULT_RISK_CONFIG): Classification {
	const risk = reviewPriority(inc, cfg);
	const policyEps = inc.episodes.filter((e) => POLICY_KINDS.has(e.kind) && e.confidence >= cfg.minConfidence);
	const onlyTechnical = inc.episodes.length > 0 && inc.episodes.every((e) => TECHNICAL_KINDS.has(e.kind) || CONTEXT_ONLY_KINDS.has(e.kind)) && inc.technicalEpisodes > 0;
	const lowConf = inc.episodes.some((e) => POLICY_KINDS.has(e.kind) && e.confidence < cfg.minConfidence);

	let category: Label;
	if (onlyTechnical) category = "technical_interruption";
	else if (policyEps.length === 0) category = lowConf ? "insufficient_evidence" : "normal_activity";
	else if (risk.band === "high" || (risk.band === "elevated" && inc.corroborations.length > 0)) category = "potential_policy_violation";
	else if (risk.band === "elevated" || risk.band === "moderate") category = "requires_human_review";
	else category = "insufficient_evidence";

	const alternatives: string[] = [];
	if (inc.technicalEpisodes) alternatives.push("Technical problems (network, camera or interruptions) occurred and may explain some alerts.");
	if (inc.countsByKind.candidate_absent) alternatives.push("Brief absence can be a camera angle or lighting problem.");
	if (inc.countsByKind.possible_assistance) alternatives.push("Detected speech may be reading aloud or background voices.");
	if (inc.countsByKind.tab_switch || inc.countsByKind.fullscreen_exit) alternatives.push("Focus changes can come from OS notifications or accidental key presses.");
	if (inc.contextOnlyEpisodes) alternatives.push("Gaze/head movement and noise are recorded as context only and were not scored.");

	const confidence =
		category === "normal_activity" ? 0.85 : category === "technical_interruption" ? 0.75 : category === "insufficient_evidence" ? 0.5 : Math.min(0.9, 0.55 + risk.score / 250 + inc.corroborations.length * 0.05);

	return {
		category,
		confidence: Math.round(confidence * 100) / 100,
		reviewPriority: risk.score,
		priorityBand: risk.band,
		evidence: evidenceOf(inc),
		explanation:
			category === "technical_interruption"
				? "Only technical issues and context signals were observed."
				: category === "normal_activity"
					? "No policy-relevant signals with sufficient confidence."
					: `Review priority ${risk.score}/100 from ${risk.contributions.map((c) => c.kind).join(", ") || "low-confidence signals"}${inc.corroborations.length ? `; corroborated by ${inc.corroborations.join(", ")}` : ""}.`,
		alternatives,
		recommendedAction: ACTION[category],
	};
}

/** "Flagged" = sent to a human (used for false-positive / negative rates). */
export const isFlagged = (l: Label) => l === "requires_human_review" || l === "potential_policy_violation";
