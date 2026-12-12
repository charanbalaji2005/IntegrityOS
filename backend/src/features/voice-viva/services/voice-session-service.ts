import { env } from "@/config/env";
import { HTTP_STATUS } from "@/constants/http-status";
import { prisma } from "@/database";
import {
	type GroqMessage,
	groqChat,
	groqConfigured,
	moderate,
	parseJsonReply,
} from "@/services/groq";
import { AppError } from "@/utils/app-error";
import {
	codeVerifySystemPrompt,
	integritySystemPrompt,
	type PromptContext,
	vivaSystemPrompt,
} from "./agent-prompts";
import {
	analyzeCode,
	type CodeAnalysis,
	codeVocabulary,
	normalizeLanguage,
	numberLines,
} from "./code-analysis";
import {
	buildWhisperPrompt,
	echoesPrompt,
	isLikelySilenceHallucination,
	LOW_CONFIDENCE,
	SttUnavailableError,
	splitForTts,
	synthesizeSpeech,
	TtsUnavailableError,
	transcribeAudio,
} from "./speech-provider";
import {
	aggregateScore,
	clampCodeRef,
	type Difficulty,
	type ExaminerReply,
	enforceAction,
	estimateTokens,
	examinerReplySchema,
	nextDifficulty,
	reviewRequired,
	sanitizeObservations,
	untrusted,
	type VivaConfig,
	vivaConfigSchema,
} from "./viva-policy";
import { resolveAssessmentAttempt } from "./voice-assessment-service";

export interface AuthUser {
	id: string;
	role: string;
	name?: string;
	email?: string;
}

type Agent = "viva" | "code";

const isFaculty = (u: AuthUser) => u.role === "faculty" || u.role === "admin";

// ── per-session lock: one turn at a time (double-clicks, VAD + manual send) ──
const busy = new Set<string>();
async function withLock<T>(sessionId: string, fn: () => Promise<T>): Promise<T> {
	if (busy.has(sessionId))
		throw new AppError(
			"The examiner is still responding. Please wait.",
			HTTP_STATUS.CONFLICT ?? 409,
		);
	busy.add(sessionId);
	try {
		return await fn();
	} finally {
		busy.delete(sessionId);
	}
}

function requireLlm() {
	if (!groqConfigured())
		throw new AppError(
			"Voice AI is unavailable: no language-model provider is configured (set GROQ_API_KEY).",
			503,
		);
}

async function logAgent(
	sessionId: string,
	actorId: string,
	agent: string,
	action: string,
	data: { ok?: boolean; latencyMs?: number; tokens?: number; detail?: string } = {},
) {
	await prisma.voiceAgentLog
		.create({
			data: {
				sessionId,
				actorId,
				agent,
				action,
				ok: data.ok ?? true,
				latencyMs: data.latencyMs,
				tokens: data.tokens,
				detail: data.detail?.slice(0, 500),
			},
		})
		.catch(() => undefined);
}

// ── access ───────────────────────────────────────────────────────────────────
async function loadSession(user: AuthUser, id: string, mode: "student" | "read" | "review") {
	const session = await prisma.voiceSession.findUnique({ where: { id } });
	if (!session) throw new AppError("Voice session not found", HTTP_STATUS.NOT_FOUND);
	const owner = session.studentId === user.id;
	const reviewer =
		user.role === "admin" || (user.role === "faculty" && session.facultyId === user.id);
	const allowed = mode === "student" ? owner : mode === "review" ? reviewer : owner || reviewer;
	// 404 rather than 403 so ids of other students' sessions are not confirmed.
	if (!allowed) throw new AppError("Voice session not found", HTTP_STATUS.NOT_FOUND);
	return session;
}

function parseConfig(raw: string): VivaConfig {
	return vivaConfigSchema.parse(JSON.parse(raw));
}

// ── create ───────────────────────────────────────────────────────────────────
export interface CreateSessionInput {
	source:
		| { type: "submission"; submissionId: string }
		| { type: "assessment"; voiceAssessmentId: string }
		| { type: "custom"; subject: string; code?: string; programmingLanguage?: string };
	spokenLanguage: string;
	config: Partial<VivaConfig>;
	consent: boolean;
}

export async function listMyCodeSubmissions(user: AuthUser) {
	const subs = await prisma.codeSubmission.findMany({
		where: { studentId: user.id, isLatest: true },
		orderBy: { submittedAt: "desc" },
		take: 30,
		select: {
			id: true,
			language: true,
			submittedAt: true,
			status: true,
			question: { select: { text: true } },
			attempt: { select: { assessment: { select: { title: true } } } },
		},
	});
	return subs.map((s) => ({
		id: s.id,
		language: s.language,
		submittedAt: s.submittedAt,
		status: s.status,
		questionText: s.question.text.slice(0, 200),
		assessmentTitle: s.attempt.assessment.title,
	}));
}

