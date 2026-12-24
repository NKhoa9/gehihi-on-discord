import fs from "fs";
import path from "path";
import { logger } from "../utils/logger.js";

const ART_IMG = path.resolve("artifacts/img");
const ART_CUSTOM_IMG = path.resolve("artifacts/custom_img");
if (!fs.existsSync(ART_CUSTOM_IMG)) fs.mkdirSync(ART_CUSTOM_IMG, { recursive: true });

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic", ".heif", ".bmp"]);

const MIME_TO_EXT = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/heic": ".heic",
  "image/heif": ".heif",
  "image/bmp": ".bmp",
};

const EXT_TO_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".bmp": "image/bmp",
};

export function getImageMimeType(filepath) {
  const ext = path.extname(String(filepath || "")).toLowerCase();
  return EXT_TO_MIME[ext] || "image/png";
}

function sniffImageMime(buffer) {
  if (!buffer || buffer.length < 4) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) return "image/png";
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return "image/jpeg";
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) return "image/gif";
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
      buffer.length >= 12 && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) return "image/webp";
  if (buffer[0] === 0x42 && buffer[1] === 0x4D) return "image/bmp";
  if (buffer.length >= 12 && buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70) return "image/heic";
  return null;
}

function sanitizeImageName(customName) {
  if (!customName) return `img_${Date.now()}`;
  const stripped = String(customName).trim().replace(/\.(png|jpe?g|gif|webp|heic|heif|bmp)$/i, "");
  return stripped.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^[\s.]+|[\s.]+$/g, "").substring(0, 100) || `img_${Date.now()}`;
}

function resolveUniqueFilename(targetDir, nameBase, ext) {
  let candidate = `${nameBase}${ext}`;
  let counter = 2;
  while (fs.existsSync(path.join(targetDir, candidate))) {
    candidate = `${nameBase}_${counter}${ext}`;
    counter++;
  }
  return candidate;
}

function updateImgInfo(targetDir, filename, entry) {
  try {
    const infoFile = path.join(targetDir, "img_info.json");
    let infoData = {};
    if (fs.existsSync(infoFile)) infoData = JSON.parse(fs.readFileSync(infoFile, "utf8"));
    infoData[filename] = entry;
    fs.writeFileSync(infoFile, JSON.stringify(infoData, null, 2), "utf8");
  } catch (err) {
    logger.error("Failed to update img_info.json:", err.message);
  }
}

export function validateImageBuffer(buffer) {
  if (!buffer || buffer.length < 4) return false;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4E && buffer[3] === 0x47) return true;
  if (buffer[0] === 0xFF && buffer[1] === 0xD8 && buffer[2] === 0xFF) return true;
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) return true;
  if (buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
      buffer.length >= 12 && buffer[8] === 0x57 && buffer[9] === 0x45 && buffer[10] === 0x42 && buffer[11] === 0x50) return true;
  if (buffer[0] === 0x42 && buffer[1] === 0x4D) return true;
  if (buffer.length >= 12 && buffer[4] === 0x66 && buffer[5] === 0x74 && buffer[6] === 0x79 && buffer[7] === 0x70) return true;
  return false;
}

export function getSavedImagesList() {
  try {
    const files = fs.readdirSync(ART_IMG).filter(f => {
      const ext = path.extname(f).toLowerCase();
      return IMAGE_EXTENSIONS.has(ext);
    });

    try {
      const infoFile = path.join(ART_IMG, "img_info.json");
      if (fs.existsSync(infoFile)) {
        let infoData = JSON.parse(fs.readFileSync(infoFile, "utf8"));
        let changed = false;
        const validSet = new Set(files);
        for (const key of Object.keys(infoData)) {
          if (!validSet.has(key)) {
            logger.debug(`[Cache] Auto-deleting dead image info entry: ${key}`);
            delete infoData[key];
            changed = true;
          }
        }
        if (changed) fs.writeFileSync(infoFile, JSON.stringify(infoData, null, 2), "utf8");
      }
    } catch (e) {
      logger.debug("Failed to auto-clean img_info.json:", e.message);
    }
    return files;
  } catch (err) {
    logger.error("Failed to read img directory:", err.message);
    return [];
  }
}

export function getSavedImage(name) {
  const query = String(name || "").trim().toLowerCase();
  if (!query) return null;
  const files = getSavedImagesList();
  // 1. Exact filename match
  let match = files.find(f => f.toLowerCase() === query);
  // 2. Exact basename match (without extension)
  if (!match) match = files.find(f => path.parse(f).name.toLowerCase() === query);
  // 3. Prefix match
  if (!match) match = files.find(f => f.toLowerCase().startsWith(query));
  if (match) return path.join(ART_IMG, match);
  return null;
}

