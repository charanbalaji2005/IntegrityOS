import { type IRouter, type NextFunction, type Request, type Response, Router } from "express";
import { z } from "zod";
import { HTTP_STATUS } from "@/constants/http-status";
import { prisma } from "@/database";
import { getAuthUser, requireAuth, requireRole } from "@/middleware/auth-middleware";
import { AppError } from "@/utils/app-error";
import { sendSuccess } from "@/utils/response";
import * as svc from "./adaption-service";
import { LABELS } from "./incidents";
import { reportPdf } from "./report-pdf";

/** Mounted at /api/adaption. Administrators only (RBAC); inputs validated with zod. */
const router: IRouter = Router();
router.use(requireAuth, requireRole("admin"));

const wrap = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => fn(req, res).catch(next);
const actor = (req: Request): svc.Actor => {
	const u = getAuthUser(req);
	return { id: u.id, name: u.name, role: u.role };
};
function body<T>(schema: z.ZodType<T>, req: Request): T {
	const r = schema.safeParse(req.body ?? {});
	if (!r.success) throw new AppError(r.error.issues.map((i) => i.message).join("; "), HTTP_STATUS.BAD_REQUEST);
	return r.data;
}
const p = (req: Request, k: string) => String(req.params[k] ?? "");

router.get("/dashboard", wrap(async (_req, res) => sendSuccess(res, await svc.dashboard())));
router.post("/connection/test", wrap(async (_req, res) => sendSuccess(res, await svc.connectionStatus(true))));

router.get(
	"/incidents",
	wrap(async (req, res) => {
		const q = req.query as Record<string, string | undefined>;
		sendSuccess(res, await svc.listIncidents({ band: q.band, reviewed: q.reviewed, limit: q.limit ? Number(q.limit) : undefined }));
	}),
);
router.post("/attempts/:attemptId/analyze", wrap(async (req, res) => sendSuccess(res, await svc.analyzeAttempt(p(req, "attemptId")), "Analyzed")));
router.post(
	"/analyze-recent",
	wrap(async (req, res) => {
		const { limit } = body(z.object({ limit: z.number().int().min(1).max(100).default(25) }), req);
		const attempts = await prisma.assessmentAttempt.findMany({ where: { status: { in: ["submitted", "graded"] } }, orderBy: { submittedAt: "desc" }, take: limit, select: { id: true } });
		let analyzed = 0;
		for (const a of attempts) {
			await svc.analyzeAttempt(a.id);
			analyzed++;
		}
		sendSuccess(res, { analyzed }, `Analyzed ${analyzed} sessions`);
	}),
);

router.post(
	"/predictions/:predictionId/feedback",
	wrap(async (req, res) => {
		const b = body(
			z.object({
				action: z.enum(["confirm", "dismiss", "correct", "technical", "note"]),
				label: z.enum(LABELS).optional(),
				notes: z.string().max(2000).optional(),
				approvedForTraining: z.boolean().optional(),
			}),
			req,
		);
		sendSuccess(res, await svc.submitFeedback(actor(req), p(req, "predictionId"), b), "Review saved", HTTP_STATUS.CREATED);
	}),
);

router.post("/datasets", wrap(async (req, res) => sendSuccess(res, await svc.buildDataset(actor(req)), "Dataset built", HTTP_STATUS.CREATED)));
router.post("/datasets/:id/upload", wrap(async (req, res) => sendSuccess(res, await svc.uploadDataset(actor(req), p(req, "id")), "Uploaded to Adaption")));
router.post(
	"/datasets/:id/adapt",
	wrap(async (req, res) => {
		const { estimate } = body(z.object({ estimate: z.boolean().default(true) }), req);
		sendSuccess(res, await svc.adaptDataset(actor(req), p(req, "id"), estimate), estimate ? "Credit estimate" : "Adaptive Data run started");
	}),
);
router.post("/datasets/:id/refresh", wrap(async (req, res) => sendSuccess(res, await svc.refreshDataset(p(req, "id")))));
router.post(
	"/datasets/:id/train",
	wrap(async (req, res) => {
		const { model } = body(z.object({ model: z.string().max(128).optional() }), req);
		sendSuccess(res, await svc.startTraining(actor(req), p(req, "id"), model), "AutoScientist run started", HTTP_STATUS.CREATED);
	}),
);
router.post("/jobs/:id/refresh", wrap(async (req, res) => sendSuccess(res, await svc.refreshJob(p(req, "id")))));

router.post(
	"/benchmark",
	wrap(async (req, res) => {
		const b = body(z.object({ includeAdaption: z.boolean().default(true), maxAdaptionCalls: z.number().int().min(1).max(500).optional() }), req);
		sendSuccess(res, await svc.runBenchmark(actor(req), b), "Benchmark complete", HTTP_STATUS.CREATED);
	}),
);
router.post(
	"/scripted-evaluation",
	wrap(async (req, res) => {
		const b = body(z.object({ includeAdaption: z.boolean().default(true) }), req);
		sendSuccess(res, await svc.runScriptedEvaluation(actor(req), b), "Scripted pilot complete", HTTP_STATUS.CREATED);
	}),
);
router.post("/versions/:id/activate", wrap(async (req, res) => sendSuccess(res, await svc.activateVersion(actor(req), p(req, "id")), "Activated")));
router.post("/versions/rollback", wrap(async (req, res) => sendSuccess(res, await svc.rollback(actor(req)), "Rolled back")));

const riskSchema = z
	.object({
		weights: z.record(z.string(), z.number().min(0).max(100)),
		repeatFactor: z.number().min(0).max(1),
		corroborationBonus: z.number().min(0).max(50),
		technicalDiscount: z.number().min(0).max(0.5),
		bands: z.object({ moderate: z.number(), elevated: z.number(), high: z.number() }),
		minConfidence: z.number().min(0).max(1),
	})
	.partial();
router.put(
	"/settings",
	wrap(async (req, res) => {
		const b = body(
			z.object({
				liveClassification: z.boolean().optional(),
				analyzeOnSubmit: z.boolean().optional(),
				retentionDays: z.number().int().min(7).max(3650).optional(),
				risk: riskSchema.optional(),
			}),
			req,
		);
		const current = await svc.getSettings();
		sendSuccess(
			res,
			await svc.updateSettings(actor(req), {
				...b,
				risk: b.risk ? { ...current.risk, ...b.risk, weights: { ...current.risk.weights, ...b.risk.weights }, bands: { ...current.risk.bands, ...b.risk.bands } } : current.risk,
			} as Partial<svc.AdaptionSettings>),
			"Settings saved",
		);
	}),
);

router.get("/attempts/:attemptId/report.json", wrap(async (req, res) => sendSuccess(res, await svc.sessionReport(p(req, "attemptId")))));
router.get(
	"/attempts/:attemptId/report.pdf",
	wrap(async (req, res) => {
		const pdf = await reportPdf(await svc.sessionReport(p(req, "attemptId")));
		res.setHeader("Content-Type", "application/pdf");
		res.setHeader("Content-Disposition", `attachment; filename="integrity-report-${p(req, "attemptId").slice(0, 8)}.pdf"`);
		res.end(Buffer.from(pdf));
	}),
);

export { router as adaptionRouter };
