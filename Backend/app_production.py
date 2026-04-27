"""
Rapid Response Backend - Production Deployment Ready
Fully compatible with Render, Railway, Heroku, and similar platforms
"""

from flask import Flask, request, jsonify
from flask_cors import CORS
import logging
import os
import re
import requests as http_requests
import sys
import tempfile
from sarvamai import SarvamAI

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s - %(levelname)s - %(message)s",
    stream=sys.stdout,
)
logger = logging.getLogger(__name__)

app = Flask(__name__)

CORS(
    app,
    resources={
        r"/*": {
            "origins": "*",
            "methods": ["GET", "POST", "OPTIONS"],
            "allow_headers": ["Content-Type"],
        }
    },
)

PORT = int(os.environ.get("PORT", 5000))
DEBUG = os.environ.get("DEBUG", "false").lower() == "true"
api_subscription_key = os.environ.get("SARVAM_API_KEY")
sarvam_client = SarvamAI(api_subscription_key=api_subscription_key) if api_subscription_key else None

FAST2SMS_API_KEY = os.environ.get("FAST2SMS_API_KEY", "")
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")

logger.info("Backend starting on PORT: %s", PORT)
logger.info("Sarvam configured: %s", bool(api_subscription_key))
logger.info("Fast2SMS API configured: %s", bool(FAST2SMS_API_KEY))


def normalize_text(text):
    """Normalize Hindi / Hinglish to English keywords."""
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
    """Filter to allow only English/Hindi characters."""
    allowed_pattern = r"[^a-zA-Z0-9\s\u0900-\u097F]"
    cleaned = re.sub(allowed_pattern, "", text)
    return cleaned.strip()


def extract_sarvam_transcript(response):
    """Extract transcript text from the Sarvam SDK response safely."""
    if hasattr(response, "model_dump"):
        payload = response.model_dump()
    elif hasattr(response, "dict"):
        payload = response.dict()
    else:
        payload = response

    transcript = ""
    if isinstance(payload, dict):
        if "transcript" in payload:
            transcript = payload["transcript"]
        else:
            transcript = payload.get("text")

    if transcript is None or transcript == "":
        transcript = str(payload)

    return str(transcript or "").strip()


@app.route("/health", methods=["GET"])
def health_check():
    """Health check endpoint for deployment monitoring."""
    health_status = {
        "status": "ok",
        "service": "rapid-response-backend",
        "transcription_available": bool(api_subscription_key),
    }
    logger.info("Health check passed")
    return jsonify(health_status), 200


@app.route("/transcribe", methods=["POST"])
def transcribe():
    """Transcribe uploaded audio with Sarvam AI speech-to-text."""
    logger.info("Transcribe request received")

    if not api_subscription_key or sarvam_client is None:
        logger.error("SARVAM_API_KEY not configured")
        return jsonify({"error": "Sarvam transcription service not configured"}), 503

    if "audio" not in request.files:
        logger.warning("No audio file provided")
        return jsonify({"error": "No audio file provided"}), 400

    file = request.files["audio"]
    if file.filename == "":
        logger.warning("No file selected")
        return jsonify({"error": "No file selected"}), 400

    temp_file_path = None

    try:
        audio_bytes = file.read()
        if not audio_bytes:
            logger.warning("Empty audio file received")
            return jsonify({"error": "Empty audio file"}), 400

        suffix = os.path.splitext(file.filename or "")[1] or ".tmp"
        with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as temp_audio:
            temp_audio.write(audio_bytes)
            temp_file_path = temp_audio.name

        with open(temp_file_path, "rb") as temp_audio:
            response = sarvam_client.speech_to_text.transcribe(
                file=temp_audio,
                model="saaras:v3",
                mode="transcribe",
            )

        logger.info("Sarvam API transcription succeeded")

        transcript = extract_sarvam_transcript(response)
        if not transcript:
            raise RuntimeError("Sarvam API returned an empty transcript")

        filtered = filter_allowed_language(transcript)
        normalized = normalize_text(filtered)

        logger.info("Transcript length: %s", len(filtered))

        return jsonify(
            {
                "transcript": filtered,
                "normalized": normalized,
                "language": "en",
            }
        ), 200

    except Exception as exc:
        logger.error("Sarvam API transcription failed: %s", exc)
        return jsonify({"error": str(exc)}), 500

    finally:
        if temp_file_path and os.path.exists(temp_file_path):
            try:
                os.remove(temp_file_path)
            except OSError as cleanup_error:
                logger.error("Failed to delete temp file %s: %s", temp_file_path, cleanup_error)


@app.route("/send-emergency-sms", methods=["POST"])
def send_emergency_sms():
    """
    Send emergency SMS via Fast2SMS API
    Requires: FAST2SMS_API_KEY environment variable
    """
    if not FAST2SMS_API_KEY:
        logger.error("FAST2SMS_API_KEY not configured")
        return jsonify(
            {
                "success": False,
                "message": "SMS service not configured",
            }
        ), 503

    try:
        data = request.get_json()

        if not data:
            logger.warning("Empty JSON body")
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
        logger.info("Preparing SMS to: %s", clean_number)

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
        lines.append("- Rapid Response App")

        sms_body = " | ".join(lines)

        logger.info("Sending SMS (body length: %s)", len(sms_body))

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
            timeout=10,
        )

        result = response.json()
        logger.info("Fast2SMS response: %s", result)

        if result.get("return"):
            logger.info("SMS sent successfully to %s", clean_number)
            return jsonify(
                {
                    "success": True,
                    "message": "Emergency SMS sent successfully",
                    "smsBody": sms_body,
                }
            ), 200

        error_msg = result.get("message", "Unknown error")
        logger.error("SMS send failed: %s", error_msg)
        return jsonify(
            {
                "success": False,
                "message": f"Failed to send SMS: {error_msg}",
                "error": result,
            }
        ), 400

    except http_requests.Timeout:
        logger.error("Fast2SMS API timeout")
        return jsonify(
            {
                "success": False,
                "message": "SMS service timeout",
            }
        ), 504

    except http_requests.RequestException as exc:
        logger.error("Network error sending SMS: %s", exc)
        return jsonify(
            {
                "success": False,
                "message": "Network error",
            }
        ), 500

    except Exception as exc:
        logger.error("Unexpected error in SMS endpoint: %s", exc)
        return jsonify(
            {
                "success": False,
                "message": f"Error: {str(exc)}",
            }
        ), 500


@app.errorhandler(404)
def not_found(error):
    logger.warning("404 Not Found: %s", request.path)
    return jsonify({"error": "Endpoint not found"}), 404


@app.errorhandler(405)
def method_not_allowed(error):
    logger.warning("405 Method Not Allowed: %s %s", request.method, request.path)
    return jsonify({"error": "Method not allowed"}), 405


@app.errorhandler(500)
def internal_error(error):
    logger.error("500 Internal Server Error: %s", error)
    return jsonify({"error": "Internal server error"}), 500


if __name__ == "__main__":
    logger.info("=" * 70)
    logger.info("RAPID RESPONSE BACKEND - STARTING")
    logger.info("=" * 70)
    app.run(
        host="0.0.0.0",
        port=PORT,
        debug=DEBUG,
        use_reloader=False,
    )
