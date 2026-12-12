import { createHmac } from "node:crypto";
import { env } from "../../config/env";
import { HTTP_STATUS } from "../../constants/http-status";
import { prisma } from "../../database";
import { AppError } from "../../utils/app-error";
import {
	AdaptionError,
	adaptDataset as apiAdapt,
	adaptionConfigured,
	createAutoScientistRun,
	datasetEvaluation,
	datasetStatus,
	downloadDataset,
	getAutoScientistRun,
	listModels,
	uploadJsonlDataset,
} from "./adaption-client";
import { classifyWithAdaption, completionFor, PROMPT_VERSION, parseModelOutput, SYSTEM_PROMPT, userPrompt } from "./adaption-classifier";
import { buildIncident, classifyContext, classifyRules, DEFAULT_RISK_CONFIG, type IncidentRecord, isFlagged, type Label, LABELS, type RiskConfig } from "./incidents";
import { computeMetrics, type Sample, splitOf } from "./metrics";
import { incidentForCase, SCRIPTED_CASES } from "./scripted-cases";

export interface Actor {
	id: string;
	name: string;
	role: string;
}

/* ───────── configuration ───────── */

export interface AdaptionSettings {
	risk: RiskConfig;
	/** Send anonymized incident records to Adaption for live classification. */
	liveClassification: boolean;
	/** Classify automatically when an exam is submitted. */
	analyzeOnSubmit: boolean;
	/** Predictions older than this are deleted (feedback-approved samples are kept via datasets). */
	retentionDays: number;
	splitSeed: string;
}

const DEFAULT_SETTINGS: AdaptionSettings = { risk: DEFAULT_RISK_CONFIG, liveClassification: true, analyzeOnSubmit: true, retentionDays: 365, splitSeed: "v1" };

export async function getSettings(): Promise<AdaptionSettings> {
	const row = await prisma.adaptionConfig.findUnique({ where: { id: "default" } });
	if (!row) return DEFAULT_SETTINGS;
	try {
		const saved = JSON.parse(row.config) as Partial<AdaptionSettings>;
		return { ...DEFAULT_SETTINGS, ...saved, risk: { ...DEFAULT_RISK_CONFIG, ...saved.risk, weights: { ...DEFAULT_RISK_CONFIG.weights, ...saved.risk?.weights }, bands: { ...DEFAULT_RISK_CONFIG.bands, ...saved.risk?.bands } } };
	} catch {
		return DEFAULT_SETTINGS;
	}
}

export async function updateSettings(actor: Actor, patch: Partial<AdaptionSettings>) {
	const next = { ...(await getSettings()), ...patch };
	const b = next.risk.bands;
	if (!(b.moderate > 0 && b.moderate < b.elevated && b.elevated < b.high && b.high <= 100)) {
		throw new AppError("Bands must satisfy 0 < moderate < elevated < high ≤ 100.", HTTP_STATUS.BAD_REQUEST);
	}
	await prisma.adaptionConfig.upsert({ where: { id: "default" }, create: { id: "default", config: JSON.stringify(next), updatedBy: actor.id }, update: { config: JSON.stringify(next), updatedBy: actor.id } });
	await audit(actor, "update_settings", null, patch);
	return next;
}

async function audit(actor: Actor, action: string, target: string | null, details?: unknown) {
	await prisma.adaptionAuditLog.create({ data: { actorId: actor.id, actorName: actor.name, action, target, details: details === undefined ? null : JSON.stringify(details).slice(0, 4000) } });
}

/* ───────── incidents ───────── */

export function sessionHash(attemptId: string) {
	const secret = env.ADAPTION_HASH_SECRET || env.BETTER_AUTH_SECRET;
	return createHmac("sha256", secret).update(`attempt:${attemptId}`).digest("hex").slice(0, 24);
}

export async function incidentForAttempt(attemptId: string): Promise<IncidentRecord> {
	const a = await prisma.assessmentAttempt.findUnique({
		where: { id: attemptId },
		select: {
			startedAt: true,
			violations: { select: { type: true, timestamp: true, severity: true, riskScore: true } },
			proctoringTimeline: { select: { event: true, timestamp: true } },
			assessment: { select: { duration: true, webcamMonitoring: true, browserLockdown: true, tabSwitchDetection: true, faceVerification: true } },
		},
	});
	if (!a) throw new AppError("Attempt not found", HTTP_STATUS.NOT_FOUND);
	// Timeline entries mirror most violations; only interruption-type timeline
	// events are added (resume/reconnect), so nothing is double counted.
	const interruptions = a.proctoringTimeline
		.filter((t) => /resume|reconnect|interrupt|crash|restart/i.test(t.event))
		.map((t) => ({ type: t.event, timestamp: t.timestamp, severity: "low" }));
	return buildIncident({
		session: sessionHash(attemptId),
		events: [...a.violations, ...interruptions],
		startedAt: a.startedAt,
		examDurationMin: a.assessment.duration,
		policy: {
			webcam: a.assessment.webcamMonitoring,
			browserLockdown: a.assessment.browserLockdown,
			tabSwitchDetection: a.assessment.tabSwitchDetection,
			faceVerification: a.assessment.faceVerification,
		},
	});
}

