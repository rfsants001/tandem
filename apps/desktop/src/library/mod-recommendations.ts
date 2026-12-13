import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readPeIdentity } from '@tandem/engine-detector';
import { z } from 'zod';

const entry = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/), name: z.string().min(1).max(100), version: z.string().min(1).max(32),
  source: z.url({ protocol: /^https$/ }), steamIds: z.array(z.string().regex(/^\d+$/)),
  executables: z.array(z.string().regex(/^[\w .'-]+\.exe$/i)),
  supportedExecutable: z.string().regex(/^[\w .'-]+\.exe$/i),
  releases: z.array(z.strictObject({ build: z.string().regex(/^\d+\.\d+\.\d+$/),
    variant: z.string(), dependency: z.string() })),
});

export async function modRecommendations(catalog: string, target: string, id: string) {
  const { entries } = z.strictObject({ entries: z.array(entry) }).parse(
    JSON.parse(await readFile(join(catalog, 'mod-recommendations.json'), 'utf8')));
  const children = await readdir(target, { withFileTypes: true });
  const files = new Map(children.filter((file) => file.isFile()).map(({ name }) => [name.toLowerCase(), name]));
  return Promise.all(entries.filter((candidate) => candidate.steamIds.some((steamId) => 'steam-' + steamId === id)
    || candidate.executables.some((name) => files.has(name.toLowerCase()))).map(async (candidate) => {
    const supported = files.get(candidate.supportedExecutable.toLowerCase());
    const executable = supported ?? candidate.executables.map((name) => files.get(name.toLowerCase())).find(Boolean);
    const identity = executable ? await readPeIdentity(join(target, executable)).catch(() => undefined) : undefined;
    const full = identity?.fileVersion ?? identity?.productVersion;
    const build = full?.replace(/^(\d+\.\d+\.\d+)\.0$/, '$1');
    const release = candidate.releases.find((variant) => variant.build === build);
    const compatibility = !executable || !identity || !build ? 'unknown'
      : !supported || identity.machine !== 'x64' || !release ? 'incompatible' : 'publisher-supported';
    return { id: candidate.id, name: candidate.name, version: candidate.version, source: candidate.source,
      executable, build, compatibility, ...(compatibility === 'publisher-supported' ? { release } : {}) };
  }));
}
