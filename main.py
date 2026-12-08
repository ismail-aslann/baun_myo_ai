import json
import os
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timezone
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from openai import RateLimitError
from pydantic import BaseModel, Field, field_validator

from backend import ai_engine
from backend.knowledge import known_hosts, last_checked, sources_for, summary, unverified_urls

BASE_DIR = Path(__file__).resolve().parent
FRONTEND = BASE_DIR / "frontend"
FEEDBACK_FILE = Path(os.getenv("FEEDBACK_FILE", BASE_DIR / "data" / "feedback.jsonl"))

RATE_LIMIT = int(os.getenv("RATE_LIMIT_PER_MIN", "15"))
# Yalnızca güvenilir bir ters vekil (ör. Render) arkasında açın; aksi halde X-Forwarded-For sahte olabilir.
TRUST_PROXY = os.getenv("TRUST_PROXY", "0") == "1"
FEEDBACK_MAX_BYTES = int(os.getenv("FEEDBACK_MAX_BYTES", str(5 * 1024 * 1024)))
# Tek isteğin gövde sınırı: 60 geçmiş mesajı × 4000 karakter rahatça sığar, dev gövdeler reddedilir.
MAX_BODY_BYTES = int(os.getenv("MAX_BODY_BYTES", str(512 * 1024)))
FEEDBACK_GLOBAL_PER_MIN = int(os.getenv("FEEDBACK_GLOBAL_PER_MIN", "120"))
# Herkese açık link için maliyet koruması: tüm site toplamı ve günlük üst sınırlar
CHAT_GLOBAL_PER_MIN = int(os.getenv("CHAT_GLOBAL_PER_MIN", "60"))
CHAT_DAILY_LIMIT = int(os.getenv("CHAT_DAILY_LIMIT", "2000"))
CHAT_IP_DAILY_LIMIT = int(os.getenv("CHAT_IP_DAILY_LIMIT", "200"))

app = FastAPI(title="BAÜN MYO Asistan", docs_url=None, redoc_url=None, openapi_url=None)

CSP = "; ".join([
    "default-src 'self'",
    "script-src 'self' https://cdnjs.cloudflare.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
])


@app.middleware("http")
async def security_headers(request: Request, call_next):
    try:
        response = await call_next(request)
    except Exception as e:  # noqa: BLE001
        print(f"HATA (beklenmeyen): {e!r}")
        response = JSONResponse({"detail": "Sunucu hatası."}, status_code=500)
    response.headers.setdefault("Content-Security-Policy", CSP)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
    response.headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    if TRUST_PROXY and request.headers.get("x-forwarded-proto") == "https":
        response.headers.setdefault("Strict-Transport-Security", "max-age=31536000; includeSubDomains")
    return response


