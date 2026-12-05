"""Exotel adapters. Accepted by a provider is distinct from delivered."""
import json
import re
import httpx
from .settings import get_setting

def enabled():
    return get_setting("NOTIFICATIONS_ENABLED", "false").lower()=="true"

def provider():
    return get_setting("MESSAGING_PROVIDER", "twilio")

def channels():
    return [c for c in ("sms","whatsapp") if c in get_setting("NOTIFICATION_CHANNELS","sms").split(",")]

def exotel_auth():
    return (get_setting("EXOTEL_API_KEY"),get_setting("EXOTEL_API_TOKEN"))

def exotel_base():
    # Never let configuration redirect provider credentials to an arbitrary host.
    return "https://api.exotel.com" if get_setting("EXOTEL_REGION","mumbai")=="singapore" else "https://api.in.exotel.com"

def sid():
    value=get_setting("EXOTEL_ACCOUNT_SID","")
    if not re.fullmatch(r"[A-Za-z0-9_-]{3,100}",value):
        raise ValueError("Invalid Exotel account SID")
    return value

def templates(channel):
    try:return json.loads(get_setting("EXOTEL_SMS_TEMPLATES" if channel=="sms" else "EXOTEL_WA_TEMPLATES","{}"))
    except (ValueError,TypeError):return {}

def configured(channel="sms"):
    if provider()=="exotel":
        return all(get_setting(k) for k in ("EXOTEL_ACCOUNT_SID","EXOTEL_API_KEY","EXOTEL_API_TOKEN","EXOTEL_SMS_FROM" if channel=="sms" else "EXOTEL_WHATSAPP_FROM"))
    return all(get_setting(k) for k in ("TWILIO_ACCOUNT_SID","TWILIO_AUTH_TOKEN")) and bool(get_setting("TWILIO_WHATSAPP_FROM") if channel=="whatsapp" else get_setting("TWILIO_FROM"))

def send(channel, phone, text, kind, language, fields):
    if not enabled() or not configured(channel):
        return {"status":"not_configured","detail":"Provider or explicit sending switch is not configured"}
    if not re.fullmatch(r"[6-9][0-9]{9}",phone or ""):
        return {"status":"skipped","detail":"Invalid Indian mobile number"}
    target="+91"+phone
    try:
        if provider()=="exotel":
            config=templates(channel).get(language,{}).get(kind)
            if not config:
                return {"status":"blocked","detail":"Approved message template is missing for this language and event"}
            if channel=="sms":
                if not isinstance(config,dict) or not config.get("body") or not config.get("id") or not get_setting("EXOTEL_DLT_ENTITY"):
                    return {"status":"blocked","detail":"SMS needs approved body, DLT template ID and entity ID"}
                body=config["body"].format(**fields)
                response=httpx.post(f"{exotel_base()}/v1/Accounts/{sid()}/Sms/send.json",auth=exotel_auth(),
                    data={"From":get_setting("EXOTEL_SMS_FROM"),"To":target,"Body":body,"DltEntityId":get_setting("EXOTEL_DLT_ENTITY"),"DltTemplateId":config["id"],"EncodingType":"unicode"},timeout=15)
                response.raise_for_status()
                message=response.json().get("SMSMessage",{})
                message_sid=message.get("Sid")
            else:
                if not isinstance(config,dict) or not config.get("name"):
                    return {"status":"blocked","detail":"WhatsApp needs an approved template name"}
                parameters=[{"type":"text","text":str(fields[k])} for k in config.get("parameters",["name","doctor","when"])]
                payload={"whatsapp":{"messages":[{"from":get_setting("EXOTEL_WHATSAPP_FROM").lstrip("+"),"to":target.lstrip("+"),"content":{"type":"template","template":{"name":config["name"],"language":{"policy":"deterministic","code":config.get("language_code","en")},"components":[{"type":"body","parameters":parameters}]}}}]}}
                response=httpx.post(f"{exotel_base()}/v2/accounts/{sid()}/messages",auth=exotel_auth(),json=payload,timeout=15)
                response.raise_for_status()
                message=response.json()["response"]["whatsapp"]["messages"][0]
                message_sid=message.get("data",{}).get("sid")
        else:
            sender=get_setting("TWILIO_FROM")
            if get_setting("TWILIO_TRIAL","true").lower()=="true":
                return {"status":"blocked","detail":"Trial mode: use the explicit self-test; automated clinic messages require sender/template readiness"}
            if channel=="whatsapp":
                try:config=json.loads(get_setting("TWILIO_WA_TEMPLATES","{}"))[language][kind]
                except (ValueError,KeyError,TypeError):return {"status":"blocked","detail":"Approved Twilio WhatsApp template is missing"}
                values={str(i+1):str(fields[name]) for i,name in enumerate(config.get("parameters",["name","doctor","when"]))}
                data={"From":get_setting("TWILIO_WHATSAPP_FROM"),"To":"whatsapp:"+target,"ContentSid":config["sid"],"ContentVariables":json.dumps(values)}
            elif not sender or sender.startswith("whatsapp:"):
                return {"status":"blocked","detail":"Configure an SMS sender for SMS"}
            else:data={"From":sender,"To":target,"Body":text}
            response=httpx.post(f"https://api.twilio.com/2010-04-01/Accounts/{get_setting('TWILIO_ACCOUNT_SID')}/Messages.json",auth=(get_setting("TWILIO_ACCOUNT_SID"),get_setting("TWILIO_AUTH_TOKEN")),data=data,timeout=15)
            response.raise_for_status();message_sid=response.json().get("sid")
        if not message_sid:return {"status":"failed","detail":"Provider did not return a message ID"}
        return {"status":"accepted","detail":"Accepted by provider; delivery not confirmed","provider_sid":message_sid}
    except httpx.TimeoutException:
        # Timeout after submission may still have sent: never blindly duplicate it.
        return {"status":"unknown","detail":"Submission timed out; check provider before retrying"}
    except httpx.HTTPStatusError as error:
        return {"status":"retry" if error.response.status_code==429 or error.response.status_code>=500 else "failed","detail":f"Provider HTTP {error.response.status_code}"}
    except (httpx.RequestError,ValueError,KeyError,IndexError,TypeError):
        return {"status":"unknown","detail":"Provider result could not be verified; check before retrying"}

def verify_account(settings):
    host="https://api.exotel.com" if settings.get("EXOTEL_REGION")=="singapore" else "https://api.in.exotel.com"
    account=settings.get("EXOTEL_ACCOUNT_SID","")
    if not re.fullmatch(r"[A-Za-z0-9_-]{3,100}",account):return False
    response=httpx.get(f"{host}/v1/Accounts/{account}.json",auth=(settings.get("EXOTEL_API_KEY"),settings.get("EXOTEL_API_TOKEN")),timeout=15)
    return response.status_code==200
