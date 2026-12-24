import fs from "fs";
import path from "path";
import { logger } from "../utils/logger.js";
import { validateImageBuffer } from "./images.js";

const ART_IMG = path.resolve("artifacts/img");
const ART_CUSTOM_IMG = path.resolve("artifacts/custom_img");
const ART_GEN_IMG = path.resolve("artifacts/gen_img");
const ART_GEN_VID = path.resolve("artifacts/gen_vid");
const ART_CACHE = path.resolve("artifacts/cache");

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
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".pdf": "application/pdf",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "text/plain; charset=utf-8",
  ".ts": "text/plain; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".log": "text/plain; charset=utf-8",
};

const AI_SOURCES = new Set(["chat", "ai", "ai_url", "ai_search"]);

export function classifyImageOrigin(meta = {}) {
  if (meta?.origin === "ai" || meta?.origin === "manual") return meta.origin;
  const src = String(meta?.source || "").toLowerCase();
  return AI_SOURCES.has(src) ? "ai" : "manual";
}

export const ARTIFACT_BUCKETS = {
  img_manual: {
    key: "img_manual",
    dir: ART_IMG,
    originFilter: "manual",
    label: "Manual Saved",
    pathLabel: "artifacts/img (manual)",
    description: "Images added via /add_image, Web UI upload, or promoted from other buckets",
    allowUpload: true,
    allowRename: true,
    allowPromote: false,
  },
  img_ai: {
    key: "img_ai",
    dir: ART_IMG,
    originFilter: "ai",
    label: "AI Saved",
    pathLabel: "artifacts/img (AI)",
    description: "Images the bot saved itself from chat, URL, or search",
    allowUpload: false,
    allowRename: true,
    allowPromote: false,
  },
  custom_img: {
    key: "custom_img",
    dir: ART_CUSTOM_IMG,
    label: "User Uploads",
    pathLabel: "artifacts/custom_img",
    description: "Images contributed via /add_custom_img",
    allowUpload: false,
    allowRename: true,
    allowPromote: true,
  },
  gen_img: {
    key: "gen_img",
    dir: ART_GEN_IMG,
    label: "Generated Images",
    pathLabel: "artifacts/gen_img",
    description: "Images created via [IMGGEN]",
    allowUpload: false,
    allowRename: true,
    allowPromote: true,
  },
  gen_vid: {
    key: "gen_vid",
    dir: ART_GEN_VID,
    label: "Generated Videos",
    pathLabel: "artifacts/gen_vid",
    description: "Videos created via [VIDGEN]",
    allowUpload: false,
    allowRename: true,
    allowPromote: false,
  },
  cache: {
    key: "cache",
    dir: ART_CACHE,
    label: "Attachment Cache",
    pathLabel: "artifacts/cache",
    description: "Temporary cached attachments from chat history",
    allowUpload: false,
    allowRename: false,
    allowPromote: true,
  },
};

const LEGACY_IMG_BUCKET = {
  key: "img",
  dir: ART_IMG,
  originFilter: null,
  label: "Saved Images (All)",
  pathLabel: "artifacts/img",
  description: "All images in bot library (manual + AI-saved)",
  allowUpload: true,
  allowRename: true,
  allowPromote: false,
};

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const META_FILENAME = "img_info.json";

function getBucket(bucketKey) {
  const key = String(bucketKey || "").trim();
  if (key === "img") return LEGACY_IMG_BUCKET;
  return ARTIFACT_BUCKETS[key] || null;
}

export function getArtifactMimeType(filepath) {
  const ext = path.extname(String(filepath || "")).toLowerCase();
  return EXT_TO_MIME[ext] || "application/octet-stream";
}

