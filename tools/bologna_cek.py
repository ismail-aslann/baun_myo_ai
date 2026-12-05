"""Balıkesir Üniversitesi Bologna Bilgi Paketi'nden (obs.balikesir.edu.tr) Balıkesir MYO
programlarının bilgilerini çekip knowledge/programlar/*.md dosyalarına yazar.

Kullanım:  python tools/bologna_cek.py
Bilgi paketini güncellemek için ara ara yeniden çalıştırın (dosyaların üzerine yazar).
"""
from __future__ import annotations

import re
import sys
import time
from datetime import date
from html.parser import HTMLParser
from pathlib import Path

import httpx

BASE = "https://obs.balikesir.edu.tr/oibs/bologna/"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "knowledge" / "programlar"
TODAY = date.today().isoformat()

# Güncel (öğrenci alan) 20 program: gündüz öğretimi Bologna kimlikleri.
# İkinci öğretimin (İ.Ö) müfredatı gündüzle aynıdır; ayrıca listelenmez.
PROGRAMS = [
    ("bilgisayar-programciligi", "Bilgisayar Programcılığı", "4810", "4811"),
    ("buro-yonetimi", "Büro Yönetimi ve Yönetici Asistanlığı", "4812", "4813"),
    ("cocuk-gelisimi", "Çocuk Gelişimi", "14494", "4814"),
    ("elektrik", "Elektrik", "4816", None),
    ("elektronik-haberlesme", "Elektronik Haberleşme Teknolojisi", "4818", None),
    ("elektronik-teknolojisi", "Elektronik Teknolojisi", "4820", None),
    ("geleneksel-el-sanatlari", "Geleneksel El Sanatları", "4815", "4815"),
    ("grafik-tasarimi", "Grafik Tasarımı", "14495", "4824"),
    ("iklimlendirme-sogutma", "İklimlendirme ve Soğutma Teknolojisi", "4825", None),
    ("insaat-teknolojisi", "İnşaat Teknolojisi", "4827", "4828"),
    ("isletme-yonetimi", "İşletme Yönetimi", "4829", "4830"),
    ("kontrol-otomasyon", "Kontrol ve Otomasyon Teknolojisi", "4822", None),
    ("madencilik-teknolojisi", "Madencilik Teknolojisi", "14656", None),
    ("makine", "Makine", "4832", None),
    ("muhasebe-vergi", "Muhasebe ve Vergi Uygulamaları", "4834", "4835"),
    ("otomotiv-teknolojisi", "Otomotiv Teknolojisi", "5058", None),
    ("pazarlama", "Pazarlama", "4837", "4838"),
    ("tekstil-teknolojisi", "Tekstil Teknolojisi", "14496", "4839"),
    ("turizm-otel", "Turizm ve Otel İşletmeciliği", "4840", "4841"),
    ("yapay-zeka-operatorlugu", "Yapay Zekâ Operatörlüğü", "15333", None),
]

# Üniversite geneli sayfalar (Bologna "Öğrenciler İçin" bölümü)
CAMPUS_PAGES = [
    (301, "Kampüs"), (302, "Yemek"), (309, "Konaklama (yurtlar)"), (308, "Yaşam Masrafları"),
    (303, "Sağlık Hizmetleri"), (304, "Spor ve Sosyal Yaşam"), (305, "Öğrenci Kulüpleri"),
    (311, "Engelli Öğrenci Hizmetleri"), (312, "Sigorta"), (317, "Öğrenim Hizmetleri"),
    (316, "Öğrenci İşleri Daire Başkanlığı"), (306, "Stajlar"), (314, "Dil Dersleri"), (300, "Şehir Hakkında"),
]


class Cells(HTMLParser):
    """Sayfadaki metni hücre/blok sınırlarında satırlara bölerek çıkarır."""
    BLOCK = {"td", "th", "tr", "p", "div", "br", "li", "h1", "h2", "h3", "h4", "h5", "span", "table"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.lines: list[str] = []
        self.buf: list[str] = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "select", "option"):
            self.skip += 1
        if tag in self.BLOCK:
            self.flush()

    def handle_endtag(self, tag):
        if tag in ("script", "style", "select", "option"):
            self.skip = max(0, self.skip - 1)
        if tag in self.BLOCK:
            self.flush()

    def handle_data(self, data):
        if not self.skip:
            self.buf.append(data)

    def flush(self):
        t = re.sub(r"\s+", " ", "".join(self.buf)).strip()
        if t:
            self.lines.append(t)
        self.buf = []


