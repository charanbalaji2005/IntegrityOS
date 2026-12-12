import { createHash } from "node:crypto";
import { env } from "../../config/env";
import { prisma } from "../../database";

/**
 * Adaption Labs REST client (https://docs.adaptionlabs.ai/api).
 *
 * Only endpoints and fields confirmed in the official docs are used. There is no
 * official Node SDK, so this mirrors the Python SDK's documented behaviour:
 * Bearer auth, 2 retries with exponential backoff on connection errors, 408, 409,
 * 429 and >=500, and a per-request timeout. Every call is recorded (endpoint,
 * status, latency) for the usage panel; request bodies are never logged.
 */

export class AdaptionError extends Error {
	constructor(
		message: string,
		readonly status: number | null,
		readonly retryable: boolean,
	) {
		super(message);
		this.name = "AdaptionError";
	}
}

export const adaptionConfigured = () => Boolean(env.ADAPTION_API_KEY);

const RETRY_STATUSES = new Set([408, 409, 429]);
const MAX_RETRIES = 2;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function record(endpoint: string, method: string, status: number | null, ok: boolean, latencyMs: number, error?: string) {
	try {
		await prisma.adaptionApiCall.create({ data: { endpoint, method, status, ok, latencyMs, error: error?.slice(0, 300) } });
	} catch {
		/* usage logging must never break a request */
	}
}

/** Strips ids from paths so usage groups by endpoint, e.g. /datasets/{id}/status. */
function endpointTemplate(path: string) {
	return path.replace(/\/[0-9a-f-]{16,}|\/[A-Za-z0-9_-]{20,}/g, "/{id}").split("?")[0]!;
}

export async function adaptionRequest<T>(
	method: "GET" | "POST" | "DELETE",
	path: string,
	body?: unknown,
	opts: { timeoutMs?: number; raw?: boolean } = {},
): Promise<T> {
	if (!env.ADAPTION_API_KEY) throw new AdaptionError("ADAPTION_API_KEY is not configured.", null, false);
	const url = `${env.ADAPTION_BASE_URL.replace(/\/$/, "")}/api/v1${path}`;
	const endpoint = endpointTemplate(path);
	let lastErr: AdaptionError | null = null;

	for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
		if (attempt > 0) await sleep(Math.min(8000, 500 * 2 ** attempt + Math.random() * 250));
		const ctrl = new AbortController();
		const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? env.ADAPTION_TIMEOUT_MS);
		const started = Date.now();
		try {
			const res = await fetch(url, {
				method,
				headers: {
					Authorization: `Bearer ${env.ADAPTION_API_KEY}`,
					...(body !== undefined ? { "Content-Type": "application/json" } : {}),
				},
				body: body !== undefined ? JSON.stringify(body) : undefined,
				signal: ctrl.signal,
			});
			const latency = Date.now() - started;
			if (res.ok) {
				await record(endpoint, method, res.status, true, latency);
				if (opts.raw) return (await res.text()) as T;
				const text = await res.text();
				return (text ? JSON.parse(text) : {}) as T;
			}
			const detail = (await res.text().catch(() => "")).slice(0, 300);
			const retryable = RETRY_STATUSES.has(res.status) || res.status >= 500;
			await record(endpoint, method, res.status, false, latency, detail);
			lastErr = new AdaptionError(
				res.status === 401 || res.status === 403
					? "Adaption rejected the API key."
					: res.status === 429
						? "Adaption rate limit reached."
						: `Adaption API error ${res.status}${detail ? `: ${detail}` : ""}`,
				res.status,
				retryable,
			);
			if (!retryable) throw lastErr;
			// Honour Retry-After when the API sends one.
			const ra = Number(res.headers.get("retry-after"));
			if (ra > 0 && ra < 30) await sleep(ra * 1000);
		} catch (err) {
			if (err instanceof AdaptionError && !err.retryable) throw err;
			if (!(err instanceof AdaptionError)) {
				const aborted = (err as Error).name === "AbortError";
				await record(endpoint, method, null, false, Date.now() - started, aborted ? "timeout" : (err as Error).message);
				lastErr = new AdaptionError(aborted ? "Adaption request timed out." : `Adaption unreachable: ${(err as Error).message}`, null, true);
			}
		} finally {
			clearTimeout(timer);
		}
	}
	throw lastErr ?? new AdaptionError("Adaption request failed.", null, true);
}

/* ───────── Typed wrappers for documented endpoints ───────── */

export interface ModelList {
	object: "list";
	data: { id: string; created: number; owned_by: string; display_name?: string; shutdown_date?: string | null }[];
}
export const listModels = () => adaptionRequest<ModelList>("GET", "/models");

