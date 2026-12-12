import { hashPassword } from "better-auth/crypto";
import { prisma } from "../../database";

/**
 * Public demo accounts shown on the login page so judges/visitors can try the
 * Student, Faculty and Support portals. One shared password, one account per
 * portal (a single shared account would have its role flipped under another
 * visitor's feet). Never usable on the admin portal.
 *
 * Isolation: demo users live in their own section (DEM-A), so demo faculty only
 * ever see the demo student, never real students. The accounts are recreated
 * and their password reset on every start, cannot change password/email/2FA,
 * and are exempt from lockout so nobody can lock judges out.
 */

export const DEMO_PASSWORD = process.env.DEMO_PASSWORD || "DemoPortal@2026";
export const DEMO_SECTION = "DEM-A";
const INSTITUTION = "SRM University AP";

export const DEMO_ACCOUNTS = {
	student: { email: "demo.student@integrityos.app", name: "Demo Student", role: "user" },
	faculty: { email: "demo.faculty@integrityos.app", name: "Demo Faculty", role: "faculty" },
	support: { email: "demo.support@integrityos.app", name: "Demo Support", role: "support" },
} as const;

export type DemoPortal = keyof typeof DEMO_ACCOUNTS;

const DEMO_EMAILS: string[] = Object.values(DEMO_ACCOUNTS).map((a) => a.email);

export const demoEnabled = () => process.env.DEMO_ACCOUNTS_ENABLED !== "false";

export function isDemoEmail(email: string | null | undefined): boolean {
	return !!email && DEMO_EMAILS.includes(email.trim().toLowerCase());
}

/** Portal a demo email belongs to (for the "wrong portal" message). */
export function demoPortalOf(email: string): DemoPortal | null {
	const e = email.trim().toLowerCase();
	return (
		(Object.keys(DEMO_ACCOUNTS) as DemoPortal[]).find((p) => DEMO_ACCOUNTS[p].email === e) ?? null
	);
}

async function upsertDemoUser(acc: (typeof DEMO_ACCOUNTS)[DemoPortal], passwordHash: string) {
	const profile = {
		name: acc.name,
		role: acc.role,
		status: "active",
		emailVerified: true,
		twoFactorEnabled: false,
		failedLoginAttempts: 0,
		lockedUntil: null,
		suspendedUntil: null,
		changePasswordAtNextLogin: false,
		verificationStatus: "approved",
		verifiedAt: new Date(),
		institutionName: INSTITUTION,
		department: "Computer Science & Engineering",
		section: DEMO_SECTION,
		...(acc.role === "user"
			? {
					semester: "Semester 5",
					branch: "CSE",
					rollNumber: "DEMO-STUDENT-0001",
					academicId: "DEMO-STUDENT-0001",
				}
			: {
					designation: acc.role === "faculty" ? "Demo Faculty" : "Demo Support Engineer",
					academicId: `DEMO-${acc.role.toUpperCase()}`,
				}),
	};
	const user = await prisma.user.upsert({
		where: { email: acc.email },
		update: profile,
		create: { email: acc.email, ...profile },
	});
	const cred = await prisma.account.findFirst({
		where: { userId: user.id, providerId: "credential" },
	});
	if (cred)
		await prisma.account.update({
			where: { id: cred.id },
			data: { password: passwordHash, accountId: acc.email },
		});
	else
		await prisma.account.create({
			data: {
				userId: user.id,
				accountId: acc.email,
				providerId: "credential",
				password: passwordHash,
			},
		});
	return user;
}

interface DemoQuestion {
	type: "multiple-choice" | "descriptive" | "coding";
	text: string;
	options?: string[];
	correctAnswer: string;
	points: number;
	difficulty: "easy" | "medium" | "hard";
	config?: Record<string, unknown>;
	/** Examiner notes: helps the AI judge explain why an answer is right or wrong. */
	explanation?: string;
}

const mcq = (
	text: string,
	options: string[],
	correctAnswer: string,
	explanation: string,
	difficulty: DemoQuestion["difficulty"] = "easy",
	points = 2,
): DemoQuestion => ({ type: "multiple-choice", text, options, correctAnswer, explanation, difficulty, points });