export async function activeVersion() {
	await ensureDefaultVersions();
	return prisma.adaptionModelVersion.findFirst({ where: { status: "active" }, orderBy: { activatedAt: "desc" } });
}

async function ensureDefaultVersions() {
	if ((await prisma.adaptionModelVersion.count()) === 0) {
		await prisma.adaptionModelVersion.create({
			data: { name: "Context engine v1 (local)", kind: "context-engine", status: "active", activatedAt: new Date(), promptVersion: null, notes: "Deterministic risk engine; always-available fallback." },
		});
	}
	if (env.ADAPTION_MODEL && !(await prisma.adaptionModelVersion.findFirst({ where: { kind: "adaption-llm", modelId: env.ADAPTION_MODEL, promptVersion: PROMPT_VERSION } }))) {
		await prisma.adaptionModelVersion.create({
			data: { name: `Adaption ${env.ADAPTION_MODEL} · ${PROMPT_VERSION}`, kind: "adaption-llm", modelId: env.ADAPTION_MODEL, promptVersion: PROMPT_VERSION, status: "candidate", notes: "Needs a passing benchmark before activation." },
		});
	}
}

/** Classifies one attempt with every available system; persists all predictions. */
export async function analyzeAttempt(attemptId: string) {
	const [inc, settings, active] = await Promise.all([incidentForAttempt(attemptId), getSettings(), activeVersion()]);
	const features = JSON.stringify(inc);
	const base = { attemptId, sessionHash: inc.session, features };
	const save = (source: string, c: ReturnType<typeof classifyContext>, extra: { modelVersionId?: string | null; latencyMs?: number; fallbackReason?: string | null } = {}) =>
		prisma.adaptionPrediction.create({
			data: {
				...base,
				source,
				category: c.category,
				confidence: c.confidence,
				reviewPriority: c.reviewPriority,
				priorityBand: c.priorityBand,
				explanation: c.explanation,
				alternatives: JSON.stringify(c.alternatives),
				recommendedAction: c.recommendedAction,
				evidence: JSON.stringify(c.evidence),
				modelVersionId: extra.modelVersionId ?? null,
				latencyMs: extra.latencyMs ?? null,
				fallbackReason: extra.fallbackReason ?? null,
			},
		});

	const out = [await save("rules", classifyRules(inc)), await save("context", classifyContext(inc, settings.risk))];
	const candidateLlm = await prisma.adaptionModelVersion.findFirst({ where: { kind: "adaption-llm", status: { in: ["active", "candidate"] } }, orderBy: [{ status: "asc" }, { createdAt: "desc" }] });
	if (settings.liveClassification && adaptionConfigured() && candidateLlm?.modelId) {
		const r = await classifyWithAdaption(inc, settings.risk, candidateLlm.modelId);
		out.push(await save(r.source === "adaption" ? "adaption" : "context-fallback", r.classification, { modelVersionId: candidateLlm.id, latencyMs: r.latencyMs, fallbackReason: r.fallbackReason }));
	}
	const primarySource = active?.kind === "adaption-llm" ? "adaption" : "context";
	return { attemptId, primary: out.find((p) => p.source === primarySource) ?? out[1]!, predictions: out };
}

/** Background analysis when an exam is submitted; never blocks or fails the submit. */
export function analyzeOnSubmit(attemptId: string) {
	void (async () => {
		const s = await getSettings();
		if (s.analyzeOnSubmit) await analyzeAttempt(attemptId);
	})().catch((err) => console.warn("[Adaption] analyze on submit failed:", (err as Error).message));
}

export async function listIncidents(q: { band?: string; reviewed?: string; limit?: number }) {
	const active = await activeVersion();
	const source = active?.kind === "adaption-llm" ? "adaption" : "context";
	const preds = await prisma.adaptionPrediction.findMany({
		where: { source, ...(q.band ? { priorityBand: q.band } : {}) },
		orderBy: { createdAt: "desc" },
		take: Math.min(200, q.limit ?? 100),
		include: {
			feedback: { orderBy: { createdAt: "desc" }, take: 1 },
			attempt: { select: { id: true, studentName: true, submittedAt: true, assessment: { select: { title: true } } } },
		},
	});
	// Latest prediction per attempt.
	const seen = new Set<string>();
	const rows = preds.filter((p) => (seen.has(p.attemptId) ? false : (seen.add(p.attemptId), true)));
	return rows
		.filter((p) => (q.reviewed === "yes" ? p.feedback.length > 0 : q.reviewed === "no" ? p.feedback.length === 0 : true))
		.map((p) => ({
			predictionId: p.id,
			attemptId: p.attemptId,
			student: p.attempt.studentName,
			assessment: p.attempt.assessment.title,
			submittedAt: p.attempt.submittedAt,
			source: p.source,
			category: p.category,
			confidence: p.confidence,
			reviewPriority: p.reviewPriority,
			priorityBand: p.priorityBand,
			explanation: p.explanation,
			alternatives: JSON.parse(p.alternatives) as string[],
			evidence: JSON.parse(p.evidence) as string[],
			recommendedAction: p.recommendedAction,
			fallbackReason: p.fallbackReason,
			review: p.feedback[0] ?? null,
			createdAt: p.createdAt,
		}));
}

/* ───────── human feedback ───────── */

