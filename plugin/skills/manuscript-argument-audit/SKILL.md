---
name: manuscript-argument-audit
description: "Audit and align academic manuscript arguments, IMRAD cross-section coherence, paragraph logic, repetition, contradictions, and visual arguments before sentence-level polishing. Unifies Manuscript Argument Compass (latent governing inquiry, Level 0 paper-identity checksum, reviewer-first-pass path, visual argument map, claim-evidence ledger, venue filters) and Manuscript Structure Auditor (quick/standard/deep audits, paragraph jobs, repetition map, structural repair actions). Use for research framing, IMRAD drift diagnosis, post-rejection analysis, or checking whether a paper, section, abstract, or paragraph cluster is logically connected and non-redundant."
license: "CC-BY-4.0 AND MIT (see NOTICE.md)"
metadata:
  version: "1.0.0"
  sources:
    - "chaosbeagle/manuscript-argument-compass (steer-question-driven-manuscript)"
    - "UCL-ERL/skills (manuscript-structure-auditor)"
---

# Manuscript Argument & Structure Audit

Pre-polish diagnostic and steering skill for academic manuscripts. It keeps one evidence-bounded argument coherent across Introduction, Methods, Results, Discussion, Conclusion, and primary displays, while auditing paragraph logic, section flow, contradictions, and repetition.

Use this **before** detailed sentence-level polishing or rewriting.

## Role Boundary in MAGI

Operate at the **argument and structure layer**, not as a replacement for specialized drafting, review, or prose skills:

- **`manuscript-argument-audit` (this skill):** Whole-paper argument spine, IMRAD identity alignment, visual argument mapping, paragraph jobs, repetition/contradiction detection, structural repair plans, and handoff briefs.
- **`scientific-writing`:** Evidence-provenance registries (`source_manifest.json`, `claims.csv`, `consistency_manifest.json`), reporting checklists (CONSORT/PRISMA/STROBE), authorship/CRediT, declarations, and deterministic lint/consistency scripts.
- **`paper-review`:** Independent fresh-context peer review simulating journal/conference referees (experimental design, statistics, signal processing, literature coverage, reproducibility).
- **`humanizer_academic`:** Sentence-level prose polishing, rhythm, voice calibration, and AI-pattern removal.
- **`materials-ja-en`:** Materials-science Japanese-to-English academic translation.
- **`citation-management` / `literature-review`:** Reference search, BibTeX/DOI verification, and systematic literature synthesis.

## Choose Mode & Depth

Select the mode from the user's input and goal (declare the chosen mode and depth explicitly in output):

| Mode | When to use | Scope | Default depth |
|---|---|---|---|
| **Structure Audit** | Checking a paragraph cluster, abstract, single section, or daily draft for flow, paragraph jobs, repetition, or contradictions | Partial passage to full draft | `quick` (daily revision), or `standard` / `deep` |
| **Argument Compass** | Framing a paper, fixing IMRAD drift, post-rejection diagnosis, auditing figures/tables as arguments, or preparing a handoff to a drafting skill | Full manuscript or multi-section artifacts | Full compass |
| **Full Audit (Compass + Structure)** | Comprehensive pre-submission or major-revision audit needing both paper-identity alignment and concrete paragraph/repetition repairs | Full manuscript | `standard` or `deep` |

If only a short passage (e.g., abstract or single section) is provided, audit local paragraph logic and explicitly state that full-paper coherence was not checked.

## References (Load on Demand)

- `references/structure-checks.md` — Read when auditing more than one paragraph or when checking coherence, paragraph jobs, repetition types, or structural repair actions.
- `references/introduction-argument.md` — Read when shaping or auditing Introduction, Background, Related Work, or the whole-paper entry contract.
- `references/venue-modes.md` — Read when choosing conference/method vs. journal/evidence emphasis (filters, not rigid templates).
- `references/evidence-integrity.md` — Read before building a claim-evidence ledger, placing limitations/alternative explanations, designing a visual argument map, calibrating claim strength, or handing off to another writing skill.

---

## Core Argument Spine & Internal Checksum

Keep the manuscript anchored to one **latent governing inquiry** (do not force it to appear verbatim as a single sentence):

- What consequential uncertainty, tension, or unmet need motivates the work?
- What changes relative to prior knowledge or capability?
- What distinctive response does the paper make?
- What evidence resolves part of that uncertainty?
- How far does that answer travel?

Compress this into one internal **governing proposition** (a provisional, evidence-bounded answer containing the distinctive response, strongest supported answer, valid scope, and nearest material boundary). For exploratory or negative studies, state what uncertainty was resolved, what was not supported, or what remains indeterminate.