def lines_of(client: httpx.Client, path: str) -> list[str]:
    for attempt in range(3):
        try:
            r = client.get(BASE + path, timeout=30)
            r.raise_for_status()
            p = Cells()
            p.feed(r.text)
            p.flush()
            return p.lines
        except Exception as e:  # noqa: BLE001
            if attempt == 2:
                print("  ! okunamadı:", path, e, file=sys.stderr)
                return []
            time.sleep(2)
    return []


def text_of(client, path, drop_first=1) -> str:
    ls = lines_of(client, path)
    return "\n".join(ls[drop_first:]).strip()


CODE = re.compile(r"^[A-ZÇĞİÖŞÜ]{2,}[0-9A-Z]*\d{3,4}[A-Z]?$|^SECMES\d+YY$")
TUL = re.compile(r"^(\d+\+\d+\+\d+|-)$")


def parse_courses(ls: list[str]) -> tuple[str, list[tuple[str, list[dict]]]]:
    """Ders listesini yarıyıllara göre ayırır. İlk (en güncel) müfredat alınır."""
    curriculum = ""
    for x in ls:
        m = re.search(r"\((.+Müfredatı)\)", x)
        if m:
            curriculum = m.group(1)
            break
    semesters: list[tuple[str, list[dict]]] = []
    cur: list[dict] | None = None
    in_pool = False
    seen_sem: set[str] = set()
    i = 0
    while i < len(ls):
        x = ls[i]
        m = re.match(r"^(\d+)\.Yarıyıl Ders Planı$", x)
        if m:
            if m.group(1) in seen_sem:  # ikinci (eski) müfredat başladı: dur
                break
            seen_sem.add(m.group(1))
            cur = []
            semesters.append((f"{m.group(1)}. yarıyıl", cur))
            in_pool = False
            i += 1
            continue
        if cur is not None and x.startswith("Toplam AKTS"):
            in_pool = False
            i += 1
            continue
        if cur is not None and CODE.match(x) and i + 4 < len(ls) and TUL.match(ls[i + 2]):
            code, name, tul, kind = x, ls[i + 1], ls[i + 2], ls[i + 3]
            akts = ls[i + 4] if re.fullmatch(r"\d+", ls[i + 4]) else "?"
            if code.startswith("SECMES"):
                cur.append({"pool_header": True, "akts": akts})
                in_pool = True
            else:
                cur.append({"code": code, "name": name, "tul": tul, "kind": kind, "akts": akts, "pool": in_pool})
            i += 5
            continue
        i += 1
    return curriculum, semesters


def field(ls: list[str], label: str) -> str:
    for i, x in enumerate(ls):
        if x == label and i + 1 < len(ls):
            nxt = ls[i + 1]
            return "" if nxt in ("Dili", "Süresi (Yıl)", "Azami Süresi (Yıl)", "Kontenjanı", "Staj Durumu",
                                  "Mezuniyet Unvanı", "ÖSYM Tipi", "Program İçeriği") else nxt
    return ""


def clip(s: str, n: int) -> str:
    s = re.sub(r"\s+", " ", s).strip()
    return s if len(s) <= n else s[: n].rsplit(" ", 1)[0] + "…"



# ÖİDB 2026 YKS taban puanları (ön lisans, TYT) – kaynak PDF: https://baunwebapi.balikesir.edu.tr/uploads/1790937301812.pdf
TABAN_2026 = {'bilgisayar-programciligi': ('328,084', '569.170'), 'buro-yonetimi': ('314,504', '690.689'), 'cocuk-gelisimi': ('323,032', '611.919'), 'elektrik': ('326,266', '584.055'), 'elektronik-haberlesme': ('295,672', '893.493'), 'elektronik-teknolojisi': ('310,484', '730.539'), 'grafik-tasarimi': ('309,006', '745.568'), 'iklimlendirme-sogutma': ('288,330', '981.411'), 'insaat-teknolojisi': ('303,213', '807.632'), 'isletme-yonetimi': ('301,791', '823.476'), 'kontrol-otomasyon': ('316,511', '671.407'), 'madencilik-teknolojisi': ('285,621', '1.015.304'), 'makine': ('319,145', '646.809'), 'muhasebe-vergi': ('310,932', '726.087'), 'otomotiv-teknolojisi': ('312,297', '712.391'), 'pazarlama': ('286,577', '1.003.216'), 'tekstil-teknolojisi': ('275,752', '1.142.219'), 'turizm-otel': ('296,244', '886.787'), 'yapay-zeka-operatorlugu': ('330,192', '552.021')}


