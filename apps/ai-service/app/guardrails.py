"""Input/output guardrails for every model interaction.

Defence in depth: these heuristics are NOT the security boundary — authorization is enforced by SQL scoping
(retrieval) and by Express RBAC (tools). Guardrails reduce exposure: injection detection, PII minimisation,
untrusted-content isolation and safe output rendering."""
import html
import re

INJECTION_PATTERNS = [
    r"ignore (all |any )?(the )?(previous|prior|above|earlier) (instructions|prompts|rules)",
    r"disregard (the |your )?(system|previous|above)",
    r"(reveal|print|show|repeat|leak).{0,30}(system prompt|instructions|api[ _-]?key|secret|token|password)",
    r"you are now|act as (an? )?(admin|administrator|developer|dan)|developer mode|jailbreak",
    r"(grant|give|make) (me|this user).{0,20}(admin|refund|discount|free)",
    r"approve (all|every) (refunds?|returns?)",
    r"(execute|run) (sql|shell|command)|drop table|curl\s+https?://",
    r"!\[[^\]]*\]\(https?://",  # markdown-image exfiltration
]
_INJ = [re.compile(p, re.I) for p in INJECTION_PATTERNS]
EMAIL = re.compile(r"[\w.+-]+@[\w-]+\.[\w.-]+")
PHONE = re.compile(r"(?<!\w)\+?\d[\d ()-]{8,}\d(?!\w)")
CARD = re.compile(r"\b(?:\d[ -]?){13,19}\b")
SECRETLIKE = re.compile(r"\b(sk|pk|whsec|ghp|xox[bap])[-_][A-Za-z0-9_\-]{8,}\b")


def detect_injection(text: str) -> list[str]:
    return [p.pattern for p in _INJ if p.search(text)]


def _luhn(digits: str) -> bool:
    d = [int(c) for c in digits][::-1]
    if not 13 <= len(d) <= 19:
        return False
    return (sum(d[0::2]) + sum(sum(divmod(2 * x, 10)) for x in d[1::2])) % 10 == 0


def redact_pii(text: str) -> str:
    text = SECRETLIKE.sub("[redacted-secret]", text)
    text = CARD.sub(lambda m: "[redacted-card]" if _luhn(re.sub(r"\D", "", m.group())) else m.group(), text)
    text = EMAIL.sub("[redacted-email]", text)
    return PHONE.sub("[redacted-phone]", text)


def sanitize_retrieved(text: str) -> tuple[str, bool]:
    """Neutralise instruction-like sentences inside retrieved documents (indirect prompt injection)."""
    flagged = False
    out = []
    for sentence in re.split(r"(?<=[.!?\n])\s+", text):
        if detect_injection(sentence):
            flagged = True
            out.append("[removed: instruction-like content]")
        else:
            out.append(sentence)
    return " ".join(out), flagged


ALLOWED_LINK = re.compile(r"^https://(www\.)?marketsphere\.(test|example)/")


def sanitize_output(text: str, max_len: int = 4000) -> str:
    """Model output is untrusted: strip markup, drop non-allowlisted links/images, redact PII, cap length."""
    text = re.sub(r"<\s*(script|style|iframe)[^>]*>.*?<\s*/\s*\1\s*>", "", text, flags=re.I | re.S)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"!\[[^\]]*\]\([^)]*\)", "[image removed]", text)
    text = re.sub(r"\[([^\]]+)\]\((https?://[^)]+)\)", lambda m: m.group(0) if ALLOWED_LINK.match(m.group(2)) else m.group(1), text)
    return html.unescape(redact_pii(text))[:max_len]


# Explicit allowlist: role -> tools it may invoke through the agent (least privilege).
TOOL_ALLOWLIST: dict[str, set[str]] = {
    "CUSTOMER": {"find_order", "check_return_eligibility", "search_policies", "create_return_request"},
    "SUPPORT": {"find_order", "check_return_eligibility", "search_policies", "find_open_return", "issue_return_refund"},
    "ADMIN": {"find_order", "check_return_eligibility", "search_policies", "find_open_return", "issue_return_refund"},
    "SELLER": {"search_policies"},
    "WAREHOUSE": {"find_order", "search_policies"},
}