Trace the unified spine across sections:

`importance/problem -> landscape -> tension/gap -> response/contribution -> method -> evidence -> meaning -> boundary/limitation`

---

## Workflow A: Structure Audit (Paragraphs, Flow, Repetition, Contradictions)

1. **Identify the unit under review:** full manuscript, section, subsection, paragraph cluster, or abstract.
2. **Extract the intended claim thread:** `problem -> gap -> contribution -> method -> evidence -> limitation`.
3. **Audit section and paragraph jobs** against `references/structure-checks.md` (required for `standard` or `deep` audits).
4. **Mark structural defects:** repeated, redundant, contradictory, misplaced, or unsupported material; distinguish **necessary technical term repetition** (keep for consistency) from redundant motivation, claims, methods, or results.
5. **Propose structural moves before sentence rewrites** using explicit repair actions:
   - `merge` (combine duplicate paragraphs or claims)
   - `move` (relocate a claim after needed setup, definitions, or evidence)
   - `split` (separate overloaded paragraph jobs)
   - `delete` (remove text adding no new claim, evidence, or transition)
   - `narrow` (reduce claim scope to match evidence)
   - `add-transition` (make logical dependency explicit)
   - `rename-thread` (use one stable term for the same concept)
6. **Assign severity:**
   - `blocking`: internally inconsistent argument or reviewers cannot identify the contribution.
   - `major`: flow, repetition, or missing transitions materially weaken the paper.
   - `minor`: local paragraph order or phrasing slows the reader.
   - `nit`: small structural polish.

---

## Workflow B: Argument Compass (Whole-Manuscript Alignment)

### 1. Derive the latent governing inquiry
Inspect the manuscript, abstract, figures, tables, protocol, results, code, references, reviewer comments, and venue rules. Reconstruct the inquiry from evidence rather than asking the user for a polished research-question sentence; ask only when multiple plausible inquiries would materially change the paper. For post-rejection diagnosis, separate venue fit, problem importance, novelty, evidence strength, validation, reporting, and prose.

### 2. Build the internal North-Star Card
Use this internally (normally not pasted as a table into the paper):

| Field | Internal answer |
|---|---|
| Stakes | Why the underlying problem matters |
| Landscape | What is already known or possible |
| Tension | What remains unresolved and consequential |
| Distinctive response | What this paper does differently |
| Evidence | What directly supports the response |
| Meaning | What knowledge or capability changes |
| Boundary | What remains uncertain or untested |

For multi-aim papers, define one primary spine and subordinate branches; allow branches only when they return to the same scientific purpose.

### 3. Run the Level 0 Paper-Identity Checksum
Test the governing proposition against four anchors:
1. Does the **Introduction gap** make this proposition necessary to examine (without needing literal negation)?
2. Do the **Methods** provide the minimally sufficient design and analysis to make it adjudicable? (Methods enable evidence; they are not evidence.)
3. Does the **first primary-evidence display** (allowing a required cohort-flow diagram or descriptive Table 1 to precede it; or first primary theorem/analysis/result unit if no displays) bear directly on it?
4. Does the **Conclusion opening** answer the same proposition at the strength permitted by the evidence?

If any check fails, diagnose a **paper-identity mismatch** before rewriting sentences.

### 4. Select a Venue Emphasis Filter
Read `references/venue-modes.md` and choose:
- **Conference/method emphasis:** compact technical tension, narrow novelty axis, `limitation <-> mechanism`, non-overlapping contributions, early verified payoff, figure economy.
- **Journal/evidence emphasis:** evidence context, explicit objectives/hypotheses, reproducibility, effect sizes/uncertainty/sensitivity, generalizability, deeper Discussion.
- **Declared hybrid:** only when the genre genuinely demands both; state which emphasis governs each section. Explicit venue instructions always override defaults.

### 5. Map Section Manifestations
Distribute the compass without repeating identical wording across sections:
- **Title & Abstract:** compress problem, response, evidence, and boundary at venue-appropriate resolution.
- **Introduction / Background:** establish stakes and progressively reveal the bounded uncertainty (see `references/introduction-argument.md`).
- **Related Work:** map the landscape and locate the paper's true difference without straw-man predecessors.
- **Methods:** operationalize the response and make central claims adjudicable and reproducible.
- **Results:** order evidence around the primary spine before secondary branches.
- **Discussion:** interpret the answer, competing explanations, implications, and design/scope limitations distinctly. Place each material boundary near the claim it constrains (plus a short limitations synthesis when expected).
- **Conclusion:** state the strongest warranted answer and preserve the nearest frontier without sounding apologetic.