export async function submitFeedback(actor: Actor, predictionId: string, input: { action: string; label?: string; notes?: string; approvedForTraining?: boolean }) {
	const p = await prisma.adaptionPrediction.findUnique({ where: { id: predictionId } });
	if (!p) throw new AppError("Prediction not found", HTTP_STATUS.NOT_FOUND);
	const actions = ["confirm", "dismiss", "correct", "technical", "note"];
	if (!actions.includes(input.action)) throw new AppError("Unknown review action.", HTTP_STATUS.BAD_REQUEST);
	let label: Label | null = null;
	if (input.action === "confirm") label = p.category as Label;
	else if (input.action === "dismiss") label = "normal_activity";
	else if (input.action === "technical") label = "technical_interruption";
	else if (input.action === "correct") {
		if (!LABELS.includes(input.label as Label)) throw new AppError("Choose a valid label.", HTTP_STATUS.BAD_REQUEST);
		label = input.label as Label;
	}
	if (input.action === "note" && !input.notes?.trim()) throw new AppError("Write a note.", HTTP_STATUS.BAD_REQUEST);
	const fb = await prisma.adaptionFeedback.create({
		data: {
			predictionId,
			attemptId: p.attemptId,
			reviewerId: actor.id,
			reviewerName: actor.name,
			action: input.action,
			label,
			notes: input.notes?.trim().slice(0, 2000) || null,
			approvedForTraining: Boolean(input.approvedForTraining && label),
		},
	});
	await audit(actor, `feedback_${input.action}`, p.attemptId, { label, approvedForTraining: fb.approvedForTraining });
	return fb;
}

/** Latest labelled review per session (the ground truth). */
async function labelledSamples() {
	const fbs = await prisma.adaptionFeedback.findMany({
		where: { label: { not: null } },
		orderBy: { createdAt: "desc" },
		include: { prediction: { select: { features: true, sessionHash: true } } },
	});
	const bySession = new Map<string, (typeof fbs)[number]>();
	for (const f of fbs) if (!bySession.has(f.prediction.sessionHash)) bySession.set(f.prediction.sessionHash, f);
	return [...bySession.values()];
}

/* ───────── datasets (Adaptive Data) ───────── */

function jsonlRow(features: string, label: Label, notes: string | null) {
	const inc = JSON.parse(features) as IncidentRecord;
	return JSON.stringify({ prompt: `${SYSTEM_PROMPT}\n\n${userPrompt(inc)}`, completion: completionFor(label, notes ?? "") });
}

export async function buildDataset(actor: Actor) {
	const settings = await getSettings();
	const samples = (await labelledSamples()).filter((f) => f.approvedForTraining);
	if (samples.length === 0) throw new AppError("No reviewed samples are approved for training yet.", HTTP_STATUS.BAD_REQUEST);
	const split = { train: [] as typeof samples, val: [] as typeof samples, test: [] as typeof samples };
	for (const s of samples) split[splitOf(s.prediction.sessionHash, settings.splitSeed)].push(s);
	const dist: Record<string, number> = {};
	for (const s of samples) dist[s.label!] = (dist[s.label!] ?? 0) + 1;
	const last = await prisma.adaptionDataset.findFirst({ orderBy: { version: "desc" } });
	const ds = await prisma.adaptionDataset.create({
		data: {
			version: (last?.version ?? 0) + 1,
			trainRows: split.train.length,
			valRows: split.val.length,
			testRows: split.test.length,
			labelDistribution: JSON.stringify(dist),
			testSessions: JSON.stringify(split.test.map((s) => s.prediction.sessionHash)),
			provenance: JSON.stringify({
				builtAt: new Date().toISOString(),
				builtBy: actor.name,
				splitSeed: settings.splitSeed,
				promptVersion: PROMPT_VERSION,
				trainFeedbackIds: split.train.map((s) => s.id),
				valFeedbackIds: split.val.map((s) => s.id),
				testFeedbackIds: split.test.map((s) => s.id),
				filters: "latest labelled review per session, approvedForTraining=true",
				privacy: "anonymized incident metadata only (no names, ids, images, audio, answers)",
			}),
			createdById: actor.id,
		},
	});
	await audit(actor, "build_dataset", ds.id, { version: ds.version, train: ds.trainRows, val: ds.valRows, test: ds.testRows });
	// Imbalance report: categories with < 10% share.
	const imbalance = LABELS.filter((l) => (dist[l] ?? 0) < samples.length * 0.1);
	return { ...ds, imbalance };
}

async function trainJsonl(datasetId: string) {
	const ds = await prisma.adaptionDataset.findUniqueOrThrow({ where: { id: datasetId } });
	const ids = (JSON.parse(ds.provenance) as { trainFeedbackIds: string[] }).trainFeedbackIds;
	const fbs = await prisma.adaptionFeedback.findMany({ where: { id: { in: ids } }, include: { prediction: { select: { features: true } } } });
	return fbs.map((f) => jsonlRow(f.prediction.features, f.label as Label, f.notes)).join("\n");
}

