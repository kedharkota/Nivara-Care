"""Provider contracts and speech authorization; no live keys/network used."""
import base64
import httpx
from .test_api import client, tokens, signup_patient
from . import providers
from .integration_checks import check

def test_speech_patient_access_consent_and_audio_format(monkeypatch):
    patient, _ = signup_patient("voice-contract@test.local", "9000000090")
    monkeypatch.setattr(providers, "synthesize", lambda text, language: {"audios": ["fictional"]})
    assert patient.post("/voice/speak", json={"text":"Hello", "language":"Telugu", "consent":False}).status_code == 422
    assert patient.post("/voice/speak", json={"text":"Hello", "language":"Telugu", "consent":True}).status_code == 200
    seen = []
    monkeypatch.setattr(providers, "transcribe", lambda data, language, filename, mime, **kw: seen.append((language,filename,mime)) or {"transcript":"fictional"})
    monkeypatch.setattr(providers, "transcribe", (lambda f: (lambda *a, **k: (seen.append(("terms", "Dr. Ananya Rao" in (k.get("keyterms") or []))) , f(*a, **k))[1]))(providers.transcribe))
    response = patient.post("/voice/transcribe", data={"language":"Telugu","consent":"true"}, files={"file":("clip.webm",b"dummy","audio/webm;codecs=opus")})
    assert response.status_code == 200
    assert seen == [("terms", True), ("te-IN","audio.webm","audio/webm")]
    assert patient.post("/voice/transcribe",data={"language":"Telugu","consent":"true"},files={"file":("clip.txt",b"dummy","text/plain")}).status_code == 415
    assert patient.post("/voice/transcribe",data={"language":"Telugu","consent":"false"},files={"file":("clip.webm",b"dummy","audio/webm")}).status_code == 422

def test_provider_contracts_and_setup_roundtrip(monkeypatch):
    calls=[]
    monkeypatch.setattr(providers,"get_setting",lambda name, default=None: {"SARVAM_API_KEY":"test-key"}.get(name,default))
    def post(url, **kwargs):
        calls.append((url,kwargs))
        if url.endswith("/text-to-speech"):
            assert kwargs["json"]["language_code"] in {"en-IN","te-IN"}
            return httpx.Response(200,json={"audios":[base64.b64encode(b"fake-wav").decode()]},request=httpx.Request("POST",url))
        return httpx.Response(200,json={"transcript":"Welcome"},request=httpx.Request("POST",url))
    monkeypatch.setattr(httpx,"post",post)
    providers.synthesize("Hello","te-IN")
    assert check("sarvam","test-key","bulbul:v4-flash")[0] is True
    assert calls[-1][1]["data"]["model"] == "saaras:v4"

def test_setup_errors_never_echo_key(monkeypatch):
    def post(url, **kwargs):
        response=httpx.Response(403,request=httpx.Request("POST",url),text="test-secret-key")
        response.raise_for_status()
    monkeypatch.setattr(httpx,"post",post)
    ok,message=check("gemini","test-secret-key","gemini-3.8-flash")
    assert not ok and "test-secret-key" not in message
    assert "Access denied" in message