export async function createSession(user: AuthUser, input: CreateSessionInput) {
	if (!input.consent)
		throw new AppError(
			"Consent is required: your spoken answers are transcribed and stored for review.",
			HTTP_STATUS.BAD_REQUEST,
		);
	let config = vivaConfigSchema.parse(input.config ?? {});
	let spokenLanguage = input.spokenLanguage;
	let voiceAssessmentId: string | null = null;

	let subject: string;
	let sourceCode: string | null = null;
	let programmingLanguage: string | null = null;
	let assessmentId: string | null = null;
	let facultyId: string | null = null;
	let codeSubmissionId: string | null = null;

	if (input.source.type === "assessment") {
		// Faculty-assigned viva: the faculty's settings win; one attempt per student.
		const { resumeSessionId, assessment } = await resolveAssessmentAttempt(
			user,
			input.source.voiceAssessmentId,
		);
		if (resumeSessionId) return getSession(user, resumeSessionId);
		subject = `${assessment.title} — ${assessment.topic}`;
		facultyId = assessment.facultyId;
		voiceAssessmentId = assessment.id;
		spokenLanguage = assessment.spokenLanguage;
		config = vivaConfigSchema.parse({
			maxQuestions: assessment.maxQuestions,
			durationMinutes: assessment.durationMinutes,
			difficulty: assessment.difficulty,
		});
	} else if (input.source.type === "submission") {
		const sub = await prisma.codeSubmission.findUnique({
			where: { id: input.source.submissionId },
			include: {
				question: { select: { text: true } },
				attempt: { select: { assessment: { select: { id: true, title: true, facultyId: true } } } },
			},
		});
		// Ownership: students may only start a viva on their own submission.
		if (!sub || sub.studentId !== user.id)
			throw new AppError("Submission not found", HTTP_STATUS.NOT_FOUND);
		subject = `${sub.attempt.assessment.title} — ${sub.question.text.slice(0, 160)}`;
		sourceCode = sub.sourceCode;
		programmingLanguage = normalizeLanguage(sub.language, sub.sourceCode);
		assessmentId = sub.attempt.assessment.id;
		facultyId = sub.attempt.assessment.facultyId;
		codeSubmissionId = sub.id;
	} else {
		subject = input.source.subject;
		if (input.source.code?.trim()) {
			sourceCode = input.source.code;
			programmingLanguage = normalizeLanguage(input.source.programmingLanguage, sourceCode);
		}
	}

	const analysis = sourceCode ? analyzeCode(sourceCode, programmingLanguage) : null;
	const agent: Agent = sourceCode ? "code" : "viva";
	const retainUntil = new Date(Date.now() + env.VOICE_RETENTION_DAYS * 86400000);

	const session = await prisma.voiceSession.create({
		data: {
			studentId: user.id,
			facultyId,
			assessmentId,
			codeSubmissionId,
			voiceAssessmentId,
			agent,
			subject,
			sourceCode,
			programmingLanguage,
			codeAnalysis: analysis ? JSON.stringify(analysis) : null,
			spokenLanguage,
			config: JSON.stringify(config),
			currentDifficulty: config.difficulty,
			consentGivenAt: new Date(),
			retainUntil,
		},
	});
	await logAgent(session.id, user.id, "orchestrator", "session_created", {
		detail: `agent=${agent} lang=${spokenLanguage} consent=yes`,
	});
	return serializeSession(session, []);
}

// ── examiner turn ────────────────────────────────────────────────────────────
type SessionRow = NonNullable<Awaited<ReturnType<typeof prisma.voiceSession.findUnique>>>;
type TurnRow = Awaited<ReturnType<typeof prisma.voiceTurn.findMany>>[number];

function buildMessages(session: SessionRow, turns: TurnRow[], config: VivaConfig): GroqMessage[] {
	const analysis: CodeAnalysis | null = session.codeAnalysis
		? (JSON.parse(session.codeAnalysis) as CodeAnalysis)
		: null;
	const ctx: PromptContext = {
		subject: session.subject,
		spokenLanguage: session.spokenLanguage,
		difficulty: session.currentDifficulty,
		questionNumber: Math.max(1, session.questionCount),
		maxQuestions: config.maxQuestions,
		rubric: config.rubric,
		analysis,
	};
	const system = session.agent === "code" ? codeVerifySystemPrompt(ctx) : vivaSystemPrompt(ctx);
	const intro = session.sourceCode
		? `Submitted ${session.programmingLanguage} code (line-numbered):\n${untrusted("SUBMISSION", numberLines(session.sourceCode))}`
		: `Viva subject: ${untrusted("SUBJECT", session.subject, 4000)}`;

	const messages: GroqMessage[] = [
		{ role: "system", content: system },
		{ role: "user", content: `${intro}\n\nBegin the viva with your first question.` },
	];
	// Conversation memory: recent history (bounded to keep latency/token cost low).
	for (const t of turns.slice(-16)) {
		if (t.role === "agent") messages.push({ role: "assistant", content: t.text });
		else
			messages.push({
				role: "user",
				content: `Student answer to question ${t.questionNumber}:\n${untrusted("ANSWER", t.text, 4000)}`,
			});
	}
	return messages;
}