interface DemoExam {
	id: string;
	title: string;
	description: string;
	duration: number;
	questions: DemoQuestion[];
}

const coding = (language: string, sampleInput: string, sampleOutput: string, testCases: { input: string; output: string; hidden: boolean }[]) => ({
	language,
	sampleInput,
	sampleOutput,
	testCases,
	timeLimitMs: 2000,
	memoryLimitMb: 256,
});

/** Live, AI-proctored exams owned by demo faculty. Every one runs the full proctoring pipeline. */
const DEMO_EXAMS: DemoExam[] = [
	// ───── Quick AI-proctored quizzes (MCQ, instant AI evaluation) ─────
	{
		id: "quiz-data-structures",
		title: "Data Structures Quiz",
		description:
			"AI-proctored quiz on arrays, stacks, queues, trees and hashing. Answers are evaluated by the AI examiner right after you submit.",
		duration: 10,
		questions: [
			mcq(
				"Which data structure follows Last-In, First-Out (LIFO) order?",
				["Queue", "Stack", "Linked list", "Heap"],
				"Stack",
				"A stack removes the most recently pushed element first (push/pop at the top). A queue is FIFO.",
			),
			mcq(
				"What is the worst-case time complexity of searching a balanced binary search tree with n nodes?",
				["O(1)", "O(log n)", "O(n)", "O(n log n)"],
				"O(log n)",
				"A balanced BST keeps its height near log2(n), and a search walks one root-to-leaf path.",
				"medium",
			),
			mcq(
				"Which traversal of a binary search tree visits the keys in sorted order?",
				["Pre-order", "In-order", "Post-order", "Level-order"],
				"In-order",
				"In-order visits left subtree, node, right subtree; for a BST that is ascending key order.",
			),
			mcq(
				"In a hash table, what is a collision?",
				[
					"Two keys hashing to the same bucket",
					"The table running out of memory",
					"A key that hashes to a negative index",
					"Deleting a key that does not exist",
				],
				"Two keys hashing to the same bucket",
				"A collision occurs when different keys produce the same hash index; it is resolved by chaining or open addressing.",
			),
			mcq(
				"Which data structure is best suited to implement a priority queue?",
				["Stack", "Binary heap", "Singly linked list", "Array sorted once at creation"],
				"Binary heap",
				"A binary heap gives O(log n) insert and extract-min/max, which is what a priority queue needs.",
				"medium",
			),
		],
	},
	{
		id: "quiz-java-oop",
		title: "Object-Oriented Programming Quiz",
		description:
			"AI-proctored quiz on classes, inheritance, polymorphism and encapsulation, with instant AI feedback.",
		duration: 10,
		questions: [
			mcq(
				"Which OOP principle hides an object's internal state and exposes it only through methods?",
				["Inheritance", "Encapsulation", "Polymorphism", "Abstraction by subclassing"],
				"Encapsulation",
				"Encapsulation bundles data with the methods that operate on it and restricts direct access (e.g. private fields with getters/setters).",
			),
			mcq(
				"Method overriding is an example of which kind of polymorphism?",
				["Compile-time (static)", "Run-time (dynamic)", "Parametric only", "None, it is inheritance"],
				"Run-time (dynamic)",
				"With overriding, the method that runs is chosen at run time from the object's actual class (dynamic dispatch).",
				"medium",
			),
			mcq(
				"In Java, which keyword is used to inherit from a class?",
				["implements", "extends", "inherits", "super"],
				"extends",
				"A class extends one superclass; it implements interfaces.",
			),
			mcq(
				"What is an abstract class?",
				[
					"A class that cannot be instantiated and may contain abstract methods",
					"A class with only static methods",
					"A class that has no constructor",
					"A class that cannot be extended",
				],
				"A class that cannot be instantiated and may contain abstract methods",
				"An abstract class is a partial implementation: you cannot create it directly, and subclasses must implement its abstract methods. A class that cannot be extended is final.",
				"medium",
			),
			mcq(
				"Defining several methods with the same name but different parameter lists in one class is called…",
				["Overriding", "Overloading", "Shadowing", "Hiding"],
				"Overloading",
				"Overloading is resolved at compile time from the parameter list; overriding replaces a superclass method with the same signature.",
			),
		],
	},
	{
		id: "quiz-python-basics",
		title: "Python Fundamentals Quiz",
		description:
			"AI-proctored quiz on Python data types, control flow and built-ins, evaluated instantly by the AI examiner.",
		duration: 10,
		questions: [
			mcq(
				"What does len([1, [2, 3], 4]) return?",
				["2", "3", "4", "Error"],
				"3",
				"len counts top-level elements: 1, the nested list [2, 3], and 4, so the result is 3.",
			),
			mcq(
				"Which of these Python types is immutable?",
				["list", "dict", "set", "tuple"],
				"tuple",
				"Tuples cannot be changed after creation; lists, dicts and sets can be modified in place.",
			),
			mcq(
				"What is the output of print(7 // 2)?",
				["3.5", "3", "4", "3.0"],
				"3",
				"// is floor division; 7 // 2 is 3 for integers. / would give 3.5.",
			),
			mcq(
				"Which keyword is used to define a function in Python?",
				["func", "def", "function", "lambda only"],
				"def",
				"Functions are defined with def name(params):. lambda creates small anonymous functions.",
			),
			mcq(
				"What does the expression 'a' in {'a': 1, 'b': 2} evaluate to?",
				["True", "False", "1", "KeyError"],
				"True",
				"The in operator on a dict checks the keys; 'a' is a key, so the result is True.",
				"medium",
			),
		],
	},
	{
		id: "quiz-computer-networks",
		title: "Computer Networks Quiz",
		description:
			"AI-proctored quiz on the OSI model, TCP/UDP, IP addressing and DNS, with instant AI evaluation.",
		duration: 10,
		questions: [
			mcq(
				"Which protocol translates a domain name such as example.com into an IP address?",
				["DHCP", "DNS", "ARP", "FTP"],
				"DNS",
				"DNS resolves names to IP addresses. ARP maps IP to MAC addresses; DHCP assigns IP addresses.",
			),
			mcq(
				"Which transport protocol is connectionless and does not guarantee delivery?",
				["TCP", "UDP", "HTTP", "SMTP"],
				"UDP",
				"UDP sends datagrams without a handshake, acknowledgements or retransmission; TCP is connection-oriented and reliable.",
			),
			mcq(
				"How many bits are in an IPv4 address?",
				["16", "32", "64", "128"],
				"32",
				"IPv4 addresses are 32 bits (four octets); IPv6 addresses are 128 bits.",
			),
			mcq(
				"At which OSI layer do routers primarily operate?",
				["Data link", "Network", "Transport", "Application"],
				"Network",
				"Routers forward packets using IP addresses, which is layer 3 (network). Switches work mainly at layer 2.",
				"medium",
			),
			mcq(
				"What does the TCP three-way handshake consist of?",
				["SYN, SYN-ACK, ACK", "SYN, ACK, FIN", "HELLO, ACK, DATA", "REQ, RESP, CLOSE"],
				"SYN, SYN-ACK, ACK",
				"The client sends SYN, the server replies SYN-ACK, and the client confirms with ACK before data flows.",
				"medium",
			),
		],
	},
	{
		id: "demo-live-ai-proctored-exam",
		title: "Live AI-Proctored Assessment",
		description:
			"Try the full exam flow: identity check, live webcam AI proctoring (face, gaze, tab-switch, behaviour), MCQ, written and coding questions, then AI evaluation.",
		duration: 30,
		questions: [
			{
				type: "multiple-choice",
				text: "Which data structure gives O(1) average-time lookup by key?",
				options: ["Linked list", "Hash table", "Binary heap", "Stack"],
				correctAnswer: "Hash table",
				points: 2,
				difficulty: "easy",
			},
			{
				type: "descriptive",
				text: "Explain the difference between a process and a thread, with one example of when you would prefer each.",
				correctAnswer:
					"A process has its own address space; threads share their process's memory. Use processes for isolation (e.g. browser tabs), threads for lightweight concurrency sharing data (e.g. a web server handling requests).",
				points: 5,
				difficulty: "medium",
			},
			{
				type: "coding",
				text: "Write a program that reads an integer N and prints N! (factorial).\n\nInput: one integer 0 ≤ N ≤ 20\nOutput: N!",
				correctAnswer: "Read n, multiply 1..n into a 64-bit integer, print it.",
				points: 10,
				difficulty: "easy",
				config: coding("python", "5", "120", [
					{ input: "5", output: "120", hidden: false },
					{ input: "0", output: "1", hidden: true },
					{ input: "10", output: "3628800", hidden: true },
					{ input: "20", output: "2432902008176640000", hidden: true },
				]),
			},
		],
	},
	{
		id: "demo-proctored-dbms-quiz",
		title: "Proctored DBMS Quiz",
		description: "A short AI-proctored quiz on relational databases: normalisation, keys, joins and transactions.",
		duration: 15,
		questions: [
			{
				type: "multiple-choice",
				text: "Which normal form removes transitive dependencies on the primary key?",
				options: ["1NF", "2NF", "3NF", "BCNF"],
				correctAnswer: "3NF",
				points: 2,
				difficulty: "easy",
			},
			{
				type: "multiple-choice",
				text: "Which ACID property guarantees that a committed transaction survives a crash?",
				options: ["Atomicity", "Consistency", "Isolation", "Durability"],
				correctAnswer: "Durability",
				points: 2,
				difficulty: "easy",
			},
			{
				type: "multiple-choice",
				text: "Which join returns every row of the left table, with NULLs where the right table has no match?",
				options: ["INNER JOIN", "LEFT OUTER JOIN", "CROSS JOIN", "SELF JOIN"],
				correctAnswer: "LEFT OUTER JOIN",
				points: 2,
				difficulty: "easy",
			},
			{
				type: "descriptive",
				text: "What is the difference between a primary key and a foreign key? Give a two-table example.",
				correctAnswer:
					"A primary key uniquely identifies each row of its table; a foreign key is a column that references another table's primary key. Example: orders.customer_id references customers.id.",
				points: 4,
				difficulty: "medium",
			},
		],
	},
	{
		id: "demo-proctored-python-lab",
		title: "Proctored Python Coding Lab",
		description: "Two AI-proctored coding problems run in the sandbox, with hidden test cases.",
		duration: 40,
		questions: [
			{
				type: "coding",
				text: "Read a line of text and print it reversed.\n\nInput: one line\nOutput: the same line, reversed",
				correctAnswer: "print(input()[::-1])",
				points: 8,
				difficulty: "easy",
				config: coding("python", "hello", "olleh", [
					{ input: "hello", output: "olleh", hidden: false },
					{ input: "racecar", output: "racecar", hidden: true },
					{ input: "SRM AP", output: "PA MRS", hidden: true },
				]),
			},
			{
				type: "coding",
				text: "Read an integer N and print the sum of all even numbers from 1 to N inclusive.\n\nInput: one integer 1 ≤ N ≤ 10^6\nOutput: the sum",
				correctAnswer: "n = int(input()); k = n // 2; print(k * (k + 1))",
				points: 12,
				difficulty: "medium",
				config: coding("python", "10", "30", [
					{ input: "10", output: "30", hidden: false },
					{ input: "1", output: "0", hidden: true },
					{ input: "7", output: "12", hidden: true },
					{ input: "1000000", output: "250000500000", hidden: true },
				]),
			},
		],
	},
	{
		id: "demo-proctored-os-networks",
		title: "Proctored OS & Networks Test",
		description: "AI-proctored test on operating systems and computer networks: scheduling, memory, TCP/IP.",
		duration: 20,
		questions: [
			{
				type: "multiple-choice",
				text: "Which CPU scheduling algorithm can cause starvation of long jobs?",
				options: ["Round robin", "First come, first served", "Shortest job first", "FIFO queue"],
				correctAnswer: "Shortest job first",
				points: 2,
				difficulty: "medium",
			},
			{
				type: "multiple-choice",
				text: "At which OSI layer does TCP operate?",
				options: ["Network", "Transport", "Session", "Data link"],
				correctAnswer: "Transport",
				points: 2,
				difficulty: "easy",
			},
			{
				type: "descriptive",
				text: "Explain what a page fault is and what the operating system does when one occurs.",
				correctAnswer:
					"A page fault happens when a process accesses a page that is not in physical memory. The OS traps, finds the page on disk, loads it into a free (or evicted) frame, updates the page table and restarts the instruction.",
				points: 5,
				difficulty: "medium",
			},
		],
	},
];

