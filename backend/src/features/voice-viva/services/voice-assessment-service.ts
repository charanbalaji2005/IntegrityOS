import { HTTP_STATUS } from "@/constants/http-status";
import { prisma } from "@/database";
import { AppError } from "@/utils/app-error";
import { facultySectionsOf, normalizeSectionCode } from "@/utils/faculty-sections";
import type { AuthUser } from "./voice-session-service";

/**
 * Faculty-assigned voice vivas. A faculty member targets their own sections; each
 * student in those sections gets one attempt, which runs through the normal
 * VivaAI pipeline and lands in that faculty member's review queue.
 */

export interface VoiceAssessmentInput {
	title: string;
	topic: string;
	maxQuestions: number;
	durationMinutes: number;
	difficulty: "easy" | "medium" | "hard";
	spokenLanguage: string;
	sections: string[];
	dueAt?: Date | null;
	published: boolean;
}

/** Pure: may a student in `studentSection` take an assessment aimed at `sections`? */
export function isEligibleSection(
	sections: string[],
	studentSection: string | null | undefined,
): boolean {
	if (sections.length === 0) return true;
	return sections.includes(normalizeSectionCode(studentSection));
}

/** Pure: resolves the sections a faculty member may target ([] = everyone, unscoped staff only). */
export function resolveTargetSections(
	requested: string[],
	facultyScope: string[] | null,
): string[] {
	const wanted = [...new Set(requested.map(normalizeSectionCode).filter(Boolean))];
	if (facultyScope === null) return wanted; // admin / all-portal account
	if (facultyScope.length === 0)
		throw new AppError(
			"Add your teaching sections in your profile before assigning voice assessments.",
			HTTP_STATUS.BAD_REQUEST,
		);
	if (wanted.length === 0) return facultyScope;
	const outside = wanted.filter((s) => !facultyScope.includes(s));
	if (outside.length)
		throw new AppError(`You don't teach section ${outside.join(", ")}.`, HTTP_STATUS.FORBIDDEN);
	return wanted;
}

const parseSections = (raw: string): string[] => {
	try {
		const v = JSON.parse(raw);
		return Array.isArray(v) ? v.map(String) : [];
	} catch {
		return [];
	}
};

async function staffUser(user: AuthUser) {
	const u = await prisma.user.findUnique({
		where: { id: user.id },
		select: { id: true, role: true, email: true, section: true, name: true },
	});
	if (!u) throw new AppError("User not found", HTTP_STATUS.UNAUTHORIZED);
	return u;
}

export async function createVoiceAssessment(user: AuthUser, input: VoiceAssessmentInput) {
	const u = await staffUser(user);
	const sections = resolveTargetSections(input.sections, facultySectionsOf(u));
	if (input.dueAt && input.dueAt.getTime() < Date.now())
		throw new AppError("The due date is in the past.", HTTP_STATUS.BAD_REQUEST);
	const a = await prisma.voiceAssessment.create({
		data: {
			facultyId: u.id,
			title: input.title,
			topic: input.topic,
			maxQuestions: input.maxQuestions,
			durationMinutes: input.durationMinutes,
			difficulty: input.difficulty,
			spokenLanguage: input.spokenLanguage,
			sections: JSON.stringify(sections),
			dueAt: input.dueAt ?? null,
			published: input.published,
		},
	});
	if (a.published) await notifyStudents(a.id, u.name);
	return serialize(a);
}

async function notifyStudents(assessmentId: string, facultyName: string) {
	const a = await prisma.voiceAssessment.findUnique({ where: { id: assessmentId } });
	if (!a) return;
	const sections = parseSections(a.sections);
	const students = await prisma.user.findMany({
		where: { role: "user", ...(sections.length ? { section: { in: sections } } : {}) },
		select: { id: true },
		take: 2000,
	});
	if (!students.length) return;
	await prisma.notification
		.createMany({
			data: students.map((s) => ({
				userId: s.id,
				title: "New voice viva assigned",
				description: `${facultyName} assigned "${a.title}"${a.dueAt ? `, due ${a.dueAt.toLocaleDateString()}` : ""}. Open Voice Viva to take it.`,
				type: "system",
				priority: "medium",
				senderName: facultyName,
				senderRole: "faculty",
			})),
		})
		.catch(() => undefined);
}

type Row = NonNullable<Awaited<ReturnType<typeof prisma.voiceAssessment.findUnique>>>;
function serialize(a: Row) {
	return {
		id: a.id,
		title: a.title,
		topic: a.topic,
		maxQuestions: a.maxQuestions,
		durationMinutes: a.durationMinutes,
		difficulty: a.difficulty,
		spokenLanguage: a.spokenLanguage,
		sections: parseSections(a.sections),
		dueAt: a.dueAt,
		published: a.published,
		createdAt: a.createdAt,
	};
}

