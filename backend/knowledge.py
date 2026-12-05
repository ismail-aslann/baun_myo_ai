"""Bilgi paketi: knowledge/ klasöründeki .md dosyalarını okur.

Her dosyanın başında şu yapı beklenir:

    # Başlık

    Kaynaklar:
    - Sayfa adı: https://...
    Son kontrol: YYYY-AA-GG

Kaynak kartları yalnızca bu satırlardan üretilir; model URL üretmez.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import date
from functools import lru_cache
from pathlib import Path

KNOWLEDGE_DIR = Path(__file__).resolve().parent.parent / "knowledge"

_SOURCE_RE = re.compile(r"^-\s*(?P<name>[^:]+?):\s*(?P<url>https?://\S+)\s*$")
_CHECKED_RE = re.compile(r"^Son kontrol:\s*(\d{4}-\d{2}-\d{2})\s*$")


@dataclass(frozen=True)
class Source:
    name: str
    url: str


@dataclass(frozen=True)
class Doc:
    name: str
    title: str
    text: str
    sources: tuple[Source, ...] = field(default_factory=tuple)
    checked: date | None = None

    @property
    def official(self) -> bool:
        return bool(self.sources)


def _parse(path: Path) -> Doc:
    text = path.read_text(encoding="utf-8").strip()
    lines = text.splitlines()
    title = (lines[0].lstrip("# ").strip() if lines else "") or path.stem
    sources: list[Source] = []
    checked: date | None = None
    in_sources = False
    for line in lines[1:15]:  # başlık bloğu dosyanın başındadır
        s = line.strip()
        if s.startswith("Kaynaklar:"):
            in_sources = True
            continue
        m = _CHECKED_RE.match(s)
        if m:
            try:
                checked = date.fromisoformat(m.group(1))
            except ValueError:
                checked = None
            in_sources = False
            continue
        if in_sources:
            m = _SOURCE_RE.match(s)
            if m:
                sources.append(Source(m.group("name").strip(), m.group("url")))
            elif s:
                in_sources = False
    return Doc(path.stem, title, text, tuple(sources), checked)


@lru_cache(maxsize=1)
def load_docs() -> tuple[Doc, ...]:
    return tuple(_parse(p) for p in sorted(KNOWLEDGE_DIR.glob("*.md")))


def docs_by_name() -> dict[str, Doc]:
    return {d.name: d for d in load_docs()}


def knowledge_text() -> str:
    return "\n\n".join(f'<belge ad="{d.name}">\n{d.text}\n</belge>' for d in load_docs())


def last_checked() -> date | None:
    """Resmi kaynaklı belgelerin en eski kontrol tarihi (bilinmiyorsa None)."""
    dates = [d.checked for d in load_docs() if d.official]
    if not dates or any(x is None for x in dates):
        return None
    return min(dates)


def sources_for(names: list[str]) -> list[dict]:
    """Model tarafından bildirilen belge adlarını gerçek kaynak kartlarına çevirir.
    Bilinmeyen adlar yok sayılır; URL'ler yalnızca bilgi paketinden gelir."""
    index = docs_by_name()
    out: list[dict] = []
    seen: set[str] = set()
    for n in names:
        doc = index.get(n.strip())
        if not doc or doc.name in seen:
            continue
        seen.add(doc.name)
        out.append({
            "doc": doc.name,
            "title": doc.title,
            "official": doc.official,
            "checked": doc.checked.isoformat() if doc.checked else None,
            "links": [{"name": s.name, "url": s.url} for s in doc.sources],
        })
    return out


URL_RE = re.compile(r"https?://[^\s<>()\[\]\"'|,`]+")


def norm_url(u: str) -> str:
    return u.rstrip(".,;:!?*_").rstrip("/").lower()


@lru_cache(maxsize=1)
def known_urls() -> frozenset[str]:
    """Bilgi paketinde birebir geçen tüm URL'ler."""
    return frozenset(norm_url(u) for d in load_docs() for u in URL_RE.findall(d.text))


@lru_cache(maxsize=1)
def known_hosts() -> tuple[str, ...]:
    """Bilgi paketindeki bağlantıların alan adları (arayüz bunların dışını 'doğrulanmamış' sayar)."""
    from urllib.parse import urlsplit
    return tuple(sorted({urlsplit(u).hostname for u in known_urls() if urlsplit(u).hostname}))


def unverified_urls(text: str) -> list[str]:
    """Metindeki, bilgi paketinde geçmeyen URL'ler (model uydurmuş olabilir)."""
    known = known_urls()
    out: list[str] = []
    for u in URL_RE.findall(text):
        u = u.rstrip(".,;:!?*_")
        if norm_url(u) not in known and u not in out:
            out.append(u)
    return out


def summary() -> list[dict]:
    return [
        {
            "name": d.name,
            "title": d.title,
            "chars": len(d.text),
            "official": d.official,
            "checked": d.checked.isoformat() if d.checked else None,
        }
        for d in load_docs()
    ]
