/**
 * Deterministic static analysis of a student's submission. It grounds CodeVerify
 * questions in real line numbers and gives the LLM facts it cannot hallucinate.
 * Heuristic (regex based), not a compiler: results are hints, never verdicts.
 */

export type CodeLanguage = "python" | "c" | "cpp" | "java" | "javascript";

export interface CodeFunction {
	name: string;
	startLine: number;
	endLine: number;
	recursive: boolean;
}

export interface CodeAnalysis {
	language: CodeLanguage;
	lineCount: number;
	functions: CodeFunction[];
	dataStructures: string[];
	maxLoopDepth: number;
	/** Rough complexity hint from loop nesting / recursion. */
	complexityHint: string;
	handlesEmptyInput: boolean;
	hasErrorHandling: boolean;
	/** Interesting lines a question can point at (1-based). */
	keyLines: { line: number; reason: string }[];
}

export const SUPPORTED_LANGUAGES: CodeLanguage[] = ["python", "c", "cpp", "java", "javascript"];

export function normalizeLanguage(raw: string | null | undefined, code = ""): CodeLanguage {
	const v = (raw ?? "").toLowerCase();
	if (v.includes("python") || v === "py") return "python";
	if (v.startsWith("c++") || v.includes("cpp")) return "cpp";
	if (v === "c") return "c";
	if (v.includes("java") && !v.includes("script")) return "java";
	if (v.includes("javascript") || v === "js" || v.includes("node") || v.includes("typescript"))
		return "javascript";
	// Guess from the code itself.
	if (/^\s*def\s+\w+\(|^\s*import\s+\w+$|print\(/m.test(code)) return "python";
	if (/#include\s*<(iostream|vector|map|string)>|std::/.test(code)) return "cpp";
	if (/#include\s*</.test(code)) return "c";
	if (/public\s+(static\s+)?\w+.*\(|System\.out/.test(code)) return "java";
	return "javascript";
}

const STRUCTURES: { name: string; re: RegExp }[] = [
	{
		name: "hash map",
		re: /(dict\(|\{\s*\}|HashMap|unordered_map|std::map|\bmap<|new Map\(|Counter\(|defaultdict)/,
	},
	{ name: "set", re: /(set\(|HashSet|unordered_set|std::set|new Set\()/ },
	{
		name: "dynamic array / list",
		re: /(ArrayList|vector<|list\(|\[\s*\]|\.append\(|\.push\(|push_back)/,
	},
	{ name: "stack", re: /(Stack<|std::stack|stack<|\.pop\(\))/ },
	{ name: "queue / deque", re: /(Queue<|deque|LinkedList<|std::queue|queue<|shift\(\))/ },
	{ name: "heap / priority queue", re: /(heapq|PriorityQueue|priority_queue)/ },
	{ name: "fixed array", re: /\w+\s*\[\s*\d*\s*\]\s*(=|;)|new \w+\[/ },
	{
		name: "linked structure (pointers / nodes)",
		re: /->next|\.next\b|struct\s+\w*[Nn]ode|class\s+\w*Node/,
	},
];

const LOOP_RE = /^\s*(for|while)\b|\.forEach\(|^\s*do\s*\{/;

function functionPatterns(lang: CodeLanguage): RegExp {
	switch (lang) {
		case "python":
			return /^\s*def\s+([A-Za-z_]\w*)\s*\(/;
		case "javascript":
			return /^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(|^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/;
		default:
			// C / C++ / Java: "<type> name(...) {"  (excludes control keywords)
			return /^\s*(?:(?:public|private|protected|static|final|inline|virtual|const|unsigned|signed)\s+)*[A-Za-z_][\w<>,:*&\s[\]]*?\s+\**([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?(?:throws [\w, ]+)?\{?\s*$/;
	}
}

const NOT_FUNCTIONS = new Set([
	"if",
	"for",
	"while",
	"switch",
	"return",
	"catch",
	"else",
	"new",
	"sizeof",
]);

function indentOf(line: string): number {
	return line.length - line.trimStart().length;
}

function findFunctionEnd(lines: string[], start: number, lang: CodeLanguage): number {
	if (lang === "python") {
		const base = indentOf(lines[start]);
		let end = start;
		for (let i = start + 1; i < lines.length; i++) {
			if (!lines[i].trim()) continue;
			if (indentOf(lines[i]) <= base) break;
			end = i;
		}
		return end;
	}
	let depth = 0;
	let opened = false;
	for (let i = start; i < lines.length; i++) {
		for (const ch of lines[i]) {
			if (ch === "{") {
				depth++;
				opened = true;
			} else if (ch === "}") depth--;
		}
		if (opened && depth <= 0) return i;
		if (!opened && i > start + 1) return start; // prototype / arrow without braces
	}
	return lines.length - 1;
}

/** Loop nesting depth, by indentation for Python and brace depth otherwise. */
function maxLoopNesting(lines: string[], lang: CodeLanguage): number {
	let max = 0;
	if (lang === "python") {
		const stack: number[] = [];
		for (const line of lines) {
			if (!line.trim() || line.trim().startsWith("#")) continue;
			const ind = indentOf(line);
			while (stack.length && stack[stack.length - 1] >= ind) stack.pop();
			if (LOOP_RE.test(line)) {
				stack.push(ind);
				max = Math.max(max, stack.length);
			}
		}
		return max;
	}
	const loopDepths: number[] = [];
	let depth = 0;
	for (const line of lines) {
		if (LOOP_RE.test(line)) {
			loopDepths.push(depth);
			max = Math.max(max, loopDepths.length);
		}
		for (const ch of line) {
			if (ch === "{") depth++;
			else if (ch === "}") {
				depth--;
				while (loopDepths.length && loopDepths[loopDepths.length - 1] >= depth) loopDepths.pop();
			}
		}
	}
	return max;
}

export function analyzeCode(code: string, rawLanguage?: string | null): CodeAnalysis {
	const language = normalizeLanguage(rawLanguage, code);
	const lines = code.replace(/\r\n/g, "\n").split("\n");
	const fnRe = functionPatterns(language);

	const functions: CodeFunction[] = [];
	for (let i = 0; i < lines.length; i++) {
		const m = lines[i].match(fnRe);
		const name = m?.[1] ?? m?.[2];
		if (!name || NOT_FUNCTIONS.has(name)) continue;
		const end = findFunctionEnd(lines, i, language);
		const body = lines.slice(i + 1, end + 1).join("\n");
		functions.push({
			name,
			startLine: i + 1,
			endLine: end + 1,
			recursive: new RegExp(`\\b${name}\\s*\\(`).test(body),
		});
	}

	const dataStructures = STRUCTURES.filter((s) => s.re.test(code)).map((s) => s.name);
	const maxLoopDepth = maxLoopNesting(lines, language);
	const recursive = functions.some((f) => f.recursive);
	const sorts = /\b(sort\(|sorted\(|Arrays\.sort|Collections\.sort|std::sort|qsort)/.test(code);

	let complexityHint: string;
	if (recursive) complexityHint = "recursive — depends on branching factor and depth";
	else if (maxLoopDepth >= 3) complexityHint = "likely O(n^3) or worse (3+ nested loops)";
	else if (maxLoopDepth === 2) complexityHint = "likely O(n^2) (nested loops)";
	else if (sorts) complexityHint = "likely O(n log n) (sorting)";
	else if (maxLoopDepth === 1) complexityHint = "likely O(n) (single loop)";
	else complexityHint = "likely O(1) or dominated by library calls";

	const handlesEmptyInput =
		/(len\(\w+\)\s*==\s*0|not\s+\w+\s*:|\.length\s*===?\s*0|\.size\(\)\s*==\s*0|\.isEmpty\(\)|\.empty\(\)|==\s*NULL|==\s*nullptr|===?\s*null)/.test(
			code,
		);
	const hasErrorHandling = /\b(try\s*[:{]|except\b|catch\s*\(|throw\b|raise\b)/.test(code);

	const keyLines: { line: number; reason: string }[] = [];
	lines.forEach((line, i) => {
		if (keyLines.length >= 12) return;
		if (LOOP_RE.test(line)) keyLines.push({ line: i + 1, reason: "loop" });
		else if (STRUCTURES.some((s) => s.re.test(line)))
			keyLines.push({ line: i + 1, reason: "data structure" });
		else if (/^\s*(if|elif|else if)\b/.test(line)) keyLines.push({ line: i + 1, reason: "branch" });
		else if (/\breturn\b/.test(line)) keyLines.push({ line: i + 1, reason: "return" });
	});

	return {
		language,
		lineCount: lines.length,
		functions,
		dataStructures,
		maxLoopDepth,
		complexityHint,
		handlesEmptyInput,
		hasErrorHandling,
		keyLines,
	};
}

/** Prefixes each line with its number so the LLM can cite exact lines. */
export function numberLines(code: string, maxLines = 400): string {
	return code
		.replace(/\r\n/g, "\n")
		.split("\n")
		.slice(0, maxLines)
		.map((l, i) => `${String(i + 1).padStart(3, " ")} | ${l}`)
		.join("\n");
}

const KEYWORDS = new Set(
	"def return if else elif for while in not and or int float char void public private static class new import from include using namespace std const let var function true false null none self this print printf cout cin main string bool long double struct break continue try except catch throw raise lambda".split(
		" ",
	),
);

/**
 * Identifiers from the student's code (variable / function names) so speech
 * recognition spells them as written: "seen" rather than "scene".
 */
export function codeVocabulary(code: string | null | undefined, max = 30): string {
	if (!code) return "";
	const counts = new Map<string, number>();
	for (const m of code.matchAll(/[A-Za-z_][A-Za-z0-9_]{2,}/g)) {
		const w = m[0];
		if (KEYWORDS.has(w.toLowerCase())) continue;
		counts.set(w, (counts.get(w) ?? 0) + 1);
	}
	const words = [...counts.entries()]
		.sort((a, b) => b[1] - a[1])
		.slice(0, max)
		.map(([w]) => w);
	return words.length ? `In my code I used ${words.join(", ")}.` : "";
}
