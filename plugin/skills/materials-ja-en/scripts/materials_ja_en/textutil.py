"""Text normalisation, sentence splitting, tokenisation."""
from __future__ import annotations

import re
import unicodedata

LIGATURES = {"\ufb00": "ff", "\ufb01": "fi", "\ufb02": "fl", "\ufb03": "ffi", "\ufb04": "ffl",
             "\u00ad": "", "\u200b": "", "\u2009": " ", "\u202f": " ", "\u00a0": " ", "\u2002": " ", "\u2003": " "}
_LIG_RE = re.compile("|".join(map(re.escape, LIGATURES)))

WORD_RE = re.compile(r"[A-Za-z]+(?:[-'\u2019][A-Za-z]+)*")


def fix_ligatures(s: str) -> str:
    return _LIG_RE.sub(lambda m: LIGATURES[m.group(0)], s)


def join_lines(block_text: str) -> str:
    """Join PDF lines of one block into a paragraph, removing line-break hyphens.

    Chemical/compound hyphens are kept: a hyphen is dropped only when it is preceded by
    two lowercase letters (a split word) and followed by a lowercase letter.
    Minus signs (U+2212) and digits are never touched.
    """
    lines = [l.strip() for l in fix_ligatures(block_text).split("\n")]
    lines = [l for l in lines if l]
    out = ""
    for l in lines:
        if not out:
            out = l
        elif out.endswith("-") and re.search(r"[a-z]{2}-$", out) and l[:1].islower():
            out = out[:-1] + l
        else:
            out += " " + l
    return re.sub(r"\s+", " ", out).strip()


ABBREV = {
    "fig", "figs", "eq", "eqs", "ref", "refs", "et al", "e.g", "i.e", "vs", "approx", "ca", "cf", "no", "nos",
    "sec", "secs", "ch", "vol", "pp", "dr", "prof", "inc", "ltd", "co", "resp", "viz", "wt", "mol", "sp", "spp",
    "al", "etc", "temp", "conc", "est", "equiv", "aq", "anal", "calcd", "obsd", "ie", "eg", "st", "jr",
}
_SPLIT_CAND = re.compile(r"(?<=[.!?])[\"')\]]*(?:\d{1,3}(?:[,\u2013\-]\d{1,3})*)?\s+(?=[\"'(\[]?[A-Z0-9\u0391-\u03a9])")


def split_sentences(text: str) -> list[tuple[int, int]]:
    """Return (start, end) character offsets of sentences in *text*."""
    spans = []
    start = 0
    for m in _SPLIT_CAND.finditer(text):
        end = m.start() + 1
        # extend over closing quotes/brackets already consumed by the lookbehind group
        chunk = text[start:m.start() + len(m.group(0).rstrip())]
        before = text[start:m.start()]
        tail_word = re.search(r"([A-Za-z.]+)\.$", before)
        if tail_word:
            w = tail_word.group(1).lower().rstrip(".")
            if w in ABBREV or (len(w) == 1 and w.isalpha()):
                continue
            # "et al." etc. handled by ABBREV; initials like "J. Phys." -> single letter
            if re.search(r"(?:^|[\s(])[A-Z]\.$", before):
                continue
        # decimals / numbers such as "Fig. 2" or "1.5 eV" never reach here (need whitespace + capital)
        nxt = text[m.end():m.end() + 1]
        if before.endswith("Fig.") or before.endswith("Figs."):
            continue
        spans.append((start, m.start() + len(m.group(0).rstrip())))
        start = m.end()
    if start < len(text):
        spans.append((start, len(text)))
    return [(a, b) for a, b in spans if text[a:b].strip()]


def words(s: str) -> list[str]:
    return WORD_RE.findall(s)


def norm_for_match(s: str) -> str:
    """Aggressive normalisation used only for verifying sentence <-> page text."""
    s = fix_ligatures(s)
    s = unicodedata.normalize("NFKC", s).lower()
    return re.sub(r"[\s\-\u2010-\u2015\u2212]+", "", s)


# spaCy's small English lemmatizer leaves some Latin/Greek scientific plurals unchanged.
IRREG_LEMMA = {"spectra": "spectrum", "maxima": "maximum", "minima": "minimum", "matrices": "matrix", "vertices": "vertex",
               "phenomena": "phenomenon", "analyses": "analysis", "hypotheses": "hypothesis", "criteria": "criterion",
               "media": "medium", "lattices": "lattice", "radii": "radius", "nuclei": "nucleus", "indices": "index",
               "axes": "axis", "ellipses": "ellipse", "isomers": "isomer", "extrema": "extremum", "oxides": "oxide"}


def fix_lemma(lemma: str, text: str = "") -> str:
    low = (text or lemma).lower()
    return IRREG_LEMMA.get(low, lemma.lower())
