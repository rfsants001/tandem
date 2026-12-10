import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { GameProfileSchema } from "@tandem/contracts";
import { parseDocument } from "yaml";

const gamesDirectory = fileURLToPath(new URL("../games/", import.meta.url));

async function findProfiles() {
  const games = await readdir(gamesDirectory, { withFileTypes: true });
  const files = await Promise.all(games.filter((entry) => entry.isDirectory()).map(async (entry) => {
    const directory = join(gamesDirectory, entry.name);
    const entries = await readdir(directory, { withFileTypes: true });
    return entries.some((file) => file.isFile() && file.name === "profile.yaml")
      ? join(directory, "profile.yaml")
      : null;
  }));
  return files.filter((file) => file !== null).sort();
}

async function validateProfile(path) {
  const label = relative(process.cwd(), path) || path;
  try {
    const document = parseDocument(await readFile(path, "utf8"));
    for (const issue of document.errors) {
      console.error(`${label}: ${issue.message.trim()}`);
    }
    if (document.errors.length > 0) return false;

    const result = GameProfileSchema.safeParse(document.toJS());
    if (!result.success) {
      for (const issue of result.error.issues) {
        console.error(`${label}: ${issue.path.join(".") || "<profile>"}: ${issue.message}`);
      }
      return false;
    }
    console.log(`Valid profile: ${label}`);
    return true;
  } catch (error) {
    console.error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

const explicitPaths = process.argv.slice(2);
const paths = explicitPaths.length > 0 ? explicitPaths.map((path) => resolve(path)) : await findProfiles();
if (paths.length === 0) {
  console.error("No game profiles found.");
  process.exitCode = 1;
} else {
  const results = await Promise.all(paths.map(validateProfile));
  if (results.includes(false)) process.exitCode = 1;
}