export async function uploadDataset(actor: Actor, id: string) {
	const ds = await prisma.adaptionDataset.findUnique({ where: { id } });
	if (!ds) throw new AppError("Dataset not found", HTTP_STATUS.NOT_FOUND);
	if (ds.trainRows === 0) throw new AppError("The training split is empty.", HTTP_STATUS.BAD_REQUEST);
	await prisma.adaptionDataset.update({ where: { id }, data: { adaptionStatus: "uploading", error: null } });
	try {
		const r = await uploadJsonlDataset(`integrityos-incidents-v${ds.version}.jsonl`, await trainJsonl(id), { prompt: "prompt", completion: "completion" });
		await audit(actor, "upload_dataset", id, { adaptionDatasetId: r.datasetId });
		return prisma.adaptionDataset.update({ where: { id }, data: { adaptionDatasetId: r.datasetId, adaptionStatus: "processing" } });
	} catch (err) {
		await prisma.adaptionDataset.update({ where: { id }, data: { adaptionStatus: "failed", error: (err as Error).message } });
		throw toHttp(err);
	}
}

export async function adaptDataset(actor: Actor, id: string, estimate: boolean) {
	const ds = await prisma.adaptionDataset.findUnique({ where: { id } });
	if (!ds?.adaptionDatasetId) throw new AppError("Upload the dataset to Adaption first.", HTTP_STATUS.BAD_REQUEST);
	try {
		const r = await apiAdapt(ds.adaptionDatasetId, { estimate, maxRows: Math.max(1, ds.trainRows), idempotencyKey: `adapt-${ds.id}` });
		if (!estimate) {
			await prisma.adaptionDataset.update({ where: { id }, data: { adaptRunId: String(r.run_id ?? ""), adaptionStatus: "processing" } });
			await audit(actor, "adapt_dataset", id, r);
		}
		return r;
	} catch (err) {
		throw toHttp(err);
	}
}

/** Polls status/evaluation; after a successful adapt run, downloads and validates rows. */
export async function refreshDataset(id: string) {
	const ds = await prisma.adaptionDataset.findUnique({ where: { id } });
	if (!ds?.adaptionDatasetId) return ds;
	const st = await datasetStatus(ds.adaptionDatasetId);
	const data: Record<string, unknown> = { adaptionStatus: st.status, error: st.error_data?.message ?? null };
	if (st.status === "succeeded") {
		try {
			data.evaluation = JSON.stringify(await datasetEvaluation(ds.adaptionDatasetId));
		} catch {
			/* evaluation may be skipped */
		}
		if (ds.adaptRunId && ds.validRows == null) {
			const text = await downloadDataset(ds.adaptionDatasetId);
			let valid = 0;
			let invalid = 0;
			for (const line of text.split("\n").filter((l) => l.trim())) {
				try {
					const row = JSON.parse(line) as { prompt?: string; completion?: string };
					if (row.prompt && parseModelOutput(row.completion ?? "")) valid++;
					else invalid++;
				} catch {
					invalid++;
				}
			}
			data.validRows = valid;
			data.invalidRows = invalid;
		}
	}
	return prisma.adaptionDataset.update({ where: { id }, data });
}

/* ───────── training (AutoScientist) ───────── */

/** Adaption's documented minimum for SFT is 1,000 effective rows. */
export const MIN_TRAIN_ROWS = 1000;

export async function startTraining(actor: Actor, datasetId: string, model?: string) {
	const ds = await prisma.adaptionDataset.findUnique({ where: { id: datasetId } });
	if (!ds?.adaptionDatasetId) throw new AppError("Upload the dataset to Adaption first.", HTTP_STATUS.BAD_REQUEST);
	if (ds.adaptionStatus !== "succeeded") throw new AppError("Wait until Adaption has finished processing the dataset.", HTTP_STATUS.CONFLICT);
	const rows = ds.validRows ?? ds.trainRows;
	if (rows < MIN_TRAIN_ROWS) {
		throw new AppError(`AutoScientist needs at least ${MIN_TRAIN_ROWS} training rows; this dataset has ${rows}. Collect more reviewed incidents.`, HTTP_STATUS.CONFLICT);
	}
	try {
		const run = await createAutoScientistRun(ds.adaptionDatasetId, `train-${ds.id}`, model);
		const job = await prisma.adaptionTrainingJob.create({
			data: { datasetId, experimentId: run.id, status: run.status, model: run.model, maxIterations: run.max_iterations ?? null, createdById: actor.id, raw: JSON.stringify(run) },
		});
		await audit(actor, "start_training", job.id, { experimentId: run.id });
		return job;
	} catch (err) {
		throw toHttp(err);
	}
}

export async function refreshJob(id: string) {
	const job = await prisma.adaptionTrainingJob.findUnique({ where: { id } });
	if (!job) return null;
	const run = await getAutoScientistRun(job.experimentId);
	return prisma.adaptionTrainingJob.update({
		where: { id },
		data: {
			status: run.status,
			model: run.model,
			bestWinRate: run.best_win_rate ?? null,
			iterations: run.iterations_completed ?? null,
			maxIterations: run.max_iterations ?? null,
			downloadable: Boolean(run.download_available),
			error: run.error ?? null,
			raw: JSON.stringify(run),
			completedAt: run.completed_at ? new Date(run.completed_at) : null,
		},
	});
}

/* ───────── benchmark & model versions ───────── */

export interface EvalItem {
	key: string;
	truth: Label;
	/** Ground truth: must a reviewer see this session? */
	violation: boolean;
	inc: IncidentRecord;
	title?: string;
	scenario?: string;
}

