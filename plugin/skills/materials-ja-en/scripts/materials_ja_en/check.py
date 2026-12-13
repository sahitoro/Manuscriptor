"""Rule-based fidelity check of an English draft against its Japanese source.

Deterministic part (errors/warnings): numbers, number+unit pairs, citation numbers, figure/table/scheme/equation
labels, technical tokens (formulae, charge states, abbreviations), symbols, paragraph count/order.
Judgement part (side-by-side, left to the calling LLM): negation, comparison basis, causality, assertion strength,
fold/ratio statements.  Optionally attaches corpus frequencies for collocations in the draft.
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field

SUB = str.maketrans("₀₁₂₃₄₅₆₇₈₉₊₋⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻", "0123456789+-0123456789+-")
MINUS = "−‒–—‐"
UNITS = (r"nm|μm|um|mm|cm|m|Å|pm|eV|meV|keV|K|°C|℃|%|wt%|vol%|at%|mol%|mol|mmol|μmol|M|mM|μM|mL|μL|L|g|mg|μg|kg|h|min|s|ns|μs|ms|ps|fs|"
         r"Hz|kHz|MHz|GHz|THz|W|mW|V|mV|A|mA|μA|cd|kJ|kcal|J|mJ|rpm|Pa|kPa|MPa|GPa|bar|atm|T|mT|cm-1|cm⁻¹|ppm|ppb|eq|equiv")
NUM = r"[+\-−]?\d+(?:\.\d+)?(?:\s?[×x]\s?10[\^]?[+\-−]?\d+)?"
WORD_NUM = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "seven": 7, "eight": 8, "nine": 9, "ten": 10,
            "twice": 2, "double": 2, "doubled": 2, "triple": 3, "tripled": 3, "half": 0.5, "first": 1, "second": 2, "third": 3}


@dataclass
class Finding:
    severity: str  # error | warn | review
    code: str
    message: str
    ja: str = ""
    en: str = ""


@dataclass
class Report:
    findings: list[Finding] = field(default_factory=list)
    paragraphs: int = 0

    def add(self, sev, code, msg, ja="", en=""):
        self.findings.append(Finding(sev, code, msg, ja, en))


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKC", s)
    s = s.translate(SUB)
    s = s.replace("µ", "μ")
    for ch in MINUS:
        s = s.replace(ch, "-")
    return s


def split_paragraphs(text: str) -> list[str]:
    return [p.strip() for p in re.split(r"\n\s*\n", text.strip()) if p.strip()]


# ------------------------------------------------------------------ extractors
def _clean_for_numbers(s: str) -> str:
    s = norm(s)
    s = re.sub(r"(?i)\b(Figs?\.?|Figures?|Tables?|Schemes?|Charts?|Eqs?\.?|Equations?)\s*\(?S?\d+[a-z]?(?:\s*[-,–]\s*S?\d+[a-z]?)*\)?(?:\s*\([a-z]\))?", " ", s)
    s = re.sub(r"[図表式]\s*\(?S?\d+\)?(?:\s*\([a-zA-Z]\))?", " ", s)
    s = re.sub(r"スキーム\s*S?\d+", " ", s)
    s = re.sub(r"\[\s*\d+(?:\s*[-,]\s*\d+)*\s*\]", " ", s)
    s = re.sub(r"\^\s*\d+(?:,\d+)*", " ", s)
    return s


def numbers(s: str) -> list[str]:
    s = _clean_for_numbers(s)
    s = re.sub(r"(?<=[A-Za-z\)])\d+(?:[+\-])?", " ", s)  # subscripts/charge in formulae (CsPbCl3, Yb3+)
    out = []
    for m in re.finditer(r"(?<![A-Za-z0-9_.])" + NUM + r"(?![A-Za-z0-9_])|(?<![A-Za-z0-9_.])" + NUM + r"(?=\s?(?:" + UNITS + r")\b)", s):
        t = m.group(0).replace(" ", "").replace("x", "×").replace("^", "")
        t = t.lstrip("+")
        out.append(t)
    return out


def num_unit_pairs(s: str) -> list[tuple[str, str]]:
    s = _clean_for_numbers(s)
    pairs = []
    for m in re.finditer(r"(?<![A-Za-z0-9_.])(" + NUM + r")\s?(" + UNITS + r")(?![A-Za-z])", s):
        u = m.group(2).replace("℃", "°C").replace("um", "μm")
        pairs.append((m.group(1).replace(" ", "").lstrip("+"), u))
    # "20 °C", "25 degrees C" style
    return pairs


def _expand(spec: str) -> set[int]:
    out: set[int] = set()
    for part in re.split(r"\s*,\s*", spec.strip()):
        m = re.fullmatch(r"(\d+)\s*[-–]\s*(\d+)", part)
        if m and int(m.group(2)) - int(m.group(1)) < 60:
            out |= set(range(int(m.group(1)), int(m.group(2)) + 1))
        elif part.isdigit():
            out.add(int(part))
    return out


def citations(s: str) -> set[int]:
    s = norm(s)
    # Positive powers in scientific notation are not superscript references.
    s = re.sub(r"(?<!\d)10\s*\^\s*\d+", " ", s)
    out: set[int] = set()
    for m in re.finditer(r"\[\s*(\d+(?:\s*[-,]\s*\d+)*)\s*\]", s):
        out |= _expand(m.group(1))
    for m in re.finditer(r"\^\s*(\d+(?:\s*[-,]\s*\d+)*)", s):
        out |= _expand(m.group(1))
    return out


def labels(s: str) -> set[tuple[str, str, str]]:
    s = norm(s)
    out = set()
    # Grouped English cross-references such as "Figures 1 and 2".
    s = re.sub(r"\b(Figs?\.?|Figures?|Tables?|Schemes?|Eqs?\.?|Equations?|Charts?)\s+"
               r"(S?\d+[a-z]?)\s+and\s+(S?\d+[a-z]?)\b", r"\1 \2 and \1 \3", s, flags=re.I)
    kinds = [(r"(?:Figs?\.?|Figures?|図)", "fig"), (r"(?:Tables?|表)", "table"), (r"(?:Schemes?|スキーム)", "scheme"),
             (r"(?:Eqs?\.?|Equations?|式)", "eq"), (r"(?:Charts?)", "chart")]
    for rx, kind in kinds:
        for m in re.finditer(rx + r"\s*\(?\s*(S?\d+)\s*\)?\s*(?:\(?([a-z])\)?)?", s, flags=re.I if kind != "fig" or True else 0):
            letter = (m.group(2) or "").lower()
            # avoid treating "Figure 1 and" 'a' words: require letter immediately after number or in parentheses
            tail = s[m.end(1):m.end()]
            if letter and not re.match(r"\s*\(?[a-z]\)?$", tail):
                letter = ""
            if letter and not (tail.strip().startswith("(") or tail[:1].isalpha()):
                letter = ""
            out.add((kind, m.group(1).upper(), letter))
    return out


def tech_tokens(s: str) -> set[str]:
    """Latin technical tokens: formulae, charge states, abbreviations, symbols with digits."""
    s = re.sub(r"(?<=[a-z])\((?=[A-Z]{2,}\))", " (", norm(s))
    out = set()
    for m in re.finditer(r"(?<![A-Za-z])[A-Za-z][A-Za-z0-9_()\[\]/.\-]*(?:\^?\d*[+\-])?", s):
        t = m.group(0).strip(".-_/")
        t = t.replace("_", "")
        if len(t) < 2:
            continue
        core = re.sub(r"[()\[\]]", "", t)
        has_digit = bool(re.search(r"\d", core))
        n_up = sum(c.isupper() for c in core)
        internal_up = bool(re.search(r"[a-z][A-Z]", core))
        if (has_digit and n_up >= 1) or n_up >= 2 or internal_up:
            out.add(t)
    return out


def symbols(s: str) -> set[str]:
    s = unicodedata.normalize("NFC", s).replace("µ", "μ")
    return {c for c in s if (0x370 <= ord(c) <= 0x3FF) or c in "ΔΩ∆×±°Å≈≥≤→←↔∼~"}


# ------------------------------------------------------------------ judgement markers
JA_NEG = re.compile(r"ない|なかった|ず(?![るれ])|未(?!満)|非|不(?!思議)|無|なし|欠如|欠く|否定|できな|抑制|阻害|認められな|見られな")
EN_NEG = re.compile(r"(?i)\b(not|no|none|never|neither|nor|without|cannot|absence|absent|lack(?:s|ed|ing)?|fail(?:s|ed|ure)?|unable|negligible|suppress\w*|inhibit\w*)\b|n't|\bnon-?\w+|\bun(?!iform|ique|ivers|der|til|it\b|its\b|if(?:y|ied)|ion|iaxial|idirection)[a-z]{4,}")
JA_CMP = re.compile(r"より(?!も?\w*う)|比べ|比較|に対して|と比|以上|以下|未満|超え|上回|下回")
EN_CMP = re.compile(r"(?i)\b(than|compared|comparison|relative(?:ly)? to|versus|vs\.?|exceed\w*|higher|lower|greater|larger|smaller|more|less|at most|at least|fold|times|twice|double\w*|over|above|below|under|within|beyond)\b|[≤≥<>]")
JA_CAUSE = re.compile(r"ため|ので|により|によって|起因|由来|原因|よって|したがって|ゆえ|従って|結果として|おかげ|寄与|もたらし|起こし")
EN_CAUSE = re.compile(r"(?i)\b(because|due to|owing to|since|thus|therefore|hence|consequently|attribut\w+|arises?|arising|caus\w+|lead(?:s|ing)? to|led to|result(?:s|ed|ing)? (?:in|from)|contribut\w+|origin\w*|by|via|through)\b")
JA_STRONG = re.compile(r"証明|実証|確認|明らか|明確|確立|決定的|断定|間違いなく|確実")
JA_WEAK = re.compile(r"示唆|考えられ|考えられる|推測|推定|可能性|思われ|期待|予想|だろう|おそらく|と見られ|とみられ|示唆さ")
EN_STRONG = re.compile(r"(?i)\b(prove[sd]?|proven|demonstrat\w+|confirm\w*|establish\w*|verif\w+|unambiguous\w*|clearly|definitive\w*|conclusive\w*|undoubtedly|unequivocal\w*)\b")
EN_WEAK = re.compile(r"(?i)\b(suggest\w*|impl(?:y|ies|ied)|may|might|could|possib\w+|likely|probabl\w+|presum\w+|seems?|appears?|propos\w+|speculat\w+|hypothes\w+|tentative\w*|indicat\w+)\b")


def _ja_sentences(p: str) -> list[str]:
    parts = re.split(r"(?<=[。！？])", p)
    return [x.strip() for x in parts if x.strip()]


def _en_sentences(p: str) -> list[str]:
    from .textutil import split_sentences
    return [p[a:b].strip() for a, b in split_sentences(p)]


FOLD_JA = re.compile(r"(\d+(?:\.\d+)?)\s*倍")


def _fold_check(r: Report, ja: str, en: str):
    for m in FOLD_JA.finditer(norm(ja)):
        n = m.group(1)
        ctx = norm(ja)[max(0, m.start() - 12): m.end() + 8]
        becomes = bool(re.search(r"倍に(なっ|増|向上|拡大|達)|倍となっ", ctx))
        if not becomes:
            continue
        en_n = norm(en)
        word = {"2": r"(?:doubl\w+|twice|two[- ]fold|2[- ]fold)", "3": r"(?:tripl\w+|three times|3[- ]fold|three[- ]fold)"}.get(n, "")
        ok_final = re.search(rf"(?i)\b{re.escape(n)}\s?(?:times|x|×)\s+(?:as|that|the)\b|by a factor of {re.escape(n)}\b|{word}" if word else
                             rf"(?i)\b{re.escape(n)}\s?(?:times|x|×)\s+(?:as|that|the)\b|by a factor of {re.escape(n)}\b|{re.escape(n)}-fold", en_n)
        bad = re.search(rf"(?i)increas\w+\s+by\s+{re.escape(n)}(?:\s?times|-fold|\s?x|×)|{re.escape(n)}\s?times\s+(?:higher|greater|larger|more)\b", en_n)
        if bad:
            r.add("error", "FOLD_AMBIGUOUS", f"「{n}倍になった」は最終値が基準の{n}倍。『{bad.group(0)}』は{n}倍の増分（最終 {float(n) + 1:g} 倍）とも読めるため、"
                  f"doubled / {n} times that of … / by a factor of {n} 等に直す。", ja=ctx, en=bad.group(0))
        elif not ok_final:
            r.add("review", "FOLD_CHECK", f"「{n}倍になった」の訳が最終値{n}倍を明確に表しているか確認。", ja=ctx)


def check(source: str, draft: str, corpus_index=None, corpus_max: int = 30) -> dict:
    r = Report()
    jp = split_paragraphs(source)
    ep = split_paragraphs(draft)
    r.paragraphs = len(jp)
    if len(jp) != len(ep):
        r.add("error", "PARAGRAPH_COUNT", f"段落数が一致しない: 原文 {len(jp)} / 訳文 {len(ep)}（原段落順を維持すること）")
    pairs = list(zip(jp, ep))
    # whole-text comparisons plus per-paragraph localisation for order problems
    ja_all, en_all = "\n".join(jp), "\n".join(ep)

    # structured numeric, unit, sign, sigfig, exponent, uncertainty, range, inequality, approx, % by/to, target-value checks
    from . import numeric, semantic
    num_meta = numeric.check_numeric(r, jp, ep)
    ca, cb = citations(ja_all), citations(en_all)
    for k in sorted(ca - cb):
        r.add("error", "CITATION_MISSING", f"引用番号が訳文に無い: [{k}]")
    for k in sorted(cb - ca):
        r.add("warn", "CITATION_EXTRA", f"引用番号が原文に無い: [{k}]")
    la, lb = labels(ja_all), labels(en_all)
    for k in sorted(la - lb):
        r.add("error", "LABEL_MISSING", f"図表式番号が訳文に無い: {k[0]} {k[1]}{k[2]}")
    for k in sorted(lb - la):
        r.add("warn", "LABEL_EXTRA", f"図表式番号が原文に無い: {k[0]} {k[1]}{k[2]}")
    ta, tb = tech_tokens(ja_all), tech_tokens(en_all)
    tb_n = {re.sub(r"[()\[\]\s]", "", x) for x in tb}
    for t in sorted(ta):
        if re.sub(r"[()\[\]\s]", "", t) not in tb_n:
            charge = re.search(r"[+\-]$", t) is not None or re.search(r"\^", t) is not None
            r.add("error" if re.search(r"\d", t) else "warn", "TOKEN_MISSING",
                  f"{'化学式/電荷' if charge or re.search(chr(92) + 'd', t) else '略語/記号'}が訳文に無い・表記が異なる: {t}")
    sa, sb = symbols(ja_all), symbols(en_all)
    matched_syms = num_meta.get("matched_symbols", set())
    for c in sorted(sa - sb - matched_syms):
        r.add("error", "SYMBOL_MISSING", f"記号が訳文に無い: {c}")

    # judgement: per aligned paragraph (and sentence when counts match)
    for i, (jpar, epar) in enumerate(pairs, 1):
        jss, ess = _ja_sentences(jpar), _en_sentences(epar)
        aligned = list(zip(jss, ess)) if len(jss) == len(ess) else [(jpar, epar)]
        for js, es in aligned:
            tag = f"P{i}"
            jn, en_ = bool(JA_NEG.search(js)), bool(EN_NEG.search(es))
            if jn != en_:
                r.add("review", "NEGATION", f"[{tag}] 否定表現の有無が原文と訳文で異なる可能性。原文{'あり' if jn else 'なし'}/訳文{'あり' if en_ else 'なし'}", js, es)
            if JA_CMP.search(js) and not EN_CMP.search(es):
                r.add("review", "COMPARISON", f"[{tag}] 比較表現（基準・方向）が訳文に見当たらない", js, es)
            if EN_CMP.search(es) and re.search(r"(?i)\bthan\b", es) and not JA_CMP.search(js) and not re.search(r"高|低|大|小|多|少|増|減|速|遅", js):
                r.add("review", "COMPARISON", f"[{tag}] 訳文に比較(than)があるが原文に比較の根拠が見当たらない", js, es)
            if bool(JA_CAUSE.search(js)) != bool(re.search(r"(?i)\b(because|due to|owing to|since|thus|therefore|hence|consequently|attribut\w+|caus\w+|lead(?:s|ing)? to|led to|result(?:s|ed|ing)? (?:in|from)|arises?|origin\w*|to prevent)\b", es)):
                r.add("review", "CAUSALITY", f"[{tag}] 因果表現の有無が原文と訳文で異なる可能性", js, es)
            js_weak, js_strong = bool(JA_WEAK.search(js)), bool(JA_STRONG.search(js))
            es_weak, es_strong = bool(EN_WEAK.search(es)), bool(EN_STRONG.search(es))
            if js_weak and es_strong:
                r.add("error", "STRENGTH_UP", f"[{tag}] 「示唆/考えられる」等の弱い主張が confirm/demonstrate 等で強められている。頻度に関わらず採用しない。", js, es)
            elif not js_strong and not js_weak and es_strong:
                r.add("warn", "STRENGTH_UP", f"[{tag}] 原文に断定語が無いのに訳文が強い主張語を含む", js, es)
            elif js_strong and es_weak and not es_strong:
                r.add("warn", "STRENGTH_DOWN", f"[{tag}] 原文の断定が訳文で弱められている可能性", js, es)
            semantic.inspect(r, tag, js, es)
            _fold_check(r, js, es)

    out = {
        "paragraphs": r.paragraphs,
        "errors": [vars(f) for f in r.findings if f.severity == "error"],
        "warnings": [vars(f) for f in r.findings if f.severity == "warn"],
        "judgement": [vars(f) for f in r.findings if f.severity == "review"],
    }
    out["ok"] = not out["errors"]
    out["corpus"] = corpus_notes(draft, corpus_index, corpus_max)
    return out


def corpus_notes(draft: str, idx, max_items: int = 30) -> dict:
    """Corpus frequency of verb+object / passive subject / adj+noun / verb+prep in the draft (informational)."""
    if idx is None:
        return {"status": "index_missing", "message": "索引がないため用例頻度は未確認（件数は返さない）。"}
    from . import usage
    skip_verbs = {"be", "have", "do", "use"}
    nlp = usage._nlp(True)
    seen: list[tuple[str, str, str]] = []
    for d in nlp.pipe(split_paragraphs(draft)):
        for rel, head, lem, text in usage._edges(d):
            key = (rel, head, text if rel == "verb_prep" else lem)
            if key not in seen and head not in skip_verbs and not (rel == "verb_prep" and text in ("of", "to", "in", "on", "at", "by", "for", "from")):
                seen.append(key)
    items = []
    for rel, head, dep in seen[:max_items]:
        res = usage.dep(idx, rel, head, dep, n_examples=0)
        items.append({"relation": rel, "head": head, "dependent": dep, "occurrences": res["occurrences"], "docs": res["docs_with_use"],
                      "per_million": res["per_million"], "weighted_per_million": res["weighted"]["per_million"], "note": res.get("message", "")})
    low = [i for i in items if i["occurrences"] == 0]
    return {"status": "ok", "label": usage.LABELS["dep"], "index_build": idx.dir.name, "items": items, "zero_hit": low,
            "note": "用例なし/低頻度は誤りの証拠ではない。科学的意味が同じ別候補を検索して比較する。"}
