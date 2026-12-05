"""Bilgi paketi testleri: program dosyaları, belge seçimi, yönetmelik özeti."""
from backend import ai_engine
from backend.knowledge import core_docs, docs_by_name, known_hosts, load_docs, select_docs


def _progs(docs):
    return [d.program for d in docs if d.program]


def test_twenty_program_files_loaded_with_courses():
    progs = [d for d in load_docs() if d.program]
    assert len(progs) == 20
    for d in progs:
        assert d.sources and d.checked, d.name
        assert "## Dersler" in d.text and "AKTS" in d.text, d.name


def test_core_docs_always_included_programs_only_when_asked():
    general = select_docs("Bütünleme sınavı var mı?")
    assert _progs(general) == []
    assert len(general) == len(core_docs())
    assert _progs(select_docs("Yapay Zekâ Operatörlüğü programında hangi dersler var?")) == ["yapay-zeka-operatorlugu"]
    assert _progs(select_docs("YZO 3. dönem dersleri")) == ["yapay-zeka-operatorlugu"]
    assert _progs(select_docs("Bilgisayar Programcılığı dersleri")) == ["bilgisayar-programciligi"]


def test_follow_up_uses_history_program():
    hist = [{"role": "user", "content": "Turizm ve Otel İşletmeciliği dersleri neler?"},
            {"role": "assistant", "content": "..."}]
    assert _progs(select_docs("peki 4. yarıyılda?", hist)) == ["turizm-otel"]


def test_machine_learning_does_not_pull_makine_program():
    assert "makine" not in _progs(select_docs("Makine öğrenmesi dersi var mı?"))


def test_at_most_three_programs():
    q = "elektrik, muhasebe, pazarlama, tekstil ve turizm programlarını karşılaştır"
    assert len(_progs(select_docs(q))) == 3


def test_regulation_summary_present():
    t = docs_by_name()["12_egitim_ogretim_sinav_yonetmeligi"].text
    for must in ["%30", "%20", "%60", "AA", "FF", "tek ders", "Bütünleme", "120 AKTS", "azami süresi 4 yıl"]:
        assert must.lower() in t.lower(), must


def test_campus_and_services_sources_fully_parsed():
    # başlık bloğu 15 satırdan uzun olan dosyaların tüm kaynakları ve tarihi okunmalı
    d = docs_by_name()["10_kampus_ve_ogrenci_yasami"]
    assert len(d.sources) == 14 and d.checked
    d = docs_by_name()["13_ogrenci_hizmetleri_burs_yemek_yurt"]
    assert len(d.sources) == 12 and d.checked


def test_prompt_contains_selected_program_only():
    p = ai_engine.system_prompt(select_docs("YZO dersleri"))
    assert "program-yapay-zeka-operatorlugu" in p and "program-turizm-otel" not in p


def test_new_official_hosts_known_for_link_check():
    hosts = known_hosts()
    for h in ["obs.balikesir.edu.tr", "www.mevzuat.gov.tr", "sks.balikesir.edu.tr", "oidb.balikesir.edu.tr"]:
        assert h in hosts, h


def test_calendar_scores_and_transfers_present():
    d = docs_by_name()["14_akademik_takvim_taban_puan_gecisler"]
    assert len(d.sources) == 8 and d.checked
    t = d.text
    for must in ["04-15 Ocak 2027", "25-29 Ocak 2027", "08 Şubat – 09 Haziran 2027", "330,192",
                 "Halk Bankası", "2,60", "%30", "Yapay Zekâ Laboratuvarı"]:
        assert must in t, must
    # bu belge çekirdek belgedir: her soruda modele gider
    assert d in core_docs()


def test_program_files_carry_2026_base_score():
    d = docs_by_name()
    assert "330,192" in d["program-yapay-zeka-operatorlugu"].text
    for doc in d.values():
        if doc.program:
            assert "Bologna sayfasında yazmıyor; güncel değerler" not in doc.text, doc.name
            assert "2026 YKS taban puanı" in doc.text, doc.name