async function callExaminer(
	session: SessionRow,
	messages: GroqMessage[],
	/** true when the last message is a student answer that must be scored */
	requireEvaluation = false,
): Promise<{ reply: ExaminerReply; latencyMs: number; tokens: number }> {
	const t0 = Date.now();
	let lastRaw: string | null = null;
	let correction = "";
	for (let attempt = 0; attempt < 3; attempt++) {
		const raw = await groqChat({
			role: "fast",
			messages: correction ? [...messages, { role: "user", content: correction }] : messages,
			temperature: 0.4,
			maxTokens: 900,
			reasoningEffort: "low",
			jsonMode: true,
			timeoutMs: 20000,
		});
		lastRaw = raw;
		if (raw === null) {
			// Provider error (timeout / rate limit): back off before retrying.
			await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
			continue;
		}
		const parsed = examinerReplySchema.safeParse(parseJsonReply(raw));
		// An unscored answer would silently skew the aggregate score, so it counts as invalid.
		if (parsed.success && requireEvaluation && !parsed.data.evaluation) {
			correction =
				'Your reply is missing "evaluation". You MUST score the student\'s last answer (score 0-10, understanding, rationale). Reply again with the complete JSON only.';
			continue;
		}
		correction =
			"Your last reply was not valid JSON in the required format. Reply again with JSON only.";
		if (parsed.success) {
			const tokens = estimateTokens(...messages.map((m) => String(m.content)), raw ?? "");
			return { reply: parsed.data, latencyMs: Date.now() - t0, tokens };
		}
	}
	await logAgent(session.id, session.studentId, session.agent, "examiner_failed", {
		ok: false,
		latencyMs: Date.now() - t0,
		detail: lastRaw ?? "no response",
	});
	throw new AppError(
		"The AI examiner is busy right now (provider limit or timeout). Your answer was not lost — send it again in a few seconds.",
		503,
	);
}

async function nextIndex(sessionId: string) {
	const last = await prisma.voiceTurn.findFirst({
		where: { sessionId },
		orderBy: { index: "desc" },
		select: { index: true },
	});
	return (last?.index ?? -1) + 1;
}

export async function startSession(user: AuthUser, id: string) {
	requireLlm();
	return withLock(id, async () => {
		const session = await loadSession(user, id, "student");
		if (session.status === "completed") throw new AppError("This viva is already complete.", 400);
		const turns = await prisma.voiceTurn.findMany({
			where: { sessionId: id },
			orderBy: { index: "asc" },
		});
		if (turns.length > 0) return getSession(user, id); // resume (reconnect / reload)

		const config = parseConfig(session.config);
		const { reply, latencyMs, tokens } = await callExaminer(
			{ ...session, questionCount: 1 },
			buildMessages({ ...session, questionCount: 1 }, [], config),
		);
		const lineCount = session.sourceCode?.split("\n").length ?? 0;
		await prisma.$transaction([
			prisma.voiceTurn.create({
				data: {
					sessionId: id,
					index: 0,
					role: "agent",
					agent: session.agent,
					text: reply.spoken_reply,
					questionNumber: 1,
					codeRef: JSON.stringify(clampCodeRef(reply.code_ref, lineCount)),
					latencyMs,
				},
			}),
			prisma.voiceSession.update({
				where: { id },
				data: {
					status: "active",
					startedAt: new Date(),
					questionCount: 1,
					tokensUsed: { increment: tokens },
				},
			}),
		]);
		await logAgent(id, user.id, session.agent, "first_question", { latencyMs, tokens });
		return getSession(user, id);
	});
}

export interface TurnInput {
	text: string;
	inputMode: "voice" | "voice_edited" | "text";
	language?: string | null;
}

