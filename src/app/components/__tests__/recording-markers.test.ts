import { describe, expect, it } from "vitest";
import { buildMarkers } from "../recording-markers";

const at = (s: number) => new Date(Date.UTC(2026, 11, 13, 10, 0, s)).toISOString();
const range = { start: Date.parse(at(0)), end: Date.parse(at(600)) };

describe("recording markers", () => {
  it("merges violations with the timeline rows worth jumping to, in time order", () => {
    const m = buildMarkers(
      [{ type: "tab-switch", timestamp: at(300) }],
      [
        { event: "EXAM STARTED", timestamp: at(1) },
        { event: "Sentinel segment: Talking (microphone)", details: "Lasted 7 s.", timestamp: at(120) },
        { event: "Sentinel corrected: Mobile phone", timestamp: at(200) },
        { event: "Sentinel escalation: Mobile phone", timestamp: at(180) },
        { event: "Sentinel camera hold: Camera covered", timestamp: at(400) },
        { event: "Sentinel camera hold ended: Camera covered", timestamp: at(420) },
        { event: "AI PROCTOR WARNING", timestamp: at(500) },
      ],
      range,
    );
    expect(m.map((x) => [x.label, x.tone])).toEqual([
      ["segment: Talking (microphone)", "speech"],
      ["escalation: Mobile phone", "escalation"],
      ["tab switch", "violation"],
      ["camera hold: Camera covered", "technical"],
      ["AI PROCTOR WARNING", "warning"],
    ]);
  });

  it("drops events outside the recorded range or with bad timestamps", () => {
    const m = buildMarkers([{ type: "x", timestamp: at(700) }], [{ event: "Sentinel warning: Poor lighting", timestamp: "nope" }], range);
    expect(m).toEqual([]);
  });
});
