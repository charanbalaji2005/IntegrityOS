import { type IRouter, type NextFunction, type Request, type Response, Router } from "express";
import multer from "multer";
import { HTTP_STATUS } from "@/constants/http-status";
import { rateLimiter, requireAuth, requireRole } from "@/middleware/auth-middleware";
import { AppError } from "@/utils/app-error";
import * as c from "../controllers/voice-viva-controller";

type Handler = (req: Request, res: Response) => Promise<void>;
const wrap = (fn: Handler) => (req: Request, res: Response, next: NextFunction) => {
	fn(req, res).catch(next);
};

// One utterance is a few seconds of opus audio; 8 MB is ~10 minutes, far above need.
const upload = multer({
	storage: multer.memoryStorage(),
	limits: { fileSize: 8 * 1024 * 1024, files: 1 },
});
function audioFile(req: Request, res: Response, next: NextFunction) {
	upload.single("audio")(req, res, (err: unknown) => {
		if (!err) return next();
		if (err instanceof multer.MulterError)
			return next(new AppError("Audio clip is too large.", HTTP_STATUS.BAD_REQUEST));
		next(err);
	});
}

const turnLimiter = rateLimiter({
	windowMs: 60_000,
	maxRequests: 30,
	message: "Too many answers too quickly.",
});
const sttLimiter = rateLimiter({
	windowMs: 60_000,
	maxRequests: 40,
	message: "Too many audio clips too quickly.",
});
const createLimiter = rateLimiter({
	windowMs: 60 * 60_000,
	maxRequests: 20,
	message: "Voice viva limit reached. Try again later.",
});

const router: IRouter = Router();

router.get("/status", wrap(c.status));
router.use(requireAuth);

// Faculty review + analytics (sessions linked to the faculty's own assessments).
router.get("/faculty/sessions", requireRole("faculty", "admin"), wrap(c.facultyList));
router.get("/faculty/analytics", requireRole("faculty", "admin"), wrap(c.facultyAnalytics));
router.post("/faculty/sessions/:id/review", requireRole("faculty", "admin"), wrap(c.facultyReview));

// Faculty-assigned voice assessments
router.get("/faculty/assessments", requireRole("faculty", "admin"), wrap(c.assessmentsList));
router.post("/faculty/assessments", requireRole("faculty", "admin"), wrap(c.assessmentsCreate));
router.patch(
	"/faculty/assessments/:id",
	requireRole("faculty", "admin"),
	wrap(c.assessmentsPublish),
);
router.delete(
	"/faculty/assessments/:id",
	requireRole("faculty", "admin"),
	wrap(c.assessmentsDelete),
);

// Students
router.get("/assigned", requireRole("user"), wrap(c.assigned));
router.get("/my-submissions", requireRole("user"), wrap(c.mySubmissions));
router.get("/sessions", requireRole("user"), wrap(c.listMine));
router.post("/sessions", requireRole("user"), createLimiter, wrap(c.create));
router.post("/sessions/:id/start", requireRole("user"), turnLimiter, wrap(c.start));
router.post(
	"/sessions/:id/transcribe",
	requireRole("user"),
	sttLimiter,
	audioFile,
	wrap(c.transcribe),
);
router.post("/sessions/:id/turn", requireRole("user"), turnLimiter, wrap(c.turn));
const ttsLimiter = rateLimiter({
	windowMs: 60_000,
	maxRequests: 60,
	message: "Too many speech requests.",
});
router.get("/sessions/:id/turns/:index/audio", requireRole("user"), ttsLimiter, wrap(c.speak));
router.post("/sessions/:id/end", requireRole("user"), wrap(c.end));

// Shared (ownership / reviewer checks happen in the service)
router.get("/sessions/:id", wrap(c.get));
router.delete("/sessions/:id/transcript", wrap(c.deleteTranscript));

export { router as voiceVivaRouter };
