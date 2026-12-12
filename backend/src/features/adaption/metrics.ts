import { createHash } from "node:crypto";
import { isFlagged, type Label, LABELS } from "./incidents";

export interface Sample {
	truth: Label;
	predicted: Label;
	confidence: number;
}

export interface Metrics {
	n: number;
	accuracy: number;
	macroPrecision: number;
	macroRecall: number;
	macroF1: number;
	perClass: Record<Label, { precision: number; recall: number; f1: number; support: number }>;
	/** Flagged = requires_human_review | potential_policy_violation. */
	falsePositiveRate: number | null;
	falseNegativeRate: number | null;
	confusion: Record<Label, Record<Label, number>>;
	/** Expected calibration error over 10 confidence bins. */
	ece: number;
}

const r4 = (x: number) => Math.round(x * 10000) / 10000;
const div = (a: number, b: number) => (b === 0 ? 0 : a / b);

export function computeMetrics(samples: Sample[]): Metrics {
	const confusion = Object.fromEntries(LABELS.map((t) => [t, Object.fromEntries(LABELS.map((p) => [p, 0]))])) as Metrics["confusion"];
	for (const s of samples) confusion[s.truth][s.predicted] += 1;

	const perClass = {} as Metrics["perClass"];
	const present: Label[] = [];
	for (const l of LABELS) {
		const tp = confusion[l][l];
		const fp = LABELS.reduce((a, t) => a + (t === l ? 0 : confusion[t][l]), 0);
		const fn = LABELS.reduce((a, p) => a + (p === l ? 0 : confusion[l][p]), 0);
		const precision = div(tp, tp + fp);
		const recall = div(tp, tp + fn);
		const support = tp + fn;
		perClass[l] = { precision: r4(precision), recall: r4(recall), f1: r4(div(2 * precision * recall, precision + recall)), support };
		if (support > 0) present.push(l);
	}
	const avg = (k: "precision" | "recall" | "f1") => r4(present.reduce((a, l) => a + perClass[l][k], 0) / Math.max(1, present.length));

	const negatives = samples.filter((s) => !isFlagged(s.truth));
	const positives = samples.filter((s) => isFlagged(s.truth));

	// Calibration: confidence vs correctness in 10 bins.
	let ece = 0;
	for (let b = 0; b < 10; b++) {
		const bin = samples.filter((s) => Math.min(9, Math.floor(s.confidence * 10)) === b);
		if (!bin.length) continue;
		const acc = bin.filter((s) => s.truth === s.predicted).length / bin.length;
		const conf = bin.reduce((a, s) => a + s.confidence, 0) / bin.length;
		ece += (bin.length / samples.length) * Math.abs(acc - conf);
	}

	return {
		n: samples.length,
		accuracy: r4(div(samples.filter((s) => s.truth === s.predicted).length, samples.length)),
		macroPrecision: avg("precision"),
		macroRecall: avg("recall"),
		macroF1: avg("f1"),
		perClass,
		falsePositiveRate: negatives.length ? r4(negatives.filter((s) => isFlagged(s.predicted)).length / negatives.length) : null,
		falseNegativeRate: positives.length ? r4(positives.filter((s) => !isFlagged(s.predicted)).length / positives.length) : null,
		confusion,
		ece: r4(ece),
	};
}

/**
 * Deterministic split by SESSION (never by row) so no exam session appears in
 * more than one split. Returns "train" | "val" | "test".
 */
export function splitOf(sessionHash: string, seed = "v1", ratios = { train: 0.7, val: 0.15 }) {
	const h = createHash("sha256").update(`${seed}:${sessionHash}`).digest().readUInt32BE(0) / 0xffffffff;
	return h < ratios.train ? "train" : h < ratios.train + ratios.val ? "val" : "test";
}
