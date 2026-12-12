/**
 * Reproducible Adaption pipeline commands (same code paths as the admin UI).
 *
 *   npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts <command>
 *
 *   status                 connection check (GET /api/v1/models)
 *   analyze [limit]        classify the most recent submitted sessions
 *   build-dataset          build a session-split dataset version from approved reviews
 *   upload <datasetId>     upload the training split to Adaption (JSONL, raw mode)
 *   adapt <datasetId> [--run]   Adaptive Data credit estimate (or start the run with --run)
 *   refresh <datasetId>    poll status/evaluation; validate rows after adaptation
 *   train <datasetId>      start an AutoScientist run (needs >= 1000 rows)
 *   benchmark [--no-adaption]   rules vs context vs Adaption on the held-out split; prints JSON
 *   scripted [--no-adaption] [--offline]
 *                          the 12-case scripted pilot (same cases for every system). Writes the
 *                          case list, raw outputs and a results table to eval/scripted-pilot/.
 *                          --offline: no database (default risk settings, ADAPTION_MODEL from env)
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { env } from "../../config/env";
import { prisma } from "../../database";
import { adaptionConfigured } from "./adaption-client";
import * as svc from "./adaption-service";
import { DEFAULT_RISK_CONFIG } from "./incidents";
import { SCRIPTED_CASES } from "./scripted-cases";

const actor: svc.Actor = { id: "cli", name: "CLI", role: "admin" };

async function main() {
	const [cmd, arg, flag] = process.argv.slice(2);
	switch (cmd) {
		case "status":
			return console.log(JSON.stringify(await svc.connectionStatus(true), null, 2));
		case "analyze": {
			const attempts = await prisma.assessmentAttempt.findMany({ where: { status: { in: ["submitted", "graded"] } }, orderBy: { submittedAt: "desc" }, take: Number(arg) || 25, select: { id: true } });
			for (const a of attempts) {
				const r = await svc.analyzeAttempt(a.id);
				console.log(r.predictions.map((p) => `${p.source}:${p.category}(${p.reviewPriority})`).join("  "));
			}
			return;
		}
		case "build-dataset":
			return console.log(JSON.stringify(await svc.buildDataset(actor), null, 2));
		case "upload":
			return console.log(JSON.stringify(await svc.uploadDataset(actor, arg!), null, 2));
		case "adapt":
			return console.log(JSON.stringify(await svc.adaptDataset(actor, arg!, flag !== "--run"), null, 2));
		case "refresh":
			return console.log(JSON.stringify(await svc.refreshDataset(arg!), null, 2));
		case "train":
			return console.log(JSON.stringify(await svc.startTraining(actor, arg!), null, 2));
		case "benchmark": {
			const r = await svc.runBenchmark(actor, { includeAdaption: arg !== "--no-adaption" });
			return console.log(JSON.stringify({ testSamples: r.testSamples, notes: r.notes, results: r.results }, null, 2));
		}
		case "scripted": {
			const flags = process.argv.slice(3);
			const includeAdaption = !flags.includes("--no-adaption");
			const offline = flags.includes("--offline");
			const ev = offline
				? { ...(await svc.scriptedEvaluation(DEFAULT_RISK_CONFIG, includeAdaption && adaptionConfigured() ? (env.ADAPTION_MODEL ?? null) : null)), adaptionModel: includeAdaption && adaptionConfigured() ? (env.ADAPTION_MODEL ?? null) : null }
				: await svc.runScriptedEvaluation(actor, { includeAdaption });
			writePilot(ev);
			return;
		}
		default:
			console.log("Commands: status | analyze [n] | build-dataset | upload <id> | adapt <id> [--run] | refresh <id> | train <id> | benchmark [--no-adaption] | scripted [--no-adaption] [--offline]");
	}
}

type PilotRun = Awaited<ReturnType<typeof svc.scriptedEvaluation>> & { adaptionModel: string | null };

/** Writes the case list, raw outputs and a Markdown results table next to the repo (eval/scripted-pilot). */
function writePilot(ev: PilotRun) {
	const dir = join(process.cwd(), "eval", "scripted-pilot");
	mkdirSync(dir, { recursive: true });
	const stamp = new Date().toISOString().replace(/[:.]/g, "-");
	writeFileSync(join(dir, "cases.json"), `${JSON.stringify(SCRIPTED_CASES, null, 2)}\n`);
	const rawName = `raw-${stamp}.json`;
	writeFileSync(join(dir, rawName), `${JSON.stringify({ ranAt: new Date().toISOString(), adaptionModel: ev.adaptionModel, results: ev.results, fallbackReasons: ev.fallbackReasons, perCase: ev.perCase, verdict: ev.verdict }, null, 2)}\n`);

	const sys = Object.values(ev.results);
	const n = ev.perCase.length;
	const md = [
		"# Scripted pilot: same 12 cases for every system",
		"",
		`Run: ${new Date().toISOString()} · Adaption model: ${ev.adaptionModel ?? "not run"} · raw outputs: [${rawName}](${rawName}) · case list: [cases.json](cases.json)`,
		"",
		"Scripted pilot on synthetic event records (no real student data), labelled before any system was run. This is **not** a real-world accuracy figure. 'Sent to review' means the label is `requires_human_review` or `potential_policy_violation`. A review flag is a request for a human to look, not a cheating verdict.",
		"",
		"| System | False alarms | Missed violations | Fallbacks |",
		"|---|---|---|---|",
		...Object.entries(ev.results).map(([k, r]) => `| ${r.name} | ${r.falseAlarms} / ${r.benignTotal} | ${r.missedViolations} / ${r.violationTotal} | ${k === "adaption" ? `${r.fallbacks} / ${n}` : "n/a"} |`),
		"",
		ev.verdict,
		"",
		...(Object.keys(ev.fallbackReasons).length ? [`Fallback reasons: ${Object.entries(ev.fallbackReasons).map(([r, c]) => `${r} (${c})`).join("; ")}`, ""] : []),
		"## Per case",
		"",
		`| Case | Scenario | Should be reviewed? | ${sys.map((r) => r.name).join(" | ")} |`,
		`|---|---|---|${sys.map(() => "---").join("|")}|`,
		...ev.perCase.map((c) => `| ${c.key} | ${c.title} | ${c.violation ? "yes" : "no"} | ${Object.values(c.predictions).map((p) => `${p.label}${p.correct ? "" : " ✗"}`).join(" | ")} |`),
		"",
		"✗ = wrong review decision for that case.",
		"",
	].join("\n");
	writeFileSync(join(dir, "RESULTS.md"), md);
	console.log(md);
	console.log(`Wrote ${dir}`);
}

main()
	.catch((err) => {
		console.error((err as Error).message);
		process.exitCode = 1;
	})
	.finally(() => prisma.$disconnect());
