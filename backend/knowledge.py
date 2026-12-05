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
    program: str | None = None  # program dosyasıysa kısa adı (ör. "yapay-zeka-operatorlugu")

    @property
    def official(self) -> bool:
        return bool(self.sources)


def _parse(path: Path, program: str | None = None) -> Doc:
    text = path.read_text(encoding="utf-8").strip()
    lines = text.splitlines()
    title = (lines[0].lstrip("# ").strip() if lines else "") or path.stem
    sources: list[Source] = []
    checked: date | None = None
    in_sources = False
    for line in lines[1:40]:  # başlık bloğu dosyanın başındadır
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
    name = f"program-{path.stem}" if program else path.stem
    return Doc(name, title, text, tuple(sources), checked, program)


@lru_cache(maxsize=1)
def load_docs() -> tuple[Doc, ...]:
    core = [_parse(p) for p in sorted(KNOWLEDGE_DIR.glob("*.md"))]
    progs = [_parse(p, p.stem) for p in sorted((KNOWLEDGE_DIR / "programlar").glob("*.md"))]
    return tuple(core + progs)


def core_docs() -> tuple[Doc, ...]:
    return tuple(d for d in load_docs() if not d.program)


# Program dosyalarını seçmek için anahtar kelimeler (Türkçe karakterler sadeleştirilmiş, küçük harf)
PROGRAM_KEYWORDS: dict[str, tuple[str, ...]] = {
    "bilgisayar-programciligi": ("bilgisayar programci", "programcilik", "bilgisayar teknoloji"),
    "buro-yonetimi": ("buro", "yonetici asistan", "sekreterlik"),
    "cocuk-gelisimi": ("cocuk gelisim", "cocuk bakimi"),
    "elektrik": ("elektrik",),
    "elektronik-haberlesme": ("haberlesme",),
    "elektronik-teknolojisi": ("elektronik teknoloji", "elektronik ve otomasyon"),
    "geleneksel-el-sanatlari": ("el sanat",),
    "grafik-tasarimi": ("grafik", "tasarim bolum"),
    "iklimlendirme-sogutma": ("iklimlendirme", "sogutma"),
    "insaat-teknolojisi": ("insaat",),
    "isletme-yonetimi": ("isletme yonetimi", "yonetim ve organizasyon"),
    "kontrol-otomasyon": ("kontrol ve otomasyon", "otomasyon teknoloji", "kontrol otomasyon"),
    "madencilik-teknolojisi": ("maden",),
    "makine": ("makine program", "makine bolum", "makine ve metal", "makine teknik", "makine ders"),
    "muhasebe-vergi": ("muhasebe", "vergi uygulama"),
    "otomotiv-teknolojisi": ("otomotiv", "motorlu arac"),
    "pazarlama": ("pazarlama", "reklamcilik"),
    "tekstil-teknolojisi": ("tekstil", "giyim"),
    "turizm-otel": ("turizm", "otel", "lokanta"),
    "yapay-zeka-operatorlugu": ("yapay zeka", "yapay zek", "yzo", "operatorlug"),
}
_TR = str.maketrans("çğıöşüâîûÇĞİÖŞÜÂÎÛI", "cgiosuaiucgiosuaiui")


def normalize(text: str) -> str:
    return text.translate(_TR).lower()


def select_docs(message: str, history: list[dict] | None = None, max_programs: int = 3) -> tuple[Doc, ...]:
    """Çekirdek belgeler + soruda (yoksa son mesajlarda) adı geçen programların dosyaları.

    Son kullanıcı mesajında program geçmiyorsa ("peki 2. sınıfta?") son birkaç mesajdaki
    program bağlamı kullanılır.
    """
    progs = {d.program: d for d in load_docs() if d.program}
    picked: list[str] = []

    def scan(text: str) -> None:
        t = normalize(text)
        for slug, keys in PROGRAM_KEYWORDS.items():
            if slug in progs and slug not in picked and any(k in t for k in keys):
                picked.append(slug)

    scan(message)
    if not picked and history:
        for h in reversed(history[-4:]):
            scan(str(h.get("content", ""))[:2000])
            if picked:
                break
    return core_docs() + tuple(progs[s] for s in picked[:max_programs])


def docs_by_name() -> dict[str, Doc]:
    return {d.name: d for d in load_docs()}


def knowledge_text(docs: tuple[Doc, ...] | None = None) -> str:
    docs = load_docs() if docs is None else docs
    return "\n\n".join(f'<belge ad="{d.name}">\n{d.text}\n</belge>' for d in docs)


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