def taban_line(slug):
    if slug in TABAN_2026:
        p, s = TABAN_2026[slug]
        return (f"- 2026 YKS taban puanı (TYT, en küçük puan): {p}; başarı sırası: {s} "
                "(kaynak: 14_akademik_takvim_taban_puan_gecisler). Kontenjan Bologna'da yazmıyor; "
                "ÖSYM kılavuzu / YÖK Atlas'a (yokatlas.yok.gov.tr) bakılmalı.")
    return ("- 2026 YKS taban puanı: ÖİDB'nin 2026 taban puan listesinde bu program yer almıyor. "
            "Kontenjan Bologna'da yazmıyor; ÖSYM kılavuzu / YÖK Atlas'a (yokatlas.yok.gov.tr) bakılmalı.")


def program_md(client, slug, name, sunit, io_sunit) -> str:
    q = f"lang=tr&curSunit={sunit}"
    about = lines_of(client, f"progAbout.aspx?{q}")
    officials = lines_of(client, f"progOfficials.aspx?{q}")
    grad = text_of(client, f"progGraduationReq.aspx?{q}")
    access = text_of(client, f"progAccessFurhterStudies.aspx?{q}")
    occ = text_of(client, f"progOccupationalProf.aspx?{q}")
    curriculum, sems = parse_courses(lines_of(client, f"progCourses.aspx?{q}"))

    content = ""
    for k, x in enumerate(about):
        if x == "Program İçeriği":
            rest = about[k + 1:]
            stop = next((j for j, y in enumerate(rest) if y in ("Bölüm Başkanı", "Program Başkanı", "Bölüm AKTS(ECTS) Koordinatörü")), len(rest))
            content = " ".join(rest[:stop])
            break
    off_pairs = []
    for k in range(0, len(officials) - 1, 2):
        off_pairs.append(f"- {officials[k]}: {officials[k + 1]}")

    url = f"{BASE}index.aspx?lang=tr&curOp=showPac&curUnit=06&curSunit={sunit}"
    out = [f"# Program: {name}", "",
           "Kaynaklar:",
           f"- {name} – Bologna Bilgi Paketi: {url}",
           f"Son kontrol: {TODAY}",
           "",
           f"Balıkesir Meslek Yüksekokulu (Balıkesir MYO) {name} ön lisans programı. "
           f"Anahtar kelimeler: {name}, {slug.replace('-', ' ')}.",
           "",
           "## Genel bilgiler"]
    for label, key in [("Süre", "Süresi (Yıl)"), ("Azami süre", "Azami Süresi (Yıl)"), ("Öğretim dili", "Dili"),
                       ("Kontenjan", "Kontenjanı"), ("Staj", "Staj Durumu"), ("Mezuniyet unvanı", "Mezuniyet Unvanı"),
                       ("Puan türü (ÖSYM)", "ÖSYM Tipi")]:
        v = field(about, key)
        if v:
            out.append(f"- {label}: {v}{' yıl' if key.startswith(('Süresi', 'Azami')) else ''}")
    if not field(about, "Kontenjanı"):
        out.append(taban_line(slug))
    if io_sunit and io_sunit != sunit:
        out.append("- İkinci öğretim (İ.Ö, gece) de vardır; müfredatı aynıdır.")
    elif io_sunit == sunit:
        out.append("- Bu program yalnızca ikinci öğretim (İ.Ö) olarak listelenir.")
    if content:
        out += ["", "## Program hakkında", clip(content, 900)]
    if off_pairs:
        out += ["", "## Program yetkilileri"] + off_pairs
    if grad:
        out += ["", "## Mezuniyet koşulları", clip(grad.replace("Mezuniyet Koşulları", ""), 500)]
    if access:
        out += ["", "## Üst öğrenime geçiş (DGS)", clip(access.replace("Üst Kademeye Geçiş", ""), 500)]
    if occ:
        out += ["", "## İstihdam olanakları", clip(occ.replace("İstihdam Olanakları", ""), 600)]
    if sems:
        out += ["", f"## Dersler ({curriculum or 'güncel müfredat'})",
                "Biçim: Kod – Ders adı (Teori+Uygulama+Lab saat, AKTS). Z = zorunlu, S = seçmeli."]
        for title, rows in sems:
            out.append(f"### {title}")
            for r in rows:
                if r.get("pool_header"):
                    out.append(f"- Seçmeli ders havuzu (bu yarıyılda toplam {r['akts']} AKTS seçilir):")
                    continue
                kind = "S" if r["kind"].startswith("Seç") else "Z"
                indent = "  " if r["pool"] else ""
                out.append(f"{indent}- {r['code']} – {r['name']} ({r['tul']}, {r['akts']} AKTS, {kind})")
    return "\n".join(out) + "\n"


