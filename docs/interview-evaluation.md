# Do follow-up questions improve the ranking?

On **3,462 simulated DDXPlus test profiles**, the interactive interview put the recorded label first 788 times with the starting symptom alone and 2,664 times after eight answers. The increase was **54.19 percentage points**. A fixed sequence chosen for each starting symptom reached 2,467 first-place matches. Reselecting the question after each reply added **197** first-place matches over that baseline. [DDXPlus source](https://mila-iqia.github.io/ddxplus/) · [Interview implementation](../demo/interview.mjs)

## Results at equal question budgets

Every cell shows **top 1 / top 5**. Top 1 means the recorded synthetic label ranked first. Top 5 means it appeared anywhere in the leading five at that point. All three policies scored the same profiles against the same 49 labels.

| Follow-ups | Adaptive interview | Fixed for each starter | One fixed order |
| ---: | ---: | ---: | ---: |
| 0 | 22.76% / 86.19% | 22.76% / 86.19% | 22.76% / 86.19% |
| 1 | 43.53% / 80.68% | 43.53% / 80.68% | 28.57% / 77.24% |
| 4 | 62.56% / 86.19% | 58.78% / 82.21% | 46.50% / 81.83% |
| 8 | 76.95% / 94.05% | 71.26% / 94.51% | 57.45% / 89.51% |

The first adaptive follow-up raised the first-place rate by 20.77 percentage points and reduced the top-five rate by 5.52 points. The adaptive order led both fixed orders on both measures at four questions. At eight, the fixed order chosen for each starting symptom kept **16 more** recorded labels in the top five.

By question eight the adaptive interview gained 1,966 correct first places and lost 90 relative to the starting symptom. In the head-to-head comparison with the single fixed sequence, 855 profiles finished first only with the adaptive interview and 180 only with the fixed sequence.

On this same cohort, the previous interview policy asked from a broader pool including history and grouped questions. It reached 86.37% first and 95.61% in the top five after eight answers. Moving to standalone current-symptom questions reduced those rates by 9.42 and 1.56 percentage points. Answerability remains a separate usability question for learners.

## Which profiles counted?

The [evaluation script](../scripts/evaluate_interview.mjs) verifies the train and test CSV checksums against the read-only demo graph. It defines a profile by the presence or absence of each of the 203 modeled binary fields. The starting clue, age, sex, diagnosis and other fields play no role in matching profiles. This screen is stricter than the earlier [question-policy evaluation](../README.md), which included the starting clue in the profile.

| Selection step | Remaining |
| --- | ---: |
| DDXPlus test rows | 134,529 |
| One entry for each distinct binary answer pattern | 39,864 |
| Remove 30,700 patterns also present among 1,025,602 training rows | 9,164 |
| Remove conflicting test labels among the remaining patterns | 9,164 |
| Exclude the remaining pattern used by a practice example | 9,163 |
| Require a supported, positive starting symptom | 3,462 |

Every eligible profile was scored once. When several rows shared an answer pattern, the first row with an eligible starter supplied that starter. All 20 starter choices appeared. The overlap screen protects against exact reuse of complete answer patterns. Short interview paths can still coincide with training cases.

## What was held fixed?

All policies started with the recorded symptom marked Yes, then used the same [train-derived ranking model](../demo/practice.mjs). The model starts with each condition’s training frequency and updates its weight using smoothed binary evidence frequencies. A follow-up received Yes if its evidence token appeared in the test row and No otherwise. This simulation assumes complete answers and does not evaluate the **Not sure** path.

The 203 modeled fields include 93 standalone current-symptom questions. The selector can ask 92 after withholding a cough prompt whose English and French source versions disagree. Some details require a related positive finding first. The selector starts with eligible questions declared for one of the five leading labels whose separate training counts support each Yes or No reply. It widens the pool if none qualify. Information gain uses all 49 labels.

- **Adaptive** calls the production `createInterview` function for each distinct reply history and recomputes information gain using the current weights.
- **Fixed for each starter** freezes the sequence before seeing follow-up responses. The script generates it by passing **Not sure** to the same selector eight times for each starter. This advances the questions while keeping weights fixed. The actual replay updates ranking weights normally.
- **One fixed order** uses the same selector without a starting symptom. It holds the training prior constant and treats each selected question as **Not sure** while constructing the order. It skips the starter if it occurs in the list, using a ninth question as a spare.

The script prepares both baselines before loading the test rows. The recorded label is used for checking duplicate-label conflicts and scoring. The selector sees only the starter and answers so far. No policy parameters were fitted on this evaluation. The comparison measures the full interview policy, including how it skips redundant questions.

## Where it fails

Only **35 of 49** possible target labels appeared in this subset. Pneumonia accounts for 1,496 profiles (43.2%). Large groups dominate the overall score, and several labels have very few observations.

Giving each represented label equal weight gives first-place rates of 54.62% for the adaptive interview, 45.50% for the starter-specific order and 41.71% for the single fixed order. For top five, the rates are 87.90%, 86.78% and 82.76%, respectively. These averages give the same influence to a label represented once as to pneumonia.

| Recorded label | Profiles | First after eight | In first five after eight |
| --- | ---: | ---: | ---: |
| Pneumonia | 1,496 | 1,270 | 1,404 |
| Panic attack | 652 | 499 | 625 |
| Unstable angina | 300 | 168 | 283 |
| Acute rhinosinusitis | 38 | 17 | 25 |
| Acid reflux (GERD) | 15 | 4 | 15 |

These are synthetic label-recovery results. The model assumes independent observations and can overweight related evidence. Its weights cannot estimate a patient’s probability of disease. The evaluation provides no clinical validation and does not measure note interpretation, human answers or treatment decisions.

## Reproduce

After the [local build](research-build.md), run the following from the repository root with Node, Python 3 and the local Relate executable installed.

```sh
node scripts/evaluate_interview.mjs --check
```

This replays the profiles and compares them with the [saved counts](../demo/interview-evaluation.json). Omit `--check` to regenerate the snapshot. The snapshot includes split checksums, a digest of the selected cohort, paired outcomes and per-label counts. `adaptive`, `frozen` and `fixed` correspond to the three table columns in order. Per-label `top1` and `top5` record adaptive hits after eight answers.
