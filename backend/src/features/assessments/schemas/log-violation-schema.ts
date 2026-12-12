import { z } from "zod";

const optionalText = (max: number) =>
	z
		.string()
		.trim()
		.max(max)
		.optional()
		.nullable()
		.transform((v) => v || undefined);

/**
 * Body of POST /api/assessments/attempts/:attemptId/violation.
 *
 * `occurredAt` is the client-side time (epoch ms or ISO string) at which the
 * warning was raised. Browser agents queue warnings in a durable outbox and
 * may deliver them late (after a network drop or page reload), so the server
 * stores the real event time and uses (attemptId, type, occurredAt) to make
 * re-deliveries idempotent.
 */
export const logViolationSchema = z.object({
	type: z
		.string()
		.trim()
		.min(1, "Violation type is required.")
		.max(64)
		.regex(/^[A-Za-z0-9_-]+$/, "Invalid violation type."),
	severity: z.enum(["low", "medium", "high", "critical"]).optional(),
	description: optionalText(1000),
	occurredAt: z
		.union([z.number().finite().positive(), z.string().trim().min(1).max(40)])
		.optional(),
	evidence: optionalText(2_000_000),
	browser: optionalText(200),
	os: optionalText(200),
	network: optionalText(100),
	latency: z.coerce.number().int().min(0).max(600_000).optional(),
	device: optionalText(200),
});

export type LogViolationInput = z.infer<typeof logViolationSchema>;

/** Parses `occurredAt`; returns null when missing or not a valid date. */
export function parseOccurredAt(value: LogViolationInput["occurredAt"]): Date | null {
	if (value === undefined) return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}
