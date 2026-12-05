"""Small live checks using fictional text only; never return credentials/errors."""
import base64
import httpx

def check(provider, key, model):
    try:
        if provider == "gemini":
            response = httpx.post(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                headers={"x-goog-api-key": key}, timeout=30,
                json={"contents": [{"parts": [{"text": "Reply with the single word Ready."}]}], "generationConfig": {"maxOutputTokens": 128}})
            response.raise_for_status()
            parts = response.json()["candidates"][0]["content"]["parts"]
            if not any(p.get("text", "").strip() for p in parts):
                raise ValueError()
        else:
            response = httpx.post("https://api.sarvam.ai/text-to-speech", headers={"api-subscription-key": key}, timeout=35,
                json={"text": "Welcome to the clinic. How can I help you?", "language_code": "en-IN", "model": model,
                      "speech_sample_rate": 16000, "output_audio_codec": "wav"})
            response.raise_for_status()
            audio = base64.b64decode(response.json()["audios"][0], validate=True)
            if not audio:
                raise ValueError()
            response = httpx.post("https://api.sarvam.ai/speech-to-text", headers={"api-subscription-key": key}, timeout=35,
                data={"model": "saaras:v4", "language_code": "en-IN"}, files={"file": ("check.wav", audio, "audio/wav")})
            response.raise_for_status()
            if not response.json().get("transcript", "").strip():
                raise ValueError()
        return True, "Live response verified."
    except httpx.HTTPStatusError as error:
        status = error.response.status_code
        return False, {401: "Key rejected. Check the copied key.", 403: "Access denied. Check key permissions, account credits and provider access.",
            404: "Model unavailable for this account. Check the selected model.", 429: "Quota or rate limit reached. Check provider usage and billing."}.get(status, f"Provider returned HTTP {status}. Check the model and account dashboard.")
    except httpx.RequestError:
        return False, "Cannot reach the provider. Check the internet connection and try again."
    except (ValueError, KeyError, IndexError, TypeError):
        return False, "Provider response was incomplete. No key was saved."
