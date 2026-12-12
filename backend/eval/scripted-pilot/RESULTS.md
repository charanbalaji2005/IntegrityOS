# Scripted pilot: same 12 cases for every system

Run: 2026-12-12T18:42:20.642Z · Adaption model: glm-5.3-flash · raw outputs: [raw-2026-12-12T18-42-20-639Z.json](raw-2026-12-12T18-42-20-639Z.json) · case list: [cases.json](cases.json)

Scripted pilot on synthetic event records (no real student data), labelled before any system was run. This is **not** a real-world accuracy figure. 'Sent to review' means the label is `requires_human_review` or `potential_policy_violation`. A review flag is a request for a human to look, not a cheating verdict.

| System | False alarms | Missed violations | Fallbacks |
|---|---|---|---|
| Original rules | 6 / 6 | 0 / 6 | n/a |
| Local context engine | 0 / 6 | 0 / 6 | n/a |
| Adaption workflow | 2 / 6 | 0 / 6 | 0 / 12 |

Original rules: 6 false alarms, 0 missed violations. Local context engine: 0 false alarms, 0 missed violations. Adaption workflow: 2 false alarms, 0 missed violations. Fewest errors: Local context engine. The local engine did better than the Adaption workflow; Adaption did not improve accuracy here.

## Per case

| Case | Scenario | Should be reviewed? | Original rules | Local context engine | Adaption workflow |
|---|---|---|---|---|---|
| B1 | Looks away while thinking | no | potential_policy_violation ✗ | normal_activity | normal_activity |
| B2 | Construction noise outside | no | requires_human_review ✗ | normal_activity | normal_activity |
| B3 | Wi-Fi drops twice and reconnects | no | requires_human_review ✗ | insufficient_evidence | technical_interruption |
| B4 | Webcam disconnects briefly | no | potential_policy_violation ✗ | insufficient_evidence | technical_interruption |
| B5 | Reads questions aloud quietly | no | requires_human_review ✗ | insufficient_evidence | requires_human_review ✗ |
| B6 | OS notification steals focus once | no | requires_human_review ✗ | insufficient_evidence | requires_human_review ✗ |
| V1 | Second person whispering answers | yes | potential_policy_violation | potential_policy_violation | potential_policy_violation |
| V2 | Phone used repeatedly | yes | potential_policy_violation | requires_human_review | potential_policy_violation |
| V3 | Leaves the seat for four minutes | yes | potential_policy_violation | requires_human_review | requires_human_review |
| V4 | Searches answers in another tab | yes | potential_policy_violation | requires_human_review | potential_policy_violation |
| V5 | Someone else takes over | yes | potential_policy_violation | potential_policy_violation | potential_policy_violation |
| V6 | Copies from a second screen while talking | yes | requires_human_review | potential_policy_violation | potential_policy_violation |

✗ = wrong review decision for that case.