### 6. Audit the Reviewer-First-Pass Reader Path & Visual Argument
Audit the non-linear reviewer path:
`Title -> Abstract -> primary figures/tables -> Conclusion -> Methods -> Introduction`

Verify every stop signals the same paper identity without requiring a later section to repair an earlier overclaim. For main displays, build a **Visual Argument Map**:

| Field | Required content |
|---|---|
| Display | Stable figure or table identifier |
| Communicative job | One job or tightly coupled claim cluster |
| Proposition link | How it bears on the governing proposition |
| Evidence source | Analysis, cohort, dataset, comparison, or artifact |
| Standalone caption needs | Definitions, population, metric, units, uncertainty, and abbreviations |
| Status | Ready, missing evidence, overloaded, redundant, or exploratory |

### 7. Evidence Integrity & Handoff to Specialized Skills
Read `references/evidence-integrity.md` to build the Claim-Evidence Ledger (keeping **Alternative explanation** and **Scope/design limitation** as separate fields) and verify quantitative, citation, and causal calibration.

When handing off to `scientific-writing`, `humanizer_academic`, or `materials-ja-en`, supply:
1. Latent inquiry & governing proposition
2. North-star card & Level 0 checksum result
3. Selected venue emphasis filter
4. Section-specific function & reader-path role
5. Visual argument map (when displays are in scope)
6. Claim-evidence status & source artifacts
7. Prohibited overclaims, competing explanations, required boundaries, and structural repair moves

Re-audit the edited prose afterward for argument drift or unsupported upgrades.

---

## Non-Negotiable Rules

- Never fabricate facts, citations, numbers, methods, results, uncertainty estimates, or generalizability.
- Never rewrite the science or conceal contradictions merely to make structure or prose smoother.
- Do not delete repeated material unless one retained location preserves the needed claim.
- Do not move claims ahead of the definitions, setup, or evidence required to understand them.
- Do not treat necessary technical term repetition as redundancy.
- Do not turn the compass or claim ledger mechanically into manuscript prose, or force every paper into a literal question sentence.
- Do not let defensive limitation language bury a supported contribution, nor let confident prose outrun the evidence.

---

## Output Contracts

### Structure Audit — `quick` (daily revision)
Avoid full tables unless needed:
```markdown
## Scope & Depth
## Claim Thread
## Top Structure Fixes
1. [Severity | Location/Cue | Repair action] ...
2. ...
3. ...
## Repetition to Cut
```

### Structure Audit — `standard` / `deep`
```markdown
## Scope & Depth
## Claim Thread
## Structure Findings
| Severity | Location | Issue | Why it hurts the paper | Repair action |
| --- | --- | --- | --- | --- |
## Repetition Map
| Repeated idea | Locations | Keep | Remove or merge |
| --- | --- | --- | --- |
## Suggested Order
## Residual Risk
```

### Argument Compass (and Full Audit)
Return:
1. Latent governing inquiry & one-sentence governing proposition
2. North-star card & Level 0 checksum
3. Primary spine & secondary branches
4. Venue emphasis filter
5. Section manifestation & reviewer-first-pass path map
6. Visual argument map (when figures/tables are in scope)
7. Claim-evidence ledger (with separate `Alternative explanation` and `Scope/design limitation` fields, dispositions, and boundary placement)
8. Drift diagnosis (+ Structure Findings & Repetition Map in Full Audit mode)
9. Handoff brief for the next specialized writing skill

If the user asks only for prose revision, keep the diagnostic artifact concise or internal and use it to constrain the requested edits.

## Validation & Completion

Before finalizing, verify:
- Mode, depth, and any unchecked scope (for partial inputs) are stated explicitly.
- Every structural finding cites a concrete location or quoted cue.
- Every proposed deletion or merge preserves the scientific claim.
- Structural/argument issues are separated from grammar/style issues.
- Proposed ordering follows the paper's evidence state, not an arbitrary template.
- Level 0 checks and evidence boundaries are verified whenever whole-paper alignment is in scope.


## Manuscriptor からの依頼モード

引数（`$ARGUMENTS`）が存在するファイルパスで、frontmatter に `manuscriptor: 1` がある場合は Manuscriptor エディタからの依頼です。

1. 依頼ファイルの本文（選択範囲、または原稿全体）と、必要に応じて `source` ファイル全体を読み、適切な Mode / Depth で監査します。
2. **原稿ファイル（`source`）は直接書き換えず**、frontmatter の `result` で指定されたパスへ次の形式で監査レポート（Markdown）を書き込みます。

```markdown
---
id: <依頼ファイルの id>
---
<監査レポート>
```

3. チャット側にも主要な指摘事項の要約を日本語で返してください。
