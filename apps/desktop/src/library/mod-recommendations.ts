import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { readPeIdentity } from '@tandem/engine-detector';
import { z } from 'zod';
import { readExecutable } from './library-service.js';

import { availableInstallation, readRecommendations } from './registry.js';
export { readRecommendations, type ScriptReview } from './registry.js';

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
  const entries = await readRecommendations(catalog);
  const children = await readdir(target, { withFileTypes: true });
  const files = new Map(children.filter((file) => file.isFile()).map(({ name }) => [name.toLowerCase(), name]));
  const matchedEntries = await Promise.all(entries.map(async candidate => {
    const installation = await availableInstallation(target, [candidate]);
    if (installation) return { candidate, installation };
    if (candidate.steamIds.some(steamId => 'steam-' + steamId === id)
      || candidate.executables.some(name => files.has(name.toLowerCase()))) return { candidate, installation };
    if (candidate.scriptReview && (await readExecutable(target, candidate.scriptReview.program))?.identity.sha256 === candidate.scriptReview.build) return { candidate, installation };
    return null;
  }));
  return Promise.all(matchedEntries.filter(candidate => candidate !== null).map(async ({candidate, installation}) => {
    if (candidate.scriptReview) {
      const pin = candidate.scriptReview;
      const local = await readExecutable(target, pin.program);
      const matched = local?.identity.sha256 === pin.build;
      // A known archive is evidence for an inspection, never proof of co-op support.
      return { id: candidate.id, name: candidate.name, version: installation?.version ?? candidate.version, source: candidate.source, installation,
        packageSlug: undefined, executable: local ? candidate.supportedExecutable : undefined,
        build: matched ? pin.buildLabel : local?.identity.fileVersion, canReview: matched,
        compatibility: installation ? 'build-verified' as const : candidate.installs ? 'incompatible' as const : 'unknown' as const, connection: candidate.connection, dependencies: candidate.dependencies,
        official: undefined, release: undefined };
    }
    const supported = files.get(candidate.supportedExecutable.toLowerCase());
    const executable = supported ?? candidate.executables.map((name) => files.get(name.toLowerCase())).find(Boolean);
    const [identity, official] = await Promise.all([
      executable ? readPeIdentity(join(target, executable)).catch(() => undefined) : undefined,
      candidate.github ? officialReleases(candidate.github, options.fetcher ?? fetch) : undefined,
    ]);
    const full = identity?.fileVersion ?? identity?.productVersion;
    const build = full?.replace(/^(\d+\.\d+\.\d+)\.0$/, '$1');
    const release = candidate.releases.find((variant) => variant.build === build);
    const packageVerified = candidate.packageSlug
      && options.verifiedPackages?.has(candidate.packageSlug + '@' + candidate.version);
    const compatibility = installation || packageVerified ? 'build-verified' : !executable || !identity ? 'unknown'
      : !supported || identity.machine !== 'x64' ? 'incompatible'
        : !candidate.releases.length || !build ? 'unknown' : !release ? 'incompatible' : 'publisher-supported';
    return { id: candidate.id, name: candidate.name, version: installation?.version ?? candidate.version, source: candidate.source, installation,
      packageSlug: candidate.packageSlug, executable, build, compatibility, connection: candidate.connection,
      dependencies: candidate.dependencies, official, ...(compatibility === 'publisher-supported' ? { release } : {}) };
  }));
}