class BodySizeLimit:
    """Gövdesi MAX_BODY_BYTES'ı aşan istekleri 413 ile reddeder (Content-Length olmasa da sayar)."""

    def __init__(self, app, max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers") or [])
        try:
            declared = int(headers.get(b"content-length", b"0") or 0)
        except ValueError:
            declared = 0
        if declared > self.max_bytes:
            return await self._reject(send)
        if scope.get("method") not in ("POST", "PUT", "PATCH"):
            return await self.app(scope, receive, send)

        # Gövdeyi sınıra kadar kendimiz oku; aşarsa 413, değilse uygulamaya aynen ilet.
        chunks: list[bytes] = []
        seen = 0
        while True:
            message = await receive()
            if message["type"] == "http.disconnect":
                return
            body = message.get("body", b"")
            seen += len(body)
            if seen > self.max_bytes:
                return await self._reject(send)
            chunks.append(body)
            if not message.get("more_body", False):
                break

        replayed = False

        async def replay_receive():
            nonlocal replayed
            if not replayed:
                replayed = True
                return {"type": "http.request", "body": b"".join(chunks), "more_body": False}
            return await receive()  # sonrası: bağlantı kopma bildirimi vb.

        await self.app(scope, replay_receive, send)

    @staticmethod
    async def _reject(send):
        body = json.dumps({"detail": "İstek çok büyük."}, ensure_ascii=False).encode()
        await send({"type": "http.response.start", "status": 413, "headers": [
            (b"content-type", b"application/json"), (b"content-length", str(len(body)).encode()),
            (b"x-content-type-options", b"nosniff")]})
        await send({"type": "http.response.body", "body": body})


app.add_middleware(BodySizeLimit, max_bytes=MAX_BODY_BYTES)
# Yalnızca frontend klasörü dışarı açılır (.env ve kaynak kodu sunulmaz).
app.mount("/static", StaticFiles(directory=FRONTEND), name="static")


class HistoryItem(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=8000)


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    history: list[HistoryItem] = Field(default_factory=list, max_length=60)

    @field_validator("message")
    @classmethod
    def not_blank(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("Mesaj boş olamaz")
        return v


_hits: dict[str, deque] = defaultdict(deque)
_hits_lock = threading.Lock()


def check_rate_limit(request: Request, bucket: str = "chat", limit: int | None = None) -> None:
    """IP başına dakikada RATE_LIMIT istek (bellek içi, tek sunucu için yeterli)."""
    ip = request.client.host if request.client else "?"
    if TRUST_PROXY:
        # Vekil gerçek istemci IP'sini listenin SONUNA ekler; baştaki değerler istemci tarafından uydurulabilir.
        fwd = [x.strip() for x in request.headers.get("x-forwarded-for", "").split(",") if x.strip()]
        if fwd:
            ip = fwd[-1]
    _take(f"{bucket}:{ip}", RATE_LIMIT if limit is None else limit)
    if bucket == "chat":
        _take("chat:*", CHAT_GLOBAL_PER_MIN)
        _take_daily(f"ip:{ip}", CHAT_IP_DAILY_LIMIT)
        _take_daily("*", CHAT_DAILY_LIMIT)


def _take(key: str, limit: int) -> None:
    now = time.monotonic()
    with _hits_lock:
        q = _hits[key]
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= limit:
            raise HTTPException(status_code=429, detail="Çok fazla istek. Lütfen biraz bekleyin.")
        q.append(now)
        if len(_hits) > 10_000:  # bellek şişmesin
            for k in [k for k, v in _hits.items() if not v or now - v[-1] > 60]:
                del _hits[k]


_daily: dict[str, int] = {}
_daily_day = ""


def _take_daily(key: str, limit: int) -> None:
    """Gün boyunca (UTC) en fazla `limit` istek; gün değişince sayaçlar sıfırlanır."""
    global _daily_day
    today = time.strftime("%Y-%m-%d", time.gmtime())
    with _hits_lock:
        if today != _daily_day:
            _daily.clear()
            _daily_day = today
        n = _daily.get(key, 0)
        if n >= limit:
            raise HTTPException(status_code=429, detail="Günlük soru sınırına ulaşıldı. Yarın tekrar deneyin.")
        if len(_daily) < 50_000 or key in _daily:
            _daily[key] = n + 1


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    errors = [{"loc": [str(x) for x in e.get("loc", ())], "msg": str(e.get("msg", ""))} for e in exc.errors()]
    return JSONResponse({"detail": errors[:10]}, status_code=422)


@app.get("/")
async def index():
    # Ana sayfa her açılışta sunucuya sorulur; güncelleme sonrası eski tasarım önbellekten gelmez.
    return FileResponse(FRONTEND / "index.html", headers={"Cache-Control": "no-cache"})


@app.get("/api/health")
async def health():
    checked = last_checked()
    return {
        "ok": True,
        "model": ai_engine.MODEL,
        "key_configured": bool(os.getenv("OPENROUTER_API_KEY")),
        "knowledge_checked": checked.isoformat() if checked else None,
        "link_hosts": list(known_hosts()),
        "knowledge": summary(),
    }


def _sse(obj) -> str:
    return f"data: {json.dumps(obj, ensure_ascii=False)}\n\n"


@app.post("/api/chat")
def chat_stream(data: ChatIn, request: Request):
    """Yanıtı Server-Sent Events olarak parça parça gönderir.

    Olaylar: {"t": metin} ... {"sources": [...], "grounded": bool} veya {"error": ...}, ardından [DONE].
    """
    check_rate_limit(request)

    def events():
        tag = ai_engine.SourceTagFilter()
        shown: list[str] = []
        ok = False
        try:
            for piece in ai_engine.stream_ai_response(data.message, [h.model_dump() for h in data.history]):
                visible = tag.feed(piece)
                if visible:
                    shown.append(visible)
                    yield _sse({"t": visible})
            rest = tag.finish()
            if rest:
                shown.append(rest)
                yield _sse({"t": rest})
            ok = True
        except ai_engine.MissingKeyError as e:
            yield _sse({"error": str(e)})
        except RateLimitError as e:
            print(f"HATA (yoğunluk): {e!r}")
            yield _sse({"error": "Yapay zekâ servisi şu an çok yoğun. Birkaç saniye sonra tekrar sor."})
        except Exception as e:  # noqa: BLE001
            print(f"HATA: {e!r}")
            yield _sse({"error": "Model şu an yanıt veremedi, biraz sonra tekrar deneyin."})
        if ok:
            sources = sources_for(tag.names)
            yield _sse({
                "sources": sources,
                "grounded": any(s["official"] for s in sources),
                # Bilgi paketinde geçmeyen bağlantılar: arayüz bunları "doğrulanmamış" olarak işaretler.
                "unverified": unverified_urls("".join(shown)),
            })
        yield "data: [DONE]\n\n"

    return StreamingResponse(
        events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@app.post("/chat")
def chat(data: ChatIn, request: Request):
    """Eski istemciler için tek parça yanıt."""
    check_rate_limit(request)
    try:
        text, names = ai_engine.split_sources(
            ai_engine.get_ai_response(data.message, [h.model_dump() for h in data.history]))
        return {"response": text, "sources": sources_for(names), "unverified": unverified_urls(text)}
    except ai_engine.MissingKeyError as e:
        raise HTTPException(status_code=503, detail=str(e))
    except Exception as e:  # noqa: BLE001
        print(f"HATA: {e!r}")
        raise HTTPException(status_code=502, detail="Model şu an yanıt veremedi.")


class FeedbackIn(BaseModel):
    rating: Literal["up", "down"]
    question: str = Field(default="", max_length=2000)
    answer: str = Field(min_length=1, max_length=8000)
    comment: str = Field(default="", max_length=1000)


_feedback_lock = threading.Lock()


@app.post("/api/feedback")
def feedback(data: FeedbackIn, request: Request):
    """Faydalı / faydasız geri bildirimini data/feedback.jsonl dosyasına ekler.

    IP veya kimlik bilgisi tutulmaz; ancak kullanıcının yazdığı soru metni saklanır
    (soruya kişisel bilgi yazılmışsa o da kaydedilir). Dosya yalnızca sunucuda kalır.
    """
    check_rate_limit(request, "feedback", 30)
    _take("feedback:*", FEEDBACK_GLOBAL_PER_MIN)  # IP değiştirerek dosyayı doldurmayı yavaşlatır
    FEEDBACK_FILE.parent.mkdir(parents=True, exist_ok=True)
    if FEEDBACK_FILE.exists() and FEEDBACK_FILE.stat().st_size > FEEDBACK_MAX_BYTES:
        raise HTTPException(status_code=507, detail="Geri bildirim kapasitesi doldu.")
    row = {"ts": datetime.now(timezone.utc).isoformat(timespec="seconds"), **data.model_dump()}
    with _feedback_lock, FEEDBACK_FILE.open("a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")
    return {"ok": True}