export async function submitTurn(user: AuthUser, id: string, input: TurnInput) {
	requireLlm();
	return withLock(id, async () => {
		const session = await loadSession(user, id, "student");
		if (session.status !== "active") throw new AppError("This viva is not active.", 400);
		const config = parseConfig(session.config);
		const turns = await prisma.voiceTurn.findMany({
			where: { sessionId: id },
			orderBy: { index: "asc" },
		});

		// Prompt-injection / abuse screen, off the latency path: it is audit-only, the
		// examiner prompt already treats the answer as untrusted data.
		void moderate(input.text, "student")
			.then((mod) =>
				mod.flagged
					? logAgent(id, user.id, "guard", "answer_flagged", {
							ok: false,
							detail: `${mod.category}: ${mod.reason}`,
						})
					: undefined,
			)
			.catch(() => undefined);

		const studentIndex = await nextIndex(id);
		const studentTurn = await prisma.voiceTurn.create({
			data: {
				sessionId: id,
				index: studentIndex,
				role: "student",
				text: input.text,
				language: input.language ?? session.spokenLanguage,
				questionNumber: session.questionCount,
				inputMode: input.inputMode,
			},
		});

		const history = [...turns, studentTurn];
		const messages = buildMessages(session, history, config);
		let first: Awaited<ReturnType<typeof callExaminer>>;
		try {
			first = await callExaminer(session, messages, true);
		} catch (err) {
			// Roll back so the client can resend the same answer without duplicating it.
			await prisma.voiceTurn.delete({ where: { id: studentTurn.id } }).catch(() => undefined);
			throw err;
		}
		let { reply, latencyMs, tokens } = first;

		// Clarifications already requested in a row (previous student turns only).
		let clarifications = 0;
		for (let i = turns.length - 1; i >= 0; i--) {
			if (turns[i].role !== "student") continue;
			const ev = turns[i].evaluation ? JSON.parse(turns[i].evaluation as string) : null;
			if (ev?.action === "clarify") clarifications++;
			else break;
		}

		const decision = enforceAction(reply.action, {
			questionCount: session.questionCount,
			maxQuestions: config.maxQuestions,
			startedAt: session.startedAt,
			durationMinutes: config.durationMinutes,
			now: new Date(),
			tokensUsed: session.tokensUsed + tokens,
			tokenBudget: env.VOICE_SESSION_TOKEN_BUDGET,
			consecutiveClarifications: clarifications,
		});

		// The model tried to wrap up (or re-clarify) but policy says keep going: its spoken
		// reply is a goodbye / repeat, so ask it for a real next question, keeping the evaluation.
		if (reply.action !== decision.action && decision.action === "next_question") {
			const retry = await callExaminer(session, [
				...messages,
				{
					role: "user",
					content: `Do not ${reply.action === "conclude" ? "conclude the viva" : "ask for another clarification"} yet. Ask the next question on a part of the rubric not yet covered. Reply with the complete JSON.`,
				},
			]).catch(async (err) => {
				await prisma.voiceTurn.delete({ where: { id: studentTurn.id } }).catch(() => undefined);
				throw err;
			});
			reply = {
				...retry.reply,
				evaluation: reply.evaluation,
				translation_en: reply.translation_en,
			};
			latencyMs += retry.latencyMs;
			tokens += retry.tokens;
		}

		const score = reply.evaluation?.score ?? null;
		const difficulty = nextDifficulty(session.currentDifficulty as Difficulty, score);
		const newQuestion = decision.action === "next_question" || decision.action === "follow_up";
		const questionNumber = newQuestion ? session.questionCount + 1 : session.questionCount;

		await prisma.voiceTurn.update({
			where: { id: studentTurn.id },
			data: {
				translatedText: reply.translation_en || null,
				evaluation: JSON.stringify({
					...reply.evaluation,
					action: decision.action,
					difficulty: session.currentDifficulty,
				}),
			},
		});

		let spoken = reply.spoken_reply;
		if (decision.action === "conclude" && reply.action !== "conclude") {
			// Model wanted to continue but a hard limit applies: close politely, no new question.
			spoken =
				session.spokenLanguage === "en" || session.spokenLanguage === "auto"
					? `Thank you, that's the end of the viva (${decision.reason}). Your answers have been recorded for review.`
					: "Thank you. The viva is complete and your answers have been recorded for review.";
		}
		const lineCount = session.sourceCode?.split("\n").length ?? 0;
		await prisma.voiceTurn.create({
			data: {
				sessionId: id,
				index: studentIndex + 1,
				role: "agent",
				agent: session.agent,
				text: spoken,
				questionNumber: decision.action === "conclude" ? session.questionCount : questionNumber,
				codeRef:
					decision.action === "conclude"
						? null
						: JSON.stringify(clampCodeRef(reply.code_ref, lineCount)),
				latencyMs,
			},
		});
		await prisma.voiceSession.update({
			where: { id },
			data: {
				questionCount: questionNumber,
				currentDifficulty: difficulty,
				tokensUsed: { increment: tokens },
			},
		});
		await logAgent(id, user.id, session.agent, `turn_${decision.action}`, {
			latencyMs,
			tokens,
			detail: `${decision.reason}; score=${score ?? "-"}; difficulty ${session.currentDifficulty}->${difficulty}`,
		});

		if (decision.action === "conclude") await finalizeSession(user, id);
		return getSession(user, id);
	});
}

