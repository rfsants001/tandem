import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readPeIdentity } from '@tandem/engine-detector';
import { z } from 'zod';

const entry = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/), name: z.string().min(1).max(100), version: z.string().min(1).max(32),
  source: z.url({ protocol: /^https$/ }), steamIds: z.array(z.string().regex(/^\d+$/)),
  executables: z.array(z.string().regex(/^[\w .'-]+\.exe$/i)),
  supportedExecutable: z.string().regex(/^[\w .'-]+\.exe$/i),
  github: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
  packageSlug: z.string().regex(/^[a-z0-9-]+$/).optional(),
  connection: z.strictObject({
    mode: z.enum(['direct', 'dedicated-server']), transport: z.enum(['tcp', 'udp']),
    port: z.int().min(1).max(65535), join: z.string().min(1).max(100),
  }),
  dependencies: z.array(z.strictObject({ name: z.string().min(1).max(100), delivery: z.enum(['bundled', 'separate']) })),
  releases: z.array(z.strictObject({ build: z.string().regex(/^\d+\.\d+\.\d+$/),
    variant: z.string(), dependency: z.string() })),
});

const releaseDetails = z.array(z.object({
  tag_name: z.string().regex(/^v?\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i),
  prerelease: z.boolean(), draft: z.boolean(),
}));

async function officialReleases(repository: string, fetcher: typeof fetch) {
  try {
    const response = await fetcher('https://api.github.com/repos/' + repository + '/releases?per_page=12', {
      redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'Tandem' },
    });
    if (!response.ok) throw new Error('GitHub');
    const values = z.array(z.unknown()).parse(await response.json());
    return { available: true, releases: values.slice(0, 12).flatMap((value) => {
      const parsed = releaseDetails.element.safeParse(value);
      if (!parsed.success || parsed.data.draft) return [];
      const { tag_name: tag, prerelease } = parsed.data;
      return [{ version: tag.replace(/^v/i, ''), prerelease,
        source: 'https://github.com/' + repository + '/releases/tag/' + encodeURIComponent(tag) }];
    }) };
  } catch { return { available: false, releases: [] }; }
}

export async function modRecommendations(catalog: string, target: string, id: string,
  options: { verifiedPackages?: ReadonlySet<string>; fetcher?: typeof fetch } = {}) {
  const { entries } = z.strictObject({ entries: z.array(entry) }).parse(
    JSON.parse(await readFile(join(catalog, 'mod-recommendations.json'), 'utf8')));
  const children = await readdir(target, { withFileTypes: true });
  const files = new Map(children.filter((file) => file.isFile()).map(({ name }) => [name.toLowerCase(), name]));
  return Promise.all(entries.filter((candidate) => candidate.steamIds.some((steamId) => 'steam-' + steamId === id)
    || candidate.executables.some((name) => files.has(name.toLowerCase()))).map(async (candidate) => {
    const supported = files.get(candidate.supportedExecutable.toLowerCase());
    const executable = supported ?? candidate.executables.map((name) => files.get(name.toLowerCase())).find(Boolean);
    const [identity, official] = await Promise.all([
      executable ? readPeIdentity(join(target, executable)).catch(() => undefined) : undefined,
      officialReleases(candidate.github, options.fetcher ?? fetch),
    ]);
    const full = identity?.fileVersion ?? identity?.productVersion;
    const build = full?.replace(/^(\d+\.\d+\.\d+)\.0$/, '$1');
    const release = candidate.releases.find((variant) => variant.build === build);
    const packageVerified = candidate.packageSlug
      && options.verifiedPackages?.has(candidate.packageSlug + '@' + candidate.version);
    const compatibility = packageVerified ? 'build-verified' : !executable || !identity ? 'unknown'
      : !supported || identity.machine !== 'x64' ? 'incompatible'
        : !candidate.releases.length || !build ? 'unknown' : !release ? 'incompatible' : 'publisher-supported';
    return { id: candidate.id, name: candidate.name, version: candidate.version, source: candidate.source,
      packageSlug: candidate.packageSlug, executable, build, compatibility, connection: candidate.connection,
      dependencies: candidate.dependencies, official, ...(compatibility === 'publisher-supported' ? { release } : {}) };
  }));
}
