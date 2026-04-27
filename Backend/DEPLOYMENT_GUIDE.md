# Rapid Response Backend - Deployment Guide

## Overview

This Flask backend is now **fully deployable** on cloud platforms like:
- ✅ **Render.com**
- ✅ **Railway.app**
- ✅ **Heroku** (legacy)
- ✅ **AWS Elastic Beanstalk**
- ✅ **Google Cloud Run**
- ✅ **Replit Deployments**

---

## What Changed

### ✅ Improvements Made

1. **Dynamic PORT Configuration**
   - Old: `app.run(host="0.0.0.0", port=5000, debug=True)` (hardcoded)
   - New: `PORT = int(os.environ.get("PORT", 5000))` (dynamic)

2. **Environment Variables for Secrets**
   - Removed hardcoded API keys from code
   - All secrets now use `os.environ.get()`
   - Safe for version control

3. **CORS Support**
   - Added `flask-cors` dependency
   - Allows requests from frontend (any origin for demo)

4. **Health Check Endpoint**
   - `GET /health` - for monitoring deployments
   - Returns status and service diagnostics

5. **Better Error Handling**
   - Proper HTTP status codes
   - Graceful fallbacks (e.g., if FFmpeg missing)
   - All responses are JSON

6. **Production Logging**
   - Structured logging output
   - Useful for debugging on cloud platforms
   - Goes to stdout (visible in logs)

7. **Graceful FFmpeg Handling**
   - Checks if FFmpeg available before use
   - Returns 503 Service Unavailable if not
   - No crashes

8. **Gunicorn Configuration**
   - Production-grade WSGI server
   - Auto-scaling workers
   - Proper timeout handling

9. **Python Version Specified**
   - `runtime.txt` - ensures consistent Python 3.11.6

---

## Files Created

```
Backend/
├── app_production.py          ← New: Production-ready app
├── requirements.txt           ← New: Python dependencies
├── Procfile                   ← New: Deployment instructions
├── runtime.txt                ← New: Python version spec
├── .env.example               ← New: Environment variables template
└── app.py                     ← Old: Keep for reference
```

---

## Deployment Instructions

### Option 1: Deploy on Render.com (Recommended for Hackathon) 🚀

**Step 1: Push to GitHub**
```bash
cd Backend
git add .
git commit -m "Add production deployment files"
git push origin main
```

**Step 2: Create Render Account**
- Go to https://render.com
- Sign up (free tier available)
- Connect GitHub account

**Step 3: Create New Web Service**
1. Click "New +" → "Web Service"
2. Select your GitHub repository
3. Fill in details:
   - **Name:** `rapid-response-api`
   - **Environment:** `Python 3`
   - **Build Command:** `pip install -r requirements.txt`
   - **Start Command:** `gunicorn -w 2 -b 0.0.0.0:$PORT -t 60 --log-level info app_production:app`
   - **Plan:** Free (or Starter+)

**Step 4: Add Environment Variables**
In Render dashboard → Environment:
```
PORT=5000
DEBUG=false
FAST2SMS_API_KEY=your_api_key_here
GEMINI_API_KEY=your_api_key_here
FFMPEG_PATH=ffmpeg
WHISPER_MODEL=base
```

**Step 5: Deploy**
- Click "Create Web Service"
- Wait for build (5-10 minutes)
- Copy the URL: `https://rapid-response-api.onrender.com`

**Update Frontend**
In `Frontend/app/guest.tsx`:
```typescript
const BACKEND_URL = "https://rapid-response-api.onrender.com";
const res = await fetch(`${BACKEND_URL}/transcribe`, { ... });
```

---

### Option 2: Deploy on Railway.app 🚂

**Step 1: Push to GitHub**
(same as above)

**Step 2: Create Railway Account**
- Go to https://railway.app
- Sign in with GitHub

**Step 3: Create New Project**
1. Click "New Project" → "GitHub Repo"
2. Select your repo
3. Select the `Backend` folder as root

**Step 4: Add Variables**
In Variables tab:
```
PORT=5000
DEBUG=false
FAST2SMS_API_KEY=your_key
GEMINI_API_KEY=your_key
FFMPEG_PATH=ffmpeg
WHISPER_MODEL=base
```

**Step 5: Deploy**
- Railway auto-deploys on push
- Get URL from "Deployment" tab

---

### Option 3: Deploy on AWS Elastic Beanstalk 🔧

**Step 1: Install EB CLI**
```bash
pip install awsebcli
```

**Step 2: Initialize**
```bash
eb init -p python-3.11 rapid-response-api
```

**Step 3: Create Environment**
```bash
eb create production
```

**Step 4: Set Environment Variables**
```bash
eb setenv \
  FAST2SMS_API_KEY=your_key \
  GEMINI_API_KEY=your_key \
  FFMPEG_PATH=ffmpeg \
  WHISPER_MODEL=base \
  DEBUG=false
```

**Step 5: Deploy**
```bash
git push
eb deploy
```

**Get URL:**
```bash
eb open  # Opens app in browser
```

---

### Option 4: Local Testing Before Deploy

**Step 1: Install Dependencies**
```bash
cd Backend
pip install -r requirements.txt
```

**Step 2: Create .env File**
```bash
# Copy template
cp .env.example .env

# Edit and add your API keys
# nano .env
```

**Step 3: Run Locally**
```bash
python app_production.py
```

