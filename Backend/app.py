from flask import Flask, request, jsonify
import whisper
import os
import subprocess
import uuid
import re
import requests as http_requests

# 🔥 FFMPEG PATH
FFMPEG_PATH = "ffmpeg"
os.environ["PATH"] = r"C:\ffmpeg-2026-04-19-git-de18feb0f0-essentials_build\ffmpeg-2026-04-19-git-de18feb0f0-essentials_build\bin;" + os.environ["PATH"]

app = Flask(__name__)

# 🔥 Load Whisper model
model = whisper.load_model("base")

# ─────────────────────────────────────────────────────────────────────────────
# 📱 FAST2SMS CONFIG — Indian SMS Gateway (works for Indian numbers)
# Sign up free at https://www.fast2sms.com/ → Dev API → copy API Key
# ─────────────────────────────────────────────────────────────────────────────
FAST2SMS_API_KEY = os.environ.get("FAST2SMS_API_KEY", "qbTihXr2gNe1D7oVdcw6tYGuZKERsPaJySU3H8zMlIC90ABknp6wJ7GDulonKyjEA03OfSb4CtFBRcYI")


# 🔥 Normalize Hindi / Hinglish → English keywords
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


# 🔥 FILTER → allow only English/Hindi characters
def filter_allowed_language(text):
    # allow:
    # English letters + numbers
    # Hindi Unicode (Devanagari)
    allowed_pattern = r"[^a-zA-Z0-9\s\u0900-\u097F]"

    cleaned = re.sub(allowed_pattern, "", text)
    return cleaned.strip()


@app.route("/transcribe", methods=["POST"])
def transcribe():
    if "audio" not in request.files:
        return jsonify({"error": "No audio file"}), 400

    file = request.files["audio"]

    input_path = f"input_{uuid.uuid4()}.tmp"
    output_path = f"output_{uuid.uuid4()}.wav"

    file.save(input_path)

    try:
        # 🔥 Convert audio
        subprocess.run([
            FFMPEG_PATH,
            "-y",
            "-i", input_path,
            "-ar", "16000",
            "-ac", "1",
            output_path
        ], check=True)

        # 🔥 Transcribe
        result = model.transcribe(
            output_path,
            language="en",  # allow detection
            initial_prompt="Emergency call in India. Only Hindi or English speech.",
            fp16=False
        )

        raw_text = result["text"]
        detected_lang = result.get("language", "unknown")

        print("Detected Language:", detected_lang)

        # 🚨 STRICT LANGUAGE FILTER
        if detected_lang not in ["en", "hi"]:
            return jsonify({
                "transcript": "",
                "normalized": "",
                "error": "Unsupported language detected"
            })

        # 🔥 Clean + normalize
        filtered = filter_allowed_language(raw_text)
        normalized = normalize_text(filtered)

        return jsonify({
            "transcript": filtered,
            "normalized": normalized,
            "language": detected_lang
        })

    except Exception as e:
        print("ERROR:", e)
        return jsonify({"error": str(e)}), 500

    finally:
        if os.path.exists(input_path):
            os.remove(input_path)
        if os.path.exists(output_path):
            os.remove(output_path)


# ─────────────────────────────────────────────────────────────────────────────
# 📱 AUTO-SEND EMERGENCY SMS (via Fast2SMS — India)
# ─────────────────────────────────────────────────────────────────────────────

@app.route("/send-emergency-sms", methods=["POST"])
def send_emergency_sms():
    """
    Auto-sends an AI-generated emergency SMS via Fast2SMS.
    No user interaction needed — fully automatic.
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

        # Strip +91 prefix if present (Fast2SMS wants 10-digit numbers)
        clean_number = to_number.replace("+91", "").replace(" ", "").strip()

        # 🔥 Build SMS body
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

        print(f"📱 Sending SMS to {clean_number}")
        print(f"📱 SMS Body: {sms_body}")

        # 🔥 Send via Fast2SMS API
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
        print(f"📱 Fast2SMS Response: {result}")

        if result.get("return"):
            print(f"✅ SMS sent successfully!")
            return jsonify({
                "success": True,
                "message": "Emergency SMS sent successfully",
                "smsBody": sms_body,
            })
        else:
            print(f"❌ SMS failed: {result}")
            return jsonify({
                "success": False,
                "message": result.get("message", "Failed to send SMS"),
                "error": result,
            }), 500

    except Exception as e:
        print(f"❌ SMS Error: {e}")
        return jsonify({"error": str(e)}), 500


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=5000, debug=True)