const SYSTEM_NAMES: Record<string, string> = { rules: "Original rules", context: "Local context engine", adaption: "Adaption workflow" };

/**
 * Runs every system on exactly the same items. "adaption" is the DEPLOYED
 * workflow: Adaption's answer, or the local fallback when a call fails. Failed
 * calls are scored (with the fallback's answer), never dropped, and the
 * fallback count is reported separately.
 */
export async function evaluate(items: EvalItem[], risk: RiskConfig, adaptionModel: string | null) {
	type Sys = { samples: Sample[]; latencies: number[]; fallbacks: number; predictions: Label[] };
	const mk = (): Sys => ({ samples: [], latencies: [], fallbacks: 0, predictions: [] });
	const systems: Record<string, Sys> = { rules: mk(), context: mk(), ...(adaptionModel ? { adaption: mk() } : {}) };
	const fallbackReasons: Record<string, number> = {};

	for (const it of items) {
		const push = (k: string, c: { category: Label; confidence: number }, ms: number) => {
			systems[k]!.samples.push({ truth: it.truth, predicted: c.category, confidence: c.confidence });
			systems[k]!.latencies.push(ms);
			systems[k]!.predictions.push(c.category);
		};
		let t = performance.now();
		const r = classifyRules(it.inc);
		push("rules", r, performance.now() - t);
		t = performance.now();
		const c = classifyContext(it.inc, risk);
		push("context", c, performance.now() - t);
		if (adaptionModel) {
			const a = await classifyWithAdaption(it.inc, risk, adaptionModel);
			push("adaption", a.classification, a.latencyMs);
			if (a.source !== "adaption") {
				systems.adaption!.fallbacks++;
				const why = a.fallbackReason ?? "unknown";
				fallbackReasons[why] = (fallbackReasons[why] ?? 0) + 1;
			}
		}
	}

	const benign = items.filter((i) => !i.violation).length;
	const violations = items.length - benign;
	const results = Object.fromEntries(
		Object.entries(systems).map(([k, v]) => {
			const sorted = [...v.latencies].sort((a, b) => a - b);
			const mean = sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length);
			const falseAlarms = items.filter((it, i) => !it.violation && isFlagged(v.predictions[i]!)).length;
			const missedViolations = items.filter((it, i) => it.violation && !isFlagged(v.predictions[i]!)).length;
			return [
				k,
				{
					name: SYSTEM_NAMES[k],
					falseAlarms,
					missedViolations,
					benignTotal: benign,
					violationTotal: violations,
					fallbacks: v.fallbacks,
					metrics: v.samples.length ? computeMetrics(v.samples) : null,
					latencyMsMean: Math.round(mean * 100) / 100,
					latencyMsP95: Math.round((sorted[Math.floor(sorted.length * 0.95)] ?? 0) * 100) / 100,
					throughputPerSec: mean > 0 ? Math.round((1000 / mean) * 10) / 10 : null,
				},
			];
		}),
	) as Record<string, { name: string; falseAlarms: number; missedViolations: number; benignTotal: number; violationTotal: number; fallbacks: number; metrics: ReturnType<typeof computeMetrics> | null; latencyMsMean: number }>;

	const perCase = items.map((it, i) => ({
		key: it.key,
		title: it.title ?? null,
		scenario: it.scenario ?? null,
		truth: it.truth,
		violation: it.violation,
		timeline: it.inc.episodes.map((e) => ({ kind: e.kind, startSec: e.startSec, durationSec: e.durationSec, detections: e.detections, severity: e.severity })),
		predictions: Object.fromEntries(Object.entries(systems).map(([k, v]) => [k, { label: v.predictions[i], flagged: isFlagged(v.predictions[i]!), correct: isFlagged(v.predictions[i]!) === it.violation }])),
	}));

	return { results, perCase, verdict: verdictText(results), fallbackReasons };
}

/** Plain-language result. Never claims an improvement the numbers don't show. */
export function verdictText(results: Record<string, { name: string; falseAlarms: number; missedViolations: number; fallbacks: number }>) {
	const lines = Object.entries(results).map(
		([k, r]) => `${r.name}: ${r.falseAlarms} false alarm${r.falseAlarms === 1 ? "" : "s"}, ${r.missedViolations} missed violation${r.missedViolations === 1 ? "" : "s"}${k === "adaption" && r.fallbacks ? ` (${r.fallbacks} answered by local fallback)` : ""}.`,
	);
	const err = (k: string) => (results[k] ? results[k]!.falseAlarms + results[k]!.missedViolations : Number.POSITIVE_INFINITY);
	const ranked = Object.keys(results).sort((a, b) => err(a) - err(b) || results[a]!.missedViolations - results[b]!.missedViolations);
	const best = ranked[0]!;
	const tied = ranked.filter((k) => err(k) === err(best) && results[k]!.missedViolations === results[best]!.missedViolations);
	let summary: string;
	if (tied.length > 1) summary = `Tie between ${tied.map((k) => results[k]!.name).join(" and ")}.`;
	else summary = `Fewest errors: ${results[best]!.name}.`;
	if (results.adaption && results.context) {
		const a = err("adaption");
		const c = err("context");
		summary += a < c ? " Adaption improved on the local engine." : a === c ? " Adaption did not change the outcome versus the local engine." : " The local engine did better than the Adaption workflow; Adaption did not improve accuracy here.";
	}
	return `${lines.join(" ")} ${summary}`;
}

