import fs from "fs/promises";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

// Instagram exports are irreplaceable memories, so deleting from the library
// should be recoverable whenever the platform allows it. On macOS we ask
// Finder to move the file to the Trash (undoable); everywhere else we fall
// back to a permanent delete, matching the previous behavior.
export async function moveToTrash(fullPath, { platform = process.platform, exec = execFileAsync, unlink = fs.unlink } = {}) {
  if (platform === "darwin") {
    await exec("osascript", [
      "-e",
      `tell application "Finder" to delete POSIX file ${JSON.stringify(fullPath)}`
    ]);
    return { trashed: true };
  }
  await unlink(fullPath);
  return { trashed: false };
}
