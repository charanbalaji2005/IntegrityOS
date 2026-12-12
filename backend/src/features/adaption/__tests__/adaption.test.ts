import { afterEach, describe, expect, it, vi } from "vitest";
import { buildEpisodes, buildIncident, classifyContext, classifyRules, DEFAULT_RISK_CONFIG, kindOf, reviewPriority } from "../incidents";
import { computeMetrics, splitOf } from "../metrics";

// Never touch the real database from unit tests (the client logs every call).
vi.mock("../../../database", () => ({ prisma: { adaptionApiCall: { create: vi.fn(async () => ({})) } } }));

const T0 = new Date("2026-12-12T10:00:00Z");
const at = (sec: number) => new Date(T0.getTime() + sec * 1000);
const policy = { webcam: true, browserLockdown: true, tabSwitchDetection: true, faceVerification: true };
const incident = (events: { type: string; sec: number; severity?: string; riskScore?: number }[]) =>
	buildIncident({ session: "s1", events: events.map((e) => ({ type: e.type, timestamp: at(e.sec), severity: e.severity ?? "medium", riskScore: e.riskScore ?? 60 })), startedAt: T0, examDurationMin: 30, policy });

describe("event normalisation", () => {
	it("maps the platform's real event types to canonical kinds", () => {
		expect(kindOf("MULTIPLE_INDIVIDUALS")).toBe("multiple_faces");
		expect(kindOf("PROHIBITED_OBJECT")).toBe("unauthorized_device");
		expect(kindOf("BROWSER_UNFOCUSED")).toBe("tab_switch");
		expect(kindOf("SUSTAINED_HEAD_DEVIATION")).toBe("gaze_or_head");
		expect(kindOf("background-noise")).toBe("background_noise");
		expect(kindOf("slow-network")).toBe("connectivity");
		expect(kindOf("CAMERA_DEGRADATION")).toBe("device_disconnect");
	});

	it("merges duplicate detections into one episode with duration and count", () => {
		const eps = buildEpisodes(
			[0, 4, 8, 12].map((s) => ({ type: "MULTIPLE_INDIVIDUALS", timestamp: at(s), severity: "high" })).concat([{ type: "MULTIPLE_INDIVIDUALS", timestamp: at(200), severity: "high" }]),
			T0,
		);
		expect(eps).toHaveLength(2);
		expect(eps[0]).toMatchObject({ kind: "multiple_faces", detections: 4, durationSec: 13, startSec: 0 });
	});
});

