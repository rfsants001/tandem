import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { GameBuildMismatch, trustedManifest, type Installer } from './transaction.js';

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const versionPattern = /^\d+\.\d+\.\d+$/;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const pinsSchema = z.object({
  manifestSha256: digest.optional(),
  manifestSha256s: z.array(digest).optional(),
});

async function directories(root: string) {
  try {
    return (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export async function catalogPins(root: string) {
  const pins: Record<string, string[]> = Object.create(null);
  for (const slug of (await directories(root)).filter((name) => slugPattern.test(name))) {
    const data = await readFile(join(root, slug, 'package-pin.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (data === null) continue;
    const pin = pinsSchema.parse(JSON.parse(data));
    pins[slug] = [...(pin.manifestSha256 ? [pin.manifestSha256] : []), ...pin.manifestSha256s ?? []];
  }
  return pins;
}

export async function readPackage(file: string, pins: Awaited<ReturnType<typeof catalogPins>>) {
  if (basename(file) !== 'manifest.json' || (await stat(file)).size > 512 * 1024) {
    throw new Error('Selecione o manifesto do pacote preparado.');
  }
  const pkg = trustedManifest(await readFile(file), pins);
  return { pkg, payload: join(dirname(file), 'payload') };
}

export async function listMatchingPackages(target: string, installer: Installer, catalog: string, roots: string[],
  stopAfterFirst = false) {
  const pins = await catalogPins(catalog);
  const present = new Set((await readdir(target)).map((name) => name.toLowerCase()));
  let mismatch: GameBuildMismatch | undefined;
  const [packages, ...legacy] = roots;
  const files = [];
  const matches: Awaited<ReturnType<typeof readPackage>>[] = [];
  for (const slug of (await directories(packages!)).sort()) {
    if (!Object.hasOwn(pins, slug)) continue;
    const versions = (await directories(join(packages!, slug))).filter((version) => versionPattern.test(version))
      .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }));
    files.push(...versions.map((version) => join(packages!, slug, version, 'manifest.json')));
  }
  files.push(...legacy.map((directory) => join(directory, 'manifest.json')));
  for (const file of files) {
    let candidate;
    try {
      candidate = await readPackage(file, pins);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
      throw error;
    }
    const checks = candidate.pkg.buildCandidate.files;
    const belongsToGame = checks.some(({ path }) => /\.exe$/i.test(path) && present.has(basename(path).toLowerCase()));
    if (!belongsToGame && checks.some(({ path }) => /\.exe$/i.test(path))) continue;
    try {
      await installer.verifyBuild(target, checks);
      if (!matches.some(({ pkg }) => pkg.slug === candidate.pkg.slug && pkg.release.version === candidate.pkg.release.version)) {
        matches.push(candidate);
      }
      if (stopAfterFirst) return { matches, mismatch };
    } catch (error) {
      if (!(error instanceof GameBuildMismatch)) throw error;
      if (belongsToGame) mismatch ??= error;
    }
  }
  return { matches, mismatch };
}

export async function selectPackage(target: string, installer: Installer, catalog: string, roots: string[]) {
  const { matches, mismatch } = await listMatchingPackages(target, installer, catalog, roots, true);
  if (!matches.length && mismatch) throw mismatch;
  return matches[0] ?? null;
}