export function saveChatImageToLib(sourcePath, customName = null, meta = {}) {
  if (!sourcePath || !fs.existsSync(sourcePath)) {
    throw new Error("Cached image file not found (it may have expired from history).");
  }

  const buffer = fs.readFileSync(sourcePath);
  if (buffer.length === 0) throw new Error("Image file is empty.");
  if (buffer.length > 25 * 1024 * 1024) {
    throw new Error(`Image too large (${(buffer.length / 1024 / 1024).toFixed(1)}MB)`);
  }
  if (!validateImageBuffer(buffer)) {
    throw new Error("File does not have valid image headers (magic bytes mismatch).");
  }

  const sniffedMime = sniffImageMime(buffer);
  const declaredMime = meta.mimeType ? String(meta.mimeType).split(";")[0].trim().toLowerCase() : "";
  const mime = sniffedMime || (MIME_TO_EXT[declaredMime] ? declaredMime : getImageMimeType(sourcePath));
  const ext = MIME_TO_EXT[mime] || ".png";
  const nameBase = sanitizeImageName(customName);
  const filename = resolveUniqueFilename(ART_IMG, nameBase, ext);
  const filepath = path.join(ART_IMG, filename);

  fs.mkdirSync(ART_IMG, { recursive: true });
  fs.writeFileSync(filepath, buffer);
  logger.log(`[SaveImg] Saved chat image: ${filename} (${(buffer.length / 1024).toFixed(1)}KB, ${mime})`);

  updateImgInfo(ART_IMG, filename, {
    source: "chat",
    originalFilename: meta.originalFilename || path.basename(sourcePath),
    savedAt: new Date().toISOString(),
    sizeBytes: buffer.length,
    mimeType: mime,
  });

  return { filepath, filename, mimeType: mime };
}

async function searchImageFallback(query) {
  try {
    const res = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query + " images")}`, {
       headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36" }
    });
    const text = await res.text();
    const match = text.match(/<img[^>]+src="(\/\/external-content\.duckduckgo\.com\/iu\/\?u=[^"]+)"/i);
    if (match && match[1]) {
       let u = match[1];
       if (u.includes("u=")) {
          return decodeURIComponent(u.split('u=')[1].split('&')[0]);
       }
    }
  } catch (e) {
    logger.debug("[SearchImg] DDG fallback failed:", e.message);
  }
  return null;
}

export async function searchGoogleImage(query) {
  const apiKey = process.env.GOOGLE_SEARCH_API_KEY;
  const cx = process.env.GOOGLE_SEARCH_CX;
  if (!apiKey || !cx) {
    logger.debug("[SearchImg] No Google API keys found. Falling back to DDG scrape.");
    return await searchImageFallback(query);
  }
  try {
    const res = await fetch(`https://www.googleapis.com/customsearch/v1?key=${apiKey}&cx=${cx}&q=${encodeURIComponent(query)}&searchType=image&num=1`);
    if (!res.ok) throw new Error("Google Custom Search API returned an error: " + res.status);
    const data = await res.json();
    if (data.items && data.items.length > 0) return data.items[0].link;
  } catch (err) {
    logger.warn(`[SearchImg] Google API failed (${err.message}); falling back to DDG.`);
    return await searchImageFallback(query);
  }
  return null;
}

const AI_IMAGE_SOURCES = new Set(["chat", "ai", "ai_url", "ai_search"]);

export async function downloadImageToLib(url, customName = null, isCustomUserImg = false, source = null) {
  const targetLib = isCustomUserImg ? ART_CUSTOM_IMG : ART_IMG;
  const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} — server returned an error`);

  const contentType = res.headers.get("content-type") || "";
  const mime = contentType.split(";")[0].trim().toLowerCase();

  const validImageMimes = new Set(["image/png", "image/jpeg", "image/jpg", "image/gif", "image/webp", "image/heic", "image/heif", "image/bmp"]);
  if (!validImageMimes.has(mime)) throw new Error(`URL returned non-image content-type: "${mime}".`);

  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length < 1024) throw new Error(`Image too small (${buffer.length} bytes) — likely a placeholder.`);
  if (buffer.length > 25 * 1024 * 1024) throw new Error(`Image too large (${(buffer.length / 1024 / 1024).toFixed(1)}MB)`);
  if (!validateImageBuffer(buffer)) throw new Error(`File does not have valid image headers (magic bytes mismatch).`);

  const ext = MIME_TO_EXT[mime] || ".png";
  const nameBase = sanitizeImageName(customName);
  const filename = `${nameBase}${ext}`;
  const filepath = path.join(targetLib, filename);

  fs.writeFileSync(filepath, buffer);
  logger.log(`[SaveImg] Validated & saved: ${filename} (${(buffer.length / 1024).toFixed(1)}KB, ${mime})`);
  const resolvedSource = source || (isCustomUserImg ? "custom_img" : "url");
  const origin = AI_IMAGE_SOURCES.has(String(resolvedSource).toLowerCase()) ? "ai" : "manual";
  updateImgInfo(targetLib, filename, {
    source: resolvedSource,
    origin,
    sourceUrl: url,
    downloadedAt: new Date().toISOString(),
    sizeBytes: buffer.length,
    mimeType: mime,
  });
  
  return { filepath, filename };
}
