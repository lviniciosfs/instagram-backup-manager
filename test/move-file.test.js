import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { moveFile } from "../move-file.js";

async function makePaths() {
  const root = await mkdtemp(path.join(os.tmpdir(), "backup-manager-"));
  const sourceDirectory = path.join(root, "source");
  const destinationDirectory = path.join(root, "destination");
  await Promise.all([mkdir(sourceDirectory), mkdir(destinationDirectory)]);
  return { sourceDirectory, destinationDirectory };
}

test("moves media into selected destination folder", async () => {
  const { sourceDirectory, destinationDirectory } = await makePaths();
  const sourcePath = path.join(sourceDirectory, "photo.jpg");
  await writeFile(sourcePath, "photo bytes");

  const result = await moveFile({ fullPath: sourcePath, name: "photo.jpg" }, destinationDirectory);

  assert.equal(result.destinationPath, path.join(destinationDirectory, "photo.jpg"));
  assert.equal(await readFile(result.destinationPath, "utf8"), "photo bytes");
  await assert.rejects(readFile(sourcePath));
});

test("does not overwrite an existing file in selected destination", async () => {
  const { sourceDirectory, destinationDirectory } = await makePaths();
  const sourcePath = path.join(sourceDirectory, "photo.jpg");
  await Promise.all([
    writeFile(sourcePath, "new photo"),
    writeFile(path.join(destinationDirectory, "photo.jpg"), "existing photo")
  ]);

  await assert.rejects(
    moveFile({ fullPath: sourcePath, name: "photo.jpg" }, destinationDirectory),
    /already exists/
  );
  assert.equal(await readFile(sourcePath, "utf8"), "new photo");
});

test("rejects a missing destination folder", async () => {
  const { sourceDirectory } = await makePaths();
  const sourcePath = path.join(sourceDirectory, "clip.mp4");
  await writeFile(sourcePath, "video bytes");

  await assert.rejects(
    moveFile({ fullPath: sourcePath, name: "clip.mp4" }, path.join(sourceDirectory, "missing")),
    /destination is not a directory/
  );
});

test("rejects source folder as destination", async () => {
  const { sourceDirectory } = await makePaths();
  const sourcePath = path.join(sourceDirectory, "clip.mp4");
  await writeFile(sourcePath, "video bytes");

  await assert.rejects(
    moveFile({ fullPath: sourcePath, name: "clip.mp4" }, sourceDirectory),
    /source and destination are the same/
  );
});

test("requires a destination folder", async () => {
  await assert.rejects(
    moveFile({ fullPath: "/tmp/clip.mp4", name: "clip.mp4" }, ""),
    /destination folder is required/
  );
});

test("should give a friendly error message when the source file has already been moved or deleted", async () => {
  const { sourceDirectory, destinationDirectory } = await makePaths();
  const concurrentlyDeletedSourcePath = path.join(sourceDirectory, "gone.jpg");

  await assert.rejects(
    moveFile({ fullPath: concurrentlyDeletedSourcePath, name: "gone.jpg" }, destinationDirectory),
    /source file no longer exists/
  );
});
