const express = require("express");
const cors = require("cors");
const multer = require("multer");
const { execFile, spawn } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const path = require("path");
const os = require("os");

const execFileAsync = promisify(execFile);
const app = express();
const PORT = process.env.PORT || 10000;

app.use(cors({ origin: "*" }));
app.use(express.json({ limit: "25mb" }));

const TMP_DIR = path.join(__dirname, "tmp");
const CLIPS_DIR = path.join(__dirname, "public", "clips");
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(CLIPS_DIR, { recursive: true });
app.use("/clips", express.static(CLIPS_DIR));

// 1. Start local PO Token HTTP server on 127.0.0.1:4416
const potEntry = "/opt/bgutil-pot/server/build/main.js";
if (fs.existsSync(potEntry)) {
  const potProc = spawn("node", [potEntry, "--host", "127.0.0.1", "--port", "4416"], {
    stdio: "ignore",
    detached: false
  });
  potProc.on("error", (err) => console.error("PO Token server error:", err.message));
  console.log("PO Token provider started on 127.0.0.1:4416");
}

// 2. Decode Base64 YouTube cookies from Render env var if provided
const COOKIES_PATH = path.join(os.tmpdir(), "yt-cookies.txt");
function refreshCookiesFile() {
  if (!process.env.YT_COOKIES_B64) return null;
  try {
    const raw = Buffer.from(process.env.YT_COOKIES_B64.trim(), "base64").toString("utf8");
    fs.writeFileSync(COOKIES_PATH, raw, { mode: 0o600 });
    return COOKIES_PATH;
  } catch (err) {
    console.error("Failed to decode YT_COOKIES_B64:", err.message);
    return null;
  }
}

const upload = multer({
  dest: TMP_DIR,
  limits: { fileSize: 500 * 1024 * 1024 }
});

// Helper: Validate if a file is a video based on magic bytes
function isVideoFile(filePath) {
  try {
    const fd = fs.openSync(filePath, 'r');
    const buffer = Buffer.alloc(12);
    fs.readSync(fd, buffer, 0, 12, 0);
    fs.closeSync(fd);

    // MP4, MOV, M4V, 3GP, MJ2
    if (buffer.slice(4, 8).toString() === 'ftyp') return true;
    // AVI
    if (buffer.slice(0, 4).toString() === 'RIFF' && buffer.slice(8, 12).toString() === 'AVI ') return true;
    // MKV
    if (buffer[0] === 0x1A && buffer[1] === 0x45 && buffer[2] === 0xDF && buffer[3] === 0xA3) return true;
    // WebM
    if (buffer[0] === 0x1A && buffer[1] === 0x45 && buffer[2] === 0xDF && buffer[3] === 0xA3) return true; // Same as MKV
    // FLV
    if (buffer.slice(0, 3).toString() === 'FLV') return true;
    // WMV/ASF
    if (buffer[0] === 0x30 && buffer[1] === 0x26 && buffer[2] === 0xB2 && buffer[3] === 0x75) return true;
    // OGG
    if (buffer.slice(0, 4).toString() === 'OggS') return true;

    return false;
  } catch (err) {
    console.error("Error checking file type:", err.message);
    return false;
  }
}

function getCropFilter(aspectRatio = "9:16 Vertical") {
  if (aspectRatio.startsWith("9:16")) {
    return "crop=ih*9/16:ih";
  } else if (aspectRatio.startsWith("16:9")) {
    return "crop=ih*16/9:ih";
  } else if (aspectRatio.startsWith("1:1")) {
    return "crop=ih:ih";
  }
  return "crop=ih*9/16:ih";
}

// Endpoint to validate file type before full processing
app.post("/api/validate", upload.single("file"), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ valid: false, error: "No file uploaded" });
  }

  const filePath = req.file.path;
  const isValid = isVideoFile(filePath);

  // Clean up temp file
  fs.unlinkSync(filePath);

  if (!isValid) {
    return res.json({
      valid: false,
      error: "Invalid file type. Please upload a valid video file (MP4, MOV, AVI, MKV, etc.)."
    });
  }

  res.json({ valid: true });
});

app.post("/api/process", upload.single("file"), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: "No file uploaded" });
  }

  const filePath = req.file.path;
  const aspectRatio = req.body.aspectRatio || "9:16 Vertical";
  const outputName = `clip_${Date.now()}.mp4`;
  const outputPath = path.join(CLIPS_DIR, outputName);

  // Validate file type
  if (!isVideoFile(filePath)) {
    fs.unlinkSync(filePath);
    return res.status(400).json({
      error: "Unable to process the uploaded clip. The provided file appears to be a base64 encoded image or a series of images, not a video file. Please upload a valid video file in a supported format such as MP4, AVI, or MOV."
    });
  }

  const cropFilter = getCropFilter(aspectRatio);
  const cmd = `ffmpeg -i "${filePath}" -vf "${cropFilter},scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2" -c:v libx264 -preset fast -crf 23 -c:a aac -b:a 128k "${outputPath}"`;

  try {
    await execFileAsync("sh", ["-c", cmd]);
    fs.unlinkSync(filePath);
    res.json({ success: true, url: `/clips/${outputName}` });
  } catch (err) {
    console.error("FFmpeg error:", err.message);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    res.status(500).json({ error: "Failed to process video. Please try again." });
  }
});

app.listen(PORT, () => {
  console.log(`AI Clipping OS backend running on port ${PORT}`);
});
