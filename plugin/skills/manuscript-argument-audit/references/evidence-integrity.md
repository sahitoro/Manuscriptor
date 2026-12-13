# Evidence Integrity and AI Guardrails

## Claim-evidence ledger

Use this schema as an internal steering artifact before substantive drafting:

| Field | Required content |
|---|---|
| Claim ID | Stable short identifier |
| Claim | Exact proposition the paper will make |
| Role | Importance, gap, method, result, interpretation, implication |
| Status | Confirmed, inferred, proposed, or unknown |
| Evidence | Citation, table, figure, output, protocol, code, or record |
| Strength | Direct observation, association, supported interpretation, hypothesis |
| Destination | Section and figure/table |
| Alternative explanation | Plausible competing account of the observation or interpretation |
| Scope/design limitation | Population, setting, design, measurement, uncertainty, or transport boundary |
| Disposition | Retain, retrieve, cite, qualify, label as hypothesis/unknown, move, or delete |

Never convert `inferred`, `proposed`, or `unknown` into `confirmed` through
stylistic revision.

Require complete ledger coverage for the governing proposition, headline
claims, empirical findings, causal or mechanistic attributions, novelty claims,
generalisability or transportability claims, clinical-utility claims, and
central implications. Do not ledger every connective sentence by default.

When direct support is missing, decide explicitly whether to retrieve evidence,
add a citation, qualify the claim, label it as interpretation or hypothesis,
mark it unknown, move it to future work, or delete it. Never make prose serve as
a substitute for evidence.

Do not paste the ledger mechanically into the manuscript. Hand only the
section-relevant claims, sources, and boundaries to the specialised writing
skill.

## Place boundaries beside the claims they constrain

Keep these concepts distinct:

- An **alternative explanation** is another plausible account of an observed
  finding.
- A **scope/design limitation** restricts what the design, data, measurement,
  analysis, or setting can establish.

Keep them as separate ledger fields even when one is `not applicable` or
`unknown`. Do not collapse them back into a generic boundary column.

Place each material alternative or limitation in the same paragraph as the
constrained interpretation, in the immediately following interpretive
paragraph, or in the relevant caption when needed to prevent misreading. Do not
hide all boundaries in a ceremonial limitations section.

Also provide a short limitations synthesis when disciplinary or venue
conventions expect one. Use it to consolidate the most consequential limits,
not to repeat every local qualification. Do not distribute generic caveats so
densely that the supported contribution disappears.

## Confidence-calibrated language

### Directly established in the study

Use precise active language:

- `We observed...`
- `The analysis showed...`
- `The method reduced... from X to Y...`

Reserve `demonstrates` or `establishes` for designs and evidence that warrant
that strength.

### Supported interpretation

Use:

- `supports`;
- `suggests`;
- `is consistent with`;
- `provides evidence for`.

Name important alternative explanations.

### Frontier or untested extension

Use:

- `may`;
- `motivates`;
- `warrants external or prospective evaluation`;
- `raises the hypothesis that`.

Do not present a future direction as an achieved contribution.

## Quantitative checks

Verify every headline number against the source artifact:

- numerator and denominator;
- unit and analysis population;
- baseline or comparator;
- absolute versus relative change;
- central estimate and uncertainty;
- time horizon;
- fold, seed, dataset, or cohort aggregation;
- prespecified versus post-hoc status.

Do not use `significant` unless statistical significance is intended and
supported. Distinguish statistical, practical, and clinical importance.

## Citation checks

- Require direct support for importance and gap claims.
- Do not cite a paper merely because its Introduction repeats a claim.
- Distinguish absence of evidence from evidence of absence.
- Do not write "no study has..." without a defensible search boundary.
- Verify that a citation supports the entire sentence, not one nearby concept.
- Mark citation placeholders rather than inventing references.

## Causal checks

Match causal language to design:

- prediction does not establish mechanism;
- association does not establish causation;
- cross-arm or cross-cohort comparisons are not paired ablations;
- post-hoc subgroup findings are exploratory unless independently confirmed;
- an ablation supports mechanism only to the extent that it isolates the
  proposed factor;
- external validation supports transportability only to the tested population,
  setting, and endpoint.

## AI division of labour

Allow AI to:

- structure the argument;
- identify missing links and contradictions;
- propose alternative framings;
- map claims to supplied evidence;
- improve clarity and transitions;
- simulate reviewer objections;
- compare the draft with explicit venue requirements.

Do not allow AI to:

- decide the scientific truth from prose alone;
- invent missing facts, citations, numbers, methods, or results;
- conceal contradictions through smoother language;
- transform a weak signal into a strong conclusion;
- infer clinical utility, readiness, causality, or generalisability without
  evidence;
- replace author verification of the final manuscript.

## Final audit questions

1. What is the one governing inquiry and the one-sentence governing
   proposition?
2. Do the gap, design, first primary-evidence display, and Conclusion opening
   resolve the same proposition?
3. Which evidence and disposition support each in-scope claim?
4. Do Title, Abstract, primary displays, and Conclusion preserve one paper
   identity on a reviewer-first-pass audit?
5. Does every Introduction promise have a later payoff?
6. Is any claim stronger than its design or uncertainty permits?
7. Are important alternative explanations distinct from limitations and
   placed near the claims they constrain?
8. Is the manuscript defensive because it foregrounds limitations, or
   overconfident because it hides them?
9. Are negative results represented honestly?
10. Are source-derived concepts, author interpretations, and new proposals
    distinguishable?
11. Does the Conclusion preserve both contribution and boundary?