export async function transcribeForSession(
	user: AuthUser,
	id: string,
	audio: Buffer,
	mimeType: string,
	language?: string,
) {
	const session = await loadSession(user, id, "student");
	if (session.status !== "active") throw new AppError("This viva is not active.", 400);
	const t0 = Date.now();
	try {
		const lastQuestion = await prisma.voiceTurn.findFirst({
			where: { sessionId: id, role: "agent" },
			orderBy: { index: "desc" },
			select: { text: true },
		});
		const result = await transcribeAudio(
			audio,
			mimeType,
			language || session.spokenLanguage,
			codeVocabulary(session.sourceCode),
		);
		// Whisper copies its prompt / the question on unclear audio: treat that as silence.
		const empty =
			isLikelySilenceHallucination(result.text) ||
			echoesPrompt(result.text, [
				lastQuestion?.text ?? "",
				buildWhisperPrompt(codeVocabulary(session.sourceCode)),
			]);
		const lowConfidence = !empty && result.confidence != null && result.confidence < LOW_CONFIDENCE;
		await logAgent(id, user.id, "stt", "transcribe", {
			latencyMs: Date.now() - t0,
			detail: `lang=${result.language} dur=${result.durationSec}s conf=${result.confidence} empty=${empty}`,
		});
		// Audio is never stored: it is transcribed in memory and discarded.
		return {
			text: empty ? "" : result.text,
			language: result.language,
			confidence: result.confidence,
			/** Client must let the student confirm/correct before sending. */
			lowConfidence,
			latencyMs: Date.now() - t0,
		};
	} catch (err) {
		await logAgent(id, user.id, "stt", "transcribe", {
			ok: false,
			latencyMs: Date.now() - t0,
			detail: err instanceof Error ? err.message : "error",
		});
		if (err instanceof SttUnavailableError) throw new AppError(err.message, 503);
		throw err;
	}
}

// ── completion: IntegrityAI + report ─────────────────────────────────────────
export async function endSession(user: AuthUser, id: string) {
	return withLock(id, async () => {
		const session = await loadSession(user, id, "student");
		if (session.status === "completed") return getSession(user, id);
		await finalizeSession(user, id);
		return getSession(user, id);
	});
}

interface IntegrityReply {
	observations?: unknown;
	strengths?: unknown;
	improvements?: unknown;
	rubric_scores?: unknown;
	faculty_follow_up?: unknown;
	summary?: unknown;
}

const strList = (v: unknown, max = 6) =>
	Array.isArray(v)
		? v
				.map((x) => String(x).slice(0, 300))
				.filter(Boolean)
				.slice(0, max)
		: [];

async function finalizeSession(user: AuthUser, id: string) {
	const session = await prisma.voiceSession.findUniqueOrThrow({ where: { id } });
	const turns = await prisma.voiceTurn.findMany({
		where: { sessionId: id },
		orderBy: { index: "asc" },
	});
	const config = parseConfig(session.config);
	const answered = turns.filter((t) => t.role === "student");
	const scores = answered
		.map((t) => (t.evaluation ? (JSON.parse(t.evaluation) as { score?: number }).score : undefined))
		.filter((s): s is number => typeof s === "number");
	const askedQuestions = [...new Set(answered.map((t) => t.questionNumber))];

	let integrity: IntegrityReply | null = null;
	if (answered.length > 0 && groqConfigured()) {
		const transcript = turns
			.map((t) =>
				t.role === "agent"
					? `Q${t.questionNumber} EXAMINER: ${t.text}`
					: `Q${t.questionNumber} STUDENT: ${t.translatedText ? `${t.translatedText} [translated from ${t.language}]` : t.text}`,
			)
			.join("\n");
		const t0 = Date.now();
		const raw = await groqChat({
			role: "reasoning",
			messages: [
				{ role: "system", content: integritySystemPrompt() },
				{
					role: "user",
					content: `Subject: ${session.subject}\nRubric: ${config.rubric.join("; ")}\n${
						session.sourceCode
							? `Submitted code:\n${untrusted("SUBMISSION", numberLines(session.sourceCode))}\n`
							: ""
					}Transcript:\n${untrusted("TRANSCRIPT", transcript, 20000)}`,
				},
			],
			temperature: 0.1,
			maxTokens: 2000,
			reasoningEffort: "medium",
			jsonMode: true,
			timeoutMs: 45000,
		});
		integrity = parseJsonReply<IntegrityReply>(raw);
		await logAgent(id, user.id, "integrity", "observations", {
			ok: Boolean(integrity),
			latencyMs: Date.now() - t0,
			tokens: estimateTokens(transcript, raw ?? ""),
		});
	}

	const observations = sanitizeObservations(integrity?.observations, askedQuestions);
	if (answered.length === 0)
		observations.push({
			category: "insufficient_evidence",
			statement:
				"The viva ended before any answer was given, so no judgement about understanding is possible.",
			evidence: [],
		});
	const rubricScores = Array.isArray(integrity?.rubric_scores)
		? (integrity.rubric_scores as Record<string, unknown>[]).slice(0, 8).map((r) => ({
				criterion: String(r.criterion ?? "").slice(0, 80),
				score: Math.max(0, Math.min(10, Number(r.score) || 0)),
				justification: String(r.justification ?? "").slice(0, 400),
			}))
		: [];
	const aiScore = aggregateScore(scores);
	const needsReview = reviewRequired({
		linkedToAssessment: Boolean(session.assessmentId || session.facultyId),
		observations,
	});
	const endedAt = new Date();

	const student = await prisma.user.findUnique({
		where: { id: session.studentId },
		select: { name: true, email: true, rollNumber: true, section: true },
	});
	const assessment = session.assessmentId
		? await prisma.assessment.findUnique({
				where: { id: session.assessmentId },
				select: { id: true, title: true },
			})
		: null;

	const questions = askedQuestions.length ? Math.max(...askedQuestions) : 0;
	const report = {
		version: 1,
		generatedAt: endedAt.toISOString(),
		student: { id: session.studentId, ...student },
		assessment,
		agent: session.agent === "code" ? "CodeVerify AI" : "VivaAI",
		subject: session.subject,
		spokenLanguage: session.spokenLanguage,
		programmingLanguage: session.programmingLanguage,
		durationSeconds: session.startedAt
			? Math.round((endedAt.getTime() - session.startedAt.getTime()) / 1000)
			: 0,
		questionsAsked: questions,
		config,
		aiScore,
		rubricScores,
		observations,
		strengths: strList(integrity?.strengths),
		improvements: strList(integrity?.improvements),
		facultyFollowUp:
			typeof integrity?.faculty_follow_up === "string"
				? integrity.faculty_follow_up.slice(0, 600)
				: null,
		summary: typeof integrity?.summary === "string" ? integrity.summary.slice(0, 1200) : null,
		integrityAnalysisAvailable: Boolean(integrity),
		disclaimer:
			"AI-generated, advisory only. Scores reflect demonstrated subject knowledge, not language, accent or delivery. No consequential decision may be taken without faculty review.",
	};

	await prisma.$transaction([
		prisma.voiceObservation.deleteMany({ where: { sessionId: id } }),
		prisma.voiceObservation.createMany({
			data: observations.map((o) => ({
				sessionId: id,
				category: o.category,
				statement: o.statement,
				evidence: JSON.stringify(o.evidence),
			})),
		}),
		prisma.voiceSession.update({
			where: { id },
			data: {
				status: "completed",
				endedAt,
				aiScore,
				report: JSON.stringify(report),
				reviewStatus: needsReview ? "pending" : "not_required",
			},
		}),
	]);
	if (needsReview && session.facultyId) {
		await prisma.notification
			.create({
				data: {
					userId: session.facultyId,
					title: "Voice viva ready for review",
					description: `${student?.name ?? "A student"} completed a ${report.agent} viva for "${assessment?.title ?? session.subject}".`,
					type: "system",
					priority: "medium",
					senderName: "IntegrityAI",
					senderRole: "system",
				},
			})
			.catch(() => undefined);
	}
	await logAgent(id, user.id, "orchestrator", "session_completed", {
		detail: `score=${aiScore ?? "-"} review=${needsReview}`,
	});
}

