"""Conservative prompts for review. These are not semantic equivalence proofs."""
from __future__ import annotations

import re
import unicodedata
from collections import Counter
from decimal import Decimal

# By default, only check omission. Check additions for unambiguous restrictions too.
CUES = (
    ("OVERNIGHT", r"一晩|終夜|一夜", r"\b(?:overnight|over night|all night|throughout the night)\b", "一晩の操作時間", True),
    ("SLOW", r"ゆっくり|徐々に|徐速で", r"\b(?:slow\w*|gradual\w*|little by little|at a low rate)\b", "緩やかに行う条件", False),
    ("IMMEDIATE", r"直ちに|すぐに|即座に|直後", r"\b(?:immediate\w*|instant\w*|promptly|without delay|right after|as soon as)\b", "直ちに行う条件", False),
    ("DROPWISE", r"滴下|一滴ずつ", r"\b(?:dropwise|drop by drop|drop-by-drop|drip\w*)\b", "滴下操作", False),
    ("SIMULTANEOUS", r"同時に|同時添加", r"\b(?:simultaneous\w*|concurrent\w*|at the same time|together)\b", "同時操作", False),
    ("ONLY", r"のみ|だけ(?!でな|ではな)|に限り", r"\b(?:only|exclusively|solely|alone|limited to)\b", "対象・条件の限定", True),
    ("DARK", r"暗所|暗下|暗条件|暗中|遮光", r"\b(?:dark\w*|absence of light|shielded from light|protected from light|without light)\b", "遮光・暗条件", True),
    ("ROOM_TEMP", r"室温", r"\b(?:room[- ]temp\w*|ambient temperature|RT)\b", "室温条件", False),
    ("ARGON", r"アルゴン(?:雰囲気|下|中|ガス|気流)", r"\b(?:argon|Ar)\b", "アルゴン条件", False),
    ("NITROGEN", r"窒素(?:雰囲気|下|中|ガス|気流)", r"\b(?:nitrogen|N[2₂])\b", "窒素条件", False),
    ("VACUUM", r"真空下|真空中|真空乾燥", r"\b(?:vacuum|vacuo|evacuat\w*)\b", "真空条件", False),
    ("HEDGE", r"可能性|かもしれ|推測|考えられ|示唆|とみられ", r"\b(?:may|might|could|suggest\w*|impl(?:y|ies|ied)|possibly|possible|possibility|likely|probab\w*|presum\w*|seems?|appears?|propos\w*|speculat\w*|hypothes\w*|tentative\w*|indicat\w*|believ\w*|thought|consistent with|considered|can)\b", "推定・可能性の留保", False),
)
CHANGE = ((r"増加|上昇|増大|増強|向上", r"\b(?:increas\w*|rose|rises?|enhanc\w*|improv\w*|grew)\b"),
          (r"減少|低下|減衰した|減った", r"\b(?:decreas\w*|fell|falls?|reduc\w*|declin\w*|drop\w*)\b"))

STEPS = ((r"洗浄|洗い", r"\bwash(?:ed|ing)?\b"),
         (r"乾燥", r"\b(?:dry|dried|drying)\b"),
         (r"加熱", r"\bheat(?:ed|ing)?\b"),
         (r"冷却", r"\bcool(?:ed|ing)?\b"),
         (r"ろ過|濾過", r"\b(?:filter(?:ed|ing)?|filtration)\b"),
         (r"撹拌|攪拌", r"\bstir(?:red|ring)?\b"))


def changed_timing(ja: str, en: str) -> bool:
    for jp, ep in STEPS:
        timing = re.findall(rf"(?:{jp})(?:の)?(中|前|後)", ja)
        if len(timing) != 1:
            continue
        markers = re.findall(rf"\b(during|while|before|prior to|after|following)\s+(?:the\s+)?(?:{ep})", en, re.I)
        if len(markers) == 1 and markers[0].lower() not in {
                "中": ("during", "while"), "前": ("before", "prior to"), "後": ("after", "following")
        }[timing[0]]:
            return True
    return False


