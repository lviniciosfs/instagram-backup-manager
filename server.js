import express from "express";
import path from "path";
import fs from "fs/promises";
import { createReadStream } from "fs";
import crypto from "crypto";
import os from "os";
import { execFile } from "child_process";
import { promisify } from "util";
import { fileURLToPath } from "url";
import { moveFile } from "./move-file.js";
import { moveToTrash } from "./trash.js";

const app = express();
const PORT = process.env.PORT || 3210;
// The API can move/delete any indexed file on request, so default to
// localhost-only. Set HOST to expose it on the LAN at your own risk.
const HOST = process.env.HOST || "127.0.0.1";
const ROOT = process.cwd();
const execFileAsync = promisify(execFile);
const MAX_FOLDERS = 20;

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(ROOT, "public")));

const imageExt = new Set([".jpg", ".jpeg", ".png", ".webp", ".gif", ".heic", ".avif"]);
const videoExt = new Set([".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv"]);

// Read fresh on every call (not cached in a const) so tests can point at an
// isolated temp file via CONFIG_FILE without ever touching the real config.
function configFilePath() {
  return process.env.CONFIG_FILE ? path.resolve(process.env.CONFIG_FILE) : path.join(ROOT, "config.json");
}

async function readConfig() {
  try {
    return JSON.parse(await fs.readFile(configFilePath(), "utf8"));
  } catch {
    return { folders: [] };
  }
}

async function writeConfig(config) {
  await fs.writeFile(configFilePath(), JSON.stringify(config, null, 2));
}

// Read fresh on every call, same reasoning as configFilePath(): lets tests
// override via BACKUP_PHOTOS_DIR without ever touching the real ~/Documents.
function backupPhotosDir() {
  return process.env.BACKUP_PHOTOS_DIR
    ? path.resolve(expandHome(process.env.BACKUP_PHOTOS_DIR))
    : path.join(os.homedir(), "Documents", "backup-fotos");
}

async function chooseDestinationFolder() {
  if (process.platform !== "darwin") {
    throw new Error("native folder selection is only available on macOS");
  }
  const { stdout } = await execFileAsync("osascript", [
    "-e",
    'POSIX path of (choose folder with prompt "Escolha a pasta de destino")'
  ]);
  return stdout.trim();
}

function expandHome(p) {
  if (!p) return p;
  return p.startsWith("~/") ? path.join(os.homedir(), p.slice(2)) : p;
}

async function resolveMediaFolder(inputPath) {
  const base = path.resolve(expandHome(inputPath));
  if (path.basename(base).toLowerCase() === "media") return base;
  const media = path.join(base, "media");
  const stat = await fs.stat(media);
  if (!stat.isDirectory()) throw new Error("media is not a directory");
  return media;
}

const KNOWN_CATEGORIES = new Set(["posts", "stories", "reels", "archived_posts"]);

// Instagram exports lay media out as media/posts, media/stories, media/reels,
// media/archived_posts (anything else, e.g. "other", falls back to "other").
// This structure is otherwise thrown away by the flat recursive listing, even
// though it is by far the most useful way to distinguish a real post from an
// ephemeral 24h story.
function categoryFor(relativePath, base) {
  const dirRelative = path.dirname(relativePath);
  const topSegment = dirRelative === "." ? path.basename(base) : dirRelative.split(path.sep)[0];
  const lower = topSegment.toLowerCase();
  return KNOWN_CATEGORIES.has(lower) ? lower : "other";
}

async function listFilesRecursive(dir, base = dir) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  // Instagram exports can contain tens of thousands of files across many
  // subfolders; stat-ing and recursing sequentially is slow. Fan out per
  // directory level instead, since Instagram's export folder depth is only
  // 2-3 levels but breadth per folder is high.
  const results = await Promise.all(entries.map(async entry => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return listFilesRecursive(full, base);
    }
    const ext = path.extname(entry.name).toLowerCase();
    const type = imageExt.has(ext) ? "image" : videoExt.has(ext) ? "video" : null;
    if (!type) return [];
    const relativePath = path.relative(base, full);
    const stat = await fs.stat(full);
    return [{
      name: entry.name,
      relativePath,
      fullPath: full,
      type,
      category: categoryFor(relativePath, base),
      size: stat.size,
      modified: stat.mtime.toISOString()
    }];
  }));
  return results.flat();
}

function fileId(folderIndex, relativePath) {
  return crypto.createHash("sha1").update(`${folderIndex}:${relativePath}`).digest("hex");
}