// ── read models ──────────────────────────────────────────────────────────────
function serializeSession(
	s: SessionRow,
	turns: TurnRow[],
	observations: { category: string; statement: string; evidence: string }[] = [],
	viewer: "student" | "faculty" = "student",
) {
	const config = parseConfig(s.config);
	const active = s.status === "active";
	return {
		id: s.id,
		agent: s.agent,
		agentName: s.agent === "code" ? "CodeVerify AI" : "VivaAI",
		subject: s.subject,
		status: s.status,
		spokenLanguage: s.spokenLanguage,
		programmingLanguage: s.programmingLanguage,
		sourceCode: s.sourceCode,
		codeAnalysis: s.codeAnalysis ? JSON.parse(s.codeAnalysis) : null,
		config,
		questionCount: s.questionCount,
		currentDifficulty: s.currentDifficulty,
		startedAt: s.startedAt,
		endedAt: s.endedAt,
		createdAt: s.createdAt,
		assessmentId: s.assessmentId,
		studentId: s.studentId,
		// Students never see per-answer scores while the viva is running.
		aiScore: active && viewer === "student" ? null : s.aiScore,
		reviewStatus: s.reviewStatus,
		facultyScore: s.facultyScore,
		facultyNotes: viewer === "faculty" || s.reviewStatus !== "pending" ? s.facultyNotes : null,
		reviewedAt: s.reviewedAt,
		transcriptDeleted: Boolean(s.transcriptDeletedAt),
		report: s.report && !(active && viewer === "student") ? JSON.parse(s.report) : null,
		turns: turns.map((t) => ({
			index: t.index,
			role: t.role,
			text: t.text,
			translatedText: t.translatedText,
			language: t.language,
			questionNumber: t.questionNumber,
			inputMode: t.inputMode,
			codeRef: t.codeRef ? JSON.parse(t.codeRef) : null,
			evaluation:
				active && viewer === "student" ? null : t.evaluation ? JSON.parse(t.evaluation) : null,
			latencyMs: t.latencyMs,
			createdAt: t.createdAt,
		})),
		observations: observations.map((o) => ({ ...o, evidence: JSON.parse(o.evidence) as number[] })),
	};
}

