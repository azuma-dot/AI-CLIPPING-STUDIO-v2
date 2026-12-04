const express = require("express");
const cors = require("cors");
const multer = require("multer");
const { execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const path = require("path");

const execFileAsync = promisify(execFile);
const app = express();
const PORT = process.env.PORT || 8080;

app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "25mb" }));

const TMP_DIR = path.join(__dirname, "tmp");
const CLIPS_DIR = path.join(__dirname, "public", "clips");
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(CLIPS_DIR, { recursive: true });

app.use("/clips", express.static(CLIPS_DIR));

const upload = multer({
  dest: TMP_DIR,
  limits: { fileSize: 500 * 1024 * 1024 }
});

function getCropFilter(aspectRatio = "9:16 Vertical") {
  if (aspectRatio.startsWith("9:16")) {
    return "crop=min(iw\\,ih*9/16):ih,scale=720:1280:flags=lanczos";
  }
  if (aspectRatio.startsWith("1:1")) {
    return "crop=min(iw\\,ih):min(iw\\,ih),scale=720:720:flags=lanczos";
  }
  if (aspectRatio.startsWith("4:5")) {
    return "crop=min(iw\\,ih*4/5):ih,scale=720:900:flags=lanczos";
  }
  return "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2";
}

async function cutVideoSegments(sourcePath, clips, aspectRatio, baseUrl) {
  const vf = getCropFilter(aspectRatio);
  const results = [];

  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const start = Math.max(0, Number(clip.startSec ?? clip.start ?? 0));
    const end = Math.max(start + 2, Number(clip.endSec ?? clip.end ?? start + 12));
    const duration = Math.max(2, end - start);
    const outName = `clip_${Date.now()}_${i}.mp4`;
    const outPath = path.join(CLIPS_DIR, outName);

    await execFileAsync("ffmpeg", [
      "-y", "-ss", String(start), "-i", sourcePath,
      "-t", String(duration), "-vf", vf,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
      "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart",
      outPath
    ]);

    results.push({ ...clip, start, end, videoUrl: `${baseUrl}/clips/${outName}` });
  }
  return results;
}

app.get("/", (_req, res) => res.json({ status: "ok", service: "AI Clipping OS Backend V2" }));
app.get("/health", (_req, res) => res.json({ status: "healthy" }));

app.post("/api/upload-clips", upload.single("video"), async (req, res) => {
  const uploadedPath = req.file?.path;
  try {
    if (!uploadedPath) return res.status(400).json({ error: "No video file received." });
    const aspectRatio = req.body.aspectRatio || "9:16 Vertical";
    const clips = JSON.parse(req.body.clips || "[]");
    const protocol = req.headers["x-forwarded-proto"] || req.protocol;
    const baseUrl = `${protocol}://${req.get("host")}`;
    const cutClips = await cutVideoSegments(uploadedPath, clips, aspectRatio, baseUrl);
    return res.json({ clips: cutClips });
  } catch (err) {
    return res.status(500).json({ error: err.message || "FFmpeg processing failed." });
  } finally {
    if (uploadedPath && fs.existsSync(uploadedPath)) fs.unlink(uploadedPath, () => {});
  }
});

app.listen(PORT, () => console.log(`AI Clipping OS Backend listening on ${PORT}`));