async function ensureDemoExam(exam: DemoExam, facultyId: string, facultyName: string) {
	const now = new Date();
	const window = {
		facultyId,
		facultyName,
		published: true,
		availabilityStart: new Date(now.getTime() - 60 * 60 * 1000),
		availabilityEnd: new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000),
	};
	await prisma.assessment.upsert({
		where: { id: exam.id },
		// Title/description are refreshed too, so renamed exams (e.g. the dropped
		// "Demo:" prefix) update on existing databases.
		update: { ...window, title: exam.title, description: exam.description },
		create: {
			id: exam.id,
			title: exam.title,
			description: exam.description,
			duration: exam.duration,
			attemptLimit: 1000,
			institutionName: INSTITUTION,
			webcamMonitoring: true,
			faceVerification: true,
			gazeTracking: true,
			tabSwitchDetection: true,
			behavioralAnalysis: true,
			browserLockdown: true,
			allowResume: true,
			maxResumeCount: 10,
			attemptResetAllowed: true,
			...window,
		},
	});
	if ((await prisma.question.count({ where: { assessmentId: exam.id } })) > 0) return;
	await prisma.question.createMany({
		data: exam.questions.map((q, order) => ({
			assessmentId: exam.id,
			order,
			type: q.type,
			text: q.text,
			options: q.options ? JSON.stringify(q.options) : undefined,
			correctAnswer: q.correctAnswer,
			points: q.points,
			difficulty: q.difficulty,
			config: q.config ? JSON.stringify(q.config) : undefined,
			explanation: q.explanation,
		})),
	});
}

