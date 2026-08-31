import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { app } from "../server.js";

async function withServer(t, run) {
  const server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  const isolatedTempDir = await mkdtemp(path.join(os.tmpdir(), "backup-manager-config-"));
  const previousConfigFile = process.env.CONFIG_FILE;
  process.env.CONFIG_FILE = path.join(isolatedTempDir, "config.json");

  const previousBackupPhotosDir = process.env.BACKUP_PHOTOS_DIR;
  const backupPhotosDirNotYetCreated = path.join(isolatedTempDir, "backup-fotos-target");
  process.env.BACKUP_PHOTOS_DIR = backupPhotosDirNotYetCreated;

  t.after(() => {
    process.env.CONFIG_FILE = previousConfigFile;
    process.env.BACKUP_PHOTOS_DIR = previousBackupPhotosDir;
    return new Promise(resolve => server.close(resolve));
  });

  return run(baseUrl);
}

async function makeBackupFolder(fileCount) {
  const root = await mkdtemp(path.join(os.tmpdir(), "backup-manager-server-"));
  const media = path.join(root, "media", "nested");
  await mkdir(media, { recursive: true });
  for (let i = 0; i < fileCount; i++) {
    await writeFile(path.join(media, `photo-${i}.jpg`), `bytes-${i}`);
  }
  return path.join(root, "media");
}

test("should list media from more than three configured backup folders", async t => {
  await withServer(t, async baseUrl => {
    const folderPaths = await Promise.all([2, 3, 1, 2, 1].map(count => makeBackupFolder(count)));
    const folders = folderPaths.map((p, i) => ({ name: `Backup ${i + 1}`, path: p }));

    const putResponse = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders, moveDestination: "" })
    });
    assert.equal(putResponse.status, 200);

    const savedConfig = await fetch(`${baseUrl}/api/config`).then(r => r.json());
    assert.equal(savedConfig.folders.length, 5, "all 5 folders should be persisted, not capped at 3");

    const library = await fetch(`${baseUrl}/api/library`).then(r => r.json());
    assert.equal(library.items.length, 9, "should recursively find files nested in subfolders across all folders");
    assert.equal(library.folders.length, 5);
  });
});

test("should find duplicate files by content across folders using streamed hashing", async t => {
  await withServer(t, async baseUrl => {
    const root = await mkdtemp(path.join(os.tmpdir(), "backup-manager-dupes-"));
    const mediaA = path.join(root, "a", "media");
    const mediaB = path.join(root, "b", "media");
    await mkdir(mediaA, { recursive: true });
    await mkdir(mediaB, { recursive: true });
    const sameContent = "identical bytes across two backups";
    await writeFile(path.join(mediaA, "dup.jpg"), sameContent);
    await writeFile(path.join(mediaB, "dup.jpg"), sameContent);
    await writeFile(path.join(mediaA, "unique.jpg"), "one of a kind");

    await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        folders: [{ name: "A", path: mediaA }, { name: "B", path: mediaB }],
        moveDestination: ""
      })
    });

    const groups = await fetch(`${baseUrl}/api/duplicates`, { method: "POST" }).then(r => r.json());
    assert.equal(groups.length, 1);
    assert.equal(groups[0].items.length, 2);
    assert.deepEqual(new Set(groups[0].items.map(i => i.name)), new Set(["dup.jpg"]));
  });
});

test("should reject configuring more than the maximum number of backup folders", async t => {
  await withServer(t, async baseUrl => {
    const folders = Array.from({ length: 25 }, (_, i) => ({ name: `B${i}`, path: `/tmp/does-not-exist-${i}` }));
    await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders, moveDestination: "" })
    });

    const savedConfig = await fetch(`${baseUrl}/api/config`).then(r => r.json());
    assert.equal(savedConfig.folders.length, 20, "should cap at MAX_FOLDERS instead of accepting unlimited entries");
  });
});

