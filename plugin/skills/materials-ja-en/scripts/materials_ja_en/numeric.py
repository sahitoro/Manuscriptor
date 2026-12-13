"""Deterministic numeric, unit, modifier, and target-value fidelity checks (JA -> EN).

Extracts structured quantities (scalars, ranges, uncertainties) with:
- numeric value (Decimal), explicit sign, mantissa/exponent, significant-figure bounds
- canonical unit (including Japanese time/ratio units and compound units)
- inequality operator (<, <=, >, >=), approximation flag (~, 約, about, etc.)
- change preposition (by vs to) and direction (up vs down), percentage-point flag
- target/entity bindings (chemical formulae, sample IDs, Miller planes, domain concepts)

Aligned at paragraph and sentence levels while allowing valid word-order changes.
Clear discrepancies emit `error`; uncertain/ambiguous shifts emit `review` (judgement).
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from decimal import Decimal, InvalidOperation
from typing import Any

# --------------------------------------------------------------------------- normalisation

_FW_TRANS = str.maketrans({
    "０": "0", "１": "1", "２": "2", "３": "3", "４": "4",
    "５": "5", "６": "6", "７": "7", "８": "8", "９": "9",
    "．": ".", "，": ",", "％": "%", "＋": "+", "－": "-",
    "（": "(", "）": ")", "［": "[", "］": "]", "：": ":", "；": ";",
    "／": "/", "＝": "=", "＜": "<", "＞": ">", "≦": "≤", "≧": "≥",
    "µ": "μ", "✕": "×", "✖": "×", "∙": "·", "⋅": "·",
    "\u2009": " ", "\u202f": " ", "\u00a0": " ", "\u2002": " ", "\u2003": " ",
    "\u212b": "Å",
})

_SUP_CHARS = "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻"
_SUP_TRANS = str.maketrans(_SUP_CHARS, "0123456789+-")
_SUB_CHARS = "₀₁₂₃₄₅₆₇₈₉₊₋"
_SUB_TRANS = str.maketrans(_SUB_CHARS, "0123456789+-")

_SUP_RUN_RE = re.compile(r"([⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻]+)")


def normalize_text(s: str) -> str:
    """Normalize text while preserving superscript exponents and range dashes."""
    s = s.translate(_FW_TRANS)
    s = s.replace("℃", "°C").replace("℉", "°F")
    # Preserve spectroscopic / unit / 10^x superscripts with explicit '^' before flattening.
    # Handle 10⁻³ -> 10^-3, cm⁻¹ -> cm^-1, m² -> m^2, Yb³⁺ -> Yb^3+
    def _sup_repl(m: re.Match) -> str:
        run = m.group(1).translate(_SUP_TRANS)
        pos = m.start()
        before = s[max(0, pos - 4):pos]
        # Citation superscript right after sentence punctuation -> ^1
        if before and before[-1] in ".!?,;:。、)":
            return "^" + run
        # Power of 10 or unit or chemical ion
        if re.search(r"(?:10|[A-Za-zÅ°μ])$", before):
            return "^" + run
        # Leading term-symbol multiplicity like ²F5/2
        after = s[m.end():m.end() + 2]
        if after and after[0] in "SPDFGHIKLM":
            return run
        return "^" + run

    s = _SUP_RUN_RE.sub(_sup_repl, s)
    # Subscripts flatten safely (H₂O -> H2O, ₅/₂ -> 5/2)
    s = s.translate(_SUB_TRANS)
    # LaTeX braces in exponents: 10^{-3} -> 10^-3, cm^{-1} -> cm^-1
    s = re.sub(r"\^\{\s*([+\-−]?\d+)\s*\}", r"^\1", s)
    # Japanese verbal powers of 10: 10の-3乗 -> 10^-3
    s = re.sub(r"10の\s*([+\-−]?\d+)\s*乗", lambda m: "10^" + m.group(1).replace("−", "-"), s)
    return s


# --------------------------------------------------------------------------- data structures

@dataclass
class NumVal:
    raw: str
    sign: str               # "+", "-", ""
    mantissa: str           # e.g. "3.50", "1.5", "" for bare 10^k
    exponent: int | None
    value: Decimal
    min_sigfigs: int
    max_sigfigs: int
    has_decimal: bool
    is_bare_power10: bool = False


@dataclass
class TargetBinding:
    key: str       # e.g. "chem:NaOH", "concept:absorption", "sample:a", "plane:110"
    kind: str      # "chem" | "sample" | "plane" | "concept"
    label: str     # surface form
    tier: int      # 1 = direct syntax, 2 = clause-local


@dataclass
class Quantity:
    kind: str               # "scalar" | "range" | "uncertainty"
    raw: str
    start: int
    end: int
    val: NumVal | None = None
    lo: NumVal | None = None
    hi: NumVal | None = None
    err: NumVal | None = None
    unit: str = ""
    raw_unit: str = ""
    ineq: str = ""          # "", "<", "<=", ">", ">="
    approx: bool = False
    change_prep: str = ""   # "", "by", "to"
    change_dir: str = ""    # "", "up", "down"
    is_pct_point: bool = False
    is_word_num: bool = False
    is_fold: bool = False
    clause_id: int = 0
    targets: list[TargetBinding] = field(default_factory=list)

    def val_signature(self) -> tuple:
        if self.kind == "scalar" and self.val is not None:
            return ("scalar", self.val.value.normalize() if self.val.value != 0 else Decimal(0), self.unit, self.is_fold)
        if self.kind == "range" and self.lo is not None and self.hi is not None:
            lo = self.lo.value.normalize() if self.lo.value != 0 else Decimal(0)
            hi = self.hi.value.normalize() if self.hi.value != 0 else Decimal(0)
            return ("range", lo, hi, self.unit)
        if self.kind == "uncertainty" and self.val is not None and self.err is not None:
            v = self.val.value.normalize() if self.val.value != 0 else Decimal(0)
            e = self.err.value.normalize() if self.err.value != 0 else Decimal(0)
            return ("uncertainty", v, e, self.unit)
        return (self.kind, self.raw, self.unit)

    def display(self) -> str:
        parts = []
        if self.ineq:
            parts.append(self.ineq)
        if self.approx:
            parts.append("~")
        if self.kind == "scalar" and self.val:
            parts.append(self.val.raw)
        elif self.kind == "range" and self.lo and self.hi:
            parts.append(f"{self.lo.raw}–{self.hi.raw}")
        elif self.kind == "uncertainty" and self.val and self.err:
            parts.append(f"{self.val.raw} ± {self.err.raw}")
        else:
            parts.append(self.raw)
        if self.unit:
            parts.append(self.unit)
        elif self.is_fold:
            parts.append("fold")
        return " ".join(parts)


# --------------------------------------------------------------------------- number & sigfig parser

def _sigfig_bounds(mantissa: str) -> tuple[int, int, bool]:
    """Return (min_sigfigs, max_sigfigs, has_decimal) for an unsigned decimal mantissa."""
    m = mantissa.replace(",", "")
    has_dec = "." in m
    if has_dec:
        int_part, frac_part = m.split(".", 1)
        digits = int_part + frac_part
        stripped = digits.lstrip("0")
        if not stripped:
            # e.g. 0.0 -> 2, 0.00 -> 3 (decimal precision matters!)
            sf = max(1, len(frac_part) + 1)
            return sf, sf, True
        sf = len(stripped)
        return sf, sf, True
    stripped = m.lstrip("0")
    if not stripped:
        return 1, 1, False
    no_trail = stripped.rstrip("0")
    return len(no_trail), len(stripped), False


def parse_numval(raw: str) -> NumVal | None:
    s = raw.strip()
    if not s:
        return None
    sign = ""
    body = s
    if body[0] in "+-−":
        sign = "-" if body[0] in "-−" else "+"
        body = body[1:].strip()

    # Bare power of 10: 10^-3, 10^4
    m_pow = re.fullmatch(r"10\^([+\-−]?\d+)", body)
    if m_pow:
        exp = int(m_pow.group(1).replace("−", "-"))
        val = (Decimal(-1) if sign == "-" else Decimal(1)) * (Decimal(10) ** exp)
        return NumVal(raw=s, sign=sign, mantissa="", exponent=exp, value=val,
                      min_sigfigs=1, max_sigfigs=1, has_decimal=False, is_bare_power10=True)

    # Scientific notation: 1.5 × 10^-3, 1.5 x 10-3, 1.5e-3
    m_sci = re.fullmatch(r"(\d+(?:,\d{3})*(?:\.\d+)?)\s*(?:[×x]\s*10(?:\^([+\-−]?\d+)|([+\-−]\d+))|[eE]([+\-−]?\d+))", body)
    if m_sci:
        mant = m_sci.group(1)
        exp_s = m_sci.group(2) or m_sci.group(3) or m_sci.group(4)
        exp = int(exp_s.replace("−", "-"))
        try:
            d_mant = Decimal(mant.replace(",", ""))
        except InvalidOperation:
            return None
        val = (-d_mant if sign == "-" else d_mant) * (Decimal(10) ** exp)
        min_sf, max_sf, has_dec = _sigfig_bounds(mant)
        return NumVal(raw=s, sign=sign, mantissa=mant.replace(",", ""), exponent=exp, value=val,
                      min_sigfigs=min_sf, max_sigfigs=max_sf, has_decimal=has_dec)

    # Plain decimal/integer
    if re.fullmatch(r"\d+(?:,\d{3})*(?:\.\d+)?", body):
        clean = body.replace(",", "")
        try:
            d = Decimal(clean)
        except InvalidOperation:
            return None
        val = -d if sign == "-" else d
        min_sf, max_sf, has_dec = _sigfig_bounds(clean)
        return NumVal(raw=s, sign=sign, mantissa=clean, exponent=None, value=val,
                      min_sigfigs=min_sf, max_sigfigs=max_sf, has_decimal=has_dec)

    return None


def _scale_numval(nv: NumVal, exp: int) -> NumVal:
    new_exp = (nv.exponent or 0) + exp
    val = nv.value * (Decimal(10) ** exp)
    return NumVal(
        raw=f"{nv.raw} × 10^{exp}",
        sign=nv.sign,
        mantissa=nv.mantissa,
        exponent=new_exp,
        value=val,
        min_sigfigs=nv.min_sigfigs,
        max_sigfigs=nv.max_sigfigs,
        has_decimal=nv.has_decimal,
        is_bare_power10=nv.is_bare_power10,
    )


def sigfigs_compatible(a: NumVal, b: NumVal) -> bool:
    if a.is_bare_power10 and b.is_bare_power10:
        return True
    # 0 vs 0.0 check
    if a.value == 0 and b.value == 0:
        return a.min_sigfigs == b.min_sigfigs
    return not (a.max_sigfigs < b.min_sigfigs or b.max_sigfigs < a.min_sigfigs)


# --------------------------------------------------------------------------- units

# Ordered longest-first so compound/prefixed units match before single-letter units.
_SIMPLE_UNITS = [
    # percentage points (check before %)
    r"percentage\s+points?", r"パーセントポイント", r"%pt", r"ポイント",
    # qualified percentages
    r"wt\.?\s*%", r"vol\.?\s*%", r"at\.?\s*%", r"mol\.?\s*%",
    r"重量\s*%", r"質量\s*%", r"体積\s*%", r"原子\s*%", r"モル\s*%",
    r"per\s?cent", r"percent", r"パーセント", r"%", r"‰",
    # ppm/ppb
    r"ppm", r"ppb", r"ppt",
    # temperature & angle
    r"degrees?\s+C", r"°C", r"°F", r"degrees?", r"deg", r"mrad", r"rad", r"°",
    # spectroscopy / wavenumber / inverse units
    r"cm\^-[123]", r"cm-[123]", r"m\^-[123]", r"m-[123]",
    r"s\^-[12]", r"min\^-1", r"h\^-1", r"g\^-1", r"mol\^-1", r"K\^-1", r"V\^-1",
    # length / area / volume
    r"nm(?:\^[23]|[23])?", r"μm(?:\^[23]|[23])?", r"um(?:\^[23]|[23])?",
    r"mm(?:\^[23]|[23])?", r"cm(?:\^[23]|[23])?", r"km(?:\^[23]|[23])?",
    r"pm", r"fm", r"Å(?:\^[23]|[23])?", r"m(?:\^[23]|[23])?",
    r"mL", r"μL", r"uL", r"nL", r"pL", r"dL", r"L",
    # energy
    r"meV", r"keV", r"MeV", r"GeV", r"eV", r"kJ", r"MJ", r"mJ", r"μJ", r"uJ", r"J", r"kcal", r"cal",
    # amount / conc
    r"mmol", r"μmol", r"umol", r"nmol", r"pmol", r"mol",
    r"mM", r"μM", r"uM", r"nM", r"pM", r"M", r"equiv\.?", r"eq", r"当量",
    # mass
    r"kg", r"mg", r"μg", r"ug", r"ng", r"pg", r"g", r"kDa", r"MDa", r"Da",
    # time (JA + EN)
    r"fs", r"ps", r"ns", r"μs", r"us", r"ms",
    r"seconds?", r"secs?", r"minutes?", r"mins?", r"hours?", r"hrs?",
    r"days?", r"weeks?", r"months?", r"years?",
    r"時間", r"分間", r"分(?!の)", r"秒間", r"秒", r"日間", r"週間",
    r"h", r"s", r"d",
    # frequency
    r"THz", r"GHz", r"MHz", r"kHz", r"Hz", r"rpm",
    # electrical / magnetic / optical
    r"GW", r"MW", r"kW", r"mW", r"μW", r"uW", r"nW", r"W",
    r"kV", r"mV", r"μV", r"uV", r"V",
    r"mAh", r"Ah", r"kA", r"mA", r"μA", r"uA", r"nA", r"pA", r"A",
    r"MΩ", r"kΩ", r"mΩ", r"Ω", r"ohms?",
    r"mS", r"μS", r"uS", r"S",
    r"mF", r"μF", r"uF", r"nF", r"pF", r"F",
    r"mC", r"C", r"mT", r"T", r"Oe", r"cd", r"lm", r"lx",
    # pressure / force / viscosity
    r"GPa", r"MPa", r"kPa", r"hPa", r"Pa", r"mbar", r"bar", r"atm", r"mTorr", r"Torr", r"mmHg", r"psi",
    r"kN", r"mN", r"N", r"cP",
    # kelvin last among single letters
    r"K",
]

_UNIT_ATOM = "(?:" + "|".join(_SIMPLE_UNITS) + ")"
# Compound unit: atom followed by (/atom | ·atom^-n | space atom^-n)
_UNIT_DENOM_ATOM = r"(?:cm|mm|nm|μm|um|m|Å|L|mL|μL|g|kg|mg|mol|mmol|s|min|h|K|V|A|W|J)(?:\^[+-]?\d+|[23]|-[123])?"
_UNIT_RE_STR = (
    rf"{_UNIT_ATOM}"
    rf"(?:"
    rf"(?:\s*/\s*{_UNIT_DENOM_ATOM})"
    rf"|(?:\s*·\s*{_UNIT_DENOM_ATOM})"
    rf"|(?:\s+{_UNIT_DENOM_ATOM}(?:\^-\d+|-\d+))"
    rf")*"
)

_UNIT_CANON_MAP = {
    "um": "μm", "ul": "μL", "ug": "μg", "uM": "μM", "us": "μs", "uA": "μA",
    "uW": "μW", "uV": "μV", "uJ": "μJ", "uS": "μS", "uF": "μF", "umol": "μmol",
    "uL": "μL",
    "hour": "h", "hours": "h", "hr": "h", "hrs": "h", "時間": "h",
    "minute": "min", "minutes": "min", "mins": "min", "分間": "min", "分": "min",
    "second": "s", "seconds": "s", "sec": "s", "secs": "s", "秒間": "s", "秒": "s",
    "day": "d", "days": "d", "日間": "d",
    "week": "week", "weeks": "week", "週間": "week",
    "month": "month", "months": "month",
    "year": "year", "years": "year",
    "degree": "°", "degrees": "°", "deg": "°",
    "degrees C": "°C", "degree C": "°C",
    "percent": "%", "per cent": "%", "パーセント": "%",
    "wt.%": "wt%", "wt %": "wt%", "重量%": "wt%", "質量%": "wt%",
    "vol.%": "vol%", "vol %": "vol%", "体積%": "vol%",
    "at.%": "at%", "at %": "at%", "原子%": "at%",
    "mol.%": "mol%", "mol %": "mol%", "モル%": "mol%",
    "equiv": "eq", "equiv.": "eq", "当量": "eq",
    "ohm": "Ω", "ohms": "Ω",
    "cm-1": "cm^-1",
    "percentage point": "%pt", "percentage points": "%pt", "ポイント": "%pt", "パーセントポイント": "%pt",
}


def _canon_unit_atom(tok: str) -> str:
    t = re.sub(r"\s+", " ", tok.strip())
    # normalize wt. % -> wt%
    t_ns = t.replace(" ", "")
    if t_ns in _UNIT_CANON_MAP:
        return _UNIT_CANON_MAP[t_ns]
    if t in _UNIT_CANON_MAP:
        return _UNIT_CANON_MAP[t]
    low = t.lower()
    if low in ("hour", "hours", "hr", "hrs", "minute", "minutes", "mins", "second", "seconds", "sec", "secs",
               "day", "days", "week", "weeks", "month", "months", "year", "years",
               "degree", "degrees", "deg", "percent", "per cent", "ohm", "ohms",
               "percentage point", "percentage points", "equiv", "equiv."):
        return _UNIT_CANON_MAP[low]
    # Normalize cm2 -> cm^2, m3 -> m^3, cm-3 -> cm^-3
    t = re.sub(r"^(nm|μm|um|mm|cm|km|m|Å)([23])$", r"\1^\2", t)
    t = re.sub(r"^(nm|μm|um|mm|cm|km|m|Å)-([123])$", r"\1^-\2", t)
    if t.startswith("u") and len(t) >= 2 and ("u" + t[1:]) in _UNIT_CANON_MAP:
        return _UNIT_CANON_MAP["u" + t[1:]]
    if t.startswith("um^"):
        t = "μm^" + t[3:]
    return t


def canonicalize_unit(raw: str) -> tuple[str, bool]:
    """Return (canonical_unit, is_pct_point)."""
    if not raw or not raw.strip():
        return "", False
    s = raw.strip()
    # Direct match for multi-word units before splitting
    low = re.sub(r"\s+", " ", s.lower())
    if low in ("percentage point", "percentage points") or s in ("ポイント", "パーセントポイント", "%pt"):
        return "%pt", True
    if low in ("degrees c", "degree c"):
        return "°C", False
    if low == "per cent":
        return "%", False
    if re.fullmatch(r"(?:wt|vol|at|mol)\.?\s*%", s):
        return _canon_unit_atom(s), False
    if re.fullmatch(r"(?:重量|質量|体積|原子|モル)\s*%", s):
        return _canon_unit_atom(s), False

    # Compound unit canonicalization: split into numerator and denominator factors
    # Replace "/" with explicit separator, normalize "·" and space-separated negative powers
    if "/" in s or "·" in s or re.search(r"\s+\S+(?:\^-\d+|-\d+)$", s):
        # Parse slash parts: first part is num, subsequent parts are denom
        slash_parts = [p.strip() for p in s.split("/")]
        num_factors: list[str] = []
        den_factors: list[str] = []

        def _split_factors(chunk: str, is_denom: bool) -> None:
            for tok in re.split(r"[\s·]+", chunk.strip()):
                if not tok:
                    continue
                m_neg = re.fullmatch(r"([A-Za-zμÅ°]+)(?:\^-(\d+)|-(\d+))", tok)
                if m_neg:
                    base = _canon_unit_atom(m_neg.group(1))
                    pw = m_neg.group(2) or m_neg.group(3)
                    fac = base if pw == "1" else f"{base}^{pw}"
                    (num_factors if is_denom else den_factors).append(fac)
                else:
                    fac = _canon_unit_atom(tok)
                    (den_factors if is_denom else num_factors).append(fac)

        _split_factors(slash_parts[0], False)
        for sp in slash_parts[1:]:
            _split_factors(sp, True)

        if not num_factors and den_factors:
            # e.g. cm^-1 -> keep cm^-1
            if len(den_factors) == 1:
                base = den_factors[0]
                if "^" in base:
                    b, p = base.split("^", 1)
                    return f"{b}^-{p}", False
                return f"{base}^-1", False
        num_s = "·".join(num_factors)
        if den_factors:
            return f"{num_s}/{'·'.join(den_factors)}", False
        return num_s, False

    c = _canon_unit_atom(s)
    return c, (c == "%pt")


# Exact physical conversion factors within the same dimension (for SI-equivalent check)
_UNIT_SI_SCALE: dict[str, tuple[str, Decimal]] = {
    "pm": ("len", Decimal("1e-12")), "Å": ("len", Decimal("1e-10")), "nm": ("len", Decimal("1e-9")),
    "μm": ("len", Decimal("1e-6")), "mm": ("len", Decimal("1e-3")), "cm": ("len", Decimal("1e-2")),
    "m": ("len", Decimal("1")), "km": ("len", Decimal("1e3")),
    "pg": ("mass", Decimal("1e-12")), "ng": ("mass", Decimal("1e-9")), "μg": ("mass", Decimal("1e-6")),
    "mg": ("mass", Decimal("1e-3")), "g": ("mass", Decimal("1")), "kg": ("mass", Decimal("1e3")),
    "pL": ("vol", Decimal("1e-12")), "nL": ("vol", Decimal("1e-9")), "μL": ("vol", Decimal("1e-6")),
    "mL": ("vol", Decimal("1e-3")), "L": ("vol", Decimal("1")),
    "fs": ("time", Decimal("1e-15")), "ps": ("time", Decimal("1e-12")), "ns": ("time", Decimal("1e-9")),
    "μs": ("time", Decimal("1e-6")), "ms": ("time", Decimal("1e-3")), "s": ("time", Decimal("1")),
    "min": ("time", Decimal("60")), "h": ("time", Decimal("3600")), "d": ("time", Decimal("86400")),
    "meV": ("energy", Decimal("1e-3")), "eV": ("energy", Decimal("1")), "keV": ("energy", Decimal("1e3")),
    "mJ": ("joule", Decimal("1e-3")), "J": ("joule", Decimal("1")), "kJ": ("joule", Decimal("1e3")),
    "Pa": ("press", Decimal("1")), "hPa": ("press", Decimal("1e2")), "kPa": ("press", Decimal("1e3")),
    "MPa": ("press", Decimal("1e6")), "GPa": ("press", Decimal("1e9")), "bar": ("press", Decimal("1e5")),
    "mbar": ("press", Decimal("1e2")),
    "pM": ("conc", Decimal("1e-12")), "nM": ("conc", Decimal("1e-9")), "μM": ("conc", Decimal("1e-6")),
    "mM": ("conc", Decimal("1e-3")), "M": ("conc", Decimal("1")),
    "pmol": ("amt", Decimal("1e-12")), "nmol": ("amt", Decimal("1e-9")), "μmol": ("amt", Decimal("1e-6")),
    "mmol": ("amt", Decimal("1e-3")), "mol": ("amt", Decimal("1")),
    "μV": ("volt", Decimal("1e-6")), "mV": ("volt", Decimal("1e-3")), "V": ("volt", Decimal("1")), "kV": ("volt", Decimal("1e3")),
    "pA": ("amp", Decimal("1e-12")), "nA": ("amp", Decimal("1e-9")), "μA": ("amp", Decimal("1e-6")),
    "mA": ("amp", Decimal("1e-3")), "A": ("amp", Decimal("1")), "kA": ("amp", Decimal("1e3")),
    "nW": ("watt", Decimal("1e-9")), "μW": ("watt", Decimal("1e-6")), "mW": ("watt", Decimal("1e-3")),
    "W": ("watt", Decimal("1")), "kW": ("watt", Decimal("1e3")), "MW": ("watt", Decimal("1e6")),
    "Hz": ("freq", Decimal("1")), "kHz": ("freq", Decimal("1e3")), "MHz": ("freq", Decimal("1e6")),
    "GHz": ("freq", Decimal("1e9")), "THz": ("freq", Decimal("1e12")),
}


def are_si_equivalent(v1: Decimal, u1: str, v2: Decimal, u2: str) -> bool:
    if u1 == u2 or u1 not in _UNIT_SI_SCALE or u2 not in _UNIT_SI_SCALE:
        return False
    d1, s1 = _UNIT_SI_SCALE[u1]
    d2, s2 = _UNIT_SI_SCALE[u2]
    if d1 != d2:
        return False
    return (v1 * s1) == (v2 * s2)


# --------------------------------------------------------------------------- masking non-quantities

def _mask_span(buf: list[str], a: int, b: int) -> None:
    for i in range(a, b):
        buf[i] = " "


_MASK_PATTERNS = [
    # DOIs
    re.compile(r"10\.\d{4,9}/\S+"),
    # Figure / Table / Scheme / Chart / Equation labels
    re.compile(r"(?i)\b(?:Figs?\.?|Figures?|Tables?|Schemes?|Charts?|Eqs?\.?|Equations?)\s*\(?S?\d+[a-z]?(?:\s*(?:[-–,]|\band\b)\s*S?\d+[a-z]?)*\)?(?:\s*\([a-z]\))?"),
    re.compile(r"[図表式]\s*\(?S?\d+[a-zA-Z]?\)?(?:\s*\([a-zA-Z]\))?"),
    re.compile(r"スキーム\s*S?\d+"),
    # Bracketed / superscript citations
    re.compile(r"\[\s*\d+(?:\s*[-–,]\s*\d+)*\s*\]"),
    re.compile(r"(?<=[.!?,;:。、)])\^\s*\d+(?:[-–,]\d+)*"),
    re.compile(r"(?<=[A-Za-z][.!?])\d{1,3}(?:[-–,]\d{1,3})*(?=\s|$)"),
    # Spectroscopic term symbols: 2F5/2, 4I15/2, 5D0, 3H4, 7F2
    re.compile(r"(?<![A-Za-z0-9])[1-9][SPDFGHIKLM]\d+(?:/\d+)?(?![A-Za-z0-9])"),
    # Orbitals with +/- offset: HOMO-1, LUMO+1, HOMO−1 (use ASCII boundary for JA adjacency)
    re.compile(r"(?<![A-Za-z0-9])(?:HOMO|LUMO)\s*[+\-−]\s*\d+(?![A-Za-z0-9])"),
    # Electronic excited/ground states: S0, S1, T1, T2, D0, D1 (avoid masking "S 1" with space)
    re.compile(r"(?<![A-Za-z0-9])[STD][0-9](?![A-Za-z0-9.])"),
    # Dimensions: 0D, 1D, 2D, 3D; hybridizations: sp2, sp3
    re.compile(r"(?<![A-Za-z0-9])[0-3]D(?![A-Za-z0-9])"),
    re.compile(r"(?<![A-Za-z0-9])sp[123](?![A-Za-z0-9])"),
    # Miller indices: (110), (112) when immediately followed by plane/面
    re.compile(r"\(\s*-?\d\s*-?\d\s*-?\d\s*\)(?=\s*(?:面|planes?|reflections?|peaks?|diffraction|and\s*\())"),
    # Named sample/compound IDs containing digits (so digit isn't extracted as scalar)
    re.compile(r"(?:試料|サンプル|化合物|錯体|薄膜|デバイス|素子|触媒|電極|結晶|溶液|条件|群|材料)\s*[A-Za-z]?\d+(?:[-_][A-Za-z0-9]+)?"),
    re.compile(r"(?i)\b(?:sample|specimen|compound|complex|film|device|catalyst|electrode|crystal|solution|condition|group|material)\s*#?\s*[A-Za-z]?\d+(?:[-_][A-Za-z0-9]+)?\b"),
    # Japanese dates
    re.compile(r"(?:\d{4}年)?\d{1,2}月\d{1,2}日"),
    # Chemical formulae / method codes with embedded digits: CsPbCl3, Yb3+, Yb^3+, NaYF4, NH4F, NEVPT2, SCS-CC2, Yb(CH3COO)3, ZIF-8
    re.compile(r"(?<![A-Za-z0-9])[A-Z][A-Za-z0-9()]*\d+[A-Za-z0-9()^+\-]*"),
    re.compile(r"(?<![A-Za-z0-9])[A-Z]{2,}-[A-Za-z]*\d+[A-Za-z0-9]*"),
]

# Miller indices specifically (more careful check: only mask (hhh) when sentence mentions crystal plane/diffraction)
_MILLER_CONTEXT_RE = re.compile(r"面|回折|ピーク|反射|結晶|XRD|(?i:\b(?:planes?|diffraction|reflections?|peaks?|XRD|crystal|lattice|facet)\b)")
_MILLER_TOKEN_RE = re.compile(r"\(\s*(\d\d\d)\s*\)")


def mask_non_quantities(s: str) -> str:
    """Return equal-length string with non-quantity numeric tokens replaced by spaces."""
    buf = list(s)
    # Miller indices when in crystallographic context
    if _MILLER_CONTEXT_RE.search(s):
        for m in _MILLER_TOKEN_RE.finditer(s):
            _mask_span(buf, m.start(), m.end())
    for rx in _MASK_PATTERNS:
        for m in rx.finditer(s):
            # Do NOT mask "NaYF4:18%Yb" past the colon!
            txt = m.group(0)
            # If the chemical formula regex accidentally captured a unit like "M1" or "K1", fine;
            # never mask pure units like "mL", "MPa" (they have no digits except cm2/cm-1).
            if re.fullmatch(r"(?:cm|mm|nm|μm|um|m|Å)(?:\^?-?[123]|-?[123])", txt):
                continue
            _mask_span(buf, m.start(), m.end())
    # Mask digits attached right after letters or ')' (subscripts/charges left over, e.g. "(CH3COO)3", "Yb3+", "Yb^3+")
    cur = "".join(buf)
    for m in re.finditer(r"(?<=[A-Za-z\)])\^?\d+(?:[+\-])?", cur):
        # Don't mask scientific notation "1.5e-3" or "1.5E3" or "1.5x10^3"
        prev2 = cur[max(0, m.start() - 2):m.start()]
        if re.search(r"\d[eEx]$", prev2):
            continue
        # Don't mask unit exponents like cm^2, cm^-1, m2
        prev_u = cur[max(0, m.start() - 3):m.start()]
        if re.search(r"(?:cm|mm|nm|μm|um|m|Å)\^?$", prev_u):
            continue
        _mask_span(buf, m.start(), m.end())
    return "".join(buf)


# --------------------------------------------------------------------------- quantity extraction

# Atomic number pattern (unsigned or signed): put bare 10^k BEFORE plain digits!
_UNSIGNED_NUM = r"(?:10\^[+\-−]?\d+|\d+(?:,\d{3})*(?:\.\d+)?(?:\s*[×x]\s*10(?:\^[+\-−]?\d+|[+\-−]\d+)|[eE][+\-−]?\d+(?![A-Za-z]))?)"
_SIGNED_NUM = rf"(?:[+\-−]\s*)?{_UNSIGNED_NUM}"

# Prefix boundary allowing sign (prevents matching hyphen in "p-type" or "3-fold" as negative)
_SIGN_LEFT = r"(?:^|(?<=[\s(\[,:;=<≤>≥~≈∼、。「（『【はがをにでへともや約±]))"

# Unit attachment: optional space or hyphen (for "50-mL flask", "10-nm film"), followed by unit not glued to letters/digits
_UNIT_OPT = rf"(?:(?:\s+|-(?=[A-Za-zμ°]))?({_UNIT_RE_STR})(?![A-Za-z0-9]))?"
_UNIT_REQ = rf"(?:(?:\s+|-(?=[A-Za-zμ°]))?({_UNIT_RE_STR})(?![A-Za-z0-9]))"

# 1. Uncertainty patterns
_UNC_PAREN_RE = re.compile(
    rf"{_SIGN_LEFT}\(\s*({_SIGNED_NUM})\s*(?:±|\+/-)\s*({_UNSIGNED_NUM})\s*\)"
    rf"(?:\s*[×x]\s*10\^?([+\-−]?\d+))?{_UNIT_OPT}"
)
_UNC_INLINE_RE = re.compile(
    rf"{_SIGN_LEFT}({_SIGNED_NUM}){_UNIT_OPT}\s*(?:±|\+/-)\s*({_UNSIGNED_NUM})"
    rf"(?:\s*[×x]\s*10\^?([+\-−]?\d+))?{_UNIT_OPT}"
)
# Compact parenthetical uncertainty: 1.234(5) Å
_UNC_COMPACT_RE = re.compile(
    rf"{_SIGN_LEFT}([+\-−]?\d+\.\d+)\((\d{{1,2}})\){_UNIT_OPT}"
)

# 2. Range patterns
# (1.0–2.5) × 10^3 K
_RANGE_PAREN_SCI_RE = re.compile(
    rf"{_SIGN_LEFT}\(\s*({_SIGNED_NUM})\s*(?:–|—|~|〜|～|-(?=\s*[+\-−]?\d))\s*({_SIGNED_NUM})\s*\)"
    rf"\s*[×x]\s*10\^?([+\-−]?\d+){_UNIT_OPT}"
)
# Dash/tilde range: 10–20 nm, 10%–20%, -10–20 °C, 10~20 nm
_RANGE_DASH_RE = re.compile(
    rf"{_SIGN_LEFT}({_SIGNED_NUM}){_UNIT_OPT}\s*(?:–|—|~|〜|～|-(?=\s*[+\-−]?\d))\s*({_SIGNED_NUM}){_UNIT_OPT}"
)
# JA verbal range: 10から20 nm, 10 nmから20 nm, 10ないし20 nm
_RANGE_JA_RE = re.compile(
    rf"{_SIGN_LEFT}({_SIGNED_NUM}){_UNIT_OPT}\s*(?:から|ないし)\s*(?:約|およそ|~|≈)?\s*({_SIGNED_NUM}){_UNIT_OPT}"
)
# EN verbal range: (from) 10 (nm) to 20 nm, between 10 (nm) and 20 nm
_RANGE_EN_TO_RE = re.compile(
    rf"(?i:\bfrom\s+(?:about\s+|approximately\s+|around\s+|~|≈)?)?{_SIGN_LEFT}({_SIGNED_NUM}){_UNIT_OPT}(?i:\s+to\s+(?:about\s+|approximately\s+|around\s+|~|≈)?)({_SIGNED_NUM}){_UNIT_OPT}"
)
_RANGE_EN_BETWEEN_RE = re.compile(
    rf"(?i:\bbetween\s+)({_SIGNED_NUM}){_UNIT_OPT}(?i:\s+and\s+(?:about\s+|approximately\s+|around\s+|~|≈)?)({_SIGNED_NUM}){_UNIT_OPT}"
)

# 3. Scalar pattern
_SCALAR_RE = re.compile(
    rf"(?<![A-Za-z0-9_.])({_UNSIGNED_NUM}){_UNIT_OPT}"
)
_SCALAR_SIGNED_RE = re.compile(
    rf"{_SIGN_LEFT}([+\-−])({_UNSIGNED_NUM}){_UNIT_OPT}"
)

# 4. English word numbers (for folds & small integers)
_EN_FOLD_WORDS = {
    "twice": Decimal(2), "double": Decimal(2), "doubled": Decimal(2),
    "two-fold": Decimal(2), "twofold": Decimal(2),
    "triple": Decimal(3), "tripled": Decimal(3),
    "three-fold": Decimal(3), "threefold": Decimal(3),
    "quadruple": Decimal(4), "quadrupled": Decimal(4),
    "four-fold": Decimal(4), "fourfold": Decimal(4),
}
_EN_FOLD_WORD_RE = re.compile(r"(?i)\b(" + "|".join(re.escape(k) for k in _EN_FOLD_WORDS) + r")\b")

_EN_SMALL_WORDS = {
    "one": Decimal(1), "two": Decimal(2), "three": Decimal(3), "four": Decimal(4),
    "five": Decimal(5), "six": Decimal(6), "seven": Decimal(7), "eight": Decimal(8),
    "nine": Decimal(9), "ten": Decimal(10), "half": Decimal("0.5"),
}
_EN_SMALL_WORD_RE = re.compile(
    r"(?i:\b(" + "|".join(_EN_SMALL_WORDS) + r")\b)" + rf"(?:\s+({_UNIT_RE_STR})(?![A-Za-z0-9]))?"
)


def _overlaps(used: list[tuple[int, int]], a: int, b: int) -> bool:
    for ua, ub in used:
        if a < ub and b > ua:
            return True
    return False


def _units_compatible_for_pair(u1: str, u2: str) -> tuple[bool, str]:
    if u1 == u2:
        return True, u2
    if not u1 and u2:
        return True, u2
    if u1 and not u2:
        # e.g. "10 nm ± 0.5" -> ok for uncertainty; for range "10 nm to 20" rare, still allow if same?
        return True, u1
    return False, ""


def extract_quantities(text: str, lang: str) -> list[Quantity]:
    """Extract structured quantities from normalized text (lang: 'ja' or 'en')."""
    s = normalize_text(text)
    masked = mask_non_quantities(s)
    used: list[tuple[int, int]] = []
    out: list[Quantity] = []

    def _add(q: Quantity) -> None:
        used.append((q.start, q.end))
        out.append(q)

    # 1a. Parenthesized uncertainty: (12.3 ± 0.4) nm or (1.23 ± 0.04) × 10^3 K
    for m in _UNC_PAREN_RE.finditer(masked):
        if _overlaps(used, m.start(), m.end()):
            continue
        nv = parse_numval(m.group(1))
        ev = parse_numval(m.group(2))
        if not nv or not ev:
            continue
        if m.group(3):
            exp = int(m.group(3).replace("−", "-"))
            nv = _scale_numval(nv, exp)
            ev = _scale_numval(ev, exp)
        raw_u = m.group(4) or ""
        u, is_pp = canonicalize_unit(raw_u)
        _add(Quantity("uncertainty", s[m.start():m.end()], m.start(), m.end(),
                      val=nv, err=ev, unit=u, raw_unit=raw_u, is_pct_point=is_pp))

    # 1b. Inline uncertainty: 12.3 ± 0.4 nm, 12.3 nm ± 0.4 nm
    for m in _UNC_INLINE_RE.finditer(masked):
        if _overlaps(used, m.start(), m.end()):
            continue
        nv = parse_numval(m.group(1))
        ev = parse_numval(m.group(3))
        if not nv or not ev:
            continue
        u1, pp1 = canonicalize_unit(m.group(2) or "")
        u2, pp2 = canonicalize_unit(m.group(5) or "")
        ok_u, u = _units_compatible_for_pair(u1, u2)
        if not ok_u:
            continue
        if m.group(4):
            exp = int(m.group(4).replace("−", "-"))
            nv = _scale_numval(nv, exp)
            ev = _scale_numval(ev, exp)
        elif nv.exponent is None and ev.exponent is not None:
            # "1.23 ± 0.04 × 10^3" where _UNSIGNED_NUM consumed "0.04 × 10^3" as ev
            nv = _scale_numval(nv, ev.exponent)
        _add(Quantity("uncertainty", s[m.start():m.end()], m.start(), m.end(),
                      val=nv, err=ev, unit=u, raw_unit=(m.group(5) or m.group(2) or ""),
                      is_pct_point=(pp1 or pp2)))

    # 1c. Compact uncertainty: 1.234(5) Å
    for m in _UNC_COMPACT_RE.finditer(masked):
        if _overlaps(used, m.start(), m.end()):
            continue
        nv = parse_numval(m.group(1))
        if not nv or not nv.has_decimal:
            continue
        frac_len = len(nv.mantissa.split(".", 1)[1])
        err_digits = m.group(2)
        err_val = Decimal(err_digits) * (Decimal(10) ** (-frac_len))
        ev = NumVal(raw=str(err_val), sign="", mantissa=str(err_val), exponent=None,
                    value=err_val, min_sigfigs=len(err_digits.lstrip("0") or "0"),
                    max_sigfigs=len(err_digits.lstrip("0") or "0"), has_decimal=True)
        raw_u = m.group(3) or ""
        u, is_pp = canonicalize_unit(raw_u)
        _add(Quantity("uncertainty", s[m.start():m.end()], m.start(), m.end(),
                      val=nv, err=ev, unit=u, raw_unit=raw_u, is_pct_point=is_pp))

    # 2a. Parenthesized scientific range: (1.0–2.5) × 10^3 K
    for m in _RANGE_PAREN_SCI_RE.finditer(masked):
        if _overlaps(used, m.start(), m.end()):
            continue
        lo = parse_numval(m.group(1))
        hi = parse_numval(m.group(2))
        if not lo or not hi:
            continue
        exp = int(m.group(3).replace("−", "-"))
        lo = _scale_numval(lo, exp)
        hi = _scale_numval(hi, exp)
        raw_u = m.group(4) or ""
        u, is_pp = canonicalize_unit(raw_u)
        _add(Quantity("range", s[m.start():m.end()], m.start(), m.end(),
                      lo=lo, hi=hi, unit=u, raw_unit=raw_u, is_pct_point=is_pp))

    # 2b. Dash/tilde range: 10–20 nm, 10~20 nm, -10–20 °C
    for m in _RANGE_DASH_RE.finditer(masked):
        if _overlaps(used, m.start(), m.end()):
            continue
        lo = parse_numval(m.group(1))
        hi = parse_numval(m.group(3))
        if not lo or not hi:
            continue
        u1, pp1 = canonicalize_unit(m.group(2) or "")
        u2, pp2 = canonicalize_unit(m.group(4) or "")
        if u1 and u2 and u1 != u2:
            continue
        # Don't merge "10 mL - 20" if u1 is set and u2 is empty and it's a dash
        if u1 and not u2:
            continue
        u = u2 or u1
        _add(Quantity("range", s[m.start():m.end()], m.start(), m.end(),
                      lo=lo, hi=hi, unit=u, raw_unit=(m.group(4) or m.group(2) or ""),
                      is_pct_point=(pp1 or pp2)))

    # 2c. Verbal ranges (JA: から/ないし, EN: from A to B / A to B / between A and B)
    verbal_rxs = [_RANGE_JA_RE] if lang == "ja" else [_RANGE_EN_BETWEEN_RE, _RANGE_EN_TO_RE]
    for rx in verbal_rxs:
        for m in rx.finditer(masked):
            if _overlaps(used, m.start(), m.end()):
                continue
            lo = parse_numval(m.group(1))
            hi = parse_numval(m.group(3))
            if not lo or not hi:
                continue
            u1, pp1 = canonicalize_unit(m.group(2) or "")
            u2, pp2 = canonicalize_unit(m.group(4) or "")
            if u1 and u2 and u1 != u2:
                continue
            if u1 and not u2:
                continue
            # Avoid matching "1 to 2" if it's actually "ratio 1 to 2" or "heated 1 h to 300 °C" (already blocked by u1!=u2)
            u = u2 or u1
            _add(Quantity("range", s[m.start():m.end()], m.start(), m.end(),
                          lo=lo, hi=hi, unit=u, raw_unit=(m.group(4) or m.group(2) or ""),
                          is_pct_point=(pp1 or pp2)))

    # 3a. Signed scalar numbers (-3.5%, +0.15 eV)
    for m in _SCALAR_SIGNED_RE.finditer(masked):
        if _overlaps(used, m.start(), m.end()):
            continue
        nv = parse_numval(m.group(1) + m.group(2))
        if not nv:
            continue
        raw_u = m.group(3) or ""
        u, is_pp = canonicalize_unit(raw_u)
        _add(Quantity("scalar", s[m.start():m.end()], m.start(), m.end(),
                      val=nv, unit=u, raw_unit=raw_u, is_pct_point=is_pp))

    # 3b. Unsigned scalar numbers
    for m in _SCALAR_RE.finditer(masked):
        if _overlaps(used, m.start(), m.end()):
            continue
        nv = parse_numval(m.group(1))
        if not nv:
            continue
        raw_u = m.group(2) or ""
        u, is_pp = canonicalize_unit(raw_u)
        q = Quantity("scalar", s[m.start():m.end()], m.start(), m.end(),
                     val=nv, unit=u, raw_unit=raw_u, is_pct_point=is_pp)
        # Check fold marker right after scalar
        tail = s[m.end():m.end() + 12]
        if lang == "ja" and not u and re.match(r"\s*倍", tail):
            q.is_fold = True
            q.end = m.end() + re.match(r"\s*倍", tail).end()
            q.raw = s[q.start:q.end]
        elif lang == "en" and not u and re.match(r"(?i)(?:\s*-\s*fold|\s+times\b)", tail):
            q.is_fold = True
        elif lang == "en" and not u and re.search(r"(?i)\bfactor\s+of\s+$", s[max(0, m.start() - 12):m.start()]):
            q.is_fold = True
        _add(q)

    # 4. English fold words (twice, doubled, two-fold, triple, ...)
    if lang == "en":
        for m in _EN_FOLD_WORD_RE.finditer(masked):
            if _overlaps(used, m.start(), m.end()):
                continue
            w = m.group(1).lower()
            v = _EN_FOLD_WORDS[w]
            nv = NumVal(raw=m.group(0), sign="", mantissa=str(v), exponent=None,
                        value=v, min_sigfigs=1, max_sigfigs=1, has_decimal=False)
            _add(Quantity("scalar", s[m.start():m.end()], m.start(), m.end(),
                          val=nv, unit="", is_word_num=True, is_fold=True))

        # English spelled-out small numbers WITH units (e.g. "one hour", "two samples" handled during matching)
        for m in _EN_SMALL_WORD_RE.finditer(masked):
            if _overlaps(used, m.start(), m.end()):
                continue
            raw_u = m.group(2) or ""
            if not raw_u:
                continue  # keep bare word numbers ("one of the", "one hand") out of mandatory quantities
            w = m.group(1).lower()
            v = _EN_SMALL_WORDS[w]
            u, is_pp = canonicalize_unit(raw_u)
            nv = NumVal(raw=m.group(1), sign="", mantissa=str(v), exponent=None,
                        value=v, min_sigfigs=1, max_sigfigs=1, has_decimal=(v == Decimal("0.5")))
            _add(Quantity("scalar", s[m.start():m.end()], m.start(), m.end(),
                          val=nv, unit=u, raw_unit=raw_u, is_pct_point=is_pp, is_word_num=True))

    out.sort(key=lambda q: q.start)

    # Propagate shared trailing unit in coordinated lists: "12 and 21 nm", "10, 20, and 30 °C"
    for idx in range(len(out) - 2, -1, -1):
        q_cur = out[idx]
        q_nxt = out[idx + 1]
        if (q_cur.kind == "scalar" and not q_cur.unit and not q_cur.is_fold and not q_cur.is_word_num
                and q_nxt.kind == "scalar" and q_nxt.unit):
            between = s[q_cur.end:q_nxt.start]
            if re.fullmatch(r"\s*(?:,|(?i:and)|(?i:or)|,\s*(?i:and)|,\s*(?i:or)|、|と|および|や)\s*", between):
                q_cur.unit = q_nxt.unit
                q_cur.raw_unit = q_nxt.raw_unit
                q_cur.is_pct_point = q_nxt.is_pct_point

    # Annotate clauses and context modifiers (inequality, approx, by/to, direction)
    clauses = _split_clauses(s, lang)
    for q in out:
        q.clause_id = _find_clause(clauses, q.start, q.end)
        c_start, c_end = clauses[q.clause_id]
        _annotate_modifiers(s, q, lang, c_start, c_end)

    return out


# --------------------------------------------------------------------------- clause splitting & modifiers

def _split_clauses(s: str, lang: str) -> list[tuple[int, int]]:
    """Split a sentence/paragraph into coarse clauses while respecting parentheses."""
    spans: list[tuple[int, int]] = []
    depth = 0
    start = 0
    n = len(s)
    i = 0
    while i < n:
        ch = s[i]
        if ch in "([":
            depth += 1
        elif ch in ")]" and depth > 0:
            depth -= 1
        elif depth == 0:
            if lang == "ja":
                if ch in "。；;、":
                    spans.append((start, i + 1))
                    start = i + 1
                elif s[i:i + 2] in ("一方", "また"):
                    if i > start:
                        spans.append((start, i))
                        start = i
            else:
                if ch in ";.":
                    # Don't split on decimal point or abbreviation like "Fig."
                    if ch == "." and ((i > 0 and s[i - 1].isdigit() and i + 1 < n and s[i + 1].isdigit()) or
                                      re.search(r"(?:Fig|Figs|Eq|Eqs|approx|ca|vs|al|wt|mol|vol|at)$", s[max(0, i - 7):i], re.I)):
                        pass
                    else:
                        spans.append((start, i + 1))
                        start = i + 1
                elif ch == ",":
                    # Split on comma if followed by clause conjunction or new clause
                    rest = s[i + 1:]
                    if re.match(r"\s+(?:and|but|while|whereas|although|though|which|where|with|in|for|at|when)\b", rest, re.I):
                        spans.append((start, i + 1))
                        start = i + 1
                elif s[i:i + 5].lower() == " and " and i > start:
                    rest = s[i + 5:]
                    if re.match(r"(?:emit\w*|emiss\w*|absorb\w*|excit\w*|heat\w*|cool\w*|keep|kept|maintain\w*|show\w*|exhibit\w*|display\w*|increas\w*|decreas\w*|rose|ris\w*|drop\w*|for\b|in\b|at\b|the\b|with\b|sample\b|specimen\b|compound\b|device\b|film\b|catalyst\b|that\b|those\b)", rest, re.I):
                        spans.append((start, i))
                        start = i + 1
                    elif re.match(r"[A-Z][A-Za-z0-9\-]*\s+(?:show|exhibit|had|was|were|is|are|display|yield|reach|give|gave|contain|emit|absorb)", rest):
                        spans.append((start, i))
                        start = i + 1
                elif re.match(r"(?i)\s+(?:whereas|while|but)\s+", s[i:i + 15]):
                    if i > start:
                        spans.append((start, i))
                        start = i
        i += 1
    if start < n:
        spans.append((start, n))
    return spans or [(0, n)]


def _find_clause(clauses: list[tuple[int, int]], start: int, end: int) -> int:
    for idx, (ca, cb) in enumerate(clauses):
        if start >= ca and start < cb:
            return idx
    return max(0, len(clauses) - 1)


_JA_UP_VERB = r"(?:増加|増え|増大|上昇|向上|改善|拡大|高く|大きく|伸び|増し|増(?=[\s、。,)）]|$))"
_JA_DOWN_VERB = r"(?:減少|減り|減っ|低下|下降|低減|低く|小さく|縮小|短縮|減(?=[\s、。,)）]|$))"
_JA_REACH_VERB = r"(?:に達|となっ|になっ|にとどま|に抑え)"

_EN_UP_VERB = r"(?:increas\w*|ris(?:e[sn]?|ing)|rose|improv\w*|enhanc\w*|grow(?:s|ing|n)?|grew|rais\w*|boost\w*|climb\w*|jump\w*|expand\w*|elevat\w*|gain\w*)"
_EN_DOWN_VERB = r"(?:decreas\w*|reduc\w*|drop\w*|declin\w*|fall(?:s|ing|en)?|fell|lower\w*|shrink\w*|shrank|diminish\w*|degrad\w*)"
_EN_ADV = r"(?:\s+(?:significantly|slightly|dramatically|sharply|gradually|steadily|further|rapidly|markedly|substantially|modestly|marginally|monotonically))?"
_EN_MOD = r"(?:about\s+|approximately\s+|approx\.?\s+|around\s+|roughly\s+|nearly\s+|almost\s+|~|≈|up\s+to\s+|over\s+|more\s+than\s+|less\s+than\s+|at\s+least\s+|at\s+most\s+)?"

_EN_DURATION_UNITS = {"s", "min", "h", "d", "week", "month", "year"}


def _annotate_modifiers(s: str, q: Quantity, lang: str, c_start: int, c_end: int) -> None:
    left = s[max(c_start, q.start - 45):q.start]
    right = s[q.end:min(c_end, q.end + 30)]
    # Also check immediate right even across clause boundary for JA particles/inequalities right after ')'
    right_imm = s[q.end:min(len(s), q.end + 20)]

    # --- Inequality ---
    if lang == "ja":
        # Suffix first (most common in Japanese: 10 nm以下, 10 %未満, 2倍を超えて)
        if re.match(r"\s*(?:以下|以内|を超えない)", right_imm):
            q.ineq = "<="
        elif re.match(r"\s*(?:未満|より(?:小さ|低|少な|短|薄|狭)|を下回)", right_imm):
            q.ineq = "<"
        elif re.match(r"\s*(?:以上|を下回らない)", right_imm):
            q.ineq = ">="
        elif re.match(r"\s*(?:超(?:え|[\s、。,)）]|$)|を超え|より(?:大き|高|多|長|厚|広)|を上回)", right_imm):
            q.ineq = ">"
        # Prefix symbols/words
        if not q.ineq:
            if re.search(r"(?:≤|<=|(?:最大|最高|高々)(?:で)?)\s*$", left):
                q.ineq = "<="
            elif re.search(r"<\s*$", left):
                q.ineq = "<"
            elif re.search(r"(?:≥|>=|少なくとも|(?:最低|最小)(?:でも?)?)\s*$", left):
                q.ineq = ">="
            elif re.search(r">\s*$", left):
                q.ineq = ">"
    else:
        # Suffix: "10 nm or less", "10 nm or more"
        if re.match(r"(?i)\s+or\s+(?:less|lower|fewer|smaller)\b", right_imm):
            q.ineq = "<="
        elif re.match(r"(?i)\s+or\s+(?:more|higher|greater|larger)\b", right_imm):
            q.ineq = ">="
        # Prefix: check compound/inclusive bounds (<= and >=) BEFORE bare (< and >)
        # so "no less than" -> >= (not <) and "less than or equal to" -> <= (not <).
        if not q.ineq:
            if re.search(
                r"(?i)(?:≤|<=|\bat\s+most|\bno\s+more\s+than|\bnot\s+more\s+than|\bno\s+greater\s+than"
                r"|\bnot\s+greater\s+than|\bnot\s+higher\s+than|\bnot\s+larger\s+than"
                r"|\bnot\s+exceeding|\bdo(?:es)?\s+not\s+exceed|\bwithin"
                r"|\b(?:less|lower|smaller|fewer)\s+than\s+or\s+equal\s+to"
                r"|\bequal\s+to\s+or\s+(?:less|lower|smaller|fewer)\s+than"
                r"|\bequal\s+to\s+or\s+below|\bbelow\s+or\s+equal\s+to)\s*$",
                left,
            ):
                q.ineq = "<="
            elif re.search(
                r"(?i)(?:≥|>=|\bat\s+least|\bno\s+less\s+than|\bnot\s+less\s+than"
                r"|\bno\s+lower\s+than|\bnot\s+lower\s+than|\bno\s+smaller\s+than|\bnot\s+smaller\s+than"
                r"|\bno\s+fewer\s+than|\bnot\s+fewer\s+than"
                r"|\b(?:greater|more|higher|larger)\s+than\s+or\s+equal\s+to"
                r"|\bequal\s+to\s+or\s+(?:greater|more|higher|larger)\s+than"
                r"|\bequal\s+to\s+or\s+above|\babove\s+or\s+equal\s+to)\s*$",
                left,
            ):
                q.ineq = ">="
            elif re.search(r"(?i)\bup\s+to\s*$", left):
                # Exclude "heated/cooled/ramped/warmed/raised/increased up to 300 °C"
                if not re.search(r"(?i)\b(?:heat|cool|ramp|warm|rais|increas|ris|ros|climb|bring|brought|go|went)\w*\s+up\s+to\s*$", left):
                    q.ineq = "<="
            elif re.search(r"(?i)(?:<|\bless\s+than|\bfewer\s+than|\blower\s+than|\bsmaller\s+than|\bbelow|\bunder|\bshorter\s+than|\bthinner\s+than|\bnarrower\s+than)\s*$", left):
                q.ineq = "<"
            elif re.search(r"(?i)(?:>|\bmore\s+than|\bgreater\s+than|\bhigher\s+than|\blarger\s+than|\babove|\bexceed(?:s|ed|ing)?|\bbeyond|\blonger\s+than|\bthicker\s+than|\bwider\s+than)\s*$", left):
                q.ineq = ">"
            elif re.search(r"(?i)\bover\s*$", left):
                # Avoid "over 1 h" (duration) and "over 10–20 nm" (range)
                if q.kind != "range" and q.unit not in _EN_DURATION_UNITS:
                    q.ineq = ">"

    # --- Approximation ---
    if lang == "ja":
        if re.search(r"(?:約|およそ|おおよそ|ほぼ|[~≈≃∼〜])\s*$", left):
            # Make sure unary tilde isn't from a previous number (ranges are already consumed)
            q.approx = True
        elif re.match(r"\s*(?:程度|前後|くらい|ぐらい|ほど|余り|弱|強)", right_imm):
            q.approx = True
    else:
        if re.search(r"(?i)(?:[~≈≃∼]|\babout|\bapproximately|\bapprox\.?|\baround|\broughly|\bcirca|\bca\.?|\bnearly|\balmost|\bclose\s+to)\s*$", left):
            q.approx = True
        elif q.kind == "range" and re.search(r"(?i)\b(?:about|approximately|approx\.?|around|roughly)\b|[~≈≃∼]", q.raw):
            q.approx = True

    # --- Change preposition (by vs to) and direction (up vs down) ---
    if q.is_fold:
        return  # handled by _fold_check

    if lang == "ja":
        # Check "<Q>に/まで/へ + verb" (to) vs "<Q>(程度/ほど/だけ) + verb" (by)
        m_to_up = re.match(rf"\s*(?:程度|ほど)?(?:に|まで|へ)\s*{_JA_UP_VERB}", right)
        m_to_dn = re.match(rf"\s*(?:程度|ほど)?(?:に|まで|へ)\s*{_JA_DOWN_VERB}", right)
        m_to_r = re.match(rf"\s*(?:程度|ほど)?{_JA_REACH_VERB}", right)
        m_by_up = re.match(rf"\s*(?:程度|ほど|だけ|以上|以下|未満|超)?\s*{_JA_UP_VERB}", right)
        m_by_dn = re.match(rf"\s*(?:程度|ほど|だけ|以上|以下|未満|超)?\s*{_JA_DOWN_VERB}", right)
        if m_to_up:
            q.change_prep, q.change_dir = "to", "up"
        elif m_to_dn:
            q.change_prep, q.change_dir = "to", "down"
        elif m_to_r:
            q.change_prep = "to"
        elif m_by_up:
            q.change_prep, q.change_dir = "by", "up"
        elif m_by_dn:
            q.change_prep, q.change_dir = "by", "down"
    else:
        # Check prefix verb + by/to
        if re.search(rf"(?i)\b{_EN_UP_VERB}{_EN_ADV}\s+by\s+{_EN_MOD}$", left):
            q.change_prep, q.change_dir = "by", "up"
        elif re.search(rf"(?i)\b{_EN_DOWN_VERB}{_EN_ADV}\s+by\s+{_EN_MOD}$", left):
            q.change_prep, q.change_dir = "by", "down"
        elif re.search(rf"(?i)\b{_EN_UP_VERB}{_EN_ADV}(?:\s+from\s+[^,.;]+?)?\s+to\s+{_EN_MOD}$", left):
            q.change_prep, q.change_dir = "to", "up"
        elif re.search(rf"(?i)\b{_EN_DOWN_VERB}{_EN_ADV}(?:\s+from\s+[^,.;]+?)?\s+to\s+{_EN_MOD}$", left):
            q.change_prep, q.change_dir = "to", "down"
        elif re.search(rf"(?i)\b(?:reach\w*|remain\w*\s+at)\s+{_EN_MOD}$", left):
            q.change_prep = "to"
        # "a 20% increase/decrease" or "20% higher/lower"
        elif re.match(r"(?i)\s+(?:increase|rise|improvement|enhancement|growth|gain|boost|higher|greater|larger|more|longer|wider|thicker|faster)\b", right):
            q.change_prep, q.change_dir = "by", "up"
        elif re.match(r"(?i)\s+(?:decrease|reduction|drop|decline|fall|lower|smaller|less|fewer|shorter|narrower|thinner|slower)\b", right):
            q.change_prep, q.change_dir = "by", "down"
        # Also for range "increased from 10% to 20%": look before "from"
        if q.kind == "range" and not q.change_dir:
            if re.search(rf"(?i)\b{_EN_UP_VERB}{_EN_ADV}\s+$", left):
                q.change_dir = "up"
            elif re.search(rf"(?i)\b{_EN_DOWN_VERB}{_EN_ADV}\s+$", left):
                q.change_dir = "down"


# --------------------------------------------------------------------------- target extraction & binding

@dataclass
class TargetMention:
    key: str
    kind: str   # "chem" | "sample" | "plane" | "concept"
    label: str
    start: int
    end: int
    clause_id: int = 0


_UNIT_BLACKLIST = {
    "nm", "μm", "um", "mm", "cm", "km", "pm", "fm", "mL", "μL", "uL", "nL", "pL", "dL",
    "meV", "keV", "MeV", "GeV", "eV", "kJ", "MJ", "mJ", "μJ", "kcal", "cal",
    "mmol", "μmol", "nmol", "pmol", "mol", "mM", "μM", "uM", "nM", "pM", "eq", "equiv",
    "kg", "mg", "μg", "ug", "ng", "pg", "kDa", "MDa", "Da",
    "fs", "ps", "ns", "μs", "us", "ms", "min", "hr", "hrs", "sec", "secs",
    "THz", "GHz", "MHz", "kHz", "Hz", "rpm",
    "GW", "MW", "kW", "mW", "μW", "nW", "kV", "mV", "μV", "mAh", "Ah", "kA", "mA", "μA", "nA", "pA",
    "MΩ", "kΩ", "mΩ", "mS", "μS", "mF", "μF", "nF", "pF", "mC", "mT", "Oe", "cd", "lm", "lx",
    "GPa", "MPa", "kPa", "hPa", "Pa", "mbar", "bar", "atm", "mTorr", "Torr", "mmHg", "psi", "kN", "mN", "cP",
    "wt", "vol", "at", "ppm", "ppb", "ppt", "deg", "rad", "mrad",
    "Fig", "Figs", "Eq", "Eqs", "Ref", "Refs", "Table", "Scheme", "Chart", "Section",
    "The", "When", "With", "For", "From", "After", "Before", "Under", "Over", "Between", "All", "In", "On", "At", "To", "By", "As",
    "Less", "More", "Higher", "Lower", "This", "These", "Those", "That", "However", "Thus", "Therefore", "Although", "While", "Whereas",
    "XRD", "SEM", "TEM", "STEM", "AFM", "XPS", "FTIR", "NMR", "UV", "IR", "DFT", "TDDFT", "ROKS", "IMOM", "INVEST",
}

_COMMON_ELEMENTS = {
    "Li", "Be", "Na", "Mg", "Al", "Si", "Cl", "Ar", "Ca", "Sc", "Ti", "Cr", "Mn", "Fe", "Co", "Ni", "Cu", "Zn",
    "Ga", "Ge", "As", "Se", "Br", "Kr", "Rb", "Sr", "Zr", "Nb", "Mo", "Ru", "Rh", "Pd", "Ag", "Cd", "In", "Sn",
    "Sb", "Te", "Xe", "Cs", "Ba", "La", "Ce", "Pr", "Nd", "Sm", "Eu", "Gd", "Tb", "Dy", "Ho", "Er", "Tm", "Yb",
    "Lu", "Hf", "Ta", "Re", "Os", "Ir", "Pt", "Au", "Hg", "Tl", "Pb", "Bi",
}

# Bilingual concept table: (canonical_key, ja_pattern, en_pattern)
_CONCEPTS: list[tuple[str, str, str]] = [
    # Optical / spectroscopic
    ("absorption", r"吸収|吸光|バンド端", r"(?i)\b(?:absorb\w*|absorption|band[- ]?edge)\b"),
    ("excitation", r"励起", r"(?i)\bexcit\w*\b"),
    ("emission", r"発光|蛍光|燐光|リン光|フォトルミネセンス|(?<![A-Za-z])PL(?![A-Za-z])", r"(?i)\b(?:emit\w*|emission|fluorescen\w*|phosphorescen\w*|photoluminescen\w*|luminescen\w*|PL)\b"),
    ("transmission", r"透過", r"(?i)\btransmi\w*\b"),
    ("reflection", r"反射", r"(?i)\breflect\w*\b"),
    ("scattering", r"散乱", r"(?i)\bscatter\w*\b"),
    ("fwhm", r"半値全幅|半値幅|FWHM", r"(?i)\b(?:FWHM|full\s+width\s+at\s+half\s+maximum)\b"),
    ("bandgap", r"バンドギャップ|禁制帯幅", r"(?i)\bband\s?gap\b"),
    ("lifetime", r"(?:蛍光|発光)?寿命", r"(?i)\blifetime\b"),
    ("quantum_yield", r"量子収率|PLQY", r"(?i)\b(?:quantum\s+yield|PLQY|QY)\b"),
    ("yield", r"(?<!量子)収率", r"(?i)(?<!quantum\s)\byield\b"),
    ("efficiency", r"(?:変換|外部量子|ファラデー)?効率|EQE|PCE", r"(?i)\b(?:efficienc\w*|EQE|PCE)\b"),
    # Thermal / process
    ("heating", r"加熱|昇温", r"(?i)\bheat(?:s|ed|ing)?\b"),
    ("cooling", r"冷却|降温", r"(?i)\bcool(?:s|ed|ing)?\b"),
    ("annealing", r"アニール|熱処理", r"(?i)\b(?:anneal\w*|thermal\s+treatment|heat\s+treatment)\b"),
    ("calcination", r"焼成", r"(?i)\bcalcin\w*\b"),
    ("melting_point", r"融点", r"(?i)\bmelting\s+point\b"),
    ("boiling_point", r"沸点", r"(?i)\bboiling\s+point\b"),
    ("glass_transition", r"ガラス転移温度", r"(?i)\bglass\s+transition\b"),
    ("decomposition", r"分解温度", r"(?i)\bdecomposition\s+temp\w*\b"),
    # Morphology / geometry
    ("diameter", r"直径|粒径|粒子径", r"(?i)\b(?:diameter|particle\s+size|grain\s+size)\b"),
    ("length", r"長さ|全長", r"(?i)\b(?:length|long)\b"),
    ("width", r"横幅|幅(?!広)", r"(?i)\b(?:width|wide)\b"),
    ("thickness", r"厚さ|膜厚|厚み", r"(?i)\b(?:thickness|thick)\b"),
    ("height", r"高さ", r"(?i)\bheight\b"),
    ("radius", r"半径", r"(?i)\b(?:radius|radii)\b"),
    ("pore_size", r"細孔径|孔径", r"(?i)\bpore\s+(?:size|diameter)\b"),
    ("surface_area", r"比表面積|表面積", r"(?i)\bsurface\s+area\b"),
    # Common reagents & solvents & glassware
    ("oleic_acid", r"オレイン酸", r"(?i)\boleic\s+acid\b"),
    ("octadecene", r"オクタデセン", r"(?i)\boctadecene\b"),
    ("oleylamine", r"オレイルアミン", r"(?i)\boleylamine\b"),
    ("methanol", r"メタノール", r"(?i)\bmethanol\b"),
    ("ethanol", r"エタノール", r"(?i)\bethanol\b"),
    ("isopropanol", r"イソプロパノール|2-プロパノール", r"(?i)\b(?:isopropanol|2-propanol)\b"),
    ("water", r"(?:蒸留|脱イオン|超純|純)?水(?!素|和|準|平)", r"(?i)\bwater\b"),
    ("toluene", r"トルエン", r"(?i)\btoluene\b"),
    ("hexane", r"ヘキサン", r"(?i)\bhexane\b"),
    ("chloroform", r"クロロホルム", r"(?i)\bchloroform\b"),
    ("acetone", r"アセトン", r"(?i)\bacetone\b"),
    ("acetonitrile", r"アセトニトリル", r"(?i)\bacetonitrile\b"),
    ("flask", r"フラスコ", r"(?i)\bflask\b"),
    ("autoclave", r"オートクレーブ", r"(?i)\bautoclave\b"),
    # Temporal / treatment state
    ("before", r"処理前|反応前|加熱前|アニール前|照射前|初期", r"(?i)\b(?:before|prior\s+to|initial|pristine|as-(?:prepared|synthesized|grown))\b"),
    ("after", r"処理後|反応後|加熱後|アニール後|照射後|最終", r"(?i)\b(?:after|following|post-|final|treated|annealed)\b"),
]
_COMPILED_CONCEPTS = [(k, re.compile(ja_p), re.compile(en_p)) for k, ja_p, en_p in _CONCEPTS]

# Opposing concept groups (if a quantity switches from one concept to another in the same group -> clear error)
_CONCEPT_GROUPS = [
    {"absorption", "excitation", "emission", "transmission", "reflection", "scattering"},
    {"heating", "cooling", "annealing", "calcination"},
    {"diameter", "length", "width", "thickness", "height", "radius", "pore_size"},
    {"melting_point", "boiling_point", "glass_transition", "decomposition"},
    {"oleic_acid", "octadecene", "oleylamine", "methanol", "ethanol", "isopropanol", "water", "toluene", "hexane", "chloroform", "acetone", "acetonitrile"},
    {"before", "after"},
    {"yield", "quantum_yield", "efficiency"},
]
_CONCEPT_TO_GROUP = {c: idx for idx, grp in enumerate(_CONCEPT_GROUPS) for c in grp}

_JA_SAMPLE_NOUN = r"(?:試料|サンプル|化合物|錯体|薄膜|膜|デバイス|素子|触媒|電極|結晶|溶液|条件|群|粒子|材料|ポリマー|配位子|系)"
_EN_SAMPLE_NOUN = r"(?:samples?|specimens?|compounds?|complexes|complex|films?|devices?|catalysts?|electrodes?|crystals?|solutions?|conditions?|groups?|particles?|materials?|polymers?|ligands?|systems?)"
_SAMPLE_ID_TOK = r"([A-Za-z0-9](?:[-_]?[A-Za-z0-9]){0,3})"

_JA_SAMPLE_RE = re.compile(
    rf"{_JA_SAMPLE_NOUN}\s*{_SAMPLE_ID_TOK}(?![A-Za-z0-9])"
)
_JA_SAMPLE_LIST_RE = re.compile(
    rf"{_JA_SAMPLE_NOUN}\s*([A-Za-z0-9](?:[-_]?[A-Za-z0-9]){{0,3}}(?:\s*(?:と|および|や|、|,)\s*[A-Za-z0-9](?:[-_]?[A-Za-z0-9]){{0,3}})+)(?![A-Za-z0-9])"
)
_EN_SAMPLE_RE = re.compile(
    rf"(?i)\b{_EN_SAMPLE_NOUN}\s*#?\s*{_SAMPLE_ID_TOK}\b"
)
_EN_SAMPLE_LIST_RE = re.compile(
    rf"(?i)\b{_EN_SAMPLE_NOUN}\s*(#?\s*[A-Za-z0-9](?:[-_]?[A-Za-z0-9]){{0,3}}(?:\s*(?:,\s*and\b|,|\band\b)\s*#?\s*[A-Za-z0-9](?:[-_]?[A-Za-z0-9]){{0,3}})+)\b"
)
_CHEM_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9])[A-Z][A-Za-z0-9()\[\]:]*\d+[A-Za-z0-9()\[\]^+\-]*|(?<![A-Za-z0-9])[A-Z][a-z]?(?:[A-Z][a-z]?)+(?:\^?\d*[+\-])?(?![A-Za-z0-9])"
)


def _canon_chem(tok: str) -> str:
    t = tok.strip(".,;:()[]")
    t = t.replace("^", "")
    return t


def extract_targets(text: str, lang: str, clauses: list[tuple[int, int]]) -> list[TargetMention]:
    s = normalize_text(text)
    mentions: list[TargetMention] = []

    # 1. Miller indices (when crystallographic context is present)
    if _MILLER_CONTEXT_RE.search(s):
        for m in _MILLER_TOKEN_RE.finditer(s):
            cid = _find_clause(clauses, m.start(), m.end())
            mentions.append(TargetMention(f"plane:{m.group(1)}", "plane", m.group(0), m.start(), m.end(), cid))

    # 2. Sample IDs (including coordinated lists: "試料AとB", "samples A and B")
    _STOP_SIDS = {"of", "in", "on", "at", "by", "to", "as", "is", "or", "an", "be", "we", "no", "it", "up", "if", "so", "do",
                  "was", "are", "for", "and", "the", "with", "from", "that", "this", "had", "has", "not", "can", "may", "but", "were"}
    list_rx = _JA_SAMPLE_LIST_RE if lang == "ja" else _EN_SAMPLE_LIST_RE
    sample_list_spans: list[tuple[int, int]] = []
    for m in list_rx.finditer(s):
        grp_start = m.start(1)
        items_str = m.group(1)
        sub_mentions: list[TargetMention] = []
        valid = True
        for sm in re.finditer(r"([A-Za-z0-9](?:[-_]?[A-Za-z0-9]){0,3})", items_str):
            tok = sm.group(1)
            low = tok.lower()
            if low in ("and", "or"):
                continue
            if low in _STOP_SIDS:
                valid = False
                break
            st = grp_start + sm.start(1)
            en = grp_start + sm.end(1)
            cid = _find_clause(clauses, st, en)
            sub_mentions.append(TargetMention(f"sample:{low}", "sample", tok, st, en, cid))
        if valid and len(sub_mentions) >= 2:
            mentions.extend(sub_mentions)
            sample_list_spans.append((m.start(), m.end()))

    s_rx = _JA_SAMPLE_RE if lang == "ja" else _EN_SAMPLE_RE
    for m in s_rx.finditer(s):
        if any(m.start() >= a and m.start() < b for a, b in sample_list_spans):
            continue
        sid = m.group(1).lower()
        if sid in _STOP_SIDS:
            continue
        cid = _find_clause(clauses, m.start(), m.end())
        mentions.append(TargetMention(f"sample:{sid}", "sample", m.group(0), m.start(), m.end(), cid))

    # 3. Chemical formulae / compounds (e.g. NaOH, NH4F, YCl3, YbCl3, ErCl3, Yb3+, CsPbCl3)
    for m in _CHEM_TOKEN_RE.finditer(s):
        raw = m.group(0).strip(".,;:")
        if len(raw) < 2 or raw in _UNIT_BLACKLIST:
            continue
        # Exclude pure spectroscopic terms (2F5/2), orbitals (HOMO-1), excited states (S1), 2D/3D
        if re.fullmatch(r"[STD]\d|[0-3]D|S\d+", raw):
            continue
        # Exclude Figure labels like S1, S2
        if re.fullmatch(r"S\d+[a-z]?", raw):
            continue
        # Exclude compound formula with dopant colon like "NaYF4:18%Yb" -> split on ":"
        if ":" in raw:
            sub_start = m.start()
            for part in raw.split(":"):
                p_clean = _canon_chem(part)
                if p_clean and len(p_clean) >= 2 and p_clean not in _UNIT_BLACKLIST and not re.match(r"^\d", p_clean):
                    cid = _find_clause(clauses, sub_start, sub_start + len(part))
                    mentions.append(TargetMention(f"chem:{p_clean}", "chem", part, sub_start, sub_start + len(part), cid))
                sub_start += len(part) + 1
            continue
        c = _canon_chem(raw)
        if not c or c in _UNIT_BLACKLIST:
            continue
        cid = _find_clause(clauses, m.start(), m.end())
        mentions.append(TargetMention(f"chem:{c}", "chem", raw, m.start(), m.end(), cid))

    # 3b. Dopant element symbols right after % (e.g. "18%Yb", "2%Er", "5 mol% Eu")
    for m in re.finditer(r"(?<=%)\s*([A-Z][a-z]?)(?![A-Za-z0-9])", s):
        el = m.group(1)
        if el in _COMMON_ELEMENTS:
            cid = _find_clause(clauses, m.start(1), m.end(1))
            mentions.append(TargetMention(f"chem:{el}", "chem", el, m.start(1), m.end(1), cid))

    # 4. Bilingual domain concepts
    for key, ja_rx, en_rx in _COMPILED_CONCEPTS:
        rx = ja_rx if lang == "ja" else en_rx
        for m in rx.finditer(s):
            cid = _find_clause(clauses, m.start(), m.end())
            mentions.append(TargetMention(f"concept:{key}", "concept", m.group(0), m.start(), m.end(), cid))

    mentions.sort(key=lambda t: t.start)
    return mentions


def _has_respectively(s: str, lang: str) -> bool:
    return ("それぞれ" in s) if lang == "ja" else bool(re.search(r"(?i)\brespectively\b", s))


def bind_targets(text: str, lang: str, quantities: list[Quantity]) -> list[TargetMention]:
    """Bind target mentions to quantities (Tier 1 direct syntax, Tier 2 clause-local)."""
    if not quantities:
        return []
    s = normalize_text(text)
    clauses = _split_clauses(s, lang)
    targets = extract_targets(s, lang, clauses)
    if not targets:
        return []

    tier1_bound_targets: set[int] = set()  # indices into `targets` bound directly to a specific quantity
    resp_bound_targets: set[int] = set()   # indices claimed by respectively/それぞれ parallel binding
    resp_bound_qty_kinds: dict[int, set[str]] = {}

    def _add_binding(q: Quantity, tm: TargetMention, tier: int, t_idx: int | None = None, is_resp: bool = False) -> None:
        # Keep highest tier (lowest number) for the same key
        for existing in q.targets:
            if existing.key == tm.key:
                if tier < existing.tier:
                    existing.tier = tier
                return
        q.targets.append(TargetBinding(tm.key, tm.kind, tm.label, tier))
        if tier == 1 and t_idx is not None:
            tier1_bound_targets.add(t_idx)
            if is_resp:
                resp_bound_targets.add(t_idx)

    # --- Tier 1a: Respectively / それぞれ parallel binding ---
    if _has_respectively(s, lang) and len(quantities) >= 2:
        # Group quantities by unit (compatible units >= 2)
        # Group targets by kind (plane, sample, chem, concept)
        for kind in ("plane", "sample", "chem", "concept"):
            t_list = [(idx, t) for idx, t in enumerate(targets) if t.kind == kind]
            uniq_t: list[tuple[int, TargetMention]] = []
            seen_k: set[str] = set()
            for idx, t in t_list:
                if t.key not in seen_k:
                    seen_k.add(t.key)
                    uniq_t.append((idx, t))
            if len(uniq_t) < 2:
                continue
            n_t = len(uniq_t)
            q_runs: list[list[tuple[int, Quantity]]] = []
            cur_run: list[tuple[int, Quantity]] = []
            for q_idx, q in enumerate(quantities):
                if not cur_run or cur_run[-1][1].unit == q.unit:
                    cur_run.append((q_idx, q))
                else:
                    if len(cur_run) == n_t:
                        q_runs.append(cur_run)
                    cur_run = [(q_idx, q)]
            if len(cur_run) == n_t:
                q_runs.append(cur_run)
            if len(q_runs) == 1:
                for (t_idx, tm), (q_idx, q) in zip(uniq_t, q_runs[0]):
                    _add_binding(q, tm, 1, t_idx, is_resp=True)
                    resp_bound_qty_kinds.setdefault(q_idx, set()).add(tm.kind)

    # --- Tier 1b: Direct syntactic proximity ---
    for q_idx, q in enumerate(quantities):
        blocked_kinds = resp_bound_qty_kinds.get(q_idx, set())
        for t_idx, tm in enumerate(targets):
            # A single process applies to the entire coordinated list.
            if blocked_kinds and tm.kind == "concept" and sum(t.kind == "concept" for t in targets) == 1:
                continue
            if t_idx in resp_bound_targets or tm.kind in blocked_kinds:
                continue
            # Target immediately before quantity:
            # 1) T (Q) / T（Q）: e.g. NaOH (0.01 g), band edge (~405 nm)
            if tm.end <= q.start:
                between = s[tm.end:q.start]
                if len(between) <= 20 and re.fullmatch(r"\s*\(\s*(?:約|およそ|about\s+|approximately\s+|approx\.?\s+|around\s+|roughly\s+|~|≈)?\s*", between, re.I):
                    # Ensure closing ')' right after q (with optional modifier)
                    after_q = s[q.end:q.end + 12]
                    if re.match(r"[^()]*\)", after_q):
                        _add_binding(q, tm, 1, t_idx)
                        continue
                # 2) Direct property-value syntax
                if lang == "ja" and len(between) <= 14:
                    if re.fullmatch(r"(?:の(?:添加量|量|値|ピーク|波長|温度|時間|濃度|直径|粒径|厚さ|長さ|質量|収率))?(?:ピーク|波長|温度|量|値)?(?:は|が|を|に|で|:|=)?\s*(?:約|およそ|~|≈)?\s*", between):
                        _add_binding(q, tm, 1, t_idx)
                        continue
                if lang == "en" and len(between) <= 28:
                    if re.fullmatch(r"(?:\s+(?:peak|wavelength|band|value|temperature|time|amount|content|concentration|rate|added|light))?(?:\s+(?:of|at|was|were|is|are|to|for|with|up\s+to|=|:))+\s*(?:about|approximately|approx\.?|around|roughly|~|≈|less\s+than|more\s+than|at\s+least|at\s+most|below|above|under|over)?\s*", between, re.I):
                        _add_binding(q, tm, 1, t_idx)
                        continue

            # Target immediately after quantity:
            # 3) Q of T / Q T / QのT / 18%Yb
            if q.end <= tm.start:
                between = s[q.end:tm.start]
                if len(between) <= 10:
                    if lang == "ja":
                        # 3 mLのオレイン酸, 50 mLフラスコ, 18%Yb, 160 °Cに加熱
                        if re.fullmatch(r"\s*(?:の|に|へ|まで|で)?\s*", between):
                            _add_binding(q, tm, 1, t_idx)
                            continue
                    else:
                        # 3 mL of oleic acid, 10 mL methanol, 50 mL flask, 18%Yb
                        if re.fullmatch(r"(?i)\s*(?:of\s+)?(?:a\s+|an\s+|the\s+)?", between):
                            _add_binding(q, tm, 1, t_idx)
                            continue
                # Parenthetical target right after Q: 405 nm (absorption)
                if len(between) <= 6 and re.fullmatch(r"\s*\(\s*", between):
                    _add_binding(q, tm, 1, t_idx)
                    continue

    # --- Tier 2: Clause-local nearest unbound target ---
    for q in quantities:
        # Collect candidates in the same clause not already Tier-1-bound to a DIFFERENT quantity
        q_t1_keys = {b.key for b in q.targets if b.tier == 1}
        by_kind_best: dict[str, tuple[int, TargetMention]] = {}
        for t_idx, tm in enumerate(targets):
            if tm.clause_id != q.clause_id:
                continue
            if t_idx in tier1_bound_targets and tm.key not in q_t1_keys:
                continue
            if tm.key in q_t1_keys:
                continue
            dist = min(abs(q.start - tm.end), abs(tm.start - q.end))
            # Keep reasonably local mentions (within 60 chars inside the same clause)
            if dist > 60:
                continue
            prev = by_kind_best.get(tm.kind)
            if prev is None or dist < prev[0]:
                by_kind_best[tm.kind] = (dist, tm)
        for _kind, (_dist, tm) in by_kind_best.items():
            _add_binding(q, tm, 2)

    return targets


# --------------------------------------------------------------------------- matching & comparison

def _val_equal(a: NumVal, b: NumVal) -> bool:
    return a.value == b.value


def _qty_values_equal(qa: Quantity, qb: Quantity) -> bool:
    if qa.kind != qb.kind:
        return False
    if qa.kind == "scalar":
        return qa.val is not None and qb.val is not None and _val_equal(qa.val, qb.val)
    if qa.kind == "range":
        return (qa.lo is not None and qb.lo is not None and qa.hi is not None and qb.hi is not None
                and _val_equal(qa.lo, qb.lo) and _val_equal(qa.hi, qb.hi))
    if qa.kind == "uncertainty":
        return (qa.val is not None and qb.val is not None and qa.err is not None and qb.err is not None
                and _val_equal(qa.val, qb.val) and _val_equal(qa.err, qb.err))
    return False


def _qty_sigfigs_ok(qa: Quantity, qb: Quantity) -> bool:
    if qa.is_word_num or qb.is_word_num:
        # Word numbers like "twice" / "one hour" match "2倍" / "1時間"
        return True
    if qa.kind == "scalar" and qa.val and qb.val:
        return sigfigs_compatible(qa.val, qb.val)
    if qa.kind == "range" and qa.lo and qb.lo and qa.hi and qb.hi:
        return sigfigs_compatible(qa.lo, qb.lo) and sigfigs_compatible(qa.hi, qb.hi)
    if qa.kind == "uncertainty" and qa.val and qb.val and qa.err and qb.err:
        return sigfigs_compatible(qa.val, qb.val) and sigfigs_compatible(qa.err, qb.err)
    return True


def _target_overlap_score(qa: Quantity, qb: Quantity) -> int:
    ka = {b.key: b.tier for b in qa.targets}
    kb = {b.key: b.tier for b in qb.targets}
    score = 0
    for k in set(ka) & set(kb):
        score += 4 if (ka[k] == 1 and kb[k] == 1) else 2
    return score


def _modifiers_exact(qa: Quantity, qb: Quantity) -> bool:
    if qa.ineq != qb.ineq:
        return False
    if qa.approx != qb.approx:
        return False
    if qa.is_pct_point != qb.is_pct_point:
        return False
    if qa.change_prep and qb.change_prep and qa.change_prep != qb.change_prep:
        return False
    if qa.change_dir and qb.change_dir and qa.change_dir != qb.change_dir:
        return False
    if (qa.kind == "scalar" and qb.kind == "scalar" and qa.val and qb.val
            and qa.val.value > 0 and qa.val.sign == "+" and qb.val.sign == ""):
        return False
    return True


def _mantissa_val(nv: NumVal) -> Decimal | None:
    if nv.is_bare_power10:
        return Decimal(1)
    try:
        d = Decimal(nv.mantissa)
        return -d if nv.sign == "-" else d
    except InvalidOperation:
        return None


def _is_exponent_mismatch(qa: Quantity, qb: Quantity) -> bool:
    if qa.kind == "scalar" and qb.kind == "scalar" and qa.val and qb.val:
        if qa.val.exponent is None and qb.val.exponent is None:
            return False
        if qa.val.exponent == qb.val.exponent:
            return False
        # One or both have scientific exponent, values differ, and mantissas match
        ma, mb = _mantissa_val(qa.val), _mantissa_val(qb.val)
        if ma is not None and mb is not None and abs(ma) == abs(mb) and qa.val.value != qb.val.value:
            return True
    if qa.kind == "uncertainty" and qb.kind == "uncertainty" and qa.val and qb.val:
        if (qa.val.exponent is not None or qb.val.exponent is not None) and qa.val.exponent != qb.val.exponent:
            ma, mb = _mantissa_val(qa.val), _mantissa_val(qb.val)
            if ma is not None and mb is not None and abs(ma) == abs(mb):
                return True
    return False


def _greedy_match(
    ja_idxs: list[int],
    en_idxs: list[int],
    q_ja: list[Quantity],
    q_en: list[Quantity],
    pred,
    score_fn=None,
) -> list[tuple[int, int]]:
    """Greedily match index pairs maximizing score_fn (tie-break by order proximity)."""
    cands: list[tuple[int, int, int, int]] = []
    for i in ja_idxs:
        for j in en_idxs:
            if pred(q_ja[i], q_en[j]):
                sc = score_fn(q_ja[i], q_en[j]) if score_fn else 0
                cands.append((sc, -abs(i - j), -i, -j))
    cands.sort(reverse=True)
    used_i: set[int] = set()
    used_j: set[int] = set()
    matched: list[tuple[int, int]] = []
    for _sc, _d, ni, nj in cands:
        i, j = -ni, -nj
        if i in used_i or j in used_j:
            continue
        used_i.add(i)
        used_j.add(j)
        matched.append((i, j))
    return matched


def _check_modifiers_pair(r: Any, tag: str, qa: Quantity, qb: Quantity, ja_ctx: str, en_ctx: str) -> None:
    if not _qty_sigfigs_ok(qa, qb):
        r.add("error", "SIGFIG_MISMATCH",
              f"[{tag}] 有効桁数が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
              ja=ja_ctx, en=en_ctx)
    if qa.ineq != qb.ineq:
        r.add("error", "INEQUALITY_MISMATCH",
              f"[{tag}] 不等号・境界条件が一致しない: 原文「{qa.ineq or '等号/指定なし'}」({qa.display()}) / 訳文「{qb.ineq or 'exact/none'}」({qb.display()})",
              ja=ja_ctx, en=en_ctx)
    if qa.approx != qb.approx:
        r.add("error", "APPROX_MISMATCH",
              f"[{tag}] 概数表現（約/~/approximately等）の有無が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
              ja=ja_ctx, en=en_ctx)
    if qa.is_pct_point != qb.is_pct_point and (qa.unit in ("%", "%pt") or qb.unit in ("%", "%pt")):
        r.add("error", "PERCENT_POINT_MISMATCH",
              f"[{tag}] パーセントポイント(%pt/ポイント)と%が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
              ja=ja_ctx, en=en_ctx)
    if qa.change_prep and qb.change_prep and qa.change_prep != qb.change_prep:
        r.add("error", "PERCENT_BY_TO_MISMATCH",
              f"[{tag}] 増減の幅(by)と到達値(to)が一致しない: 原文({qa.change_prep}) {qa.display()} / 訳文({qb.change_prep}) {qb.display()}",
              ja=ja_ctx, en=en_ctx)
    if qa.change_dir and qb.change_dir and qa.change_dir != qb.change_dir:
        r.add("error", "CHANGE_DIRECTION_MISMATCH",
              f"[{tag}] 増減の方向が逆転している: 原文({qa.change_dir}) {qa.display()} / 訳文({qb.change_dir}) {qb.display()}",
              ja=ja_ctx, en=en_ctx)
    # Explicit '+' sign dropped on non-zero scalar -> judgement
    if (qa.kind == "scalar" and qb.kind == "scalar" and qa.val and qb.val
            and qa.val.value > 0 and qa.val.sign == "+" and qb.val.sign == ""):
        r.add("review", "SIGN_CHECK",
              f"[{tag}] 原文の明示的な正符号(+)が訳文で省略されている: {qa.display()} / {qb.display()}",
              ja=ja_ctx, en=en_ctx)


def _check_target_bindings(
    r: Any,
    tag: str,
    q_ja: list[Quantity],
    q_en: list[Quantity],
    matched_pairs: list[tuple[int, int]],
    ja_ctx: str,
    en_ctx: str,
) -> None:
    """Detect swapped target-value assignments and clear target-value mismatches."""
    # Map target_key -> list of (tier, val_sig, display, qty_idx)
    ja_map: dict[str, list[tuple[int, tuple, str, int]]] = {}
    en_map: dict[str, list[tuple[int, tuple, str, int]]] = {}

    for idx, q in enumerate(q_ja):
        sig = q.val_signature()
        for b in q.targets:
            ja_map.setdefault(b.key, []).append((b.tier, sig, q.display(), idx))
    for idx, q in enumerate(q_en):
        sig = q.val_signature()
        for b in q.targets:
            en_map.setdefault(b.key, []).append((b.tier, sig, q.display(), idx))

    # Best (lowest tier) signatures per target
    def _best_sigs(entries: list[tuple[int, tuple, str, int]]) -> tuple[int, set[tuple], str]:
        min_t = min(e[0] for e in entries)
        best = [e for e in entries if e[0] == min_t]
        return min_t, {e[1] for e in best}, ", ".join(dict.fromkeys(e[2] for e in best))

    shared_keys = sorted(set(ja_map) & set(en_map))
    reported_targets: set[str] = set()

    # 1. Clean 2-way (or k-way) swap between two shared targets (Tier 1 or Tier 2!)
    for idx1 in range(len(shared_keys)):
        t1 = shared_keys[idx1]
        if t1 in reported_targets:
            continue
        mt1_ja, s1_ja, d1_ja = _best_sigs(ja_map[t1])
        mt1_en, s1_en, d1_en = _best_sigs(en_map[t1])
        if s1_ja & s1_en:
            continue
        for idx2 in range(idx1 + 1, len(shared_keys)):
            t2 = shared_keys[idx2]
            if t2 in reported_targets:
                continue
            mt2_ja, s2_ja, d2_ja = _best_sigs(ja_map[t2])
            mt2_en, s2_en, d2_en = _best_sigs(en_map[t2])
            if s2_ja & s2_en:
                continue
            # Swap condition: t1's JA value is on t2 in EN, AND t2's JA value is on t1 in EN
            if (s1_ja & s2_en) and (s2_ja & s1_en):
                l1 = t1.split(":", 1)[1]
                l2 = t2.split(":", 1)[1]
                r.add("error", "VALUE_TARGET_SWAP",
                      f"[{tag}] 対象と値の対応が入れ替わっている: 原文 {l1}={d1_ja}, {l2}={d2_ja} / 訳文 {l1}={d1_en}, {l2}={d2_en}",
                      ja=ja_ctx, en=en_ctx)
                reported_targets.add(t1)
                reported_targets.add(t2)
                break

    # 2. Matched quantity pair whose strong target switched to an opposing/distinct target
    #    (e.g. "160 °Cに加熱" -> "cooled to 160 °C", or "absorption 405 nm" -> "emission 405 nm")
    ja_all_sigs = {q.val_signature() for q in q_ja}
    en_all_sigs = {q.val_signature() for q in q_en}

    for i, j in matched_pairs:
        qa, qb = q_ja[i], q_en[j]
        if qa.val_signature() != qb.val_signature():
            continue
        # Compare Tier-1 targets of same kind (or concept group)
        ta1 = [b for b in qa.targets if b.tier == 1 and b.key not in reported_targets]
        tb1 = [b for b in qb.targets if b.tier == 1 and b.key not in reported_targets]
        ta1_keys = {b.key for b in ta1}
        tb1_keys = {b.key for b in tb1}
        for ba in ta1:
            if ba.key in tb1_keys:
                continue
            for bb in tb1:
                if bb.key in ta1_keys or ba.kind != bb.kind:
                    continue
                is_conflict = False
                if ba.kind in ("chem", "sample", "plane"):
                    is_conflict = True
                elif ba.kind == "concept":
                    ca = ba.key.split(":", 1)[1]
                    cb = bb.key.split(":", 1)[1]
                    ga, gb = _CONCEPT_TO_GROUP.get(ca), _CONCEPT_TO_GROUP.get(cb)
                    if ga is not None and ga == gb:
                        is_conflict = True
                if is_conflict:
                    r.add("error", "VALUE_TARGET_MISMATCH",
                          f"[{tag}] 値 {qa.display()} の対象が原文と訳文で異なる: 原文「{ba.label}」 / 訳文「{bb.label}」",
                          ja=ja_ctx, en=en_ctx)
                    reported_targets.add(ba.key)
                    reported_targets.add(bb.key)
                    break

    # 3. Same target bound to a DIFFERENT existing value of the same unit
    #    (non-swap, e.g. 3-way permutation or single reassignment; avoids comparing e.g. 300 °C vs 1 h on 'heating')
    for t in shared_keys:
        if t in reported_targets:
            continue
        all_s_ja = {e[1] for e in ja_map[t]}
        all_s_en = {e[1] for e in en_map[t]}
        if all_s_ja & all_s_en:
            continue
        mt_ja, s_ja, d_ja = _best_sigs(ja_map[t])
        mt_en, s_en, d_en = _best_sigs(en_map[t])
        # Require same unit across the conflicting bindings (prevents time vs temp on process concepts)
        u_ja = {q_ja[e[3]].unit for e in ja_map[t] if e[0] == mt_ja}
        u_en = {q_en[e[3]].unit for e in en_map[t] if e[0] == mt_en}
        if not (u_ja & u_en):
            continue
        # Only report here if the shifted value actually exists on the other side (if value itself changed, NUMBER_MISSING already fired)
        if not (s_ja & en_all_sigs) and not (s_en & ja_all_sigs):
            continue
        lbl = t.split(":", 1)[1]
        if mt_ja == 1 and mt_en == 1:
            r.add("error", "VALUE_TARGET_MISMATCH",
                  f"[{tag}] 対象「{lbl}」に対応する値が原文と訳文で一致しない: 原文 {d_ja} / 訳文 {d_en}",
                  ja=ja_ctx, en=en_ctx)
        else:
            r.add("review", "VALUE_TARGET_CHECK",
                  f"[{tag}] 対象「{lbl}」と値の対応を確認: 原文 {d_ja} / 訳文 {d_en}",
                  ja=ja_ctx, en=en_ctx)
        reported_targets.add(t)


def _compare_unit(
    r: Any,
    tag: str,
    ja_text: str,
    en_text: str,
    q_ja: list[Quantity],
    q_en: list[Quantity],
    allow_en_word_fallback: bool = True,
) -> list[tuple[int, int]]:
    """Compare JA and EN quantities in an aligned text unit (paragraph or sentence)."""
    ja_rem = list(range(len(q_ja)))
    en_rem = list(range(len(q_en)))
    all_matched: list[tuple[int, int]] = []

    def _consume(pairs: list[tuple[int, int]]) -> None:
        used_i = {i for i, _ in pairs}
        used_j = {j for _, j in pairs}
        ja_rem[:] = [i for i in ja_rem if i not in used_i]
        en_rem[:] = [j for j in en_rem if j not in used_j]
        all_matched.extend(pairs)

    # Stage 1: Exact match (value, unit, sigfigs, modifiers; prefer target overlap)
    m1 = _greedy_match(
        ja_rem, en_rem, q_ja, q_en,
        pred=lambda a, b: (_qty_values_equal(a, b) and a.unit == b.unit
                           and _qty_sigfigs_ok(a, b) and _modifiers_exact(a, b)),
        score_fn=lambda a, b: 10 + _target_overlap_score(a, b),
    )
    _consume(m1)

    # Stage 2: Same kind + value(s) + same unit (differing in sigfigs / ineq / approx / by-to / dir / pct_point)
    m2 = _greedy_match(
        ja_rem, en_rem, q_ja, q_en,
        pred=lambda a, b: _qty_values_equal(a, b) and a.unit == b.unit,
        score_fn=lambda a, b: 8 + _target_overlap_score(a, b),
    )
    for i, j in m2:
        _check_modifiers_pair(r, tag, q_ja[i], q_en[j], ja_text, en_text)
    _consume(m2)

    # Stage 2b: Same uncertainty center + same unit, differing uncertainty err value
    m2u = _greedy_match(
        ja_rem, en_rem, q_ja, q_en,
        pred=lambda a, b: (a.kind == "uncertainty" and b.kind == "uncertainty"
                           and a.val and b.val and _val_equal(a.val, b.val) and a.unit == b.unit),
        score_fn=lambda a, b: 6 + _target_overlap_score(a, b),
    )
    for i, j in m2u:
        qa, qb = q_ja[i], q_en[j]
        r.add("error", "UNCERTAINTY_MISMATCH",
              f"[{tag}] 不確かさ(±)の値が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
              ja=ja_text, en=en_text)
        _check_modifiers_pair(r, tag, qa, qb, ja_text, en_text)
    _consume(m2u)

    # Stage 3a: Sign flip on scalar (abs value matches, sign opposite, same unit)
    m3_sign = _greedy_match(
        ja_rem, en_rem, q_ja, q_en,
        pred=lambda a, b: (a.kind == "scalar" and b.kind == "scalar" and a.val and b.val
                           and a.val.value != 0 and a.val.value == -b.val.value and a.unit == b.unit),
        score_fn=lambda a, b: 6 + _target_overlap_score(a, b),
    )
    for i, j in m3_sign:
        qa, qb = q_ja[i], q_en[j]
        r.add("error", "SIGN_MISMATCH",
              f"[{tag}] 数値の符号が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
              ja=ja_text, en=en_text)
        _check_modifiers_pair(r, tag, qa, qb, ja_text, en_text)
    _consume(m3_sign)

    # Stage 3b: Exponent mismatch (same mantissa & unit, different 10^k)
    m3_exp = _greedy_match(
        ja_rem, en_rem, q_ja, q_en,
        pred=lambda a, b: _is_exponent_mismatch(a, b) and a.unit == b.unit,
        score_fn=lambda a, b: 6 + _target_overlap_score(a, b),
    )
    for i, j in m3_exp:
        qa, qb = q_ja[i], q_en[j]
        r.add("error", "EXPONENT_MISMATCH",
              f"[{tag}] 指数(10^n)が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
              ja=ja_text, en=en_text)
    _consume(m3_exp)

    # Stage 3c: Uncertainty dropped or added (uncertainty vs scalar with same center & unit)
    m3_unc = _greedy_match(
        ja_rem, en_rem, q_ja, q_en,
        pred=lambda a, b: ({a.kind, b.kind} == {"uncertainty", "scalar"}
                           and a.val and b.val and _val_equal(a.val, b.val) and a.unit == b.unit),
        score_fn=lambda a, b: 5 + _target_overlap_score(a, b),
    )
    for i, j in m3_unc:
        qa, qb = q_ja[i], q_en[j]
        r.add("error", "UNCERTAINTY_MISMATCH",
              f"[{tag}] 不確かさ(±)の有無が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
              ja=ja_text, en=en_text)
    _consume(m3_unc)

    # Stage 3d: Range reversed or one endpoint changed
    m3_rng = _greedy_match(
        ja_rem, en_rem, q_ja, q_en,
        pred=lambda a, b: (a.kind == "range" and b.kind == "range" and a.unit == b.unit
                           and a.lo and a.hi and b.lo and b.hi
                           and ((_val_equal(a.lo, b.hi) and _val_equal(a.hi, b.lo))
                                or _val_equal(a.lo, b.lo) or _val_equal(a.hi, b.hi))),
        score_fn=lambda a, b: (8 if (_val_equal(a.lo, b.hi) and _val_equal(a.hi, b.lo)) else 4) + _target_overlap_score(a, b),
    )
    for i, j in m3_rng:
        qa, qb = q_ja[i], q_en[j]
        if _val_equal(qa.lo, qb.hi) and _val_equal(qa.hi, qb.lo):
            r.add("error", "RANGE_MISMATCH",
                  f"[{tag}] 範囲・推移の順序が逆転している: 原文 {qa.display()} / 訳文 {qb.display()}",
                  ja=ja_text, en=en_text)
        else:
            r.add("error", "RANGE_MISMATCH",
                  f"[{tag}] 範囲の端点が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
                  ja=ja_text, en=en_text)
        if qa.change_dir and qb.change_dir and qa.change_dir != qb.change_dir:
            r.add("error", "CHANGE_DIRECTION_MISMATCH",
                  f"[{tag}] 増減の方向が逆転している: 原文({qa.change_dir}) {qa.display()} / 訳文({qb.change_dir}) {qb.display()}",
                  ja=ja_text, en=en_text)
    _consume(m3_rng)

    # Stage 3e: Range split into 2 separate scalars (or 2 separate scalars merged into a range)
    for i in list(ja_rem):
        qa = q_ja[i]
        if qa.kind == "range" and qa.lo and qa.hi:
            j_lo = next((j for j in en_rem if q_en[j].kind == "scalar" and q_en[j].val
                         and _val_equal(q_en[j].val, qa.lo) and q_en[j].unit in (qa.unit, "")), None)
            j_hi = next((j for j in en_rem if j != j_lo and q_en[j].kind == "scalar" and q_en[j].val
                         and _val_equal(q_en[j].val, qa.hi) and q_en[j].unit == qa.unit), None)
            if j_lo is not None and j_hi is not None:
                r.add("error", "RANGE_MISMATCH",
                      f"[{tag}] 原文の範囲表現が訳文で範囲になっていない: 原文 {qa.display()} / 訳文 {q_en[j_lo].display()}, {q_en[j_hi].display()}",
                      ja=ja_text, en=en_text)
                ja_rem.remove(i)
                en_rem.remove(j_lo)
                en_rem.remove(j_hi)
    for j in list(en_rem):
        qb = q_en[j]
        if qb.kind == "range" and qb.lo and qb.hi:
            i_lo = next((i for i in ja_rem if q_ja[i].kind == "scalar" and q_ja[i].val
                         and _val_equal(q_ja[i].val, qb.lo) and q_ja[i].unit in (qb.unit, "")), None)
            i_hi = next((i for i in ja_rem if i != i_lo and q_ja[i].kind == "scalar" and q_ja[i].val
                         and _val_equal(q_ja[i].val, qb.hi) and q_ja[i].unit == qb.unit), None)
            if i_lo is not None and i_hi is not None:
                r.add("error", "RANGE_MISMATCH",
                      f"[{tag}] 原文で別々の2値が訳文で範囲にまとめられている: 原文 {q_ja[i_lo].display()}, {q_ja[i_hi].display()} / 訳文 {qb.display()}",
                      ja=ja_text, en=en_text)
                en_rem.remove(j)
                ja_rem.remove(i_lo)
                ja_rem.remove(i_hi)

    # Stage 3f: Unit mismatch (same numeric value(s), different unit)
    m3_unit = _greedy_match(
        ja_rem, en_rem, q_ja, q_en,
        pred=lambda a, b: _qty_values_equal(a, b) and a.unit != b.unit,
        score_fn=lambda a, b: 5 + _target_overlap_score(a, b),
    )
    for i, j in m3_unit:
        qa, qb = q_ja[i], q_en[j]
        # %pt vs % is a specific percentage-point mismatch
        if {qa.unit, qb.unit} == {"%", "%pt"}:
            r.add("error", "PERCENT_POINT_MISMATCH",
                  f"[{tag}] パーセントポイント(%pt/ポイント)と%が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
                  ja=ja_text, en=en_text)
        else:
            r.add("error", "UNIT_MISMATCH",
                  f"[{tag}] 単位が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
                  ja=ja_text, en=en_text)
        _check_modifiers_pair(r, tag, qa, qb, ja_text, en_text)
    _consume(m3_unit)

    # Stage 3g: Exact SI unit conversion (e.g. 1000 nm <-> 1 μm, 60 min <-> 1 h) -> judgement
    m3_si = _greedy_match(
        ja_rem, en_rem, q_ja, q_en,
        pred=lambda a, b: (a.kind == "scalar" and b.kind == "scalar" and a.val and b.val
                           and are_si_equivalent(a.val.value, a.unit, b.val.value, b.unit)),
        score_fn=lambda a, b: 4 + _target_overlap_score(a, b),
    )
    for i, j in m3_si:
        qa, qb = q_ja[i], q_en[j]
        r.add("review", "UNIT_CONVERSION",
              f"[{tag}] 単位換算が行われている（物理量は等価）: 原文 {qa.display()} / 訳文 {qb.display()}",
              ja=ja_text, en=en_text)
        # Still check inequality/approx/by-to on SI-converted pairs
        if qa.ineq != qb.ineq:
            r.add("error", "INEQUALITY_MISMATCH",
                  f"[{tag}] 不等号・境界条件が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
                  ja=ja_text, en=en_text)
        if qa.approx != qb.approx:
            r.add("error", "APPROX_MISMATCH",
                  f"[{tag}] 概数表現の有無が一致しない: 原文 {qa.display()} / 訳文 {qb.display()}",
                  ja=ja_text, en=en_text)
    _consume(m3_si)

    # Stage 4: Spelled-out small English word numbers fallback (e.g. JA "3" <-> EN "three samples")
    if allow_en_word_fallback and ja_rem:
        en_norm_low = normalize_text(en_text).lower()
        for i in list(ja_rem):
            qa = q_ja[i]
            if qa.kind == "scalar" and qa.val and not qa.unit and not qa.is_fold:
                for w, wv in _EN_SMALL_WORDS.items():
                    if qa.val.value == wv and re.search(rf"\b{w}\b", en_norm_low):
                        ja_rem.remove(i)
                        break

    # Stage 5: Truly unmatched quantities
    for i in ja_rem:
        qa = q_ja[i]
        r.add("error", "NUMBER_MISSING",
              f"[{tag}] 数値・量が訳文に無い: {qa.display()}",
              ja=ja_text, en=en_text)
    for j in en_rem:
        qb = q_en[j]
        if qb.is_word_num:
            continue
        r.add("warn", "NUMBER_EXTRA",
              f"[{tag}] 数値・量が原文に無いのに訳文にある: {qb.display()}",
              ja=ja_text, en=en_text)

    # Stage 6: Target-value binding verification (swaps & mismatches)
    _check_target_bindings(r, tag, q_ja, q_en, all_matched, ja_text, en_text)

    return all_matched


# --------------------------------------------------------------------------- Miller plane preservation

def _extract_miller_planes(s: str) -> set[str]:
    sn = normalize_text(s)
    if not _MILLER_CONTEXT_RE.search(sn):
        return set()
    return {m.group(1) for m in _MILLER_TOKEN_RE.finditer(sn)}


# --------------------------------------------------------------------------- public entry point

def _ja_sentences(p: str) -> list[str]:
    parts = re.split(r"(?<=[。！？])", p)
    return [x.strip() for x in parts if x.strip()]


def _en_sentences(p: str) -> list[str]:
    from .textutil import split_sentences
    return [p[a:b].strip() for a, b in split_sentences(p)]


def check_numeric(r: Any, ja_paragraphs: list[str], en_paragraphs: list[str]) -> dict[str, set[str]]:
    """Run deterministic numeric/unit/modifier/target checks and append findings to Report `r`.

    Returns metadata dict (e.g. verbally matched symbols like {'≤', '≥', '~', '≈'}) so caller
    can avoid redundant SYMBOL_MISSING false positives when inequality/approx symbols are
    legitimately rendered in English words.
    """
    matched_symbols: set[str] = set()

    # Check Miller index preservation whole-text
    ja_all = "\n".join(ja_paragraphs)
    en_all = "\n".join(en_paragraphs)
    mp_ja, mp_en = _extract_miller_planes(ja_all), _extract_miller_planes(en_all)
    for p in sorted(mp_ja - mp_en):
        r.add("error", "LABEL_MISSING", f"結晶面指数が訳文に無い: ({p})")
    for p in sorted(mp_en - mp_ja):
        r.add("warn", "LABEL_EXTRA", f"結晶面指数が原文に無いのに訳文にある: ({p})")

    # If paragraph counts differ, fall back to whole-document comparison (PARAGRAPH_COUNT already reported)
    if len(ja_paragraphs) != len(en_paragraphs):
        q_ja = extract_quantities(ja_all, "ja")
        q_en = extract_quantities(en_all, "en")
        bind_targets(ja_all, "ja", q_ja)
        bind_targets(en_all, "en", q_en)
        _compare_unit(r, "ALL", ja_all, en_all, q_ja, q_en)
        _collect_matched_symbols(q_ja, q_en, matched_symbols)
        return {"matched_symbols": matched_symbols}

    # Per-paragraph check (catches cross-paragraph numeric drift!)
    # First check if a quantity disappeared from Pi and appeared in Pj (when n_paragraphs > 1)
    per_p_ja: list[list[Quantity]] = []
    per_p_en: list[list[Quantity]] = []
    for jp, ep in zip(ja_paragraphs, en_paragraphs):
        qja = extract_quantities(jp, "ja")
        qen = extract_quantities(ep, "en")
        bind_targets(jp, "ja", qja)
        bind_targets(ep, "en", qen)
        per_p_ja.append(qja)
        per_p_en.append(qen)
        _collect_matched_symbols(qja, qen, matched_symbols)

    for p_idx, (jp, ep, qja_p, qen_p) in enumerate(zip(ja_paragraphs, en_paragraphs, per_p_ja, per_p_en), 1):
        tag = f"P{p_idx}"
        jss, ess = _ja_sentences(jp), _en_sentences(ep)

        if len(jss) == len(ess) and len(jss) > 1:
            # Multi-sentence paragraph with matching sentence counts:
            # 1) Check paragraph-level target swaps & quantity matching first?
            # Actually check sentence-by-sentence when quantities stay in their sentence,
            # and fall back to paragraph-level for shifted sentences so sentence reordering
            # emits judgement (SENTENCE_NUMERIC_SHIFT) rather than false NUMBER_MISSING!
            sent_q_ja: list[list[Quantity]] = []
            sent_q_en: list[list[Quantity]] = []
            for js, es in zip(jss, ess):
                sqa = extract_quantities(js, "ja")
                sqb = extract_quantities(es, "en")
                bind_targets(js, "ja", sqa)
                bind_targets(es, "en", sqb)
                sent_q_ja.append(sqa)
                sent_q_en.append(sqb)

            # Check if every sentence's multiset of (kind, values, unit) matches 1-to-1;
            # if sentences shifted quantities inside the paragraph, compare at paragraph level + flag shift.
            per_sent_sigs_ja = [sorted(q.val_signature() for q in sq) for sq in sent_q_ja]
            per_sent_sigs_en = [sorted(q.val_signature() for q in sq) for sq in sent_q_en]
            para_sigs_ja = sorted(q.val_signature() for sq in sent_q_ja for q in sq)
            para_sigs_en = sorted(q.val_signature() for sq in sent_q_en for q in sq)

            if per_sent_sigs_ja != per_sent_sigs_en and para_sigs_ja == para_sigs_en:
                # Same quantities in the paragraph, but placed in different sentences!
                # Check paragraph-level modifiers & target bindings (will catch swaps as error!)
                flat_ja = [q for sq in sent_q_ja for q in sq]
                flat_en = [q for sq in sent_q_en for q in sq]
                before_err = sum(1 for f in r.findings if f.severity == "error")
                _compare_unit(r, tag, jp, ep, flat_ja, flat_en)
                after_err = sum(1 for f in r.findings if f.severity == "error")
                if after_err == before_err:
                    # No target swap or modifier error: likely legitimate sentence reordering -> judgement
                    r.add("review", "SENTENCE_NUMERIC_SHIFT",
                          f"[{tag}] 段落内の文ごとの数値配置が原文と異なる（文順変更または移動の可能性を確認）",
                          ja=jp, en=ep)
            else:
                for s_idx, (js, es, sqa, sqb) in enumerate(zip(jss, ess, sent_q_ja, sent_q_en), 1):
                    _compare_unit(r, f"{tag}S{s_idx}", js, es, sqa, sqb)
        else:
            # Single sentence or different sentence counts (e.g. 1 JA sentence split into 2 EN sentences)
            _compare_unit(r, tag, jp, ep, qja_p, qen_p)

    # Post-check: if multi-paragraph doc had a NUMBER_MISSING in Pi and NUMBER_EXTRA of the same quantity in Pj,
    # upgrade clarity by adding PARAGRAPH_NUMERIC_MISMATCH (already an error via NUMBER_MISSING).
    return {"matched_symbols": matched_symbols}


def _collect_matched_symbols(q_ja: list[Quantity], q_en: list[Quantity], out: set[str]) -> None:
    if any(q.ineq == "<=" for q in q_ja) and any(q.ineq == "<=" for q in q_en):
        out.update({"≤", "≦"})
    if any(q.ineq == ">=" for q in q_ja) and any(q.ineq == ">=" for q in q_en):
        out.update({"≥", "≧"})
    if any(q.approx for q in q_ja) and any(q.approx for q in q_en):
        out.update({"~", "≈", "∼"})
    if any(q.kind == "uncertainty" for q in q_ja) and any(q.kind == "uncertainty" for q in q_en):
        out.add("±")
    if any(q.unit == "°" for q in q_ja) and any(q.unit == "°" for q in q_en):
        out.add("°")
    if any("μ" in q.unit for q in q_ja) and any("μ" in q.unit for q in q_en):
        out.add("μ")
    if any((q.val and q.val.exponent is not None) for q in q_ja):
        # Allow scientific notation rendered in fixed decimal or E-notation when values match
        ja_sci_vals = {q.val.value for q in q_ja if q.val and q.val.exponent is not None}
        en_vals = {q.val.value for q in q_en if q.val}
        if ja_sci_vals & en_vals:
            out.add("×")
