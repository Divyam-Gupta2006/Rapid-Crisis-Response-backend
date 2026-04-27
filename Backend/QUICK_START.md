# Quick Deployment Cheat Sheet

## One-Command Deployments

### 🎯 Render.com (Best for Hackathon)
1. Push code to GitHub
2. Go to render.com → New Web Service
3. Select repo → Rapid-Response/Backend
4. **Build Command:**
   ```
   pip install -r requirements.txt
   ```
5. **Start Command:**
   ```
   gunicorn -w 2 -b 0.0.0.0:$PORT -t 60 app_production:app
   ```
6. Add Environment Variables:
   ```
   PORT=5000
   FAST2SMS_API_KEY=your_key_here
   GEMINI_API_KEY=your_key_here
   FFMPEG_PATH=ffmpeg
   WHISPER_MODEL=base
   DEBUG=false
   ```
7. Deploy! (5-10 minutes)
8. Copy URL → https://rapid-response-api.onrender.com

### 🚂 Railway.app (Alternative)
1. Go to railway.app → New Project
2. Select GitHub repo
3. Select Backend folder as root
4. Add same environment variables (see above)
5. Deploy! (2-3 minutes)
6. Get URL from Deployments tab

### ☁️ AWS Elastic Beanstalk
```bash
pip install awsebcli
cd Backend
eb init -p python-3.11 rapid-response-api
eb create production
eb setenv FAST2SMS_API_KEY=your_key GEMINI_API_KEY=your_key
git push && eb deploy
eb open  # Opens app in browser
```

---

## Environment Variables

Copy and fill in:
```bash
PORT=5000
DEBUG=false
FAST2SMS_API_KEY=get_from_fast2sms.com
GEMINI_API_KEY=get_from_aistudio.google.com
FFMPEG_PATH=ffmpeg
WHISPER_MODEL=base
```

---

## Testing Deployed API

```bash
# Health Check
curl https://your-url.onrender.com/health

# Test Transcription (need audio file)
curl -X POST https://your-url.onrender.com/transcribe \
  -F "audio=@audio.wav"

# Test SMS
curl -X POST https://your-url.onrender.com/send-emergency-sms \
  -H "Content-Type: application/json" \
  -d '{
    "to": "8303794584",
    "userName": "Test User",
    "room": "101",
    "transcript": "fire help",
    "aiType": "FIRE",
    "aiPriority": "HIGH",
    "aiSummary": "Fire detected"
  }'
```

---

## Update Frontend After Deployment

In `Frontend/app/guest.tsx`, update:
```typescript
// Old (local):
const res = await fetch("http://192.168.106.1:5000/transcribe", {

// New (production):
const res = await fetch("https://your-url.onrender.com/transcribe", {
```

---

## Files Changed

**Created:**
- ✅ `app_production.py` - Production app
- ✅ `requirements.txt` - Dependencies
- ✅ `Procfile` - Deployment config
- ✅ `runtime.txt` - Python version
- ✅ `.env.example` - Env vars template
- ✅ `DEPLOYMENT_GUIDE.md` - Full guide
- ✅ `CHANGES_SUMMARY.md` - What changed

**Original:**
- 📌 `app.py` - Keep as reference

---

## Key Improvements

1. ✅ Dynamic PORT (reads from `$PORT` env var)
2. ✅ No hardcoded API keys (use environment vars)
3. ✅ CORS enabled (frontend can connect)
4. ✅ Health check endpoint (`GET /health`)
5. ✅ Better error handling (proper HTTP status codes)
6. ✅ Structured logging (visible in cloud logs)
7. ✅ Graceful FFmpeg handling (doesn't crash if missing)
8. ✅ Production server (Gunicorn instead of Flask dev server)

---

## Troubleshooting

| Problem | Solution |
|---------|----------|
| Build fails | Check build logs; ensure requirements.txt exists |
| "Service Unavailable" | Check `/health` endpoint; may need FFmpeg buildpack |
| Whisper timeout | Use smaller model: `WHISPER_MODEL=tiny` |
| SMS not sending | Verify `FAST2SMS_API_KEY` is set correctly |
| Frontend can't reach backend | Update frontend URL; check CORS is enabled |

---

## Cost (Monthly)

| Platform | Free Tier | Paid |
|----------|-----------|------|
| Render | 750 hrs (Free) | $7/month (Starter) |
| Railway | $5 credit | $5-20/month |
| AWS EB | 750 hrs free tier | $0.50-5/month |

**For hackathon:** Free tier is enough!

---

## Next Steps

1. ✅ Push Backend files to GitHub
2. ✅ Deploy on Render/Railway
3. ✅ Get deployed URL
4. ✅ Update Frontend URL
5. ✅ Deploy Frontend
6. ✅ Test end-to-end

---

## Support Links

- **Render:** https://render.com/docs
- **Railway:** https://railway.app/docs
- **Gunicorn:** https://gunicorn.org/
- **Flask:** https://flask.palletsprojects.com/
- **Whisper:** https://github.com/openai/whisper

**Good luck! 🚀**