function getArtifactKind(mimeType) {
  const lower = String(mimeType || "").toLowerCase();
  if (lower.startsWith("image/")) return "image";
  if (lower.startsWith("video/")) return "video";
  if (lower.startsWith("audio/")) return "audio";
  if (lower.startsWith("text/") || lower.startsWith("application/json")) return "text";
  return "other";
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

function sanitizeBaseName(name) {
  const stripped = String(name || "").trim().replace(/\.(png|jpe?g|gif|webp|heic|heif|bmp|mp4|webm|mov)$/i, "");
  return stripped.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").replace(/^[\s.]+|[\s.]+$/g, "").substring(0, 100) || `img_${Date.now()}`;
}

function resolveUniqueFilename(dir, baseName, ext) {
  let candidate = `${baseName}${ext}`;
  let counter = 2;
  while (fs.existsSync(path.join(dir, candidate))) {
    candidate = `${baseName}_${counter}${ext}`;
    counter++;
  }
  return candidate;
}

function readInfoMap(dir) {
  try {
    const infoFile = path.join(dir, META_FILENAME);
    if (fs.existsSync(infoFile)) {
      const parsed = JSON.parse(fs.readFileSync(infoFile, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    }
  } catch (err) {
    logger.debug(`[Artifacts] Failed to read ${META_FILENAME}:`, err.message);
  }
  return {};
}

function writeInfoMap(dir, infoMap) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, META_FILENAME), JSON.stringify(infoMap, null, 2), "utf8");
  } catch (err) {
    logger.error(`[Artifacts] Failed to write ${META_FILENAME}:`, err.message);
  }
}

export function resolveArtifactFile(bucketKey, filename) {
  const bucket = getBucket(bucketKey);
  if (!bucket) return null;
  const safeName = path.basename(String(filename || "").trim());
  if (!safeName || safeName === "." || safeName === ".." || safeName === META_FILENAME) return null;
  const dirResolved = path.resolve(bucket.dir);
  const fileResolved = path.resolve(dirResolved, safeName);
  if (!fileResolved.startsWith(dirResolved + path.sep)) return null;
  if (!fs.existsSync(fileResolved)) return null;
  const stat = fs.statSync(fileResolved);
  if (!stat.isFile()) return null;
  const mimeType = getArtifactMimeType(fileResolved);
  return {
    filepath: fileResolved,
    filename: safeName,
    bucket: bucket.key,
    mimeType,
    kind: getArtifactKind(mimeType),
    sizeBytes: stat.size,
    mtime: stat.mtime.toISOString(),
  };
}