async function getLibrary() {
  const config = await readConfig();
  const items = [];
  const folders = [];
  for (let i = 0; i < config.folders.length; i++) {
    const configured = config.folders[i];
    try {
      const mediaPath = await resolveMediaFolder(configured.path);
      const files = await listFilesRecursive(mediaPath);
      folders.push({ index: i, name: configured.name || path.basename(path.dirname(mediaPath)), path: configured.path, mediaPath, count: files.length, ok: true });
      for (const f of files) {
        items.push({
          ...f,
          id: fileId(i, f.relativePath),
          folderIndex: i,
          folderName: configured.name || path.basename(path.dirname(mediaPath))
        });
      }
    } catch (error) {
      folders.push({ index: i, name: configured.name || `Backup ${i + 1}`, path: configured.path, count: 0, ok: false, error: error.message });
    }
  }
  items.sort((a,b) => new Date(b.modified) - new Date(a.modified));
  return { folders, items };
}

async function findItem(id) {
  const library = await getLibrary();
  return library.items.find(x => x.id === id);
}

app.get("/api/config", async (_req, res) => res.json(await readConfig()));

app.put("/api/config", async (req, res) => {
  // Instagram exports often ship split into more than 3 parts for large
  // accounts, so allow several backup folders instead of a hardcoded 3.
  const folders = Array.isArray(req.body.folders)
    ? req.body.folders
        .filter(f => f && typeof f.path === "string" && f.path.trim())
        .slice(0, MAX_FOLDERS)
        .map(f => ({ name: typeof f.name === "string" ? f.name.trim() : "", path: f.path.trim() }))
    : [];
  const moveDestination = typeof req.body.moveDestination === "string" ? req.body.moveDestination.trim() : "";
  await writeConfig({ folders, moveDestination });
  res.json({ ok: true });
});

app.post("/api/choose-destination", async (_req, res) => {
  try {
    res.json({ path: await chooseDestinationFolder() });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.get("/api/library", async (_req, res) => {
  try { res.json(await getLibrary()); }
  catch (e) { res.status(500).json({ error: e.message }); }
});

app.get("/api/media/:id", async (req, res) => {
  const item = await findItem(req.params.id);
  if (!item) return res.sendStatus(404);
  res.sendFile(item.fullPath);
});

app.get("/api/download/:id", async (req, res) => {
  const item = await findItem(req.params.id);
  if (!item) return res.sendStatus(404);
  res.download(item.fullPath, item.name);
});

app.post("/api/move/:id", async (req, res) => {
  const item = await findItem(req.params.id);
  // JSON here (not sendStatus(404)'s plain-text body), since the client
  // always parses this response as JSON - a plain-text 404 body used to
  // crash the client with "Unexpected token 'N', 'Not Found'...".
  if (!item) return res.status(404).json({ error: "Arquivo não encontrado. Pode já ter sido movido ou excluído." });
  try {
    const result = await moveFile(item, req.body.destinationPath);
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// Fixed one-click destination for a "keeper" quick-backup workflow, separate
// from the generic /api/move above: no destination picker, and the folder
// is created on demand so this works the very first time it's used.
app.get("/api/backup-photos-path", (_req, res) => res.json({ path: backupPhotosDir() }));

app.post("/api/backup-photos/:id", async (req, res) => {
  const item = await findItem(req.params.id);
  if (!item) return res.status(404).json({ error: "Arquivo não encontrado. Pode já ter sido movido ou excluído." });
  try {
    const destination = backupPhotosDir();
    await fs.mkdir(destination, { recursive: true });
    const result = await moveFile(item, destination);
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

app.delete("/api/media/:id", async (req, res) => {
  const item = await findItem(req.params.id);
  if (!item) return res.status(404).json({ error: "Arquivo não encontrado. Pode já ter sido movido ou excluído." });
  try {
    const result = await moveToTrash(item.fullPath);
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

function hashFile(fullPath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    createReadStream(fullPath)
      .on("error", reject)
      .on("data", chunk => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")));
  });
}

app.post("/api/duplicates", async (_req, res) => {
  try {
    const library = await getLibrary();
    const bySize = new Map();
    for (const item of library.items) {
      const group = bySize.get(item.size) || [];
      group.push(item);
      bySize.set(item.size, group);
    }

    const hashes = new Map();
    for (const group of bySize.values()) {
      if (group.length < 2) continue;
      // Instagram video files can be hundreds of MB each; hash them as
      // streams (not full-buffer fs.readFile) so memory use stays bounded
      // even with many same-size candidates in a group.
      const hashed = await Promise.all(group.map(async item => ({ item, hash: await hashFile(item.fullPath) })));
      for (const { item, hash } of hashed) {
        const matches = hashes.get(hash) || [];
        matches.push(item);
        hashes.set(hash, matches);
      }
    }
    res.json([...hashes.entries()].filter(([,v]) => v.length > 1).map(([hash, items]) => ({ hash, items })));
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

export { app };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  app.listen(PORT, HOST, () => {
    console.log(`Instagram Backup Manager: http://localhost:${PORT}`);
  });
}