def campus_md(client) -> str:
    out = ["# Kampüs ve Öğrenci Yaşamı (Balıkesir Üniversitesi geneli)", "",
           "Kaynaklar:"]
    for pid, title in CAMPUS_PAGES:
        out.append(f"- {title} – Bologna: {BASE}dynConPage.aspx?curPageId={pid}&lang=tr")
    out += [f"Son kontrol: {TODAY}", "",
            "Bu bilgiler üniversitenin Bologna Bilgi Paketi'ndeki genel öğrenci sayfalarından alınmıştır; "
            "ücret ve tarihler değişebilir, güncel duyuruları takip edin."]
    for pid, title in CAMPUS_PAGES:
        t = text_of(client, f"dynConPage.aspx?curPageId={pid}&lang=tr", drop_first=0)
        t = clip(t, 1800)
        if t:
            out += ["", f"## {title}", t]
    return "\n".join(out) + "\n"


def index_md(rows) -> str:
    out = ["# Programlar dizini (ders listeleri ve program yetkilileri)", "",
           "Kaynaklar:",
           f"- Bologna Bilgi Paketi – Ön Lisans programları: {BASE}unitSelection.aspx?type=myo&lang=tr",
           f"Son kontrol: {TODAY}", "",
           "Her programın ayrıntılı dosyası (dersler, bölüm başkanı, mezuniyet koşulları, DGS, istihdam) ayrıca yüklüdür.",
           "Bir program sorulduğunda o programın dosyasındaki bilgiyi kullan.",
           "Not: Bologna'daki unvanlar gecikmeli güncellenebilir; bir kişinin güncel unvanı için akademik kadro dosyasını esas al "
           "(ör. Hakan ÇITAK Ekim 2026'dan beri Prof. Dr.).",
           "Yapay Zekâ Operatörlüğü, Elektronik Teknolojisi, Elektronik Haberleşme ve Kontrol ve Otomasyon programlarının bölüm başkanı aynı kişidir "
           "(Dr. Öğr. Üyesi Batın DEMİRCAN, Elektronik ve Otomasyon Bölümü).", ""]
    for slug, name, head, dgs in rows:
        line = f"- {name}: bölüm başkanı {head or 'belirtilmemiş'}"
        if dgs:
            line += f". DGS ile geçiş: {dgs}"
        out.append(line)
    return "\n".join(out) + "\n"


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    rows = []
    with httpx.Client(headers={"User-Agent": "BAUN-MYO-Asistan-bilgi-paketi/1.0"}, follow_redirects=True) as c:
        for slug, name, sunit, io in PROGRAMS:
            print("program:", name)
            md = program_md(c, slug, name, sunit, io)
            (OUT / f"{slug}.md").write_text(md, encoding="utf-8")
            head = ""
            m = re.search(r"- Bölüm Başkanı: (.+)", md)
            if m:
                head = m.group(1).strip()
            dgs = ""
            m2 = re.search(r"## Üst öğrenime geçiş \(DGS\)\n(.+)", md)
            if m2:
                dgs = clip(m2.group(1), 260)
            rows.append((slug, name, head, dgs))
            time.sleep(0.5)
        print("kampüs sayfaları")
        (ROOT / "knowledge" / "10_kampus_ve_ogrenci_yasami.md").write_text(campus_md(c), encoding="utf-8")
    (ROOT / "knowledge" / "11_programlar_dizini.md").write_text(index_md(rows), encoding="utf-8")
    print("bitti")


if __name__ == "__main__":
    main()