export async function runBenchmark(actor: Actor, opts: { includeAdaption: boolean; maxAdaptionCalls?: number }) {
	const settings = await getSettings();
	const latest = await prisma.adaptionDataset.findFirst({ orderBy: { version: "desc" } });
	const testSet = latest ? new Set(JSON.parse(latest.testSessions) as string[]) : null;
	const all = await labelledSamples();
	// Held-out sessions only: the latest dataset's test split, else the seeded test split.
	const heldOut = all.filter((f) => (testSet ? testSet.has(f.prediction.sessionHash) : splitOf(f.prediction.sessionHash, settings.splitSeed) === "test"));
	if (heldOut.length === 0) throw new AppError("No labelled sessions in the held-out test split yet. Review more incidents first.", HTTP_STATUS.BAD_REQUEST);
	// Every system sees the same items: cap the whole set, not just Adaption.
	const test = heldOut.slice(0, Math.min(opts.maxAdaptionCalls ?? 200, 500));
	const llm = await prisma.adaptionModelVersion.findFirst({ where: { kind: "adaption-llm", status: { in: ["active", "candidate"] } }, orderBy: { createdAt: "desc" } });
	const model = opts.includeAdaption && adaptionConfigured() && llm?.modelId ? llm.modelId : null;
	const items: EvalItem[] = test.map((f) => ({ key: f.prediction.sessionHash, truth: f.label as Label, violation: isFlagged(f.label as Label), inc: JSON.parse(f.prediction.features) as IncidentRecord }));
	const ev = await evaluate(items, settings.risk, model);
	const bm = await prisma.adaptionBenchmark.create({
		data: {
			datasetVersion: latest?.version ?? null,
			testSamples: items.length,
			results: JSON.stringify({ kind: "heldout", ...ev.results, perCase: ev.perCase.map(({ timeline: _t, ...c }) => c), verdict: ev.verdict, fallbackReasons: ev.fallbackReasons, modelVersionId: llm?.id ?? null, adaptionModel: model, riskConfig: settings.risk }),
			notes: items.length < 30 ? `Small test set (n=${items.length}); metrics are not statistically reliable yet.` : null,
			createdById: actor.id,
		},
	});
	if (llm && ev.results.adaption?.metrics) await prisma.adaptionModelVersion.update({ where: { id: llm.id }, data: { metrics: JSON.stringify(ev.results.adaption.metrics), benchmarkId: bm.id } });
	await audit(actor, "run_benchmark", bm.id, { n: items.length, systems: Object.keys(ev.results) });
	return { ...bm, results: ev.results, verdict: ev.verdict };
}

/**
 * Scripted evaluation: 12 synthetic sessions labelled before testing (6 harmless
 * or technical, 6 clear violations). Same cases for every system.
 */
export function scriptedItems(): EvalItem[] {
	return SCRIPTED_CASES.map((c) => ({ key: c.id, title: c.title, scenario: c.scenario, truth: c.truth, violation: c.violation, inc: incidentForCase(c) }));
}

/** Database-free run of the scripted pilot (used by the CLI and tests). */
export async function scriptedEvaluation(risk: RiskConfig, adaptionModel: string | null) {
	return evaluate(scriptedItems(), risk, adaptionModel);
}

export async function runScriptedEvaluation(actor: Actor, opts: { includeAdaption: boolean }) {
	const settings = await getSettings();
	const llm = await prisma.adaptionModelVersion.findFirst({ where: { kind: "adaption-llm", status: { in: ["active", "candidate"] } }, orderBy: { createdAt: "desc" } });
	const model = opts.includeAdaption && adaptionConfigured() ? (llm?.modelId ?? env.ADAPTION_MODEL ?? null) : null;
	const ev = await scriptedEvaluation(settings.risk, model);
	const items = scriptedItems();
	const bm = await prisma.adaptionBenchmark.create({
		data: {
			datasetVersion: null,
			testSamples: items.length,
			results: JSON.stringify({ kind: "scripted", ...ev.results, perCase: ev.perCase, verdict: ev.verdict, fallbackReasons: ev.fallbackReasons, adaptionModel: model, riskConfig: settings.risk }),
			notes: "Scripted synthetic sessions (6 harmless/technical, 6 violations), labelled before testing. Not real student data.",
			createdById: actor.id,
		},
	});
	await audit(actor, "run_scripted_evaluation", bm.id, { systems: Object.keys(ev.results) });
	return { ...bm, results: ev.results, perCase: ev.perCase, verdict: ev.verdict, fallbackReasons: ev.fallbackReasons, adaptionModel: model };
}

