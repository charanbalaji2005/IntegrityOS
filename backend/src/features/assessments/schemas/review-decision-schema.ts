import { z } from "zod";

/** Body of POST /api/assessments/attempts/:attemptId/review-decision. */
export const reviewDecisionSchema = z.object({
	decision: z.enum(["allow_retake", "deny_retake"], {
		message: 'decision must be "allow_retake" or "deny_retake".',
	}),
	note: z
		.string()
		.trim()
		.max(500)
		.optional()
		.transform((v) => v || undefined),
});

export type ReviewDecisionInput = z.infer<typeof reviewDecisionSchema>;