/** Creates/refreshes the demo accounts and the demo exams. Safe to run on every start. */
export async function ensureDemoAccounts(): Promise<void> {
	if (!demoEnabled()) return;
	const hash = await hashPassword(DEMO_PASSWORD);
	const users = await Promise.all(
		(Object.keys(DEMO_ACCOUNTS) as DemoPortal[]).map((p) => upsertDemoUser(DEMO_ACCOUNTS[p], hash)),
	);
	const faculty = users[1]!;
	for (const exam of DEMO_EXAMS) await ensureDemoExam(exam, faculty.id, faculty.name);
	console.log(`[Demo] Demo accounts ready (student / faculty / support), ${DEMO_EXAMS.length} proctored exams.`);
}

let demoIdCache: { at: number; ids: string[] } | null = null;
/** User ids of the demo accounts (cached for a minute). */
export async function demoUserIds(): Promise<string[]> {
	if (demoIdCache && Date.now() - demoIdCache.at < 60000) return demoIdCache.ids;
	const rows = await prisma.user.findMany({
		where: { email: { in: DEMO_EMAILS } },
		select: { id: true },
	});
	demoIdCache = { at: Date.now(), ids: rows.map((r) => r.id) };
	return demoIdCache.ids;
}

/** True when a support ticket was raised by a demo account (the only tickets demo support may see). */
export async function isDemoTicket(ticketId: string): Promise<boolean> {
	const t = await prisma.supportTicket.findUnique({
		where: { id: ticketId },
		select: { studentId: true },
	});
	return !!t && (await demoUserIds()).includes(t.studentId);
}

let ensuring: Promise<void> | null = null;
let lastError: string | null = null;
/**
 * Creates the demo accounts at most once per process (retries after a failure).
 * Called at startup and lazily on demo sign-in / the login page, so a failing
 * startup step elsewhere can never leave the demo accounts missing.
 */
export function ensureDemoAccountsOnce(): Promise<void> {
	ensuring ??= ensureDemoAccounts()
		.then(() => {
			lastError = null;
		})
		.catch((err: unknown) => {
			ensuring = null;
			lastError = err instanceof Error ? err.message.slice(0, 300) : String(err).slice(0, 300);
			console.error("[Demo] Could not prepare demo accounts:", err);
			throw err;
		});
	return ensuring;
}

export function demoAccountsError(): string | null {
	return lastError;
}
