import { z } from "zod";

/**
 * Integrity Sentinel events reported by the candidate's browser: a spoken
 * warning was given, a repeated condition was recorded, a persistent policy
 * concern was escalated to the live proctor, or a warned condition was
 * corrected. They go to the session timeline and to the live monitors.
 *
 * They never change the integrity score, never pause and never end an exam:
 * the server's own pipeline and the human proctor stay in charge of that.
 */

export const SENTINEL_RULES = [
	"phone",
	"multiple_people",
	"face_not_visible",
	"study_material",
	"looking_away",
	"eyes_closed",
	"head_tilted",
	"mouth_movement",
	"speech",
	"background_noise",
	"tab_switch",
	"fullscreen_exit",
	"camera_disconnected",
	"camera_covered",
	"camera_frozen",
	"camera_blur",
	"low_light",
	"overexposed",
	"low_resolution",
	"mic_unavailable",
	"network_unstable",
] as const;
export type SentinelRule = (typeof SENTINEL_RULES)[number];

export const sentinelEventSchema = z.object({
	attemptId: z.string().min(1).max(64),
	rule: z.enum(SENTINEL_RULES),
	kind: z.enum([
		"warning",
		"record",
		"escalate",
		"resolved",
		"segment",
		"hold",
		"hold_end",
		"hold_alert",
	]),
	category: z.enum(["policy", "attention", "technical"]),
	durationMs: z
		.number()
		.int()
		.min(0)
		.max(6 * 60 * 60 * 1000),
	occurrences: z.number().int().min(0).max(10_000).default(0),
	language: z.enum(["en", "hi", "te", "ta"]).default("en"),
	/** When the condition actually started (ms epoch); used as the timeline time so it lines up with the recording. */
	startedAt: z.number().int().positive().optional(),
});

/** Timeline timestamp: the reported start, clamped to [now - 6 h, now]. */
export function sentinelTimestamp(startedAt: number | undefined, now = Date.now()): Date {
	if (!startedAt) return new Date(now);
	return new Date(Math.min(now, Math.max(now - 6 * 60 * 60 * 1000, startedAt)));
}
export type SentinelEventInput = z.infer<typeof sentinelEventSchema>;

const TITLES: Record<SentinelRule, string> = {
	phone: "Mobile phone",
	multiple_people: "More than one person",
	face_not_visible: "Face not visible",
	study_material: "Study material",
	looking_away: "Looking away",
	eyes_closed: "Eyes closed",
	head_tilted: "Head tilted",
	mouth_movement: "Mouth movement",
	speech: "Talking (microphone)",
	background_noise: "Background noise",
	tab_switch: "Left exam tab",
	fullscreen_exit: "Full screen exited",
	camera_disconnected: "Camera disconnected",
	camera_covered: "Camera covered",
	camera_frozen: "Camera frozen",
	camera_blur: "Blurry camera",
	low_light: "Poor lighting",
	overexposed: "Overexposed camera",
	low_resolution: "Low camera resolution",
	mic_unavailable: "Microphone unavailable",
	network_unstable: "Unstable connection",
};

const secs = (ms: number) => `${Math.round(ms / 1000)} s`;

/** Timeline row text. Neutral wording: a review request, never a verdict. */
export function sentinelTimeline(e: SentinelEventInput): { event: string; details: string } {
	const title = TITLES[e.rule];
	const technical =
		e.category === "technical" ? " Technical issue, not evidence of misconduct." : "";
	switch (e.kind) {
		case "warning":
			return {
				event: `Sentinel warning: ${title}`,
				details: `Spoken and captioned instruction given to the candidate (${e.language}) after ${secs(e.durationMs)}.${technical}`,
			};
		case "record":
			return {
				event: `Sentinel incident: ${title}`,
				details: `Occurred ${e.occurrences} times in this session. Recorded for human review.`,
			};
		case "escalate":
			return {
				event: `Sentinel escalation: ${title}`,
				details: `Not corrected after ${secs(e.durationMs)} despite warnings. Live proctor notified; a human decides what, if anything, to do.`,
			};
		case "resolved":
			return {
				event: `Sentinel corrected: ${title}`,
				details: `Candidate corrected the issue after ${secs(e.durationMs)}.${technical}`,
			};
		case "segment":
			return {
				event: `Sentinel segment: ${title}`,
				details: `Lasted ${secs(e.durationMs)}. Starts at this point in the recording; review it there.${technical}`,
			};
		case "hold":
			return {
				event: `Sentinel camera hold: ${title}`,
				details:
					"Exam put on hold because the camera picture was too poor to proctor; the timer is frozen during holds (up to 10 minutes per exam). Technical issue, not evidence of misconduct.",
			};
		case "hold_end":
			return {
				event: `Sentinel camera hold ended: ${title}`,
				details: `Exam resumed after ${secs(e.durationMs)} on hold. Technical issue, not evidence of misconduct.`,
			};
		case "hold_alert":
			return {
				event: `Sentinel camera hold unresolved: ${title}`,
				details: `Camera picture still too poor after ${secs(e.durationMs)} on hold. Please check on the candidate. Technical issue, not evidence of misconduct.`,
			};
	}
}

/** Per-attempt sliding-window limit so a misbehaving client can't flood the timeline. */
export class SentinelRateLimiter {
	private hits = new Map<string, number[]>();
	constructor(
		private max = 30,
		private windowMs = 60_000,
	) {}

	allow(attemptId: string, now = Date.now()) {
		const recent = (this.hits.get(attemptId) ?? []).filter((t) => now - t < this.windowMs);
		if (recent.length >= this.max) {
			this.hits.set(attemptId, recent);
			return false;
		}
		recent.push(now);
		this.hits.set(attemptId, recent);
		return true;
	}
}