test("should tag each item with its Instagram export category when listing the library", async t => {
  await withServer(t, async baseUrl => {
    const root = await mkdtemp(path.join(os.tmpdir(), "backup-manager-category-"));
    const media = path.join(root, "media");
    await mkdir(path.join(media, "posts"), { recursive: true });
    await mkdir(path.join(media, "stories"), { recursive: true });
    await mkdir(path.join(media, "reels"), { recursive: true });
    await mkdir(path.join(media, "archived_posts"), { recursive: true });
    await mkdir(path.join(media, "random_export_folder"), { recursive: true });
    await writeFile(path.join(media, "posts", "a.jpg"), "post");
    await writeFile(path.join(media, "stories", "b.jpg"), "story");
    await writeFile(path.join(media, "reels", "c.mp4"), "reel");
    await writeFile(path.join(media, "archived_posts", "d.jpg"), "archived");
    await writeFile(path.join(media, "random_export_folder", "e.jpg"), "unrecognized");

    await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders: [{ name: "Backup", path: media }], moveDestination: "" })
    });

    const library = await fetch(`${baseUrl}/api/library`).then(r => r.json());
    const categoryByName = Object.fromEntries(library.items.map(item => [item.name, item.category]));

    assert.equal(categoryByName["a.jpg"], "posts");
    assert.equal(categoryByName["b.jpg"], "stories");
    assert.equal(categoryByName["c.mp4"], "reels");
    assert.equal(categoryByName["d.jpg"], "archived_posts");
    assert.equal(categoryByName["e.jpg"], "other", "should fall back to other for an unrecognized top-level folder name");
  });
});

test("should move a selected file into the fixed backup-fotos folder, creating it if missing", async t => {
  await withServer(t, async baseUrl => {
    const sourceMedia = await makeBackupFolder(1);
    await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ folders: [{ name: "Backup", path: sourceMedia }], moveDestination: "" })
    });

    const library = await fetch(`${baseUrl}/api/library`).then(r => r.json());
    const item = library.items[0];
    const pathInfo = await fetch(`${baseUrl}/api/backup-photos-path`).then(r => r.json());

    const moveResponse = await fetch(`${baseUrl}/api/backup-photos/${item.id}`, { method: "POST" });
    const moveData = await moveResponse.json();

    assert.equal(moveResponse.status, 200);
    assert.equal(moveData.destinationPath, path.join(pathInfo.path, item.name), "should move into the fixed backup-fotos path, not an arbitrary one");
    assert.equal(await readFile(moveData.destinationPath, "utf8"), "bytes-0");

    const libraryAfter = await fetch(`${baseUrl}/api/library`).then(r => r.json());
    assert.equal(libraryAfter.items.length, 0, "file should no longer appear in the original backup folder");
  });
});

test("should return a JSON error body (not a plain-text 404) when backing up an id that does not exist", async t => {
  await withServer(t, async baseUrl => {
    const response = await fetch(`${baseUrl}/api/backup-photos/does-not-exist`, { method: "POST" });
    assert.equal(response.status, 404);
    const data = await response.json();
    assert.ok(data.error, "body should be JSON with an error message, not a plain-text 404");
  });
});

test("should return a JSON error body (not a plain-text 404) when moving an id that does not exist", async t => {
  await withServer(t, async baseUrl => {
    const response = await fetch(`${baseUrl}/api/move/does-not-exist`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ destinationPath: "/tmp" })
    });
    assert.equal(response.status, 404);
    const data = await response.json();
    assert.ok(data.error, "body should be JSON with an error message, not a plain-text 404");
  });
});

test("should return a JSON error body (not a plain-text 404) when deleting an id that does not exist", async t => {
  await withServer(t, async baseUrl => {
    const response = await fetch(`${baseUrl}/api/media/does-not-exist`, { method: "DELETE" });
    assert.equal(response.status, 404);
    const data = await response.json();
    assert.ok(data.error, "body should be JSON with an error message, not a plain-text 404");
  });
});