/** Evaluation gate: a candidate replaces the active model only if it is at least as good on held-out data. */
export async function activateVersion(actor: Actor, versionId: string) {
	const v = await prisma.adaptionModelVersion.findUnique({ where: { id: versionId } });
	if (!v) throw new AppError("Model version not found", HTTP_STATUS.NOT_FOUND);
	if (v.status === "active") return v;
	if (v.kind === "adaption-llm") {
		const bm = v.benchmarkId ? await prisma.adaptionBenchmark.findUnique({ where: { id: v.benchmarkId } }) : null;
		if (!bm) throw new AppError("Run a benchmark that includes this model before activating it.", HTTP_STATUS.CONFLICT);
		const r = JSON.parse(bm.results) as Record<string, { metrics: { macroF1: number; falsePositiveRate: number | null; n: number } | null }>;
		const cand = r.adaption?.metrics;
		const ctx = r.context?.metrics;
		if (!cand || cand.n < 20) throw new AppError(`The benchmark needs at least 20 held-out samples for this model (has ${cand?.n ?? 0}).`, HTTP_STATUS.CONFLICT);
		if (ctx && (cand.macroF1 < ctx.macroF1 || (cand.falsePositiveRate ?? 1) > (ctx.falsePositiveRate ?? 1) + 0.02)) {
			throw new AppError(
				`Gate failed: macro-F1 ${cand.macroF1} vs local ${ctx.macroF1}, false-positive rate ${cand.falsePositiveRate} vs ${ctx.falsePositiveRate}. The local engine stays active.`,
				HTTP_STATUS.CONFLICT,
			);
		}
	}
	await prisma.$transaction([
		prisma.adaptionModelVersion.updateMany({ where: { status: "active" }, data: { status: "retired" } }),
		prisma.adaptionModelVersion.update({ where: { id: versionId }, data: { status: "active", activatedAt: new Date() } }),
	]);
	await audit(actor, "activate_model", versionId, { name: v.name });
	return prisma.adaptionModelVersion.findUnique({ where: { id: versionId } });
}

/** Rollback: re-activate the most recently retired version. */
export async function rollback(actor: Actor) {
	const prev = await prisma.adaptionModelVersion.findFirst({ where: { status: "retired" }, orderBy: { activatedAt: "desc" } });
	if (!prev) throw new AppError("There is no previous version to roll back to.", HTTP_STATUS.CONFLICT);
	await prisma.$transaction([
		prisma.adaptionModelVersion.updateMany({ where: { status: "active" }, data: { status: "retired" } }),
		prisma.adaptionModelVersion.update({ where: { id: prev.id }, data: { status: "active", activatedAt: new Date() } }),
	]);
	await audit(actor, "rollback_model", prev.id, { name: prev.name });
	return prev;
}

/* ───────── dashboard ───────── */

let connCache: { at: number; value: { configured: boolean; ok: boolean; latencyMs: number | null; models: string[]; error: string | null } } | null = null;

export async function connectionStatus(force = false) {
	if (!force && connCache && Date.now() - connCache.at < 60000) return connCache.value;
	let value;
	if (!adaptionConfigured()) value = { configured: false, ok: false, latencyMs: null, models: [], error: "ADAPTION_API_KEY is not set on the server." };
	else {
		const t = Date.now();
		try {
			const m = await listModels();
			value = { configured: true, ok: true, latencyMs: Date.now() - t, models: m.data.map((x) => x.id), error: null };
		} catch (err) {
			value = { configured: true, ok: false, latencyMs: Date.now() - t, models: [], error: (err as Error).message };
		}
	}
	connCache = { at: Date.now(), value };
	return value;
}

export async function dashboard() {
	const since = new Date(Date.now() - 7 * 86400000);
	const active = await activeVersion();
	const primary = active?.kind === "adaption-llm" ? "adaption" : "context";
	const [connection, settings, predCount, analyzedSessions, dist, fbs, calls, datasets, jobs, versions, benchmarks] = await Promise.all([
		connectionStatus(),
		getSettings(),
		prisma.adaptionPrediction.count(),
		prisma.adaptionPrediction.groupBy({ by: ["attemptId"], where: { source: primary } }).then((r) => r.length),
		prisma.adaptionPrediction.groupBy({ by: ["category"], where: { source: primary }, _count: { _all: true } }),
		prisma.adaptionFeedback.findMany({ select: { action: true, label: true, approvedForTraining: true, prediction: { select: { category: true, source: true } } } }),
		prisma.adaptionApiCall.findMany({ where: { createdAt: { gte: since } }, select: { ok: true, latencyMs: true, endpoint: true } }),
		prisma.adaptionDataset.findMany({ orderBy: { version: "desc" }, take: 10 }),
		prisma.adaptionTrainingJob.findMany({ orderBy: { createdAt: "desc" }, take: 10 }),
		prisma.adaptionModelVersion.findMany({ orderBy: { createdAt: "desc" } }),
		prisma.adaptionBenchmark.findMany({ orderBy: { createdAt: "desc" }, take: 20 }),
	]);
	const lat = calls.map((c) => c.latencyMs).sort((a, b) => a - b);
	const parsedBenchmarks = benchmarks.map((b) => ({ ...b, results: JSON.parse(b.results) as Record<string, unknown> }));
	// Observed false-positive rate from human review of the primary system:
	// flagged predictions that reviewers dismissed or marked technical.
	const reviewedFlagged = fbs.filter((f) => f.label && f.prediction.source === primary && isFlagged(f.prediction.category as Label));
	const fpObserved = reviewedFlagged.length ? reviewedFlagged.filter((f) => !isFlagged(f.label as Label)).length / reviewedFlagged.length : null;
	return {
		connection,
		activeVersion: active,
		primarySource: primary,
		settings,
		totals: { predictions: predCount, sessionsAnalyzed: analyzedSessions, feedback: fbs.length, approvedForTraining: fbs.filter((f) => f.approvedForTraining).length },
		distribution: Object.fromEntries(dist.map((d) => [d.category, d._count._all])),
		feedbackByAction: fbs.reduce<Record<string, number>>((a, f) => ((a[f.action] = (a[f.action] ?? 0) + 1), a), {}),
		observedFalsePositiveRate: fpObserved == null ? null : Math.round(fpObserved * 1000) / 1000,
		reviewedFlaggedCount: reviewedFlagged.length,
		api: {
			calls7d: calls.length,
			errorRate: calls.length ? Math.round((calls.filter((c) => !c.ok).length / calls.length) * 1000) / 1000 : null,
			latencyMsAvg: lat.length ? Math.round(lat.reduce((a, b) => a + b, 0) / lat.length) : null,
			latencyMsP95: lat.length ? lat[Math.floor(lat.length * 0.95)] : null,
			byEndpoint: calls.reduce<Record<string, number>>((a, c) => ((a[c.endpoint] = (a[c.endpoint] ?? 0) + 1), a), {}),
		},
		datasets,
		jobs,
		versions,
		// Held-out benchmarks and the scripted pilot are different evaluations: never mix them in one table.
		benchmarks: parsedBenchmarks.filter((b) => b.results.kind !== "scripted").slice(0, 5),
		scriptedPilot: parsedBenchmarks.find((b) => b.results.kind === "scripted") ?? null,
		scriptedCases: SCRIPTED_CASES.map(({ events: _e, ...c }) => c),
		minTrainRows: MIN_TRAIN_ROWS,
	};
}

