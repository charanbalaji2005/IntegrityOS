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
 */
import { prisma } from "../../database";
import * as svc from "./adaption-service";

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
		default:
			console.log("Commands: status | analyze [n] | build-dataset | upload <id> | adapt <id> [--run] | refresh <id> | train <id> | benchmark [--no-adaption]");
	}
}

main()
	.catch((err) => {
		console.error((err as Error).message);
		process.exitCode = 1;
	})
	.finally(() => prisma.$disconnect());