describe("fairness and scoring", () => {
	it("gaze, head movement and background noise alone are never violations", () => {
		const inc = incident([
			{ type: "SUSTAINED_HEAD_DEVIATION", sec: 10, severity: "high" },
			{ type: "PROLONGED_EYE_CLOSURE", sec: 60 },
			{ type: "background-noise", sec: 120 },
		]);
		expect(reviewPriority(inc).score).toBe(0);
		expect(classifyContext(inc).category).toBe("normal_activity");
	});

	it("only network/camera problems → technical interruption", () => {
		const inc = incident([
			{ type: "slow-network", sec: 30, severity: "low" },
			{ type: "CAMERA_DEGRADATION", sec: 90 },
		]);
		expect(classifyContext(inc).category).toBe("technical_interruption");
	});

	it("the old rule baseline flags the same benign session (the false positive being fixed)", () => {
		const inc = incident([{ type: "SUSTAINED_HEAD_DEVIATION", sec: 10, severity: "high" }]);
		expect(classifyRules(inc).category).toBe("potential_policy_violation");
	});

	it("corroborated, repeated strong signals rise to high priority", () => {
		const inc = incident([
			{ type: "MULTIPLE_INDIVIDUALS", sec: 100, severity: "high", riskScore: 90 },
			{ type: "SUSPECTED_SPEECH", sec: 110, severity: "medium", riskScore: 70 },
			{ type: "PROHIBITED_OBJECT", sec: 130, severity: "high", riskScore: 90 },
			{ type: "MULTIPLE_INDIVIDUALS", sec: 600, severity: "high", riskScore: 90 },
		]);
		const c = classifyContext(inc);
		expect(inc.corroborations.length).toBeGreaterThan(0);
		expect(c.reviewPriority).toBeGreaterThanOrEqual(DEFAULT_RISK_CONFIG.bands.elevated);
		expect(c.category).toBe("potential_policy_violation");
		expect(c.alternatives.length).toBeGreaterThan(0);
	});

	it("duplicates don't inflate the score, and technical issues lower it", () => {
		const once = reviewPriority(incident([{ type: "BROWSER_UNFOCUSED", sec: 10 }])).score;
		const burst = reviewPriority(incident([0, 2, 4, 6, 8].map((d) => ({ type: "BROWSER_UNFOCUSED", sec: 10 + d })))).score;
		// 5 detections within seconds = one episode (slightly longer), not 5 violations.
		expect(burst).toBeLessThan(once * 2);
		expect(incident([0, 2, 4, 6, 8].map((d) => ({ type: "BROWSER_UNFOCUSED", sec: 10 + d }))).episodes).toHaveLength(1);
		const withNet = reviewPriority(incident([{ type: "BROWSER_UNFOCUSED", sec: 10 }, { type: "slow-network", sec: 12 }])).score;
		expect(withNet).toBeLessThan(once);
	});

	it("score is bounded 0–100 and bands are configurable", () => {
		const many = incident(Array.from({ length: 40 }, (_, i) => ({ type: i % 2 ? "MULTIPLE_INDIVIDUALS" : "PROHIBITED_OBJECT", sec: i * 100, severity: "high", riskScore: 95 })));
		expect(reviewPriority(many).score).toBeLessThanOrEqual(100);
		const cfg = { ...DEFAULT_RISK_CONFIG, bands: { moderate: 5, elevated: 10, high: 15 } };
		expect(reviewPriority(incident([{ type: "BROWSER_UNFOCUSED", sec: 10 }]), cfg).band).not.toBe("low");
	});
});

describe("metrics", () => {
	it("computes confusion, macro-F1 and flagged false-positive/negative rates", () => {
		const m = computeMetrics([
			{ truth: "normal_activity", predicted: "normal_activity", confidence: 0.9 },
			{ truth: "normal_activity", predicted: "potential_policy_violation", confidence: 0.6 },
			{ truth: "potential_policy_violation", predicted: "potential_policy_violation", confidence: 0.8 },
			{ truth: "requires_human_review", predicted: "normal_activity", confidence: 0.7 },
		]);
		expect(m.n).toBe(4);
		expect(m.accuracy).toBe(0.5);
		expect(m.falsePositiveRate).toBe(0.5);
		expect(m.falseNegativeRate).toBe(0.5);
		expect(m.confusion.normal_activity.potential_policy_violation).toBe(1);
		expect(m.perClass.potential_policy_violation.recall).toBe(1);
		expect(m.ece).toBeGreaterThan(0);
	});

	it("splits by session deterministically (no leakage between splits)", () => {
		const s = Array.from({ length: 2000 }, (_, i) => splitOf(`sess-${i}`));
		expect(splitOf("sess-7")).toBe(splitOf("sess-7"));
		const share = (k: string) => s.filter((x) => x === k).length / s.length;
		expect(share("train")).toBeGreaterThan(0.6);
		expect(share("test")).toBeGreaterThan(0.1);
	});
});