export function listArtifacts(bucketKey = "img_manual") {
  const bucket = getBucket(bucketKey);
  if (!bucket) return { success: false, error: `Unknown artifact bucket: ${bucketKey}` };

  fs.mkdirSync(bucket.dir, { recursive: true });
  const infoMap = readInfoMap(bucket.dir);
  const entries = fs.readdirSync(bucket.dir);
  const items = [];
  let totalBytes = 0;

  for (const name of entries) {
    if (name === META_FILENAME) continue;
    const full = path.join(bucket.dir, name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;

    const meta = infoMap[name] || {};
    const origin = bucket.dir === ART_IMG ? classifyImageOrigin(meta) : null;
    if (bucket.originFilter && origin !== bucket.originFilter) continue;

    const mimeType = meta.mimeType || getArtifactMimeType(name);
    const kind = getArtifactKind(mimeType);
    totalBytes += stat.size;

    items.push({
      name,
      bucket: bucket.key,
      sizeBytes: stat.size,
      mimeType,
      kind,
      origin,
      updatedAt: meta.savedAt || meta.downloadedAt || stat.mtime.toISOString(),
      source: meta.source || (meta.sourceUrl ? "url" : null),
      sourceUrl: meta.sourceUrl || null,
      originalFilename: meta.originalFilename || null,
      canPromote: Boolean(bucket.allowPromote && kind === "image"),
      canRename: Boolean(bucket.allowRename),
    });
  }

  items.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

  return {
    success: true,
    bucket: {
      key: bucket.key,
      label: bucket.label,
      pathLabel: bucket.pathLabel,
      description: bucket.description,
      allowUpload: bucket.allowUpload,
      allowRename: bucket.allowRename,
      allowPromote: bucket.allowPromote,
    },
    totalCount: items.length,
    totalBytes,
    items,
  };
}

export function getArtifactsSummary() {
  return Object.values(ARTIFACT_BUCKETS).map((bucket) => {
    const listed = listArtifacts(bucket.key);
    return {
      key: bucket.key,
      label: bucket.label,
      pathLabel: bucket.pathLabel,
      description: bucket.description,
      allowUpload: bucket.allowUpload,
      allowRename: bucket.allowRename,
      allowPromote: bucket.allowPromote,
      count: listed.totalCount || 0,
      totalBytes: listed.totalBytes || 0,
    };
  });
}

export function saveUploadedImageToLib(buffer, customName = null, declaredMime = "") {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { success: false, error: "Uploaded image is empty." };
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return { success: false, error: `Image exceeds ${MAX_UPLOAD_BYTES / 1024 / 1024}MB limit.` };
  }
  if (!validateImageBuffer(buffer)) {
    return { success: false, error: "File is not a valid image (invalid magic bytes)." };
  }

  const sniffed = sniffImageMime(buffer);
  const cleanDeclared = String(declaredMime || "").split(";")[0].trim().toLowerCase();
  const mime = sniffed || (MIME_TO_EXT[cleanDeclared] ? cleanDeclared : "image/png");
  const ext = MIME_TO_EXT[mime] || ".png";
  const baseName = sanitizeBaseName(customName);
  const filename = resolveUniqueFilename(ART_IMG, baseName, ext);
  const filepath = path.join(ART_IMG, filename);

  fs.mkdirSync(ART_IMG, { recursive: true });
  fs.writeFileSync(filepath, buffer);

  const infoMap = readInfoMap(ART_IMG);
  infoMap[filename] = {
    source: "web_upload",
    origin: "manual",
    originalFilename: customName ? String(customName) : filename,
    savedAt: new Date().toISOString(),
    sizeBytes: buffer.length,
    mimeType: mime,
  };
  writeInfoMap(ART_IMG, infoMap);
  logger.log(`[Artifacts] Uploaded image to library: ${filename} (${(buffer.length / 1024).toFixed(1)}KB)`);

  return { success: true, filename, mimeType: mime, sizeBytes: buffer.length };
}

export function renameArtifact(bucketKey, oldName, newName) {
  const bucket = getBucket(bucketKey);
  if (!bucket) return { success: false, error: "Unknown artifact bucket." };
  if (!bucket.allowRename) return { success: false, error: `Renaming is disabled for ${bucket.label}.` };

  const target = resolveArtifactFile(bucketKey, oldName);
  if (!target) return { success: false, error: "File not found." };

  const infoMap = readInfoMap(bucket.dir);
  if (bucket.originFilter && classifyImageOrigin(infoMap[target.filename]) !== bucket.originFilter) {
    return { success: false, error: `File does not belong to ${bucket.label}.` };
  }

  const ext = path.extname(target.filename);
  const rawNew = String(newName || "").trim();
  if (!rawNew) return { success: false, error: "New name is required." };

  const baseName = sanitizeBaseName(rawNew);
  const desired = `${baseName}${ext}`;
  if (desired === target.filename) {
    return { success: true, filename: desired, unchanged: true };
  }

  const finalName = resolveUniqueFilename(bucket.dir, baseName, ext);
  const nextPath = path.join(bucket.dir, finalName);
  fs.renameSync(target.filepath, nextPath);

  if (infoMap[target.filename]) {
    infoMap[finalName] = infoMap[target.filename];
    delete infoMap[target.filename];
    writeInfoMap(bucket.dir, infoMap);
  }

  logger.log(`[Artifacts] Renamed ${bucket.key}/${target.filename} -> ${finalName}`);
  return { success: true, oldName: target.filename, filename: finalName };
}