export interface ChatCompletion {
	id: string;
	model: string;
	choices: { index: number; finish_reason: string; message: { role: string; content: string | null; refusal?: string | null } }[];
	usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}
export function chatCompletion(body: {
	model: string;
	messages: { role: "system" | "user" | "assistant"; content: string }[];
	response_format?: { type: "json_object" } | { type: "json_schema"; json_schema: unknown };
	temperature?: number;
	max_completion_tokens?: number;
	seed?: number;
	/** Documented values: none … max. Reasoning models spend completion tokens on this. */
	reasoning_effort?: "none" | "low" | "medium" | "high";
}) {
	return adaptionRequest<ChatCompletion>("POST", "/chat/completions", body);
}

/**
 * Upload a JSONL file as a dataset (documented flow): POST /datasets with
 * source {name, file_format, processing_mode, column_mapping} → PUT bytes to
 * upload_instructions.url → POST /datasets/{id}/upload/complete {file_size_bytes, sha256}.
 */
export async function uploadJsonlDataset(name: string, jsonl: string, columnMapping: { prompt: string; completion: string }) {
	const created = await adaptionRequest<{ dataset_id: string; status: string; upload_instructions?: { url: string; method: string; s3_key: string } }>(
		"POST",
		"/datasets",
		{ source: { name, file_format: "jsonl", processing_mode: "raw", column_mapping: columnMapping } },
	);
	if (!created.upload_instructions?.url) throw new AdaptionError("Adaption did not return upload instructions.", null, false);
	const bytes = Buffer.from(jsonl, "utf8");
	const started = Date.now();
	const put = await fetch(created.upload_instructions.url, { method: created.upload_instructions.method || "PUT", body: bytes });
	await record("PUT presigned-upload", "PUT", put.status, put.ok, Date.now() - started);
	if (!put.ok) throw new AdaptionError(`Dataset upload failed (HTTP ${put.status}).`, put.status, false);
	const done = await adaptionRequest<{ dataset_id: string; status: string }>("POST", `/datasets/${created.dataset_id}/upload/complete`, {
		file_size_bytes: bytes.length,
		sha256: createHash("sha256").update(bytes).digest("hex"),
	});
	return { datasetId: done.dataset_id ?? created.dataset_id, status: done.status ?? created.status };
}

export interface DatasetStatus {
	dataset_id: string;
	status: "pending" | "running" | "awaiting_input" | "succeeded" | "failed" | string;
	row_count: number | null;
	progress: { percent: number; processed_rows: number; total_rows: number } | null;
	error_data?: { message: string; code: string; level: string } | null;
}
export const datasetStatus = (id: string) => adaptionRequest<DatasetStatus>("GET", `/datasets/${id}/status`);

/** Adaptive Data run with near-duplicate removal; `estimate: true` returns a credit quote only. */
export function adaptDataset(id: string, opts: { estimate: boolean; maxRows: number; idempotencyKey: string }) {
	return adaptionRequest<Record<string, unknown>>("POST", `/datasets/${id}/adapt`, {
		column_mapping: { prompt: "prompt", completion: "completion" },
		recipe_specification: { recipes: { deduplication: true, prompt_rephrase: false, reasoning_traces: false } },
		job_specification: { max_rows: opts.maxRows, idempotency_key: opts.idempotencyKey },
		estimate: opts.estimate,
	});
}

export const datasetEvaluation = (id: string) => adaptionRequest<Record<string, unknown>>("GET", `/datasets/${id}/evaluation`);
export const downloadDataset = (id: string) => adaptionRequest<string>("GET", `/datasets/${id}/download?file_format=jsonl`, undefined, { raw: true, timeoutMs: 90000 });

export interface AutoScientistRun {
	id: string;
	dataset_id: string;
	model: string | null;
	status: "pending" | "running" | "succeeded" | "failed" | "cancelled" | string;
	iterations_completed?: number;
	max_iterations?: number;
	best_win_rate?: number | null;
	download_available?: boolean;
	completed_at?: string | null;
	error?: string;
}
export function createAutoScientistRun(datasetId: string, idempotencyKey: string, model?: string) {
	return adaptionRequest<AutoScientistRun>("POST", "/autoscientist", {
		dataset_id: datasetId,
		training_method: "instruction",
		data_format: "instruction",
		column_mapping: { prompt: "prompt", completion: "completion" },
		idempotency_key: idempotencyKey,
		...(model ? { model } : {}),
	});
}
export const getAutoScientistRun = (id: string) => adaptionRequest<AutoScientistRun>("GET", `/autoscientist/${id}`);
export const cancelAutoScientistRun = (id: string) => adaptionRequest<AutoScientistRun>("POST", `/autoscientist/${id}/cancel`, {});
