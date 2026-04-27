from flask import Flask, request, jsonify
import logging
import os
import re
import requests as http_requests
import sys

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(message)s",
    stream=sys.stdout,
)
logger = logging.getLogger(__name__)

app = Flask(__name__)

ASR_API_URL = os.environ.get("ASR_API_URL", "")
ASR_API_KEY = os.environ.get("ASR_API_KEY")
ASR_FILE_FIELD = os.environ.get("ASR_FILE_FIELD", "audio")
ASR_TIMEOUT_SECONDS = int(os.environ.get("ASR_TIMEOUT_SECONDS", "45"))

FAST2SMS_API_KEY = os.environ.get(
    "FAST2SMS_API_KEY",
    "qbTihXr2gNe1D7oVdcw6tYGuZKERsPaJySU3H8zMlIC90ABknp6wJ7GDulonKyjEA03OfSb4CtFBRcYI",
)


def normalize_text(text):
    text = text.lower()

    replacements = {
        "aag": "fire",
        "aag lag gayi": "fire",
        "jal raha": "fire",
        "jal gaya": "fire",
        "dhua": "smoke",
        "dhua hai": "smoke",
        "bachao": "help",
        "madad": "help",
        "chot": "injury",
        "khoon": "bleeding",
        "saans nahi aa rahi": "breathing problem",
    }

    for k, v in replacements.items():
        text = text.replace(k, v)

    return text


def filter_allowed_language(text):
    allowed_pattern = r"[^a-zA-Z0-9\s\u0900-\u097F]"
    cleaned = re.sub(allowed_pattern, "", text)
    return cleaned.strip()


def extract_asr_result(payload):
    transcript = payload.get("transcript") or payload.get("text") or payload.get("utterance") or ""
    language = payload.get("language") or payload.get("detected_language") or payload.get("lang") or "en"

    data = payload.get("data")
    if not transcript and isinstance(data, dict):
        transcript = data.get("transcript") or data.get("text") or data.get("utterance") or ""
        language = data.get("language") or data.get("detected_language") or language

    results = payload.get("results")
    if not transcript and isinstance(results, dict):
        channels = results.get("channels") or []
        if channels and isinstance(channels[0], dict):
            alternatives = channels[0].get("alternatives") or []
            if alternatives and isinstance(alternatives[0], dict):
                transcript = alternatives[0].get("transcript") or ""
                language = alternatives[0].get("language") or language

    transcript = str(transcript or "").strip()
    language = str(language or "en").strip() or "en"
    return transcript, language


def transcribe_with_asr(audio_bytes, filename, content_type):
    response = http_requests.post(
        ASR_API_URL,
        headers={
            "Accept": "application/json",
            "Authorization": f"Bearer {ASR_API_KEY}",
            "X-API-Key": ASR_API_KEY,
        },
        files={
            ASR_FILE_FIELD: (
                filename or "audio",
                audio_bytes,
                content_type or "application/octet-stream",
            )
        },
        timeout=ASR_TIMEOUT_SECONDS,
    )

    logger.info("ASR API response status: %s", response.status_code)

    if not response.ok:
        logger.error("ASR API failure body: %s", response.text[:500])
        raise RuntimeError(f"ASR API request failed with status {response.status_code}")

    try:
        payload = response.json()
    except ValueError as exc:
        raise RuntimeError("ASR API returned invalid JSON") from exc

    transcript, language = extract_asr_result(payload)
    if not transcript:
        raise RuntimeError("ASR API response did not include a transcript")

    return transcript, language


@app.route("/transcribe", methods=["POST"])
def transcribe():
    logger.info("Transcribe request received")

    if not ASR_API_KEY or not ASR_API_URL:
        logger.error("ASR service not configured")
        return jsonify({"error": "ASR service not configured"}), 503

    if "audio" not in request.files:
        logger.warning("No audio file provided")
        return jsonify({"error": "No audio file"}), 400

    file = request.files["audio"]
    if file.filename == "":
        logger.warning("No file selected")
        return jsonify({"error": "No file selected"}), 400

    try:
        audio_bytes = file.read()
        if not audio_bytes:
            logger.warning("Empty audio file received")
            return jsonify({"error": "Empty audio file"}), 400

        transcript, detected_lang = transcribe_with_asr(
            audio_bytes,
            file.filename,
            file.mimetype,
        )

        filtered = filter_allowed_language(transcript)
        normalized = normalize_text(filtered)

        logger.info("Transcript length: %s", len(filtered))

        return jsonify(
            {
                "transcript": filtered,
                "normalized": normalized,
                "language": detected_lang or "en",
            }
        )

    except http_requests.Timeout:
        logger.error("ASR API timeout")
        return jsonify({"error": "ASR API request timed out"}), 500

    except http_requests.RequestException as exc:
        logger.error("ASR API request failed: %s", exc)
        return jsonify({"error": "ASR API request failed"}), 500

    except RuntimeError as exc:
        logger.error("Transcription failed: %s", exc)
        return jsonify({"error": str(exc)}), 500

    except Exception as exc:
        logger.error("Unexpected transcription error: %s", exc)
        return jsonify({"error": "Transcription failed"}), 500


@app.route("/send-emergency-sms", methods=["POST"])
def send_emergency_sms():
    """
    Auto-sends an AI-generated emergency SMS via Fast2SMS.
    No user interaction needed - fully automatic.
    Works reliably for Indian mobile numbers.
    """
    try:
        data = request.get_json()

        if not data:
            return jsonify({"error": "No JSON body"}), 400

        to_number = data.get("to", "8303794584")
        user_name = data.get("userName", "Guest")
        room = data.get("room", "Unknown")
        transcript = data.get("transcript", "Manual trigger")
        ai_type = data.get("aiType", "EMERGENCY")
        ai_priority = data.get("aiPriority", "HIGH")
        ai_summary = data.get("aiSummary", "Emergency reported")
        lat = data.get("lat")
        lng = data.get("lng")

        clean_number = to_number.replace("+91", "").replace(" ", "").strip()

        lines = []
        lines.append(f"EMERGENCY ALERT - {ai_type}")
        lines.append(f"Priority: {ai_priority}")
        lines.append(f"Situation: {ai_summary}")
        lines.append(f"Name: {user_name}")
        lines.append(f"Location: Room {room}")

        if lat and lng:
            lines.append(f"GPS: {lat:.6f}, {lng:.6f}")
            lines.append(f"Map: maps.google.com/?q={lat},{lng}")

        trimmed = transcript[:80] + "..." if len(transcript) > 80 else transcript
        lines.append(f'Voice: "{trimmed}"')
        lines.append("- Rapid-Crisis App")

        sms_body = " | ".join(lines)

        logger.info("Sending SMS to %s", clean_number)
        logger.info("SMS body length: %s", len(sms_body))

        response = http_requests.post(
            "https://www.fast2sms.com/dev/bulkV2",
            data={
                "route": "q",
                "message": sms_body,
                "language": "english",
                "flash": "0",
                "numbers": clean_number,
            },
            headers={
                "authorization": FAST2SMS_API_KEY,
                "Cache-Control": "no-cache",
            },
        )

        result = response.json()
        logger.info("Fast2SMS response: %s", result)

        if result.get("return"):
            return jsonify(
                {
                    "success": True,
                    "message": "Emergency SMS sent successfully",
                    "smsBody": sms_body,
                }
            )

        return jsonify(
            {
                "success": False,
                "message": result.get("message", "Failed to send SMS"),
                "error": result,
            }
        ), 500

    except Exception as exc:
        logger.error("SMS error: %s", exc)
        return jsonify({"error": str(exc)}), 500


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=True)
