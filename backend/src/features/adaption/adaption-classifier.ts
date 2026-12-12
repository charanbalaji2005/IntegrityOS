import { env } from "../../config/env";
import { AdaptionError, adaptionConfigured, chatCompletion } from "./adaption-client";
import { type Classification, classifyContext, type IncidentRecord, type Label, LABELS, priorityBand, type RiskConfig, reviewPriority } from "./incidents";

/**
 * Incident classification through Adaption's OpenAI-compatible chat completions
 * (POST /api/v1/chat/completions). Only the anonymized IncidentRecord is sent.
 * The model's label, confidence and explanation are validated; the review
 * priority always comes from the deterministic, configurable risk engine so a
 * model can never inflate it. On any failure the local context engine answers.
 */

export const PROMPT_VERSION = "incident-v1";

export const SYSTEM_PROMPT = [
	"You assist human reviewers of online exam proctoring. You receive an anonymized record of detection episodes for ONE exam session.",
	"Classify it into exactly one label:",
	"- normal_activity: nothing policy-relevant.",
	"- technical_interruption: anomalies are explained by network, camera/microphone or interruption problems.",
	"- requires_human_review: some policy-relevant signals; a person should look.",
	"- potential_policy_violation: strong, repeated or corroborated policy-relevant signals.",
	"- insufficient_evidence: signals exist but detection confidence is too low to judge.",
	"Rules: gaze/head movement, eye closure, facial expression and background noise are NEVER evidence of cheating on their own (they may reflect disability or normal behaviour).",
	"Technical problems make violations less likely. Be neutral; never accuse. You only prioritise review; you never decide outcomes.",
	'Respond with JSON only: {"label": one of the labels, "confidence": number 0-1, "explanation": string (max 60 words), "alternatives": string[] (innocent explanations, max 3)}',
].join("\n");

export function userPrompt(inc: IncidentRecord) {
	return `Session record:\n${JSON.stringify(inc)}`;
}

/** Training-format completion for a labelled record (used for dataset rows). */
export function completionFor(label: Label, explanation: string) {
	return JSON.stringify({ label, explanation });
}

export function parseModelOutput(text: string | null | undefined): { label: Label; confidence: number; explanation: string; alternatives: string[] } | null {
	if (!text) return null;
	const m = text.match(/\{[\s\S]*\}/);
	if (!m) return null;
	try {
		const o = JSON.parse(m[0]) as Record<string, unknown>;
		const label = String(o.label ?? "").trim() as Label;
		if (!LABELS.includes(label)) return null;
		const confidence = Number(o.confidence);
		return {
			label,
			confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : 0.5,
			explanation: typeof o.explanation === "string" ? o.explanation.slice(0, 600) : "",
			alternatives: Array.isArray(o.alternatives) ? o.alternatives.filter((a): a is string => typeof a === "string").slice(0, 3).map((a) => a.slice(0, 200)) : [],
		};
	} catch {
		return null;
	}
}

export interface AdaptionResult {
	classification: Classification;
	source: "adaption" | "context";
	modelId: string | null;
	latencyMs: number;
	fallbackReason: string | null;
}

export async function classifyWithAdaption(inc: IncidentRecord, cfg: RiskConfig, modelId?: string | null): Promise<AdaptionResult> {
	const local = classifyContext(inc, cfg);
	const model = modelId || env.ADAPTION_MODEL;
	const started = Date.now();
	if (!adaptionConfigured() || !model) {
		return { classification: local, source: "context", modelId: null, latencyMs: 0, fallbackReason: !adaptionConfigured() ? "ADAPTION_API_KEY not set" : "ADAPTION_MODEL not set" };
	}
	try {
		const res = await chatCompletion({
			model,
			messages: [
				{ role: "system", content: SYSTEM_PROMPT },
				{ role: "user", content: userPrompt(inc) },
			],
			response_format: { type: "json_object" },
			temperature: 0,
			// Hosted models reason before answering; with a small budget the answer is
			// cut off (finish_reason "length", empty content). Keep reasoning low and
			// leave room for the JSON.
			reasoning_effort: "low",
			max_completion_tokens: 1500,
		});
		const parsed = parseModelOutput(res.choices?.[0]?.message?.content);
		if (!parsed) {
			return { classification: local, source: "context", modelId: model, latencyMs: Date.now() - started, fallbackReason: "Adaption response was not valid label JSON" };
		}
		const risk = reviewPriority(inc, cfg);
		// Fairness guard: a session with only context-only/technical signals can't be escalated by the model.
		const label = local.category === "technical_interruption" && (parsed.label === "potential_policy_violation") ? "requires_human_review" : parsed.label;
		return {
			classification: {
				category: label,
				confidence: Math.round(parsed.confidence * 100) / 100,
				reviewPriority: risk.score,
				priorityBand: priorityBand(risk.score, cfg),
				evidence: local.evidence,
				explanation: parsed.explanation || local.explanation,
				alternatives: parsed.alternatives.length ? parsed.alternatives : local.alternatives,
				recommendedAction: classifyContextAction(label),
			},
			source: "adaption",
			modelId: res.model || model,
			latencyMs: Date.now() - started,
			fallbackReason: null,
		};
	} catch (err) {
		return {
			classification: local,
			source: "context",
			modelId: model,
			latencyMs: Date.now() - started,
			fallbackReason: err instanceof AdaptionError ? err.message : "Adaption request failed",
		};
	}
}

function classifyContextAction(label: Label) {
	return {
		normal_activity: "No action needed.",
		technical_interruption: "Note the technical issue; consider allowing a resume or retake if work was lost.",
		requires_human_review: "A reviewer should check the timeline and evidence before any decision.",
		potential_policy_violation: "Prioritise for human review with the evidence; contact the candidate before any decision.",
		insufficient_evidence: "Keep on record; no action unless more evidence appears.",
	}[label];
}
