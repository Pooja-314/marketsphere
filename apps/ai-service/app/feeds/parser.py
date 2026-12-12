"""Bulk product-feed processing: parse (CSV/JSON) -> validate -> normalize -> dedupe -> group rows into products.

Deterministic: the same bytes always yield the same report (rows processed in file order, products ordered by first row).
The service never writes the catalog; Express (the catalog owner) applies the normalized output transactionally.
"""
import csv
import io
import json
import re
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from pydantic import BaseModel, Field, ValidationError, field_validator

FEED_SCHEMA_VERSION = "product-feed@1"
MAX_ROWS = 5000
CATEGORY_ALIASES = {
    "electronics": "electronics", "home & living": "home-living", "home": "home-living", "fashion": "fashion", "apparel": "fashion",
    "beauty": "beauty", "beauty & wellness": "beauty", "sports": "sports-outdoors", "sports & outdoors": "sports-outdoors",
    "kitchen": "kitchen", "kitchen & dining": "kitchen", "accessories": "accessories", "watches & accessories": "accessories",
    "books": "books-stationery", "stationery": "books-stationery", "books & stationery": "books-stationery",
}


class FeedError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


def parse_price(raw: object) -> int:
    """'$1,299.00' | '1299' | 12.5 -> minor units. Rejects ambiguous or negative values."""
    if raw is None or str(raw).strip() == "":
        raise ValueError("price is required")
    s = re.sub(r"[\s$€£₹]", "", str(raw))
    if re.fullmatch(r"\d{1,3}(,\d{3})+(\.\d{1,2})?", s):
        s = s.replace(",", "")
    if not re.fullmatch(r"\d+(\.\d{1,2})?", s):
        raise ValueError(f"unrecognised price '{raw}'")
    try:
        minor = int((Decimal(s) * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    except InvalidOperation as exc:
        raise ValueError(f"unrecognised price '{raw}'") from exc
    if minor <= 0:
        raise ValueError("price must be positive")
    return minor


def normalize_sku(raw: str) -> str:
    return re.sub(r"[^A-Z0-9-]", "", re.sub(r"[\s_/]+", "-", str(raw).strip().upper())).strip("-")


def normalize_text(raw: object) -> str:
    return re.sub(r"\s+", " ", str(raw or "")).strip()


class FeedRow(BaseModel):
    sku: str = Field(min_length=3, max_length=40)
    title: str = Field(min_length=3, max_length=160)
    category: str
    price_minor: int = Field(gt=0, le=100_000_000)
    compare_at_minor: int | None = None
    variant_name: str = Field("Default", max_length=120)
    brand: str | None = Field(None, max_length=80)
    description: str = Field("", max_length=5000)
    attributes: dict[str, str] = Field(default_factory=dict)
    image_url: str | None = None

    @field_validator("sku")
    @classmethod
    def sku_format(cls, v: str) -> str:
        if not re.fullmatch(r"[A-Z0-9-]{3,40}", v):
            raise ValueError("SKU must be 3-40 chars of A-Z, 0-9 or '-'")
        return v

    @field_validator("category")
    @classmethod
    def known_category(cls, v: str) -> str:
        slug = CATEGORY_ALIASES.get(v.strip().lower()) or (v.strip().lower() if v.strip().lower() in CATEGORY_ALIASES.values() else None)
        if not slug:
            raise ValueError(f"unknown category '{v}'")
        return slug

    @field_validator("image_url")
    @classmethod
    def https_only(cls, v: str | None) -> str | None:
        if v and not re.fullmatch(r"https://[\w.-]+/[\w./%-]*", v):
            raise ValueError("image_url must be an https URL")
        return v or None


def read_rows(content: bytes, filename: str) -> list[dict]:
    if not content.strip():
        raise FeedError("FEED_EMPTY", "The uploaded feed is empty")
    try:
        text = content.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise FeedError("FEED_MALFORMED", "Feed must be UTF-8 encoded") from exc
    if filename.lower().endswith(".json") or text.lstrip().startswith(("[", "{")):
        try:
            data = json.loads(text)
        except json.JSONDecodeError as exc:
            raise FeedError("FEED_MALFORMED", f"Invalid JSON at line {exc.lineno}") from exc
        rows = data.get("products", data) if isinstance(data, dict) else data
        if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
            raise FeedError("FEED_MALFORMED", "JSON feed must be a list of objects (or {\"products\": [...]})")
    else:
        reader = csv.DictReader(io.StringIO(text))
        if not reader.fieldnames or not {"sku", "title", "price"}.issubset({f.strip().lower() for f in reader.fieldnames}):
            raise FeedError("FEED_MALFORMED", "CSV header must include at least: sku,title,price,category")
        rows = [{(k or "").strip().lower(): v for k, v in r.items()} for r in reader]
    if not rows:
        raise FeedError("FEED_EMPTY", "The feed contains no rows")
    if len(rows) > MAX_ROWS:
        raise FeedError("FEED_TOO_LARGE", f"Feeds are limited to {MAX_ROWS} rows per upload")
    return rows


def process_feed(content: bytes, filename: str) -> dict:
    rows = read_rows(content, filename)
    errors: list[dict] = []
    seen: dict[str, int] = {}
    products: dict[str, dict] = {}
    for idx, raw in enumerate(rows, start=2 if not filename.lower().endswith(".json") else 1):
        sku = normalize_sku(raw.get("sku", ""))
        try:
            attrs = raw.get("attributes") or {}
            if isinstance(attrs, str):
                attrs = dict(p.split("=", 1) for p in attrs.split(";") if "=" in p)
            row = FeedRow(
                sku=sku, title=normalize_text(raw.get("title")), category=normalize_text(raw.get("category")),
                price_minor=parse_price(raw.get("price")),
                compare_at_minor=parse_price(raw["compare_at_price"]) if str(raw.get("compare_at_price") or "").strip() else None,
                variant_name=normalize_text(raw.get("variant_name")) or "Default", brand=normalize_text(raw.get("brand")) or None,
                description=normalize_text(raw.get("description")), attributes={normalize_text(k)[:40]: normalize_text(v)[:80] for k, v in attrs.items()},
                image_url=normalize_text(raw.get("image_url")) or None)
            if (raw.get("currency") or "USD").strip().upper() != "USD":
                raise ValueError("only USD prices are accepted")
            if row.compare_at_minor is not None and row.compare_at_minor < row.price_minor:
                raise ValueError("compare_at_price must be >= price")
        except ValidationError as e:
            errors.append({"row": idx, "sku": sku or None, "field": str(e.errors()[0]["loc"][0]), "message": e.errors()[0]["msg"].replace("Value error, ", "")})
            continue
        except (ValueError, KeyError) as e:
            errors.append({"row": idx, "sku": sku or None, "field": "price" if "price" in str(e) else "row", "message": str(e)})
            continue
        if sku in seen:  # dedupe: first occurrence wins, later duplicates are reported (deterministic)
            errors.append({"row": idx, "sku": sku, "field": "sku", "message": f"duplicate SKU (first seen on row {seen[sku]})"})
            continue
        seen[sku] = idx
        key = f"{row.title.lower()}|{row.category}"
        p = products.setdefault(key, {"title": row.title, "description": row.description, "categorySlug": row.category, "brand": row.brand,
                                      "imageUrl": row.image_url, "variants": [], "sourceRows": []})
        p["variants"].append({"sku": row.sku, "name": row.variant_name, "priceMinor": row.price_minor, "attributes": row.attributes,
                              **({"compareAtMinor": row.compare_at_minor} if row.compare_at_minor else {})})
        p["sourceRows"].append(idx)
    invalid_rows = len({e["row"] for e in errors})
    return {"schemaVersion": FEED_SCHEMA_VERSION, "totalRows": len(rows), "validRows": len(rows) - invalid_rows, "invalidRows": invalid_rows,
            "errors": errors, "products": [{k: v for k, v in p.items() if v is not None} for p in products.values()]}
