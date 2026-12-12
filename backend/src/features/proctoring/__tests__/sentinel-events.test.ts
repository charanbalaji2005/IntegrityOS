import { describe, expect, it } from "vitest";
import { SentinelRateLimiter, sentinelEventSchema, sentinelTimeline, sentinelTimestamp } from "../services/sentinel-events";

const base = { attemptId: "a1", rule: "phone", kind: "warning", category: "policy", durationMs: 4200, occurrences: 1 };

describe("Integrity Sentinel events", () => {
	it("validates rule, kind and bounds", () => {
		expect(sentinelEventSchema.safeParse(base).success).toBe(true);
		expect(sentinelEventSchema.safeParse({ ...base, rule: "cheating" }).success).toBe(false);
		expect(sentinelEventSchema.safeParse({ ...base, kind: "terminate" }).success).toBe(false);
		expect(sentinelEventSchema.safeParse({ ...base, durationMs: -1 }).success).toBe(false);
		expect(sentinelEventSchema.parse(base).language).toBe("en");
	});

	it("writes neutral timeline text and marks technical issues as not misconduct", () => {
		const esc = sentinelTimeline(sentinelEventSchema.parse({ ...base, kind: "escalate", durationMs: 21000 }));
		expect(esc.event).toBe("Sentinel escalation: Mobile phone");
		expect(esc.details).toMatch(/a human decides/);
		expect(esc.details).not.toMatch(/cheat/i);

		const tech = sentinelTimeline(sentinelEventSchema.parse({ ...base, rule: "low_light", category: "technical", kind: "resolved" }));
		expect(tech.event).toBe("Sentinel corrected: Poor lighting");
		expect(tech.details).toMatch(/not evidence of misconduct/);
	});

	it("rate-limits per attempt with a sliding window", () => {
		const rl = new SentinelRateLimiter(3, 1000);
		expect([rl.allow("a", 0), rl.allow("a", 10), rl.allow("a", 20), rl.allow("a", 30)]).toEqual([true, true, true, false]);
		expect(rl.allow("b", 30)).toBe(true); // other attempts unaffected
		expect(rl.allow("a", 1015)).toBe(true); // first hit left the window
	});

	it("speech segments and camera holds read as technical/review notes, timed at their real start", () => {
		const seg = sentinelTimeline(sentinelEventSchema.parse({ ...base, rule: "speech", kind: "segment", durationMs: 7000 }));
		expect(seg.event).toBe("Sentinel segment: Talking (microphone)");
		const hold = sentinelTimeline(sentinelEventSchema.parse({ ...base, rule: "camera_covered", category: "technical", kind: "hold_alert", durationMs: 60000 }));
		expect(hold.details).toMatch(/not evidence of misconduct/);
		const now = 1_000_000_000_000;
		expect(sentinelTimestamp(now - 5000, now).getTime()).toBe(now - 5000);
		expect(sentinelTimestamp(now + 60_000, now).getTime()).toBe(now); // never in the future
		expect(sentinelTimestamp(now - 24 * 3600_000, now).getTime()).toBe(now - 6 * 3600_000); // clamped
		expect(sentinelTimestamp(undefined, now).getTime()).toBe(now);
	});
});