export async function getSession(user: AuthUser, id: string) {
	const s = await loadSession(user, id, "read");
	const [turns, observations] = await Promise.all([
		prisma.voiceTurn.findMany({ where: { sessionId: id }, orderBy: { index: "asc" } }),
		prisma.voiceObservation.findMany({ where: { sessionId: id } }),
	]);
	return serializeSession(s, turns, observations, s.studentId === user.id ? "student" : "faculty");
}

/** Redacts transcripts whose retention period has passed. */
async function purgeExpired() {
	const expired = await prisma.voiceSession.findMany({
		where: { retainUntil: { lt: new Date() }, transcriptDeletedAt: null },
		select: { id: true },
		take: 50,
	});
	for (const s of expired) await redactTranscript(s.id);
}

async function redactTranscript(id: string) {
	await prisma.$transaction([
		prisma.voiceTurn.updateMany({
			where: { sessionId: id },
			data: { text: "[deleted]", translatedText: null },
		}),
		prisma.voiceSession.update({
			where: { id },
			data: { transcriptDeletedAt: new Date(), sourceCode: null },
		}),
	]);
}

export async function deleteTranscript(user: AuthUser, id: string) {
	const s = await loadSession(user, id, "read");
	if (s.status === "active")
		throw new AppError("End the viva before deleting its transcript.", 400);
	// Students may not erase evidence that is awaiting faculty review.
	if (s.studentId === user.id && !isFaculty(user) && s.reviewStatus === "pending")
		throw new AppError(
			"This viva is awaiting faculty review; its transcript cannot be deleted yet.",
			400,
		);
	await redactTranscript(id);
	await logAgent(id, user.id, "privacy", "transcript_deleted");
	return getSession(user, id);
}

export async function listMySessions(user: AuthUser) {
	await purgeExpired().catch(() => undefined);
	const rows = await prisma.voiceSession.findMany({
		where: { studentId: user.id },
		orderBy: { createdAt: "desc" },
		take: 50,
	});
	return rows.map((s) => {
		const full = serializeSession(s, []);
		return { ...full, sourceCode: undefined, report: undefined, codeAnalysis: undefined };
	});
}

// ── faculty ──────────────────────────────────────────────────────────────────
function facultyScope(user: AuthUser) {
	return user.role === "admin" ? {} : { facultyId: user.id };
}

export async function listFacultySessions(user: AuthUser, reviewStatus?: string) {
	await purgeExpired().catch(() => undefined);
	const rows = await prisma.voiceSession.findMany({
		where: { ...facultyScope(user), ...(reviewStatus ? { reviewStatus } : {}) },
		orderBy: { createdAt: "desc" },
		take: 200,
	});
	const students = await prisma.user.findMany({
		where: { id: { in: [...new Set(rows.map((r) => r.studentId))] } },
		select: { id: true, name: true, email: true, rollNumber: true },
	});
	const byId = new Map(students.map((s) => [s.id, s]));
	return rows.map((s) => ({
		id: s.id,
		agentName: s.agent === "code" ? "CodeVerify AI" : "VivaAI",
		subject: s.subject,
		status: s.status,
		spokenLanguage: s.spokenLanguage,
		aiScore: s.aiScore,
		facultyScore: s.facultyScore,
		reviewStatus: s.reviewStatus,
		createdAt: s.createdAt,
		endedAt: s.endedAt,
		student: byId.get(s.studentId) ?? {
			id: s.studentId,
			name: "Unknown",
			email: "",
			rollNumber: null,
		},
	}));
}

export interface ReviewInput {
	decision: "approve" | "correct";
	facultyScore?: number | null;
	notes?: string;
}

export async function reviewSession(user: AuthUser, id: string, input: ReviewInput) {
	const s = await loadSession(user, id, "review");
	if (s.status !== "completed") throw new AppError("Only completed vivas can be reviewed.", 400);
	if (input.decision === "correct" && (input.facultyScore == null || !input.notes?.trim()))
		throw new AppError("A corrected score and a note explaining the correction are required.", 400);
	const facultyScore =
		input.decision === "approve" ? (input.facultyScore ?? s.aiScore) : input.facultyScore;
	await prisma.voiceSession.update({
		where: { id },
		data: {
			reviewStatus: input.decision === "approve" ? "approved" : "corrected",
			facultyScore,
			facultyNotes: input.notes?.trim() || null,
			reviewedBy: user.id,
			reviewedAt: new Date(),
		},
	});
	await logAgent(id, user.id, "faculty", `review_${input.decision}`, {
		detail: `ai=${s.aiScore ?? "-"} final=${facultyScore ?? "-"}`,
	});
	await prisma.notification
		.create({
			data: {
				userId: s.studentId,
				title: "Your voice viva has been reviewed",
				description: `Faculty ${input.decision === "approve" ? "approved" : "reviewed and adjusted"} the evaluation of "${s.subject.slice(0, 80)}".`,
				type: "system",
				priority: "low",
				senderName: user.name ?? "Faculty",
				senderRole: "faculty",
			},
		})
		.catch(() => undefined);
	return getSession(user, id);
}

