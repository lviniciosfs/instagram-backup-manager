import fs from "fs/promises";
import os from "os";
import path from "path";

function expandHome(inputPath) {
  return inputPath.startsWith("~/") ? path.join(os.homedir(), inputPath.slice(2)) : inputPath;
}

export async function moveFile(item, destinationPath) {
  if (!destinationPath || typeof destinationPath !== "string") {
    throw new Error("destination folder is required");
  }

  const destinationDirectory = path.resolve(expandHome(destinationPath));
  const destinationStat = await fs.stat(destinationDirectory).catch(() => null);
  if (!destinationStat?.isDirectory()) {
    throw new Error("destination is not a directory");
  }

  const destinationFile = path.join(destinationDirectory, path.basename(item.fullPath));
  if (path.resolve(destinationFile) === path.resolve(item.fullPath)) {
    throw new Error("source and destination are the same file");
  }
  if (await fs.access(destinationFile).then(() => true).catch(() => false)) {
    throw new Error("a file with this name already exists in destination");
  }

  try {
    await fs.rename(item.fullPath, destinationFile);
  } catch (error) {
    if (error.code === "ENOENT") {
      // Source vanished between the request being accepted and the actual
      // rename - almost always another move/delete request for the same
      // file finishing first (e.g. a double-click). Give the same friendly
      // wording as the id-not-found case instead of a raw fs error string.
      throw new Error("source file no longer exists — it may have already been moved or deleted");
    }
    if (error.code !== "EXDEV") throw error;
    await fs.copyFile(item.fullPath, destinationFile);
    await fs.unlink(item.fullPath);
  }
  return { destinationPath: destinationFile };
}
