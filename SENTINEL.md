# Integrity Sentinel: active AI invigilator

Integrity OS used to log a concern and leave the student to find out from a score afterwards. Sentinel adds a feedback loop during the exam: it tells the student what to fix, checks that they fixed it, and asks a person only when a policy concern persists.

**Detect → Notify → Correct → Verify → Resolve** (or escalate to a human)

## How it works

```
camera ─► on-device quality check (1 Hz) ─────────────┐
camera ─► server pipeline (face, pose, COCO-SSD) ─────┤ per-frame `live` snapshot
microphone ─► on-device speech heuristic ─────────────┼─► observations ─► rule engine ─► 5 s corrective popup
browser ─► tab / full screen / network agents ────────┘       (500 ms tick)      ├─► spoken instruction (SpeechSynthesis)
                                                                                 ├─► camera hold: blocking screen, clock frozen
                                                                                 ├─► timeline row (POST /api/ai-proctoring/sentinel-event)
                                                                                 ├─► live proctor card + alert (socket `proctor-sentinel`)
                                                                                 └─► markers in the faculty recording player
```

- **Rule engine:** `src/app/proctoring/sentinel/rules.ts`, pure and unit-tested. Each rule has:
  - an id and a category (`policy`, `attention` or `technical`);
  - a minimum detector confidence;
  - a confirmation time, a voice delay, a persistence limit and a resolve time;
  - a voice cooldown and a repetition threshold;
  - a severity and a voice priority;
  - an escalation flag and an accessibility exemption.
- **Lifecycle:** NORMAL → DETECTED → CONFIRMING → WARNING_SENT → AWAITING_CORRECTION → RESOLVED, or → PERSISTENT → ESCALATED. A proctor's review moves it to HUMAN_REVIEWED. One continuous condition counts as one occurrence. A reading the engine can't trust is treated as "no change", never as "fixed".

### Escalation levels

| Level | Condition | What happens |
|---|---|---|
| 1 | Condition held for `confirmMs` | Corrective popup (non-blocking, closes after 5 s) |
| 2 | Still present after `voiceAfterMs` | Spoken instruction plus the popup again; logged to the timeline |
| 3 | Repeated `repeatThreshold` times in 10 min | Prominent warning; incident recorded for review |
| 4 | Policy concern still present after `persistMs` | Live proctor alerted |
| 5 | A person reviews it | The proctor decides. Sentinel never pauses, fails, scores or ends an exam |

### Fairness rules (enforced in code and tests)

- **Technical issues are help, never incidents.** Camera quality, a covered or frozen camera, low resolution, microphone and network problems are never recorded and never escalated.
- **A dead camera doesn't count as a missing face.** When the camera is covered, frozen or disconnected, the face and object rules get no reading at all.
- **Looking away is a reminder only.** It is never recorded or escalated.
- **Accessibility accommodations** switch off the gaze and talking rules completely.
- **Audio never changes the integrity score.** The old blocking noise popup, and its 10-point penalty, are gone. Ordinary background noise is ignored entirely (the rule is off by default); only talking gets a warning.

### What the student sees

There is no Sentinel panel and no warning log: monitoring runs silently. The student sees only:
- a short corrective popup, which closes after 5 s;
- a language and voice switch in the exam header;
- the camera-hold screen, when it applies.

### Camera hold (pause until fixed)

**When it triggers:** the camera picture stays too poor to proctor for 8 s. That means covered, frozen, disconnected, below 320×240, too dark or blurred.

**What happens:**
- A blocking screen shows fix-it steps. Answers stay saved, and the exam resumes by itself once the picture is good again.
- The exam clock is frozen during holds, up to **10 minutes per attempt**. That budget is kept per attempt in the browser and survives a reload. After it's used up, the screen stays but the clock runs, so covering the camera can't buy unlimited time.
- The timeline records hold start, hold end and duration as a **technical** issue.
- Faculty get an alert after 60 s unfixed.

**Escape hatch:** for blur and low light only, a "continue and let faculty review" button appears after 60 s. Those detectors aren't calibrated, so they mustn't be able to lock out a student whose camera is actually fine.

**What the clock depends on:** the server stores the time remaining that the browser reports. It doesn't run its own clock, so the freeze relies on the browser, the same as the existing slow-network pause.

### For reviewers

- **Talking:** each talking segment is a timeline row, timed at its real start.
- **Recording player markers:** the faculty recording player now marks these alongside violations:
  - Sentinel warnings, incidents and escalations;
  - talking segments;
  - camera holds;
  - AI proctor notices.

  Click a marker to jump to that moment.

## What is detected, and by what

| Warning | Source |
|---|---|
| Mobile phone, study material (book) | Server COCO-SSD (existing), confidence ≥ 0.5 |
| Multiple people, face not visible, looking away | Server face-api detector and pose (existing) |
| Blurry, low light, overexposed, covered, frozen, low resolution | **New:** on-device. Variance of the Laplacian, intensity statistics, frame difference, track settings |
| Talking, microphone failure | **New:** on-device. Speech-band energy, spectral flatness and a 3 s ambient calibration |
| Not looking at the screen (5 s) | Server head pose (existing): "Please look straight at the screen." Off with an accessibility accommodation |
| Tab switch, full-screen exit, camera disconnected, network | Existing browser agents |

**Voice:** the browser's SpeechSynthesis API, so it works offline at no cost.
- Duplicate warnings are dropped, and a higher-priority warning interrupts a lower one.
- Each rule has a cooldown, and every spoken warning also appears as a caption.
- Students can choose English, Hindi, Telugu or Tamil in the exam header. If the device has no voice for the chosen language, it speaks English and keeps the caption in that language.
- Audio monitoring ignores everything recorded while Sentinel is speaking, plus a short tail after.

## Honest limitations

- **The audio check is a heuristic, not Silero or WebRTC VAD.** It can't identify speakers or understand speech, and its thresholds haven't been validated on labelled recordings.
- **Camera-quality thresholds are starting points.** They haven't been calibrated across webcams.
- **The voice-delay, persistence and resolve times are untuned.** No precision, recall, latency or CPU figures have been measured for Sentinel, so none are claimed.
- **No YOLO, MediaPipe or ONNX models were added.** Face, gaze and object detection run on the server's existing pipeline, so those warnings lag by about 2.5–5 s.
- **Unauthorized study material means "book" only.** That's what COCO-SSD can detect.
- **Audio is recorded only when the exam turns on microphone analysis.** Recording audio for every exam is a policy decision that hasn't been made.
- **Not built yet:**
  - admin editing of Sentinel rules for each exam (defaults are in code);
  - a setting that turns on a student's accessibility accommodation (the engine supports it);
  - a "manual warning" button wired to Sentinel (the existing faculty warning control still works);
  - Gnani AI or ElevenLabs voices;
  - end-to-end browser tests.
- **Translations:** the Hindi, Telugu and Tamil text should be checked by native speakers.

## Tests

```bash
npx vitest run src/app/proctoring src/app/components/__tests__/recording-markers.test.ts   # 30 frontend tests
cd backend && npx vitest run src/features/proctoring    # includes 4 tests for Sentinel event validation, wording, timing and rate limiting
```