export function deleteArtifact(bucketKey, filename) {
  const bucket = getBucket(bucketKey);
  if (!bucket) return { success: false, error: "Unknown artifact bucket." };

  const target = resolveArtifactFile(bucketKey, filename);
  if (!target) return { success: false, error: "File not found." };

  const infoMap = readInfoMap(bucket.dir);
  if (bucket.originFilter && classifyImageOrigin(infoMap[target.filename]) !== bucket.originFilter) {
    return { success: false, error: `File does not belong to ${bucket.label}.` };
  }

  fs.unlinkSync(target.filepath);

  if (infoMap[target.filename]) {
    delete infoMap[target.filename];
    writeInfoMap(bucket.dir, infoMap);
  }

  logger.log(`[Artifacts] Deleted ${bucket.key}/${target.filename}`);
  return { success: true, deleted: target.filename };
}

export function clearArtifactBucket(bucketKey) {
  const bucket = getBucket(bucketKey);
  if (!bucket) return { success: false, error: "Unknown artifact bucket." };

  fs.mkdirSync(bucket.dir, { recursive: true });
  const infoFile = path.join(bucket.dir, META_FILENAME);
  const infoMap = readInfoMap(bucket.dir);
  let infoChanged = false;
  let deletedCount = 0;

  for (const name of fs.readdirSync(bucket.dir)) {
    if (name === META_FILENAME) continue;
    if (bucket.originFilter && classifyImageOrigin(infoMap[name]) !== bucket.originFilter) continue;
    const full = path.join(bucket.dir, name);
    try {
      const stat = fs.statSync(full);
      if (stat.isFile()) {
        fs.unlinkSync(full);
        deletedCount++;
        if (infoMap[name]) {
          delete infoMap[name];
          infoChanged = true;
        }
      }
    } catch (err) {
      logger.warn(`[Artifacts] Failed to delete ${bucket.key}/${name}:`, err.message);
    }
  }

  if (fs.existsSync(infoFile) && (infoChanged || !bucket.originFilter)) {
    writeInfoMap(bucket.dir, bucket.originFilter ? infoMap : {});
  }

  logger.log(`[Artifacts] Cleared ${deletedCount} file(s) from ${bucket.pathLabel}`);
  return { success: true, deletedCount };
}

export function promoteArtifactToLibrary(bucketKey, filename, customName = null) {
  if (bucketKey === "img" || bucketKey === "img_manual" || bucketKey === "img_ai") {
    return { success: false, error: "File is already in Saved Images." };
  }
  const source = resolveArtifactFile(bucketKey, filename);
  if (!source) return { success: false, error: "Source file not found." };

  const buffer = fs.readFileSync(source.filepath);
  if (!validateImageBuffer(buffer)) {
    return { success: false, error: "Only valid image files can be added to Saved Images." };
  }

  const sniffed = sniffImageMime(buffer);
  const mime = sniffed || (MIME_TO_EXT[source.mimeType] ? source.mimeType : "image/png");
  const ext = MIME_TO_EXT[mime] || ".png";
  const baseName = sanitizeBaseName(customName || path.parse(source.filename).name);
  const nextName = resolveUniqueFilename(ART_IMG, baseName, ext);
  const destPath = path.join(ART_IMG, nextName);

  fs.mkdirSync(ART_IMG, { recursive: true });
  fs.writeFileSync(destPath, buffer);

  const infoMap = readInfoMap(ART_IMG);
  infoMap[nextName] = {
    source: bucketKey,
    origin: "manual",
    originalFilename: source.filename,
    savedAt: new Date().toISOString(),
    sizeBytes: buffer.length,
    mimeType: mime,
  };
  writeInfoMap(ART_IMG, infoMap);

  logger.log(`[Artifacts] Promoted ${bucketKey}/${source.filename} -> img/${nextName}`);
  return { success: true, filename: nextName, mimeType: mime, sizeBytes: buffer.length };
}