def check_steps(ja: str, en: str) -> bool:
    """Check explicit two-step sequences, including reversed surface order after 'before'."""
    if not re.search(r"した後|してから|し、(?:次に|その後|続いて)", ja):
        return False
    jp = sorted((m.start(), i) for i, (rx, _) in enumerate(STEPS) for m in re.finditer(rx, ja))
    if len(jp) != 2 or jp[0][1] == jp[1][1]:
        return False
    ep = sorted((m.start(), i) for i, (_, rx) in enumerate(STEPS) for m in re.finditer(rx, en, re.I))
    if len(ep) != 2 or {i for _, i in ep} != {i for _, i in jp}:
        return True
    if re.search(r"\bbefore\b", en[:ep[0][0]], re.I) or re.search(r"\bafter\b", en[ep[0][0]:ep[1][0]], re.I):
        ep.reverse()
    return jp[0][1] != ep[0][1]


def comparison_reversed(ja: str, en: str) -> bool:
    """Compare the direction relative to named operands, accounting for reversed syntax."""
    pair = re.search(r"(?<![a-zA-Z])([A-Z]\d*)\s*(?:は|が|の[^。、「」]{1,16}?は)、?\s*(?:試料|試料系|サンプル)?\s*([A-Z]\d*)より(?:も)?[^。、]{0,10}?([高低大小多少長短速遅])", ja)
    if not pair:
        return False
    left, right, adj = pair.groups()
    if left == right:
        return False
    high = r"higher|larger|greater|more|longer|faster"
    low = r"lower|smaller|less|fewer|shorter|slower"
    terms = rf"\b({left}|{right})\b"
    match = re.search(terms + rf"[^.;]{{0,55}}?\b({high}|{low})\s+than\b[^.;]{{0,32}}?" + terms, en)
    if not match or match[1] == match[3]:
        return False
    en_high = bool(re.fullmatch(high, match[2]))
    return (adj in "高大多長速") != (en_high if match[1] == left else not en_high)


def reversed_roles(ja: str, en: str) -> bool:
    """Only flag explicit inversions of named transfer endpoints or fold comparisons."""
    ja, en = (unicodedata.normalize("NFKC", s).replace("−", "-") for s in (ja, en))
    name = r"(?<![a-zA-Z0-9])([A-Z][a-zA-Z0-9]*[+-]?)"
    transfer = re.search(name + r"\s*から\s*" + name + r"\s*への?(?:エネルギー|電荷|電子|正孔)移動", ja)
    fold = re.search(name + r"(?:の[^。、はが]{1,16})?[はが]\s*" + name + r"の\s*\d+(?:\.\d+)?\s*倍", ja)
    for pair, template in (
            (transfer, r"\bfrom\s+{}\s+to\s+{}(?![A-Za-z0-9])"),
            (fold, r"(?<![A-Za-z0-9]){}(?![A-Za-z0-9])[^.;]*?\b(?:twice|\w+ times)\s+(?:that of |as \w+ as )?{}(?![A-Za-z0-9])")):
        if pair and pair[1] != pair[2]:
            a, b = map(re.escape, pair.groups())
            if re.search(template.format(b, a), en) and not re.search(template.format(a, b), en):
                return True
    return False


def ratios(text: str) -> Counter:
    """Preserve order within each colon-delimited ratio, even with repeated numbers."""
    term = r"\d+(?:\.\d+)?"
    matches = re.findall(rf"(?<![\d.]){term}(?:\s*:\s*{term})+", unicodedata.normalize("NFKC", text))
    return Counter(tuple(Decimal(x) for x in group.split(":")) for group in matches)


def inspect(report, tag: str, ja: str, en: str) -> None:
    def flag(code, message):
        report.add("review", code, f"[{tag}] {message}を確認。", ja, en)

    if ratios(ja) != ratios(en):
        flag("RATIO_ORDER", "比の数値・並びと成分の対応")
    for code, jp, ep, message, bidirectional in CUES:
        present = bool(re.search(jp, ja))
        if (present or bidirectional) and present != bool(re.search(ep, en, re.I)):
            flag(code, message)
    jdirs = {i for i, (jp, _) in enumerate(CHANGE) if re.search(jp, ja)}
    edirs = {i for i, (_, ep) in enumerate(CHANGE) if re.search(ep, en, re.I)}
    if jdirs and edirs and jdirs.isdisjoint(edirs):
        flag("CHANGE_DIRECTION", "増減の方向")
    if comparison_reversed(ja, en):
        flag("COMPARISON_DIRECTION", "比較の基準と大小関係")
    if reversed_roles(ja, en):
        flag("REVERSED_ROLES", "移動の向きまたは倍率の比較基準")
    if check_steps(ja, en):
        flag("OPERATION_SEQUENCE", "操作の有無と順序")
    if changed_timing(ja, en):
        flag("TIMING", "操作の前・最中・後の区別")
