"""
Rapid Response Backend - Production Deployment Ready
Fully compatible with Render, Railway, Heroku, and similar platforms
"""

from flask import Flask, request, jsonify
from flask_cors import CORS
import whisper
import os
import subprocess
import uuid
import re
import requests as http_requests
import logging
import sys

# ─────────────────────────────────────────────────────────────────────────────
# LOGGING CONFIGURATION
# ─────────────────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    stream=sys.stdout
)
logger = logging.getLogger(__name__)

app = Flask(__name__)

# ─────────────────────────────────────────────────────────────────────────────
# CORS CONFIGURATION
# ─────────────────────────────────────────────────────────────────────────────
CORS(app, resources={
    r"/*": {
        "origins": "*",
        "methods": ["GET", "POST", "OPTIONS"],
        "allow_headers": ["Content-Type"]
    }
})

# ─────────────────────────────────────────────────────────────────────────────
# ENVIRONMENT VARIABLES & CONFIG
# ─────────────────────────────────────────────────────────────────────────────
PORT = int(os.environ.get("PORT", 5000))
DEBUG = os.environ.get("DEBUG", "false").lower() == "true"
FFMPEG_PATH = os.environ.get("FFMPEG_PATH", "ffmpeg")
WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "base")

# API Keys (NEVER hardcode these!)
FAST2SMS_API_KEY = os.environ.get("FAST2SMS_API_KEY", "")
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "")

logger.info(f"🚀 Backend starting on PORT: {PORT}")
logger.info(f"🔊 Whisper model: {WHISPER_MODEL}")
logger.info(f"📱 Fast2SMS API configured: {bool(FAST2SMS_API_KEY)}")

# ─────────────────────────────────────────────────────────────────────────────
# WHISPER MODEL LOADING (with error handling)
# ─────────────────────────────────────────────────────────────────────────────
model = None
try:
    logger.info(f"Loading Whisper model ({WHISPER_MODEL})...")
    model = whisper.load_model(WHISPER_MODEL)
    logger.info("✅ Whisper model loaded successfully")
except Exception as e:
    logger.error(f"❌ Failed to load Whisper model: {e}")
    logger.warning("⚠️ Transcription will be unavailable")

# ─────────────────────────────────────────────────────────────────────────────
# UTILITY FUNCTIONS
# ─────────────────────────────────────────────────────────────────────────────

def normalize_text(text):
    """Normalize Hindi / Hinglish → English keywords"""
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
    """Filter to allow only English/Hindi characters"""
    allowed_pattern = r"[^a-zA-Z0-9\s\u0900-\u097F]"
    cleaned = re.sub(allowed_pattern, "", text)
    return cleaned.strip()


def check_ffmpeg():
    """Check if FFmpeg is available"""
    try:
        subprocess.run([FFMPEG_PATH, "-version"], 
                      capture_output=True, 
                      timeout=5,
                      check=True)
        return True
    except (subprocess.CalledProcessError, FileNotFoundError):
        return False


# ─────────────────────────────────────────────────────────────────────────────
# HEALTH CHECK ENDPOINT
# ─────────────────────────────────────────────────────────────────────────────

@app.route("/health", methods=["GET"])
def health_check():
    """Health check endpoint for deployment monitoring"""
    health_status = {
        "status": "ok",
        "service": "rapid-response-backend",
        "whisper_loaded": model is not None,
        "ffmpeg_available": check_ffmpeg(),
    }
    logger.info("Health check passed")
    return jsonify(health_status), 200


# ─────────────────────────────────────────────────────────────────────────────
# TRANSCRIPTION ENDPOINT
# ─────────────────────────────────────────────────────────────────────────────

@app.route("/transcribe", methods=["POST"])
def transcribe():
    """
    Convert audio file to text using Whisper
    Supports English and Hindi
    """
    if model is None:
        logger.error("Whisper model not loaded")
        return jsonify({"error": "Transcription service unavailable"}), 503

    if "audio" not in request.files:
        logger.warning("No audio file provided")
        return jsonify({"error": "No audio file provided"}), 400

    file = request.files["audio"]
    
    if file.filename == "":
        logger.warning("Empty filename")
        return jsonify({"error": "No file selected"}), 400

    input_path = f"/tmp/input_{uuid.uuid4()}.tmp"
    output_path = f"/tmp/output_{uuid.uuid4()}.wav"

    try:
        # Save uploaded file
        file.save(input_path)
        logger.info(f"Audio file received: {file.filename}")

        # Check FFmpeg availability
        if not check_ffmpeg():
            logger.error("FFmpeg not available")
            return jsonify({"error": "Audio processing service unavailable"}), 503

        # Convert audio with FFmpeg
        logger.info("Converting audio with FFmpeg...")
        subprocess.run([
            FFMPEG_PATH,
            "-y",
            "-i", input_path,
            "-ar", "16000",
            "-ac", "1",
            output_path
        ], check=True, capture_output=True, timeout=30)

        # Transcribe with Whisper
        logger.info("Transcribing with Whisper...")
        result = model.transcribe(
            output_path,
            language="en",
            initial_prompt="Emergency call in India. Only Hindi or English speech.",
            fp16=False
        )

        raw_text = result["text"]
        detected_lang = result.get("language", "unknown")

        logger.info(f"Transcription complete - Language: {detected_lang}, Text: {raw_text[:50]}...")

        # Language filter (strict)
        if detected_lang not in ["en", "hi"]:
            logger.warning(f"Unsupported language detected: {detected_lang}")
            return jsonify({
                "transcript": "",
                "normalized": "",
                "error": "Unsupported language detected"
            }), 400

        # Clean and normalize
        filtered = filter_allowed_language(raw_text)
        normalized = normalize_text(filtered)

        logger.info("✅ Transcription successful")
        return jsonify({
            "transcript": filtered,
            "normalized": normalized,
            "language": detected_lang
        }), 200

    except subprocess.TimeoutExpired:
        logger.error("FFmpeg timeout")
        return jsonify({"error": "Audio processing timeout"}), 504

    except subprocess.CalledProcessError as e:
        logger.error(f"FFmpeg error: {e}")
        return jsonify({"error": "Audio processing failed"}), 500

    except Exception as e:
        logger.error(f"Transcription error: {type(e).__name__}: {str(e)}")
        return jsonify({"error": f"Transcription failed: {str(e)}"}), 500

    finally:
        # Cleanup temp files
        for path in [input_path, output_path]:
            if os.path.exists(path):
                try:
                    os.remove(path)
                except Exception as e:
                    logger.warning(f"Failed to cleanup {path}: {e}")