/** Voice analytics computed only from real stored sessions. */
export async function facultyAnalytics(user: AuthUser) {
	const sessions = await prisma.voiceSession.findMany({
		where: facultyScope(user),
		select: {
			id: true,
			agent: true,
			status: true,
			spokenLanguage: true,
			aiScore: true,
			facultyScore: true,
			reviewStatus: true,
			startedAt: true,
			endedAt: true,
			createdAt: true,
		},
	});
	const ids = sessions.map((s) => s.id);
	const turns = ids.length
		? await prisma.voiceTurn.findMany({
				where: { sessionId: { in: ids } },
				select: {
					role: true,
					questionNumber: true,
					evaluation: true,
					inputMode: true,
					latencyMs: true,
					sessionId: true,
				},
			})
		: [];
	const observations = ids.length
		? await prisma.voiceObservation.groupBy({
				by: ["category"],
				where: { sessionId: { in: ids } },
				_count: true,
			})
		: [];

	const completed = sessions.filter((s) => s.status === "completed");
	const avg = (xs: number[]) =>
		xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null;
	const agentOf = new Map(sessions.map((s) => [s.id, s.agent]));

	const perQuestion = new Map<number, number[]>();
	const understanding: Record<string, number> = {};
	const byAgent: Record<string, number[]> = { viva: [], code: [] };
	let voice = 0;
	let edited = 0;
	const latencies: number[] = [];
	for (const t of turns) {
		if (t.role === "agent" && t.latencyMs) latencies.push(t.latencyMs);
		if (t.role !== "student") continue;
		if (t.inputMode === "voice") voice++;
		if (t.inputMode === "voice_edited") edited++;
		if (!t.evaluation) continue;
		const ev = JSON.parse(t.evaluation) as { score?: number; understanding?: string };
		if (typeof ev.score === "number") {
			perQuestion.set(t.questionNumber, [...(perQuestion.get(t.questionNumber) ?? []), ev.score]);
			byAgent[agentOf.get(t.sessionId) ?? "viva"]?.push(ev.score);
		}
		if (ev.understanding)
			understanding[ev.understanding] = (understanding[ev.understanding] ?? 0) + 1;
	}
	const languages: Record<string, number> = {};
	for (const s of sessions) languages[s.spokenLanguage] = (languages[s.spokenLanguage] ?? 0) + 1;

	const days = new Map<string, number>();
	for (const s of completed) {
		const d = (s.endedAt ?? s.createdAt).toISOString().slice(0, 10);
		days.set(d, (days.get(d) ?? 0) + 1);
	}

	return {
		totalSessions: sessions.length,
		completedSessions: completed.length,
		completionRate: sessions.length
			? Math.round((completed.length / sessions.length) * 1000) / 10
			: null,
		averageAiScore: avg(completed.map((s) => s.aiScore).filter((x): x is number => x != null)),
		averageFinalScore: avg(
			completed.map((s) => s.facultyScore).filter((x): x is number => x != null),
		),
		pendingReview: sessions.filter((s) => s.reviewStatus === "pending").length,
		codeUnderstanding: avg(byAgent.code ?? []),
		conceptualUnderstanding: avg(byAgent.viva ?? []),
		averageAgentLatencyMs: avg(latencies),
		sttCorrectionRate: voice + edited ? Math.round((edited / (voice + edited)) * 1000) / 10 : null,
		languages,
		understandingDistribution: understanding,
		observationCategories: Object.fromEntries(observations.map((o) => [o.category, o._count])),
		questionPerformance: [...perQuestion.entries()]
			.sort((a, b) => a[0] - b[0])
			.map(([q, xs]) => ({ question: q, averageScore: avg(xs), answers: xs.length })),
		timeline: [...days.entries()].sort().map(([date, count]) => ({ date, count })),
	};
}

/**
 * Examiner speech for one agent turn (server TTS). Only the examiner's own lines in
 * the student's own session can be voiced, so this is not an open TTS endpoint.
 */
export async function speakTurn(
	user: AuthUser,
	id: string,
	index: number,
	part: number,
	voice: string,
) {
	await loadSession(user, id, "student");
	const turn = await prisma.voiceTurn.findUnique({
		where: { sessionId_index: { sessionId: id, index } },
		select: { role: true, text: true },
	});
	if (!turn || turn.role !== "agent") throw new AppError("Turn not found", HTTP_STATUS.NOT_FOUND);
	const parts = splitForTts(turn.text);
	if (part < 0 || part >= parts.length) throw new AppError("Part not found", HTTP_STATUS.NOT_FOUND);
	try {
		const audio = await synthesizeSpeech(parts[part], voice);
		return { audio, parts: parts.length };
	} catch (err) {
		if (err instanceof TtsUnavailableError) {
			await logAgent(id, user.id, "tts", "synthesize", { ok: false, detail: err.message });
			throw new AppError(err.message, 503);
		}
		throw err;
	}
}
