import type { Request, Response } from "express";
import { z } from "zod";
import { HTTP_STATUS } from "@/constants/http-status";
import { getAuthUser } from "@/middleware/auth-middleware";
import { AppError } from "@/utils/app-error";
import { sendSuccess } from "@/utils/response";
import { voiceProviderStatus } from "../services/speech-provider";
import { SPOKEN_LANGUAGES, vivaConfigSchema } from "../services/viva-policy";
import * as va from "../services/voice-assessment-service";
import * as svc from "../services/voice-session-service";

function parse<T>(schema: z.ZodType<T>, data: unknown): T {
	const r = schema.safeParse(data);
	if (!r.success)
		throw new AppError(r.error.issues[0]?.message ?? "Invalid request", HTTP_STATUS.BAD_REQUEST);
	return r.data;
}

const idParam = z.object({ id: z.string().min(1).max(64) });

const createSchema = z.object({
	source: z.discriminatedUnion("type", [
		z.object({ type: z.literal("submission"), submissionId: z.string().min(1).max(64) }),
		z.object({ type: z.literal("assessment"), voiceAssessmentId: z.string().min(1).max(64) }),
		z.object({
			type: z.literal("custom"),
			subject: z.string().trim().min(3, "Enter a subject or topic").max(4000),
			code: z.string().max(30000).optional(),
			programmingLanguage: z.string().max(30).optional(),
		}),
	]),
	spokenLanguage: z.enum(SPOKEN_LANGUAGES).default("en"),
	config: vivaConfigSchema.partial().default({}),
	consent: z.boolean(),
});

const turnSchema = z.object({
	text: z.string().trim().min(1, "Answer is empty").max(4000),
	inputMode: z.enum(["voice", "voice_edited", "text"]).default("text"),
	language: z.string().max(10).nullish(),
});

const reviewSchema = z.object({
	decision: z.enum(["approve", "correct"]),
	facultyScore: z.coerce.number().min(0).max(100).nullish(),
	notes: z.string().max(2000).optional(),
});

const user = (req: Request) => getAuthUser(req) as svc.AuthUser;

export async function status(_req: Request, res: Response) {
	sendSuccess(res, await voiceProviderStatus());
}
export async function mySubmissions(req: Request, res: Response) {
	sendSuccess(res, await svc.listMyCodeSubmissions(user(req)));
}
export async function create(req: Request, res: Response) {
	sendSuccess(
		res,
		await svc.createSession(user(req), parse(createSchema, req.body)),
		"Created",
		201,
	);
}
export async function listMine(req: Request, res: Response) {
	sendSuccess(res, await svc.listMySessions(user(req)));
}
export async function get(req: Request, res: Response) {
	sendSuccess(res, await svc.getSession(user(req), parse(idParam, req.params).id));
}
export async function start(req: Request, res: Response) {
	sendSuccess(res, await svc.startSession(user(req), parse(idParam, req.params).id));
}
export async function turn(req: Request, res: Response) {
	sendSuccess(
		res,
		await svc.submitTurn(user(req), parse(idParam, req.params).id, parse(turnSchema, req.body)),
	);
}
export async function transcribe(req: Request, res: Response) {
	const file = req.file;
	if (!file?.buffer?.length) throw new AppError("No audio received", HTTP_STATUS.BAD_REQUEST);
	if (!/^audio\/|^video\/webm/.test(file.mimetype))
		throw new AppError("Unsupported audio format", HTTP_STATUS.BAD_REQUEST);
	const language =
		typeof req.body?.language === "string" ? req.body.language.slice(0, 5) : undefined;
	sendSuccess(
		res,
		await svc.transcribeForSession(
			user(req),
			parse(idParam, req.params).id,
			file.buffer,
			file.mimetype,
			language,
		),
	);
}
export async function end(req: Request, res: Response) {
	sendSuccess(res, await svc.endSession(user(req), parse(idParam, req.params).id));
}
export async function deleteTranscript(req: Request, res: Response) {
	sendSuccess(res, await svc.deleteTranscript(user(req), parse(idParam, req.params).id));
}
export async function facultyList(req: Request, res: Response) {
	const reviewStatus =
		typeof req.query.reviewStatus === "string" ? req.query.reviewStatus : undefined;
	sendSuccess(res, await svc.listFacultySessions(user(req), reviewStatus));
}
export async function facultyReview(req: Request, res: Response) {
	sendSuccess(
		res,
		await svc.reviewSession(
			user(req),
			parse(idParam, req.params).id,
			parse(reviewSchema, req.body),
		),
	);
}
export async function facultyAnalytics(req: Request, res: Response) {
	sendSuccess(res, await svc.facultyAnalytics(user(req)));
}
export async function speak(req: Request, res: Response) {
	const { id } = parse(idParam, req.params);
	const index = parse(z.coerce.number().int().min(0).max(10000), req.params.index);
	const part = parse(z.coerce.number().int().min(0).max(50).default(0), req.query.part);
	const voice = typeof req.query.voice === "string" ? req.query.voice.slice(0, 20) : "";
	const out = await svc.speakTurn(user(req), id, index, part, voice);
	res.setHeader("Content-Type", "audio/wav");
	res.setHeader("X-Tts-Parts", String(out.parts));
	res.setHeader("Access-Control-Expose-Headers", "X-Tts-Parts");
	res.setHeader("Cache-Control", "private, max-age=3600");
	res.end(out.audio);
}

const assessmentSchema = z.object({
	title: z.string().trim().min(3, "Give the assessment a title").max(160),
	topic: z.string().trim().min(10, "Describe what the viva should cover").max(4000),
	maxQuestions: z.coerce.number().int().min(2).max(15).default(6),
	durationMinutes: z.coerce.number().int().min(3).max(60).default(15),
	difficulty: z.enum(["easy", "medium", "hard"]).default("medium"),
	spokenLanguage: z.enum(SPOKEN_LANGUAGES).default("en"),
	sections: z.array(z.string().max(20)).max(10).default([]),
	dueAt: z.coerce.date().nullish(),
	published: z.boolean().default(true),
});

export async function assessmentsList(req: Request, res: Response) {
	sendSuccess(res, await va.listFacultyVoiceAssessments(user(req)));
}
export async function assessmentsCreate(req: Request, res: Response) {
	sendSuccess(
		res,
		await va.createVoiceAssessment(user(req), parse(assessmentSchema, req.body)),
		"Created",
		201,
	);
}
export async function assessmentsPublish(req: Request, res: Response) {
	const { published } = parse(z.object({ published: z.boolean() }), req.body);
	sendSuccess(
		res,
		await va.setVoiceAssessmentPublished(user(req), parse(idParam, req.params).id, published),
	);
}
export async function assessmentsDelete(req: Request, res: Response) {
	sendSuccess(res, await va.deleteVoiceAssessment(user(req), parse(idParam, req.params).id));
}
export async function assigned(req: Request, res: Response) {
	sendSuccess(res, await va.listAssignedVoiceAssessments(user(req)));
}