// Re-importing modules (to apply test env vars) is slow under the full parallel suite.
describe("Adaption output validation and client", { timeout: 30000 }, () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		vi.resetModules();
	});

	it("accepts only valid labels and clamps confidence", async () => {
		const { parseModelOutput } = await import("../adaption-classifier");
		expect(parseModelOutput('{"label":"technical_interruption","confidence":1.7,"explanation":"x","alternatives":["a",3]}')).toEqual({
			label: "technical_interruption",
			confidence: 1,
			explanation: "x",
			alternatives: ["a"],
		});
		expect(parseModelOutput('{"label":"cheater","confidence":0.9}')).toBeNull();
		expect(parseModelOutput("not json")).toBeNull();
	});

	it("retries 429/5xx and sends Bearer auth to the documented base URL", async () => {
		vi.stubEnv("ADAPTION_API_KEY", "pt_test_key");
		const calls: { url: string; auth: string | null }[] = [];
		let n = 0;
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
			if (!String(url).includes("adaptionlabs.ai")) return new Response("{}", { status: 200 });
			calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
			n++;
			return n < 3 ? new Response("busy", { status: n === 1 ? 429 : 503 }) : new Response(JSON.stringify({ object: "list", data: [{ id: "m1" }] }), { status: 200 });
		});
		const { listModels } = await import("../adaption-client");
		const r = await listModels();
		expect(r.data[0]!.id).toBe("m1");
		expect(calls).toHaveLength(3);
		expect(calls[0]!.url).toBe("https://api.prod.adaptionlabs.ai/api/v1/models");
		expect(calls[0]!.auth).toBe("Bearer pt_test_key");
	});

	it("does not retry auth errors and falls back to the local engine", async () => {
		vi.stubEnv("ADAPTION_API_KEY", "pt_bad");
		vi.stubEnv("ADAPTION_MODEL", "some-model");
		const adaptionCalls: string[] = [];
		vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
			if (String(url).includes("adaptionlabs.ai")) adaptionCalls.push(String(url));
			return new Response("nope", { status: 401 });
		});
		const { classifyWithAdaption } = await import("../adaption-classifier");
		const r = await classifyWithAdaption(incident([{ type: "BROWSER_UNFOCUSED", sec: 5 }]), DEFAULT_RISK_CONFIG);
		expect(adaptionCalls).toHaveLength(1); // 401 is not retried
		expect(r.source).toBe("context");
		expect(r.fallbackReason).toMatch(/API key/);
	});
});

describe("scripted pilot (same cases for every system)", { timeout: 30000 }, () => {
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
		vi.resetModules();
	});

	it("has 6 harmless and 6 violation cases with unique ids and labels that agree", async () => {
		const { SCRIPTED_CASES } = await import("../scripted-cases");
		const { isFlagged } = await import("../incidents");
		expect(SCRIPTED_CASES).toHaveLength(12);
		expect(new Set(SCRIPTED_CASES.map((c) => c.id)).size).toBe(12);
		expect(SCRIPTED_CASES.filter((c) => c.violation)).toHaveLength(6);
		for (const c of SCRIPTED_CASES) expect(isFlagged(c.truth)).toBe(c.violation);
	});

	it("keeps failed Adaption calls in the comparison, scored with the local fallback", async () => {
		vi.stubEnv("ADAPTION_API_KEY", "pt_bad");
		vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("nope", { status: 401 }));
		const { scriptedEvaluation } = await import("../adaption-service");
		const ev = await scriptedEvaluation(DEFAULT_RISK_CONFIG, "some-model");
		const a = ev.results.adaption!;
		const c = ev.results.context!;
		expect(ev.perCase).toHaveLength(12);
		expect(a.fallbacks).toBe(12);
		// Every case is still scored: the deployed workflow answered with the local engine.
		expect(a.falseAlarms + (a.benignTotal - a.falseAlarms)).toBe(6);
		expect([a.falseAlarms, a.missedViolations]).toEqual([c.falseAlarms, c.missedViolations]);
		expect(Object.values(ev.fallbackReasons).reduce((x, y) => x + y, 0)).toBe(12);
	});

	it("never claims an improvement the numbers don't show", async () => {
		const { verdictText } = await import("../adaption-service");
		const r = (name: string, falseAlarms: number, missedViolations: number) => ({ name, falseAlarms, missedViolations, fallbacks: 0 });
		expect(verdictText({ context: r("Local", 0, 0), adaption: r("Adaption", 2, 0) })).toMatch(/local engine did better/);
		expect(verdictText({ context: r("Local", 1, 0), adaption: r("Adaption", 1, 0) })).toMatch(/did not change the outcome/);
		expect(verdictText({ context: r("Local", 2, 0), adaption: r("Adaption", 0, 0) })).toMatch(/Adaption improved/);
	});
});
