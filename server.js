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
app.use(express.json({ limit: "25mb" })); // for base64 payloads

// -----------------------------------------------------------------------------
// Directories & Backup
// -----------------------------------------------------------------------------
const TMP_DIR = path.join(__dirname, "tmp");
const CLIPS_DIR = path.join(__dirname, "public", "clips");
const INDEX_HTML = path.join(__dirname, "index.html");

// Ensure required folders exist
fs.mkdirSync(TMP_DIR, { recursive: true });
fs.mkdirSync(CLIPS_DIR, { recursive: true });

// Automatic backup of index.html (once per server start)
(() => {
  try {
    const timestamp = Date.now();
    const backupPath = `${INDEX_HTML}.backup-${timestamp}`;
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(INDEX_HTML, backupPath);
      console.log(`✅ Backup created: ${path.basename(backupPath)}`);
    }
  } catch (err) {
    console.error("⚠️ Failed to create index.html backup:", err);
  }
})();

// Serve static clips
app.use("/clips", express.static(CLIPS_DIR));

// -----------------------------------------------------------------------------
// PO Token Server (unchanged)
// -----------------------------------------------------------------------------
const potEntry = "/opt/bgutil-pot/server/build/main.js";
if (fs.existsSync(potEntry)) {
  const potProc = spawn("node", [potEntry, "--host", "127.0.0.1", "--port", "4416"], {
    stdio: "ignore",
    detached: false,
  });
  potProc.on("error", (err) => console.error("PO Token server error:", err.message));
  console.log("PO Token provider started on 127.0.0.1:4416");
}

// -----------------------------------------------------------------------------
// YouTube Cookies handling (unchanged)
// -----------------------------------------------------------------------------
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

// -----------------------------------------------------------------------------
// Multer config for multipart uploads
// -----------------------------------------------------------------------------
const upload = multer({
  dest: TMP_DIR,
  limits: { fileSize: 500 * 1024 * 1024 }, // 500 MiB
});

// -----------------------------------------------------------------------------
// Helper: Simple video validation based on MIME type
// -----------------------------------------------------------------------------
function isVideoMime(mime) {
  return typeof mime === "string" && mime.startsWith("video/");
}

// -----------------------------------------------------------------------------
// Route: Upload (multipart OR base64)
// -----------------------------------------------------------------------------
app.post("/upload", upload.single("clip"), async (req, res) => {
  try {
    // 1️⃣ Multipart file upload path
    if (req.file) {
      if (!isVideoMime(req.file.mimetype)) {
        fs.unlinkSync(req.file.path);
        return res.status(400).json({ error: "Uploaded file is not a video." });
      }

      const safeName = `${Date.now()}-${req.file.originalname.replace(/\s+/g, "_")}`;
      const destPath = path.join(CLIPS_DIR, safeName);
      fs.renameSync(req.file.path, destPath);
      return res.json({ url: `/clips/${encodeURIComponent(safeName)}` });
    }

    // 2️⃣ Base64 payload path
    const { videoBase64 } = req.body;
    if (videoBase64) {
      // Expected format: data:video/mp4;base64,....
      const match = videoBase64.match(/^data:video\/(\w+);base64,(.+)$/);
      if (!match) {
        return res.status(400).json({ error: "Invalid Base64 video format." });
      }
      const [, ext, b64data] = match;
      const buffer = Buffer.from(b64data, "base64");
      const filename = `clip-${Date.now()}.${ext}`;
      const destPath = path.join(CLIPS_DIR, filename);
      fs.writeFileSync(destPath, buffer);
      return res.json({ url: `/clips/${filename}` });
    }

    // No recognizable payload
    return res.status(400).json({ error: "No video file or Base64 data provided." });
  } catch (err) {
    console.error("Upload error:", err);
    return res.status(500).json({ error: "Server error while processing upload." });
  }
});

// -----------------------------------------------------------------------------
// Serve the main page (index.html)
// -----------------------------------------------------------------------------
app.get("/", (req, res) => {
  res.sendFile(INDEX_HTML);
});

// -----------------------------------------------------------------------------
// Start server
// -----------------------------------------------------------------------------
app.listen(PORT, () => {
  console.log(`🚀 Server listening on http://localhost:${PORT}`);
});
