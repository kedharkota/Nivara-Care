"""Speech-to-text sends clinic words as keyterms, and still works if the service rejects them."""
import json
from . import providers


class Resp:
    def __init__(self, code, body=None): self.status_code, self._b = code, body or {}
    def raise_for_status(self):
        if self.status_code >= 400: raise RuntimeError(self.status_code)
    def json(self): return self._b


def test_keyterms_sent_and_fallback(monkeypatch):
    calls = []
    monkeypatch.setattr(providers, "get_setting", lambda k, d=None: "x" if k == "SARVAM_API_KEY" else d)
    def ok(url, **kw): calls.append(kw["data"]); return Resp(200, {"transcript": "నమస్తే"})
    monkeypatch.setattr(providers.httpx, "post", ok)
    assert providers.transcribe(b"a", "te-IN", keyterms=["Dr. Ananya Rao", "Dr. Ananya Rao", "appointment"])["transcript"] == "నమస్తే"
    assert json.loads(calls[0]["keyterms"]) == ["Dr. Ananya Rao", "appointment"] and calls[0]["language_code"] == "te-IN"
    calls.clear()
    def picky(url, **kw):
        calls.append(dict(kw["data"])); return Resp(400) if "keyterms" in kw["data"] else Resp(200, {"transcript": "ok"})
    monkeypatch.setattr(providers.httpx, "post", picky)
    assert providers.transcribe(b"a", "hi-IN", keyterms=["x"])["transcript"] == "ok" and len(calls) == 2 and "keyterms" not in calls[1]


def test_variants_pick_model_and_mode(monkeypatch):
    sent = []
    monkeypatch.setattr(providers, "get_setting", lambda k, d=None: "x" if k == "SARVAM_API_KEY" else d)
    monkeypatch.setattr(providers.httpx, "post", lambda url, **kw: sent.append(kw["data"]) or Resp(200, {"transcript": "t"}))
    providers.transcribe(b"a", "te-IN", model="saaras:v3", mode="codemix", keyterms=["x"])
    assert sent[-1]["model"] == "saaras:v3" and sent[-1]["mode"] == "codemix" and "keyterms" not in sent[-1]
    providers.transcribe(b"a", "te-IN", keyterms=["x"])
    assert sent[-1]["model"] == "saaras:v4" and "mode" not in sent[-1] and "keyterms" in sent[-1]


def test_native_terms_per_language():
    from .app import speech_terms
    for lang, word in [("Telugu", "జ్వరం"), ("Tamil", "காய்ச்சல்"), ("Malayalam", "പനി"), ("Hindi", "बुखार")]:
        t = speech_terms(lang)
        assert word in t and "Dr. Ananya Rao" in t and len(t) <= 50
    assert "Dr. Ananya Rao" in speech_terms("English") and len(speech_terms("English")) <= 50


def test_spoken_flag_reaches_the_model():
    from . import booking_agent
    assert "[spoken]" in booking_agent.system_prompt("Tamil", "x", [], None)
