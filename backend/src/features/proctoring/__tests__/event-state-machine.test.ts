import { describe, expect, it } from "vitest";
import { ProctorEventStateMachine } from "../temporal/event-state-machine";

describe("ProctorEventStateMachine miss tolerance", () => {
	it("resets on a single miss when no tolerance is set (default behaviour)", () => {
		const m = new ProctorEventStateMachine("X", 2500);
		m.update(true, 0.9, 0);
		expect(m.update(false, 0, 2500).currentState).toBe("IDLE");
		expect(m.update(true, 0.9, 5000).currentState).toBe("SUSPECTED");
	});

	it("confirms a flickering object across one missed frame", () => {
		const m = new ProctorEventStateMachine("PROHIBITED_OBJECT:Mobile Phone", 2500, 3000);
		expect(m.update(true, 0.4, 0).currentState).toBe("SUSPECTED");
		expect(m.update(false, 0, 2500).currentState).toBe("SUSPECTED"); // detector miss
		expect(m.update(true, 0.45, 5000).currentState).toBe("CONFIRMED");
	});

	it("still resets when the object is gone for longer than the tolerance", () => {
		const m = new ProctorEventStateMachine("PROHIBITED_OBJECT:Mobile Phone", 2500, 3000);
		m.update(true, 0.4, 0);
		m.update(false, 0, 2500);
		expect(m.update(false, 0, 5000).currentState).toBe("IDLE");
	});

	it("resolves a confirmed object only after the tolerance passes", () => {
		const m = new ProctorEventStateMachine("PROHIBITED_OBJECT:Mobile Phone", 2500, 3000);
		m.update(true, 0.5, 0);
		m.update(true, 0.5, 2500);
		expect(m.update(false, 0, 5000).currentState).toBe("CONFIRMED");
		expect(m.update(false, 0, 7500).currentState).toBe("RESOLVED");
	});
});