async function ownAssessment(user: AuthUser, id: string) {
	const a = await prisma.voiceAssessment.findUnique({ where: { id } });
	if (!a || (user.role !== "admin" && a.facultyId !== user.id))
		throw new AppError("Voice assessment not found", HTTP_STATUS.NOT_FOUND);
	return a;
}

export async function listFacultyVoiceAssessments(user: AuthUser) {
	const rows = await prisma.voiceAssessment.findMany({
		where: user.role === "admin" ? {} : { facultyId: user.id },
		orderBy: { createdAt: "desc" },
		include: {
			sessions: { select: { status: true, reviewStatus: true, aiScore: true, facultyScore: true } },
		},
	});
	return rows.map(({ sessions, ...a }) => {
		const done = sessions.filter((s) => s.status === "completed");
		const scores = done
			.map((s) => s.facultyScore ?? s.aiScore)
			.filter((x): x is number => x != null);
		return {
			...serialize(a as Row),
			attempts: sessions.length,
			completed: done.length,
			pendingReview: sessions.filter((s) => s.reviewStatus === "pending").length,
			averageScore: scores.length
				? Math.round((scores.reduce((x, y) => x + y, 0) / scores.length) * 10) / 10
				: null,
		};
	});
}

export async function setVoiceAssessmentPublished(user: AuthUser, id: string, published: boolean) {
	const a = await ownAssessment(user, id);
	const updated = await prisma.voiceAssessment.update({ where: { id }, data: { published } });
	if (published && !a.published) await notifyStudents(id, user.name ?? "Your faculty");
	return serialize(updated);
}

export async function deleteVoiceAssessment(user: AuthUser, id: string) {
	await ownAssessment(user, id);
	// Completed attempts stay (and stay reviewable); they just lose the link.
	await prisma.voiceAssessment.delete({ where: { id } });
	return { id };
}

/** Assessments assigned to this student, with their own attempt status. */
export async function listAssignedVoiceAssessments(user: AuthUser) {
	const me = await prisma.user.findUnique({ where: { id: user.id }, select: { section: true } });
	const rows = await prisma.voiceAssessment.findMany({
		where: { published: true },
		orderBy: { createdAt: "desc" },
		take: 200,
		include: {
			sessions: {
				where: { studentId: user.id },
				select: { id: true, status: true, reviewStatus: true, aiScore: true, facultyScore: true },
			},
		},
	});
	const faculty = await prisma.user.findMany({
		where: { id: { in: [...new Set(rows.map((r) => r.facultyId))] } },
		select: { id: true, name: true },
	});
	const names = new Map(faculty.map((f) => [f.id, f.name]));
	return rows
		.filter((r) => isEligibleSection(parseSections(r.sections), me?.section))
		.map(({ sessions, ...a }) => {
			const attempt = sessions[0] ?? null;
			return {
				...serialize(a as Row),
				facultyName: names.get(a.facultyId) ?? "Faculty",
				overdue: Boolean(a.dueAt && a.dueAt.getTime() < Date.now()),
				attempt: attempt
					? {
							sessionId: attempt.id,
							status: attempt.status,
							reviewStatus: attempt.reviewStatus,
							// Only the faculty-confirmed score is shown on the assignment list.
							finalScore:
								attempt.reviewStatus === "approved" || attempt.reviewStatus === "corrected"
									? attempt.facultyScore
									: null,
						}
					: null,
			};
		});
}

/**
 * Checks a student may start (or resume) an assigned viva. Returns the existing
 * session id to resume, or the assessment to create a new session from.
 */
export async function resolveAssessmentAttempt(user: AuthUser, id: string) {
	const a = await prisma.voiceAssessment.findUnique({ where: { id } });
	if (!a || !a.published) throw new AppError("Voice assessment not found", HTTP_STATUS.NOT_FOUND);
	const me = await prisma.user.findUnique({ where: { id: user.id }, select: { section: true } });
	if (!isEligibleSection(parseSections(a.sections), me?.section))
		throw new AppError("Voice assessment not found", HTTP_STATUS.NOT_FOUND);
	const existing = await prisma.voiceSession.findFirst({
		where: { voiceAssessmentId: id, studentId: user.id },
		orderBy: { createdAt: "desc" },
	});
	if (existing?.status === "completed")
		throw new AppError(
			"You have already completed this voice assessment.",
			HTTP_STATUS.BAD_REQUEST,
		);
	if (existing) return { resumeSessionId: existing.id, assessment: a };
	if (a.dueAt && a.dueAt.getTime() < Date.now())
		throw new AppError("This voice assessment is past its due date.", HTTP_STATUS.BAD_REQUEST);
	return { resumeSessionId: null, assessment: a };
}
