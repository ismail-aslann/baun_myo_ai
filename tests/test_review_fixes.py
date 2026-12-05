"""Sonnet denetiminde bulunan sorunlar için regresyon testleri."""
import json
from itertools import combinations

import pytest
from fastapi.testclient import TestClient

import main
from backend import ai_engine
from backend.knowledge import unverified_urls


@pytest.fixture
def client():
    main._hits.clear()
    return TestClient(main.app)


def _events(body: str):
    out = []
    for block in body.split("\n\n"):
        if block.startswith("data: "):
            p = block[6:]
            out.append(p if p == "[DONE]" else json.loads(p))
    return out


def _run(chunks):
    f = ai_engine.SourceTagFilter()
    return "".join(f.feed(c) for c in chunks) + f.finish(), f.names


# ---------- etiket filtresi ----------
def test_tag_split_at_every_position():
    text = "Cevap [ok] burada.\n[[KAYNAKLAR: 02_yonetim, 08_iletisim]]"
    for i, j in combinations(range(1, len(text)), 2):
        visible, names = _run([text[:i], text[i:j], text[j:]])
        assert visible.strip() == "Cevap [ok] burada.", (i, j)
        assert names == ["02_yonetim", "08_iletisim"], (i, j)


def test_literal_double_brackets_stream_immediately():
    f = ai_engine.SourceTagFilter()
    first = f.feed("kod: a[[0]] = 1 ve devam")
    assert first == "kod: a[[0]] = 1 ve devam"  # bekletilmeden akar
    assert f.finish() == ""


def test_unterminated_and_multiple_tags_never_leak():
    v, n = _run(["x\n[[kaynaklar: 02_yonetim"])
    assert "KAYNAK" not in v.upper() and n == []
    v, n = _run(["a [[KAYNAKLAR: 02_yonetim]] b [[KAYNAKLAR: 08_iletisim]]"])
    assert "KAYNAK" not in v.upper() and n == ["02_yonetim", "08_iletisim"]


def test_tag_names_are_normalised():
    _, n = _run(["ok [[KAYNAKLAR: `02_yonetim.md`, '08_iletisim', -]]"])
    assert n == ["02_yonetim", "08_iletisim"]


# ---------- uydurma bağlantılar ----------
def test_unverified_urls():
    text = ("Bkz. https://balikesirmyo.balikesir.edu.tr/yonetim. ve "
            "[form](https://baunwebapi.balikesir.edu.tr/uploads/1741087251079.pdf) ve "
            "https://balikesirmyo.balikesir.edu.tr/uydurma-sayfa")
    assert unverified_urls(text) == ["https://balikesirmyo.balikesir.edu.tr/uydurma-sayfa"]


def test_stream_reports_unverified_urls(client, monkeypatch):
    monkeypatch.setattr(ai_engine, "stream_ai_response",
                        lambda m, h: iter(["Şuraya bak: https://ornek.com/x ", "[[KAYNAKLAR: 08_iletisim]]"]))
    ev = _events(client.post("/api/chat", json={"message": "a"}).text)
    meta = next(e for e in ev if isinstance(e, dict) and "sources" in e)
    assert meta["unverified"] == ["https://ornek.com/x"]
    assert [s["doc"] for s in meta["sources"]] == ["08_iletisim"]


# ---------- hız sınırı ve geri bildirim ----------
def test_spoofed_forwarded_for_ignored_without_proxy(client, monkeypatch):
    monkeypatch.setattr(main, "TRUST_PROXY", False)
    monkeypatch.setattr(main, "RATE_LIMIT", 2)
    monkeypatch.setattr(ai_engine, "stream_ai_response", lambda m, h: iter(["ok"]))
    codes = [client.post("/api/chat", json={"message": "a"}, headers={"x-forwarded-for": f"1.2.3.{i}"}).status_code
             for i in range(3)]
    assert codes == [200, 200, 429]


def test_trusted_proxy_uses_last_hop(client, monkeypatch):
    monkeypatch.setattr(main, "TRUST_PROXY", True)
    monkeypatch.setattr(main, "RATE_LIMIT", 1)
    monkeypatch.setattr(ai_engine, "stream_ai_response", lambda m, h: iter(["ok"]))
    # İstemci baştaki değeri değiştirse de vekilin eklediği son değer aynı kalır.
    a = client.post("/api/chat", json={"message": "a"}, headers={"x-forwarded-for": "9.9.9.1, 5.5.5.5"})
    b = client.post("/api/chat", json={"message": "a"}, headers={"x-forwarded-for": "9.9.9.2, 5.5.5.5"})
    assert (a.status_code, b.status_code) == (200, 429)


def test_feedback_size_cap_and_required_answer(client, monkeypatch, tmp_path):
    f = tmp_path / "fb.jsonl"
    monkeypatch.setattr(main, "FEEDBACK_FILE", f)
    monkeypatch.setattr(main, "FEEDBACK_MAX_BYTES", 10)
    assert client.post("/api/feedback", json={"rating": "up", "answer": ""}).status_code == 422
    assert client.post("/api/feedback", json={"rating": "up", "answer": "x"}).status_code == 200
    assert client.post("/api/feedback", json={"rating": "up", "answer": "x"}).status_code == 507


# ---------- güvenlik başlıkları ----------
def test_security_headers(client):
    r = client.get("/")
    csp = r.headers["content-security-policy"]
    assert "script-src 'self' https://cdnjs.cloudflare.com" in csp and "'unsafe-inline'" not in csp.split("script-src")[1].split(";")[0]
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "<script>" not in r.text  # satır içi betik yok (CSP ile uyumlu)
    assert r.text.count('integrity="sha384-') == 2