**Step 4: Test Endpoints**
```bash
# Health check
curl http://localhost:5000/health

# Transcription (with audio file)
curl -X POST http://localhost:5000/transcribe \
  -F "audio=@test_audio.wav"

# SMS (with JSON)
curl -X POST http://localhost:5000/send-emergency-sms \
  -H "Content-Type: application/json" \
  -d '{
    "to": "8303794584",
    "userName": "Test",
    "room": "101",
    "transcript": "fire fire help",
    "aiType": "FIRE",
    "aiPriority": "HIGH",
    "aiSummary": "Fire detected"
  }'
```

---

## Important: FFmpeg in Production

### Problem
FFmpeg is **not pre-installed** on cloud platforms. You need to add it.

### Solution: Use Buildpacks

#### For Render:
Create `render.yaml`:
```yaml
services:
  - type: web
    name: rapid-response-api
    env: python
    buildCommand: pip install -r requirements.txt && apt-get update && apt-get install -y ffmpeg
    startCommand: gunicorn -w 2 -b 0.0.0.0:$PORT -t 60 app_production:app
```

#### For Railway:
Add `nixpacks.toml`:
```toml
[phases.build]
cmds = ["pip install -r requirements.txt"]

[phases.start]
cmd = "gunicorn -w 2 -b 0.0.0.0:$PORT -t 60 app_production:app"

[packages]
ffmpeg = "5.1.2"
```

#### For AWS Elastic Beanstalk:
Create `.ebextensions/ffmpeg.config`:
```yaml
commands:
  01_install_ffmpeg:
    command: "sudo yum install -y ffmpeg"
    leader_only: true
```

---

## API Endpoints

### Health Check (Deployment Monitoring)
```
GET /health
Response: {
  "status": "ok",
  "service": "rapid-response-backend",
  "whisper_loaded": true,
  "ffmpeg_available": true
}
```

### Transcribe Audio
```
POST /transcribe
Content-Type: multipart/form-data
Body: audio file

Response: {
  "transcript": "fire help",
  "normalized": "fire help",
  "language": "en"
}
```

### Send Emergency SMS
```
POST /send-emergency-sms
Content-Type: application/json
Body: {
  "to": "8303794584",
  "userName": "John",
  "room": "201",
  "transcript": "...",
  "aiType": "FIRE",
  "aiPriority": "HIGH",
  "aiSummary": "..."
}

Response: {
  "success": true,
  "message": "Emergency SMS sent successfully"
}
```

---

## Environment Variables Reference

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `PORT` | No | 5000 | Server port (auto-set by platform) |
| `DEBUG` | No | false | Debug mode (don't enable in production) |
| `FAST2SMS_API_KEY` | Yes | (empty) | API key from fast2sms.com |
| `GEMINI_API_KEY` | Yes | (empty) | API key from Google AI Studio |
| `FFMPEG_PATH` | No | ffmpeg | Path to FFmpeg binary |
| `WHISPER_MODEL` | No | base | Whisper model: tiny, base, small, medium, large |

---

## Troubleshooting

### Problem: "Service Unavailable" when transcribing
**Causes:**
1. FFmpeg not installed
2. Whisper model not loaded
3. Out of memory

**Solutions:**
- Check `/health` endpoint status
- Use smaller Whisper model (`tiny` instead of `base`)
- Increase RAM allocation

### Problem: "No audio file" error
**Cause:** Frontend sending request incorrectly

**Solution:**
```typescript
// Correct way:
const formData = new FormData();
formData.append("audio", {
  uri,
  name: "audio.wav",
  type: "audio/wav",
} as unknown as Blob);

const res = await fetch(`${BACKEND_URL}/transcribe`, {
  method: "POST",
  body: formData,
});
```

### Problem: SMS not sending
**Causes:**
1. `FAST2SMS_API_KEY` not set
2. Invalid phone number
3. API key expired/invalid

**Solutions:**
- Verify API key in environment variables
- Check Fast2SMS API documentation
- Test API key locally first

### Problem: Build fails on Render
**Cause:** Missing system dependencies

**Solution:** Add to Build Command:
```
pip install -r requirements.txt && apt-get update && apt-get install -y ffmpeg
```

---

## Monitoring & Logs

### View Logs on Render
Dashboard → Service → Logs tab (real-time)

### View Logs on Railway
Project → Deployments → Logs tab

### Health Check from CLI
```bash
curl https://your-deployed-url.onrender.com/health
```

---

## Performance Tips

1. **Use smaller Whisper model**
   ```
   WHISPER_MODEL=tiny    # Fastest, less accurate
   WHISPER_MODEL=base    # Balanced (default)
   ```

2. **Optimize Gunicorn workers**
   ```
   gunicorn -w 4 -b 0.0.0.0:$PORT  # 4 workers
   ```

3. **Enable gzip compression**
   Add to Gunicorn: `--access-logfile -`

4. **Cache Whisper model**
   Runs on first request (loads model)

---

## Cost Estimates (Hackathon)

| Platform | Free Tier | Cost |
|----------|-----------|------|
| **Render** | 750 hrs/month | $7-50/month after |
| **Railway** | $5 credit/month | Pay-as-you-go (~$5-20) |
| **Heroku** | Deprecated | $7-50/month |
| **AWS EB** | 750 hrs/month | $0.50-5/month |

**Recommendation:** Use Render or Railway free tier for hackathon demo

---

## Next Steps

1. ✅ Push Backend files to GitHub
2. ✅ Deploy on Render/Railway using this guide
3. ✅ Update Frontend `guest.tsx` with deployed URL
4. ✅ Redeploy Frontend
5. ✅ Test end-to-end from mobile app

---

## Support

If deployment fails:
1. Check `/health` endpoint
2. Review platform logs
3. Verify environment variables are set
4. Ensure FFmpeg is installed (use buildpack)
5. Check API keys are valid

---

**Good luck with your hackathon! 🚀**