# ─────────────────────────────────────────────────────────────────────────────
# SMS ENDPOINT
# ─────────────────────────────────────────────────────────────────────────────

@app.route("/send-emergency-sms", methods=["POST"])
def send_emergency_sms():
    """
    Send emergency SMS via Fast2SMS API
    Requires: FAST2SMS_API_KEY environment variable
    """
    if not FAST2SMS_API_KEY:
        logger.error("FAST2SMS_API_KEY not configured")
        return jsonify({
            "success": False,
            "message": "SMS service not configured"
        }), 503

    try:
        data = request.get_json()

        if not data:
            logger.warning("Empty JSON body")
            return jsonify({"error": "No JSON body"}), 400

        # Extract incident data
        to_number = data.get("to", "8303794584")
        user_name = data.get("userName", "Guest")
        room = data.get("room", "Unknown")
        transcript = data.get("transcript", "Manual trigger")
        ai_type = data.get("aiType", "EMERGENCY")
        ai_priority = data.get("aiPriority", "HIGH")
        ai_summary = data.get("aiSummary", "Emergency reported")
        lat = data.get("lat")
        lng = data.get("lng")

        # Clean phone number
        clean_number = to_number.replace("+91", "").replace(" ", "").strip()
        logger.info(f"📱 Preparing SMS to: {clean_number}")

        # Build SMS body
        lines = []
        lines.append(f"🚨 EMERGENCY ALERT - {ai_type}")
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

        logger.info(f"Sending SMS (body length: {len(sms_body)})")

        # Call Fast2SMS API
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
            timeout=10
        )

        result = response.json()
        logger.info(f"Fast2SMS response: {result}")

        if result.get("return"):
            logger.info(f"✅ SMS sent successfully to {clean_number}")
            return jsonify({
                "success": True,
                "message": "Emergency SMS sent successfully",
                "smsBody": sms_body,
            }), 200
        else:
            error_msg = result.get("message", "Unknown error")
            logger.error(f"SMS send failed: {error_msg}")
            return jsonify({
                "success": False,
                "message": f"Failed to send SMS: {error_msg}",
                "error": result,
            }), 400

    except http_requests.Timeout:
        logger.error("Fast2SMS API timeout")
        return jsonify({
            "success": False,
            "message": "SMS service timeout"
        }), 504

    except http_requests.RequestException as e:
        logger.error(f"Network error sending SMS: {e}")
        return jsonify({
            "success": False,
            "message": "Network error"
        }), 500

    except Exception as e:
        logger.error(f"Unexpected error in SMS endpoint: {type(e).__name__}: {e}")
        return jsonify({
            "success": False,
            "message": f"Error: {str(e)}"
        }), 500


# ─────────────────────────────────────────────────────────────────────────────
# ERROR HANDLERS
# ─────────────────────────────────────────────────────────────────────────────

@app.errorhandler(404)
def not_found(error):
    logger.warning(f"404 Not Found: {request.path}")
    return jsonify({"error": "Endpoint not found"}), 404


@app.errorhandler(405)
def method_not_allowed(error):
    logger.warning(f"405 Method Not Allowed: {request.method} {request.path}")
    return jsonify({"error": "Method not allowed"}), 405


@app.errorhandler(500)
def internal_error(error):
    logger.error(f"500 Internal Server Error: {error}")
    return jsonify({"error": "Internal server error"}), 500


# ─────────────────────────────────────────────────────────────────────────────
# APPLICATION ENTRY POINT
# ─────────────────────────────────────────────────────────────────────────────

if __name__ == "__main__":
    logger.info("=" * 70)
    logger.info("🚀 RAPID RESPONSE BACKEND - STARTING")
    logger.info("=" * 70)
    
    # In production, Gunicorn will handle this
    # This is only for local testing
    app.run(
        host="0.0.0.0",
        port=PORT,
        debug=DEBUG,
        use_reloader=False
    )
