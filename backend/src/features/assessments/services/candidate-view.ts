/**
 * What a student may see of their own attempt.
 *
 * Proctoring evidence (violations, warnings, timeline, recording, proctoring
 * state, face/network telemetry) and the integrity agents' internals
 * (plagiarism / AI-content analysis) are faculty-only. The student gets their
 * answers, marks, and — once the attempt is submitted — the AI examiner's
 * verdict and explanation for every answer, plus the reference answer.
 */

type JsonObject = Record<string, unknown>;

interface CandidateQuestionSource {
	id: string;
	text: string;
	type: string;
	points: number;
	order?: number | null;
	options?: string | null;
	correctAnswer?: string | null;
	explanation?: string | null;
}

interface CandidateAnswerSource {
	id: string;
	questionId: string;
	response: string;
	aiGrade: number | null;
	aiConfidence: number | null;
	manualGrade: number | null;
	feedback: string | null;
	overrideStatus?: string | null;
	aiEvaluation: string | null;
	question?: CandidateQuestionSource | null;
}

interface CandidateAttemptSource {
	id: string;
	assessmentId: string;
	studentName: string;
	status: string;
	score: number | null;
	integrityScore: number;
	riskLevel: string | null;
	startedAt: Date;
	submittedAt: Date | null;
	resumeCount: number;
	certificateNumber: string | null;
	verificationCode: string | null;
	assessment: {
		id: string;
		title: string;
		duration: number;
		institutionName?: string | null;
		facultyName?: string | null;
		gradingScheme?: string | null;
		questions: CandidateQuestionSource[];
	};
	answers: CandidateAnswerSource[];
}

export interface CandidateEvaluation {
	verdict: "correct" | "incorrect" | "unanswered" | "unavailable" | "pending";
	explanation: string | null;
	needsReview: boolean;
}

function parseObject(raw: string | null | undefined): JsonObject {
	if (!raw) return {};
	try {
		const v = JSON.parse(raw);
		return v && typeof v === "object" && !Array.isArray(v) ? (v as JsonObject) : {};
	} catch {
		return {};
	}
}

/** The AI judge's verdict + reasoning stored on an answer (see answer-judge.ts). */
export function evaluationOf(answer: CandidateAnswerSource): CandidateEvaluation {
	const judgement = parseObject(answer.aiEvaluation).judgement as JsonObject | undefined;
	const verdict = typeof judgement?.verdict === "string" ? judgement.verdict : null;
	if (
		verdict === "correct" ||
		verdict === "incorrect" ||
		verdict === "unanswered" ||
		verdict === "unavailable"
	) {
		return {
			verdict,
			explanation: typeof judgement?.reasoning === "string" ? judgement.reasoning : null,
			needsReview: judgement?.needsReview === true,
		};
	}
	// Coding answers are graded by the code engine (no judgement object).
	if (answer.aiGrade !== null || answer.manualGrade !== null) {
		const q = answer.question;
		const awarded = answer.manualGrade ?? answer.aiGrade ?? 0;
		return {
			verdict: q && awarded >= q.points ? "correct" : "incorrect",
			explanation: answer.feedback,
			needsReview: false,
		};
	}
	return { verdict: "pending", explanation: null, needsReview: false };
}

function questionView(q: CandidateQuestionSource, revealKey: boolean) {
	return {
		id: q.id,
		text: q.text,
		type: q.type,
		points: q.points,
		order: q.order ?? null,
		options: q.options ?? null,
		...(revealKey
			? { correctAnswer: q.correctAnswer ?? null, explanation: q.explanation ?? null }
			: {}),
	};
}

export function toCandidateAttemptView(attempt: CandidateAttemptSource) {
	const submitted = attempt.status !== "started" && attempt.submittedAt !== null;
	const questions = [...attempt.assessment.questions].sort(
		(a, b) => (a.order ?? 0) - (b.order ?? 0),
	);
	const byId = new Map(questions.map((q) => [q.id, q]));

	const answers = attempt.answers.map((a) => {
		const q = a.question ?? byId.get(a.questionId) ?? null;
		return {
			id: a.id,
			questionId: a.questionId,
			response: a.response,
			aiGrade: a.aiGrade,
			manualGrade: a.manualGrade,
			feedback: a.feedback,
			overrideStatus: a.overrideStatus ?? null,
			question: q ? questionView(q, submitted) : null,
			evaluation: submitted ? evaluationOf({ ...a, question: q }) : null,
		};
	});

	const totalPoints = questions.reduce((s, q) => s + (q.points || 0), 0);
	const pending = answers.filter((a) => a.evaluation?.verdict === "pending").length;

	return {
		id: attempt.id,
		assessmentId: attempt.assessmentId,
		studentName: attempt.studentName,
		status: attempt.status,
		score: attempt.score,
		totalPoints,
		integrityScore: attempt.integrityScore,
		riskLevel: attempt.riskLevel,
		startedAt: attempt.startedAt,
		submittedAt: attempt.submittedAt,
		resumeCount: attempt.resumeCount,
		certificateNumber: attempt.certificateNumber,
		verificationCode: attempt.verificationCode,
		/** True once every answer has an AI verdict (or a faculty mark) and the total is in. */
		evaluationComplete: submitted && attempt.score !== null && pending === 0,
		assessment: {
			id: attempt.assessment.id,
			title: attempt.assessment.title,
			duration: attempt.assessment.duration,
			institutionName: attempt.assessment.institutionName ?? null,
			facultyName: attempt.assessment.facultyName ?? null,
			gradingScheme: attempt.assessment.gradingScheme ?? null,
			questions: questions.map((q) => questionView(q, submitted)),
		},
		answers,
	};
}
