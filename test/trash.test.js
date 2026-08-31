import assert from "node:assert/strict";
import test from "node:test";

import { moveToTrash } from "../trash.js";

test("should ask Finder to trash the file when platform is darwin", async () => {
  const calls = [];
  const result = await moveToTrash("/Users/lucas/media/photo.jpg", {
    platform: "darwin",
    exec: async (command, args) => { calls.push({ command, args }); },
    unlink: async () => { throw new Error("unlink should not be called on darwin"); }
  });

  assert.equal(result.trashed, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, "osascript");
  assert.match(calls[0].args[1], /tell application "Finder" to delete POSIX file/);
  assert.match(calls[0].args[1], /"\/Users\/lucas\/media\/photo\.jpg"/);
});

test("should escape double quotes in the path when building the AppleScript command", async () => {
  const calls = [];
  await moveToTrash('/Users/lucas/media/weird "name".jpg', {
    platform: "darwin",
    exec: async (command, args) => { calls.push({ command, args }); },
    unlink: async () => {}
  });

  assert.match(calls[0].args[1], /weird \\"name\\"\.jpg/);
});

test("should permanently delete the file when platform has no trash support", async () => {
  const unlinked = [];
  const result = await moveToTrash("/tmp/clip.mp4", {
    platform: "linux",
    exec: async () => { throw new Error("exec should not be called on linux"); },
    unlink: async fullPath => { unlinked.push(fullPath); }
  });

  assert.equal(result.trashed, false);
  assert.deepEqual(unlinked, ["/tmp/clip.mp4"]);
});