/* ───────── reports ───────── */

export async function sessionReport(attemptId: string) {
	const a = await prisma.assessmentAttempt.findUnique({
		where: { id: attemptId },
		select: { id: true, startedAt: true, submittedAt: true, assessment: { select: { title: true, duration: true } } },
	});
	if (!a) throw new AppError("Attempt not found", HTTP_STATUS.NOT_FOUND);
	const [inc, preds, fbs] = await Promise.all([
		incidentForAttempt(attemptId),
		prisma.adaptionPrediction.findMany({ where: { attemptId }, orderBy: { createdAt: "desc" } }),
		prisma.adaptionFeedback.findMany({ where: { attemptId }, orderBy: { createdAt: "asc" } }),
	]);
	const latestBySource = new Map<string, (typeof preds)[number]>();
	for (const p of preds) if (!latestBySource.has(p.source)) latestBySource.set(p.source, p);
	const finalReview = [...fbs].reverse().find((f) => f.label);
	return {
		reportVersion: 1,
		generatedAt: new Date().toISOString(),
		notice: "Review-priority scores indicate where a human should look first. They are not findings of misconduct, and no automated decision has been made.",
		session: { assessment: a.assessment.title, durationMin: a.assessment.duration, startedAt: a.startedAt, submittedAt: a.submittedAt, sessionRef: inc.session },
		timeline: inc.episodes,
		corroborations: inc.corroborations,
		classifications: [...latestBySource.values()].map((p) => ({
			system: p.source,
			category: p.category,
			confidence: p.confidence,
			reviewPriority: p.reviewPriority,
			priorityBand: p.priorityBand,
			explanation: p.explanation,
			alternatives: JSON.parse(p.alternatives),
			evidence: JSON.parse(p.evidence),
			recommendedAction: p.recommendedAction,
			at: p.createdAt,
		})),
		administratorFeedback: fbs.map((f) => ({ action: f.action, label: f.label, notes: f.notes, reviewer: f.reviewerName, at: f.createdAt })),
		finalReviewStatus: finalReview ? { label: finalReview.label, reviewer: finalReview.reviewerName, at: finalReview.createdAt } : "pending human review",
	};
}

/* ───────── background: poll Adaption jobs, enforce retention ───────── */

let timer: ReturnType<typeof setInterval> | null = null;
export function startAdaptionPoller(intervalMs = 60000) {
	if (timer) return;
	timer = setInterval(async () => {
		try {
			if (adaptionConfigured()) {
				for (const d of await prisma.adaptionDataset.findMany({ where: { adaptionStatus: { in: ["processing", "pending", "running"] } }, take: 5 })) {
					await refreshDataset(d.id).catch(() => {});
				}
				for (const j of await prisma.adaptionTrainingJob.findMany({ where: { status: { in: ["pending", "running"] } }, take: 5 })) {
					await refreshJob(j.id).catch(() => {});
				}
			}
			const s = await getSettings();
			await prisma.adaptionPrediction.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - s.retentionDays * 86400000) }, feedback: { none: {} } } });
			await prisma.adaptionApiCall.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 90 * 86400000) } } });
		} catch (err) {
			console.warn("[Adaption] poller:", (err as Error).message);
		}
	}, intervalMs);
}

function toHttp(err: unknown) {
	if (err instanceof AppError) return err;
	if (err instanceof AdaptionError) return new AppError(err.message, err.status === 429 ? HTTP_STATUS.TOO_MANY_REQUESTS : HTTP_STATUS.SERVICE_UNAVAILABLE);
	return new AppError((err as Error).message || "Adaption request failed", HTTP_STATUS.SERVICE_UNAVAILABLE);
}
