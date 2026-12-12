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

**No numbers are invented here.**

### 8a. Scripted pilot: same 12 cases, three systems (2026-12-12)

This is a **scripted pilot, not real-world accuracy.**
- **The cases:** 12 sessions built from synthetic proctoring events. No real student data was used.
- **The labels:** each case was labelled "should be reviewed" or "should not be reviewed" before any system ran on it. 6 cases are harmless or technical; 6 are clear policy violations.
- **The rule for "sent to review":** one definition for every system. A session counts as sent to review if its label is `requires_human_review` or `potential_policy_violation`.
- **The Adaption workflow:** this is the deployed path, Adaption's answer or the local fallback when a call fails. A failed call stays in the comparison, scored with the fallback's answer.

| System | False alarms (of 6) | Missed violations (of 6) | Fallbacks (of 12) |
|---|---|---|---|
| Original rules (before HackOdisha) | 6 | 0 | n/a |
| Local context engine | **0** | 0 | n/a |
| Adaption workflow (`glm-5.3-flash`) + local fallback | 2 | 0 | 0 |

**What this shows:**
- The rule change removed every false alarm on these cases without missing a violation.
- **The local engine did better than Adaption here.** Adaption also sent two harmless sessions to review: B5 (reading questions aloud) and B6 (an OS pop-up stole focus once).
- Adaption did label the Wi-Fi and webcam cases more precisely, as `technical_interruption` where the local engine said `insufficient_evidence`. Neither sends those cases to review.

**Caveats:**
- n = 12, from one run.
- The cases were written by the same team that built the context engine. This shows the engine behaves as designed, not that it generalises.
- A review flag means a person should look. It is not a cheating verdict.

**Files:**
- Case list: [`backend/eval/scripted-pilot/cases.json`](backend/eval/scripted-pilot/cases.json)
- Raw outputs per case and system: [`backend/eval/scripted-pilot/`](backend/eval/scripted-pilot/)
- Results table: [`RESULTS.md`](backend/eval/scripted-pilot/RESULTS.md)

### 8b. Live development sessions (unlabelled)

Measured on the development database (2026-12-12): 4 real submitted sessions.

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
npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts scripted                  # 12-case scripted pilot → eval/scripted-pilot/
npx tsx -r tsconfig-paths/register src/features/adaption/cli.ts scripted --offline --no-adaption   # same, no DB, no API calls
npx vitest run src/features/adaption                                                       # 16 unit tests
```

## 10. Live demo script (about 4 minutes)

The demo opens with the result, then shows two cases that explain it, and ends on the comparison table. **Say what the table says.** If the local engine has fewer errors than the Adaption workflow, say so; don't claim Adaption improved accuracy.

1. **The question (15 s).** "Does the new workflow send fewer innocent students for review without missing more real violations?"
2. **The result (45 s).** Admin → Adaption AI → **Scripted pilot** card → *Run scripted pilot*:
   - The pilot is 12 synthetic sessions, labelled before testing: 6 harmless or technical, 6 clear violations.
   - Read the three systems' **false alarms** and **missed violations**, and the Adaption workflow's **fallback count**.
   - Read the verdict sentence out loud. It's computed from the numbers.
   - Measured result (scripted pilot, `glm-5.3-flash`):

     | System | False alarms | Missed violations |
     |---|---|---|
     | Original rules | 6 of 6 | 0 of 6 |
     | Local context engine | 0 of 6 | 0 of 6 |
     | Adaption workflow | 2 of 6 (B5, B6) | 0 of 6 |

     There were 0 fallbacks.
   - Say it plainly: the new workflow stops sending innocent students to review, and misses nothing. On this pilot, **the local engine did that, not Adaption.**
3. **A harmless interruption that doesn't need review (60 s).**
   - Click **B3 · Wi-Fi drops twice and reconnects**, or **B4 · Webcam disconnects briefly**.
   - Walk through the timeline: network problem, browser focus lost while reconnecting, session reconnected.
   - The original rules send it to review. The local engine and the Adaption workflow both correctly keep it out of review.
4. **A real violation that reaches faculty (60 s).**
   - Click **V1 · Second person whispering answers**.
   - The timeline reads as plain evidence: a second person in frame for ~25 s and speech at the same time, then again later.
   - It's sent for review with a priority, an explanation and possible innocent explanations. Stress that a human makes the decision, not the model.
5. **Optional, live (45 s).** Sign in as `demo.student@integrityos.app` / `DemoPortal@2026` and take the demo exam: look away, mute the Wi-Fi briefly, then submit. In the review queue, show the three classifications and the PDF report.
6. **Close on the comparison table (30 s).** Return to the scripted card and state the numbers as measured.
   - **Where Adaption didn't help.** It sent two harmless sessions to review: B5, reading questions aloud (which can be an accessibility need), and B6, an OS pop-up taking focus. So it is **not** the active classifier. The activation gate keeps the local engine until Adaption matches or beats it on held-out reviewed sessions.
   - **What Adaption does add.**
     - It writes plain-language explanations and innocent alternatives for each session, independently of the local rules.
     - It provides the pipeline (reviewed labels → Adaptive Data deduplication and quality grading → AutoScientist) that can turn faculty reviews into a model trained on this platform's own data.
   - **Don't claim a gain the table doesn't show.**
   - **Caveat to state out loud.** The same team wrote the 12 cases and the local engine's rules, so the engine's 0 / 0 is optimistic. The real test is the held-out benchmark on independently reviewed sessions, with independently written cases.

What **not** to show: training runs or dataset uploads unless they've genuinely finished; held-out metrics if there are no reviewed sessions (the card says so); any percentage that isn't on screen.

## 11. Known limitations

- Adaption's docs don't publish rate limits or an error-body schema. The client treats 429 and 5xx as retryable and logs status and latency for every call.
- Adaption has no dedicated classification endpoint. Classification uses an LLM with schema-validated JSON output.
- A meaningful benchmark needs dozens to hundreds of reviewed sessions. The development database has very few submitted sessions.

## 12. Prior work disclosure (for the organisers)

Integrity OS existed before this hackathon. The git history shows its first commit, `7f83028`, on **2026-11-18**, with the platform already deployed. Ask the HackOdisha organisers to confirm that the project is eligible, and include this section in the submission.

**Existed before the hackathon** (not claimed as hackathon work):
- exam delivery, the student, faculty, support and admin portals, and authentication;
- the computer-vision and behavioural proctoring pipeline, which produces the `ViolationAlert` events;
- plagiarism detection, the support hub, the coding environment and the other platform features.

**Built for the Adaption track** (2026-12-12 to 2026-12-13, everything under `backend/src/features/adaption/` and `src/admin/AdaptionPanel.tsx`):
- incident normalisation and duplicate merging, the context engine and review-priority scoring;
- the Adaption client, classifier, dataset pipeline, AutoScientist integration, benchmark, scripted pilot, model versions and gate;
- the Adaption AI dashboard, review queue, reports, this document and the tests.

The original rule-based behaviour is reproduced as the **"Original rules (before)"** baseline (`classifyRules`), so every comparison is against what the platform did before this work.
