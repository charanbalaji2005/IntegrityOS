# Integrity OS × Adaption AI: incident intelligence for fair proctoring

HackOdisha partner track: **Best use of Adaption**.

## 1. The problem

Integrity OS already runs live AI proctoring: face and object detection, gaze and head pose, speech, and browser focus. Before this work, every alert went straight to an integrity flag. The local database shows why that's unfair:

- The most frequent alerts were `slow-network`, `SUSPECTED_SPEECH`, `SUSTAINED_HEAD_DEVIATION` and `background-noise`.
- These are signals that network trouble, disability or ordinary behaviour can trigger.
- The original rule logic sent **every** session with any alert to human review. Reviewers drown in false positives, and students get flagged for looking away or for a bad connection.

## 2. What was built

| New (hackathon) | Already existed |
|---|---|
| Incident normalisation and duplicate merging (`incidents.ts`) | Computer-vision and behavioural proctoring pipeline |
| Context-aware, configurable review-priority engine | `ViolationAlert` and timeline events |
| Adaption REST client with retries, timeouts and usage logging (`adaption-client.ts`) | Admin panel and authentication |
| Adaption LLM incident classifier with strict output validation (`adaption-classifier.ts`) | Exam submission flow |
| Human review: confirm, dismiss, correct, mark technical, note, approve for training | |
| Versioned, session-split datasets, upload to Adaption, Adaptive Data deduplication, row validation | |
| AutoScientist training runs, model versions, an evaluation gate, rollback | |
| Benchmark of rules vs context engine vs Adaption on held-out sessions | |
| Admin "Adaption AI" dashboard, plus JSON and PDF session reports | |

Code: `backend/src/features/adaption/`, `src/admin/AdaptionPanel.tsx`. Database migration: `20261212120000_adaption_ai`.

## 3. Adaption technologies actually used

All endpoints were verified against https://docs.adaptionlabs.ai/api. There is no Node SDK, so the integration calls the documented REST API directly.

| Capability | Endpoint | Used for |
|---|---|---|
| Models | `GET /api/v1/models` | Connection check; choosing `ADAPTION_MODEL` |
| Chat completions (OpenAI-compatible) | `POST /api/v1/chat/completions` | Live incident classification |
| Datasets: create and upload | `POST /api/v1/datasets` → `PUT upload_instructions.url` → `POST /api/v1/datasets/{id}/upload/complete` | Uploading the training split (JSONL, `processing_mode: raw`, prompt/completion) |
| Adaptive Data | `POST /api/v1/datasets/{id}/adapt` (with `estimate`, `recipes.deduplication`) | Credit estimate, then near-duplicate removal |
| Status and evaluation | `GET /api/v1/datasets/{id}/status`, `/evaluation`, `/download` | Polling, quality grade, post-adaptation row validation |
| AutoScientist | `POST /api/v1/autoscientist`, `GET /api/v1/autoscientist/{id}` | Automated fine-tuning runs and their progress |

**Auth:** `Authorization: Bearer $ADAPTION_API_KEY`, server-side only.

**Retry behaviour** mirrors the official Python SDK:
- 2 retries with exponential backoff;
- retried statuses: 408, 409, 429 and 5xx;
- a per-request timeout;
- `Retry-After` is honoured.

## 4. Architecture and data flow

```mermaid
flowchart LR
  A[Live proctoring<br/>CV · browser · audio] -->|ViolationAlert / timeline| B[Normalise + merge duplicates<br/>anonymize · HMAC session id]
  B --> C1[Rules baseline<br/>pre-existing behaviour]
  B --> C2[Context engine<br/>local, always available]
  B -->|anonymized JSON only| C3[Adaption chat completions<br/>validated label JSON]
  C2 --> D[Review priority 0–100<br/>configurable bands]
  C3 --> D
  D --> E[Admin dashboard<br/>human review]
  E -->|approved labels| F[Dataset vN<br/>session-level train/val/test]
  F -->|train split JSONL| G[Adaption Adaptive Data<br/>dedup · evaluation]
  G --> H[AutoScientist run]
  F -->|held-out test| I[Benchmark<br/>rules vs context vs Adaption]
  I -->|evaluation gate| J[Activate / roll back model version]
```

- **Review priority:** always computed by the deterministic engine, so a model can never inflate it.
- **Model output:** must parse into one of the 5 labels, or the system falls back to the local engine.
- **Session reports:** JSON and PDF are generated from this pipeline (section 8).

## 5. Privacy and fairness safeguards

- **What leaves the platform:** only the anonymized `IncidentRecord`, which contains:
  - event kinds, relative times, durations, detection counts, severities and confidences;
  - the exam's proctoring policy flags;
  - an HMAC-pseudonymous session id.
- **What never leaves:** names, emails, ids, images, video, audio, biometrics and answers.
- **Fairness rules** (unit-tested):
  - Gaze or head movement, eye closure, facial expression and background noise are **context only**; their weight is 0.
  - Technical issues **reduce** priority.
  - A burst of detections counts once.
  - The model can't escalate a purely technical session.
- **Human oversight:** the score is a **review priority**, never a probability of cheating. Nothing disqualifies a candidate automatically, and reports use neutral wording.
- **Admin controls:**
  - live classification can be switched off;
  - configurable retention (unreviewed predictions are deleted after N days);
  - every action is audit-logged (`adaption_audit_logs`);
  - all endpoints are admin-only.

