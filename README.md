# BAÜN MYO Asistan

Balıkesir Üniversitesi Balıkesir Meslek Yüksekokulu için yapay zekâ destekli soru-cevap asistanı.
Balıkesir MYO Yapay Zekâ Operatörlüğü öğrencilerinin ekip projesidir; resmi bir okul hizmeti değildir.

- Backend: FastAPI (Python), model çağrısı OpenRouter üzerinden (varsayılan: `google/gemini-2.5-flash-lite`)
- Frontend: Tek sayfa HTML/CSS/JS, canlı akışlı yanıt, Markdown, karanlık mod, mobil uyumlu
- Bilgi paketi: `knowledge/` klasöründeki Markdown dosyaları (okulun resmi sitesinden derlendi)

## Kurulum

```bash
python -m venv .venv
# Windows: .venv\Scripts\activate   |  macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
copy .env.example .env      # macOS/Linux: cp .env.example .env
```

`.env` içine OpenRouter anahtarını yazın (https://openrouter.ai/keys):

```
OPENROUTER_API_KEY=sk-or-...
```

Çalıştırma:

```bash
uvicorn main:app --reload --no-proxy-headers
```

Tarayıcıda http://127.0.0.1:8000 adresini açın.

> **Anahtarları asla koda veya repoya yazmayın.** `.env` dosyası `.gitignore` içindedir.

## Güvenlik

- **Bağlantı ve kaynaklar:** Kaynak kartları yalnızca `knowledge/` dosyalarındaki bağlantılardan üretilir. Model cevabında bilgi paketindeki alan adları dışına giden, `https` olmayan ya da pakette geçmeyen bağlantılar tıklanamaz hale getirilir ve "doğrulanmamış" olarak işaretlenir.
- **Kaynak etiketi:** Kullanıcının yazdığı `[[KAYNAKLAR: ...]]` etiketi modele gitmeden önce bozulur.
- **Model çıktısı:** Model çıktısı DOMPurify ile temizlenir. Ayrıca sıkı bir CSP satır içi betikleri engeller; CDN dosyaları SRI ile doğrulanır.
- **İstek sınırları:** Gövde en fazla 512 KB olabilir. Geçmiş en fazla 60 mesaj alır, her mesaj en fazla 8000 karakter olabilir ve yalnızca `user`/`assistant` rolleri kabul edilir. Tek bir cevap en fazla `MAX_TOKENS` (1500) uzunluğunda olabilir.
- **Hız sınırları:** Sohbet IP başına dakikada 15 istekle sınırlıdır. Geri bildirim IP başına 30 ve genel olarak 120 istek/dakika ile sınırlıdır. Geri bildirim dosyası en fazla 5 MB olabilir.
- **Kapalı sayfalar:** `/docs`, `/redoc` ve `/openapi.json` kapalıdır. Hatalarda iç ayrıntı gösterilmez.
- **Render ayarı:** Render'da `TRUST_PROXY=1` kullanılır; uvicorn `--no-proxy-headers` ile çalışır ve gerçek istemci IP'si `X-Forwarded-For` listesinin son değerinden alınır.
- **Geri bildirim ve kişisel veri:** Geri bildirim kaydı (`data/feedback.jsonl`) IP tutmaz, ancak kullanıcının sorusunu saklar.
- **Bilinen risk:** Eski API anahtarları bu reponun git geçmişinde duruyor. İptal edilmeleri gerekir.

Testler: `python -m pytest -q tests`

## Bilgi paketini güncellemek

`knowledge/` klasöründeki her `.md` dosyası sırayla okunup modele kaynak olarak verilir.

| Dosya | İçerik |
|---|---|
| `01_genel_bilgiler.md` | Okul tanıtımı, tarihçe, misyon-vizyon |
| `02_yonetim.md` | Müdür, yardımcılar, yönetim kurulu, öğrenci temsilcisi |
| `03_bolumler_ve_programlar.md` | 16 bölüm, 20 program, bölüm siteleri, akreditasyon |
| `04_akademik_kadro.md` | Bölümlere göre akademisyenler, dahili numaralar, e-postalar |
| `05_idari_kadro.md` | İdari personel |
| `06_staj_ve_3arti1.md` | 3+1 işletmede mesleki eğitim, staj belgeleri |
| `07_ogrenci_islemleri.md` | Belge alma, sınav kuralları, SSS, faydalı bağlantılar |
| `08_iletisim.md` | Adres, telefon, e-posta |
| `09_ozel_yanitlar.md` | Ekibin hazır yanıtları |

Yeni bilgi eklemek için ilgili dosyayı düzenleyin ya da yeni bir `10_...md` dosyası ekleyin, ardından sunucuyu yeniden başlatın.
Her dosyanın başına kaynak sayfayı ve kontrol tarihini yazın.

## API

- `GET /api/health`: durum, model adı, anahtarın tanımlı olup olmadığı, yüklü bilgi dosyaları
- `POST /api/chat`: `{"message": "...", "history": [...]}`; yanıt Server-Sent Events olarak parça parça gelir
- `POST /chat`: aynı istek, tek parça JSON yanıt (`{"response": "..."}`)

## Yayınlama (Render)

Repo kökündeki `render.yaml` hazırdır. Render'da "New > Blueprint" ile repoyu seçin ve `OPENROUTER_API_KEY` değerini ortam değişkeni olarak girin.
