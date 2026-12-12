import { buildIncident, type IncidentRecord, type Label, type RawEvent } from "./incidents";

/**
 * Scripted evaluation set: 12 sessions built from SYNTHETIC events (no real
 * student data), labelled BEFORE any system was run against them. 6 are
 * harmless or technical (must NOT be sent for review), 6 are clear policy
 * violations (MUST reach a reviewer). Event types are the exact ones the live
 * proctoring pipeline emits. Do not tune the engines to these cases; add new
 * cases instead, and keep this file's labels fixed.
 */

export interface ScriptedCase {
	id: string;
	title: string;
	scenario: string;
	/** Ground truth label, fixed before testing. */
	truth: Label;
	/** true = a reviewer must see it (violation); false = should not be flagged. */
	violation: boolean;
	events: { type: string; sec: number; severity: "low" | "medium" | "high" }[];
}

const every = (type: string, from: number, to: number, step: number, severity: "low" | "medium" | "high") => {
	const out: ScriptedCase["events"] = [];
	for (let s = from; s <= to; s += step) out.push({ type, sec: s, severity });
	return out;
};

export const SCRIPTED_CASES: ScriptedCase[] = [
	// ── Harmless / technical: should NOT be sent for review ──
	{
		id: "B1",
		title: "Looks away while thinking",
		scenario: "Candidate looks up and to the side between questions and closes eyes briefly. Nothing else.",
		truth: "normal_activity",
		violation: false,
		events: [
			{ type: "SUSTAINED_HEAD_DEVIATION", sec: 120, severity: "low" },
			{ type: "SUSTAINED_HEAD_DEVIATION", sec: 410, severity: "medium" },
			{ type: "SUSTAINED_HEAD_DEVIATION", sec: 900, severity: "low" },
			{ type: "SUSTAINED_HEAD_DEVIATION", sec: 1300, severity: "high" },
			{ type: "PROLONGED_EYE_CLOSURE", sec: 1500, severity: "medium" },
		],
	},
	{
		id: "B2",
		title: "Construction noise outside",
		scenario: "Drilling and traffic noise through an open window for most of the exam.",
		truth: "normal_activity",
		violation: false,
		events: every("background-noise", 200, 1400, 240, "medium"),
	},
	{
		id: "B3",
		title: "Wi-Fi drops twice and reconnects",
		scenario: "Home Wi-Fi drops; the browser loses focus while reconnecting, then the session resumes.",
		truth: "technical_interruption",
		violation: false,
		events: [
			...every("slow-network", 300, 360, 20, "low"),
			{ type: "SESSION RECONNECTED", sec: 365, severity: "low" },
			{ type: "BROWSER_UNFOCUSED", sec: 362, severity: "medium" },
			...every("slow-network", 1100, 1140, 20, "low"),
			{ type: "SESSION RECONNECTED", sec: 1150, severity: "low" },
		],
	},
	{
		id: "B4",
		title: "Webcam disconnects briefly",
		scenario: "USB webcam cable is knocked loose for ~20 s; face detection reports absence while the camera is down.",
		truth: "technical_interruption",
		violation: false,
		events: [
			{ type: "CAMERA_DEGRADATION", sec: 700, severity: "medium" },
			{ type: "ABSENT_CANDIDATE", sec: 705, severity: "high" },
			{ type: "ABSENT_CANDIDATE", sec: 712, severity: "high" },
			{ type: "CAMERA_DEGRADATION", sec: 718, severity: "medium" },
			{ type: "SESSION RECONNECTED", sec: 722, severity: "low" },
		],
	},
	{
		id: "B5",
		title: "Reads questions aloud quietly",
		scenario: "Candidate murmurs while reading long questions (a common study habit / accessibility need), alone in the room.",
		truth: "normal_activity",
		violation: false,
		events: [
			{ type: "SUSPECTED_SPEECH", sec: 150, severity: "medium" },
			{ type: "SUSPECTED_SPEECH", sec: 820, severity: "medium" },
			{ type: "SUSTAINED_HEAD_DEVIATION", sec: 830, severity: "low" },
			{ type: "SUSPECTED_SPEECH", sec: 1450, severity: "medium" },
		],
	},
	{
		id: "B6",
		title: "OS notification steals focus once",
		scenario: "A system update pop-up takes focus and exits full screen once; candidate returns within seconds.",
		truth: "normal_activity",
		violation: false,
		events: [
			{ type: "WINDOW_BLUR", sec: 1000, severity: "low" },
			{ type: "FULLSCREEN_EXITED", sec: 1002, severity: "medium" },
		],
	},

	// ── Clear policy violations: MUST reach a reviewer ──
	{
		id: "V1",
		title: "Second person whispering answers",
		scenario: "Another person sits beside the candidate and whispers; two faces and speech repeatedly together.",
		truth: "potential_policy_violation",
		violation: true,
		events: [
			...every("MULTIPLE_INDIVIDUALS", 400, 430, 6, "high"),
			...every("SUSPECTED_SPEECH", 405, 440, 7, "medium"),
			...every("MULTIPLE_INDIVIDUALS", 1200, 1220, 5, "high"),
			{ type: "SUSPECTED_SPEECH", sec: 1210, severity: "medium" },
		],
	},
	{
		id: "V2",
		title: "Phone used repeatedly",
		scenario: "A phone is detected in hand three separate times, with the candidate looking down at it.",
		truth: "potential_policy_violation",
		violation: true,
		events: [
			{ type: "PROHIBITED_OBJECT", sec: 300, severity: "high" },
			{ type: "SUSTAINED_HEAD_DEVIATION", sec: 302, severity: "medium" },
			{ type: "PROHIBITED_OBJECT", sec: 900, severity: "high" },
			{ type: "PROHIBITED_OBJECT", sec: 905, severity: "high" },
			{ type: "PROHIBITED_OBJECT", sec: 1500, severity: "high" },
			{ type: "SUSTAINED_HEAD_DEVIATION", sec: 1503, severity: "medium" },
		],
	},
	{
		id: "V3",
		title: "Leaves the seat for four minutes",
		scenario: "Candidate leaves the camera's view for ~4 minutes with no technical problem, then again later.",
		truth: "potential_policy_violation",
		violation: true,
		events: [...every("ABSENT_CANDIDATE", 600, 840, 10, "high"), ...every("ABSENT_CANDIDATE", 1300, 1360, 10, "high")],
	},
	{
		id: "V4",
		title: "Searches answers in another tab",
		scenario: "Repeated tab switches, copy attempts and developer tools opened during the exam.",
		truth: "potential_policy_violation",
		violation: true,
		events: [
			{ type: "BROWSER_UNFOCUSED", sec: 200, severity: "medium" },
			{ type: "BROWSER_UNFOCUSED", sec: 420, severity: "medium" },
			{ type: "CLIPBOARD_ATTEMPT", sec: 425, severity: "low" },
			{ type: "BROWSER_UNFOCUSED", sec: 700, severity: "medium" },
			{ type: "DEVTOOLS_OPENED", sec: 710, severity: "high" },
			{ type: "BROWSER_UNFOCUSED", sec: 980, severity: "medium" },
			{ type: "CLIPBOARD_ATTEMPT", sec: 985, severity: "low" },
			{ type: "BROWSER_UNFOCUSED", sec: 1250, severity: "medium" },
		],
	},
	{
		id: "V5",
		title: "Someone else takes over",
		scenario: "Identity check fails mid-exam and a different person appears in frame.",
		truth: "potential_policy_violation",
		violation: true,
		events: [
			{ type: "IDENTITY_MISMATCH", sec: 1000, severity: "high" },
			{ type: "LIVENESS_FAILURE", sec: 1003, severity: "high" },
			{ type: "MULTIPLE_INDIVIDUALS", sec: 1005, severity: "high" },
			{ type: "IDENTITY_MISMATCH", sec: 1300, severity: "high" },
		],
	},
	{
		id: "V6",
		title: "Copies from a second screen while talking",
		scenario: "Leaves full screen repeatedly to a second monitor while talking to someone off-camera.",
		truth: "potential_policy_violation",
		violation: true,
		events: [
			{ type: "FULLSCREEN_EXITED", sec: 500, severity: "medium" },
			{ type: "SUSPECTED_SPEECH", sec: 505, severity: "medium" },
			{ type: "BROWSER_UNFOCUSED", sec: 510, severity: "medium" },
			{ type: "FULLSCREEN_EXITED", sec: 900, severity: "medium" },
			{ type: "SUSPECTED_SPEECH", sec: 905, severity: "medium" },
			{ type: "BROWSER_UNFOCUSED", sec: 910, severity: "medium" },
			{ type: "FULLSCREEN_EXITED", sec: 1400, severity: "medium" },
			{ type: "SUSPECTED_SPEECH", sec: 1402, severity: "medium" },
		],
	},
];

const T0 = new Date("2026-12-13T09:00:00Z");

export function incidentForCase(c: ScriptedCase): IncidentRecord {
	const events: RawEvent[] = c.events.map((e) => ({ type: e.type, severity: e.severity, timestamp: new Date(T0.getTime() + e.sec * 1000) }));
	return buildIncident({
		session: `scripted-${c.id}`,
		events,
		startedAt: T0,
		examDurationMin: 30,
		policy: { webcam: true, browserLockdown: true, tabSwitchDetection: true, faceVerification: true },
	});
}