## 6. Dataset preparation

1. Administrators review sessions. Only reviews marked **"use for training"** become samples, using the latest label per session.
2. **Split by session**, never by row, using a deterministic hash: 70% train, 15% validation, 15% test. This prevents leakage between splits.
3. Every version stores its **provenance**: feedback ids, seed, prompt version and builder. It also reports **class imbalance** (labels under 10%).
4. The train split is uploaded as JSONL (`prompt`, `completion`). Adaptive Data runs **deduplication**. Afterwards the processed file is downloaded and every row is validated (parseable, valid label) before training.
5. Synthetic data: Adaption's `expand` and `augment` exist, but they aren't enabled by default. Synthetic incidents must be human-validated before they're used for fairness evaluation.

## 7. Training and evaluation

- **AutoScientist** starts only when the dataset has at least **1,000 rows**, Adaption's documented SFT minimum. The run's best win-rate and iterations are tracked.
- **Benchmark:** the same held-out sessions go through all three systems. It measures:
  - accuracy, macro precision, recall and F1, and per-class metrics;
  - the confusion matrix;
  - false-positive and false-negative rates, where "flagged" means requires review or potential violation;
  - expected calibration error;
  - mean and p95 latency, and throughput.
- **Activation gate** for an Adaption model:
  - at least 20 held-out samples;
  - macro-F1 not below the local engine;
  - a false-positive rate no more than 2 points higher.
- **Rollback** re-activates the previous version.

**Limitation:** an AutoScientist run produces a downloadable fine-tuned model artifact (`.tgz`). Serving it needs your own inference host. The live classifier therefore uses a hosted Adaption model through chat completions. Training results are tracked, but a fine-tuned model is never auto-deployed.

## 8. Measured results

**No numbers are invented here.** Measured on the development database (2026-12-12): 4 real submitted sessions.

| Session events (merged episodes) | Original rules | Context engine | Adaption (`glm-5.3-flash`) |
|---|---|---|---|
| speech ×11, network ×6, head ×6, tab ×2, interruption | requires_human_review (100) | insufficient_evidence (22) | requires_human_review (22) |
| speech ×1, network ×2, interruption | requires_human_review (45) | insufficient_evidence (12) | insufficient_evidence (12) |
| speech ×2, network ×1, interruption | requires_human_review (40) | insufficient_evidence (8) | requires_human_review (8) |
| speech ×1, network ×4, devtools/clipboard ×1, interruption | requires_human_review (30) | insufficient_evidence (6) | requires_human_review (6) |

Numbers in brackets are the review priority. Adaption's live calls averaged about 6 s each. Model choice was based on measurement:
- `deepseek-v4-flash` and `glm-5.3-flash` both initially returned empty content, because reasoning used the whole token budget (`finish_reason: length`).
- With the documented `reasoning_effort: "low"`, both returned valid JSON. `glm-5.3-flash` used 135 completion tokens versus 660, so it was selected.

These sessions have **no human labels yet**, so precision, recall and F1 can't be measured. Running `benchmark` before there are reviews refuses with "No labelled sessions in the held-out test split yet". Run the benchmark after reviewing sessions; the dashboard then shows the measured comparison.

## 9. Reproduce

```bash
# backend/.env (never commit; never use a VITE_ variable)
ADAPTION_API_KEY=pt_live_...
ADAPTION_MODEL=<an id from GET /api/v1/models>
# optional: ADAPTION_BASE_URL, ADAPTION_TIMEOUT_MS, ADAPTION_HASH_SECRET

cd backend
npx prisma migrate deploy
npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts status
npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts analyze 50
# review sessions in Admin → Adaption AI, approve for training, then:
npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts build-dataset
npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts upload <datasetId>
npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts adapt <datasetId>         # credit estimate
npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts adapt <datasetId> --run   # deduplicate
npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts refresh <datasetId>
npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts benchmark
npx vitest run src/features/adaption                                                       # 13 unit tests
```

## 10. Live demo script

1. **Admin → Adaption AI.** The connection card shows the Adaption models and their latency.
2. **Take a proctored exam** as the demo student (`demo.student@integrityos.app` / `DemoPortal@2026`). Look away, turn the camera off for a moment, and switch tabs once. Then submit. Analysis runs automatically on submit.
3. **In the review queue**, compare the session's rules, context and Adaption outputs side by side, using the JSON report or the PDF. Review it: dismiss, correct or confirm, and mark "use for training".
4. **Build a dataset version, upload it to Adaption**, get the credit estimate, and run Adaptive Data.
5. **Run the benchmark.** Show the measured false-positive rate of the original rules against the context engine and Adaption, then the activation gate deciding whether Adaption may become the active classifier.

## 11. Known limitations

- Adaption's docs don't publish rate limits or an error-body schema. The client treats 429 and 5xx as retryable and logs status and latency for every call.
- Adaption has no dedicated classification endpoint. Classification uses an LLM with schema-validated JSON output.
- A meaningful benchmark needs dozens to hundreds of reviewed sessions. The development database has very few submitted sessions.
