import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { detectEngine, readPeIdentity, type PeIdentity } from '@tandem/engine-detector';
import { z } from 'zod';
import { LibraryEntrySchema, LibraryIdSchema, type LibraryEntry, type CatalogEvidence } from '../shared/library.js';
import { availableInstallation, readRecommendations } from './registry.js';
import { readCatalog, type CatalogProfile } from './catalog.js';
import { listSteamGames, type SteamGame } from './steam.js';

const stateSchema = z.strictObject({ folders: z.array(z.string()), hidden: z.array(LibraryIdSchema) });
type State = z.infer<typeof stateSchema>;
interface Source { directory: string; steam?: SteamGame }
interface Executable { path: string; identity: PeIdentity & { machine: NonNullable<PeIdentity['machine']> } }
const bundleHelpers = /^(?:unitycrashhandler|crashpad_handler|unins\d*|(?:install|setup|ue4prereq))/i;
const verifiableFileBytes = 512 * 1024 * 1024;

async function readState(path: string): Promise<State> {
  try {
    return stateSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { folders: [], hidden: [] };
    throw new Error('Não foi possível ler as preferências da Biblioteca.');
  }
}

async function saveState(path: string, state: State) {
  await mkdir(dirname(path), { recursive: true });
  const pending = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(pending, JSON.stringify(state), { flag: 'wx' });
    await rename(pending, path);
  } finally {
    await rm(pending, { force: true });
  }
}

function pathKey(path: string) {
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

function idFor(source: Source) {
  return source.steam
    ? 'steam-' + source.steam.appId
    : 'manual-' + createHash('sha256').update(pathKey(source.directory)).digest('hex');
}

function buildCandidates(catalog: CatalogProfile[], steam?: SteamGame) {
  return catalog.flatMap((entry) => entry.profile.builds
    .filter((build) => !steam || build.store !== 'steam' || build.appId === steam.appId)
    .map((build) => ({ entry, build })));
}

async function readGameFile(directory: string, path: string): Promise<string | null> {
  const real = await realpath(join(directory, path)).catch(() => null);
  if (!real) return null;
  const inside = relative(directory, real);
  if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) return null;
  const info = await lstat(real).catch(() => null);
  if (!info?.isFile() || info.size > verifiableFileBytes) return null;
  return real;
}

export async function readExecutable(directory: string, path: string): Promise<Executable | null> {
  const real = await readGameFile(directory, path);
  if (!real) return null;
  const identity = await readPeIdentity(real).catch(() => null);
  return identity?.machine ? { path, identity: { ...identity, machine: identity.machine } } : null;
}

async function matchesFingerprints(directory: string, evidence: CatalogEvidence) {
  for (const fingerprint of evidence.fingerprints ?? []) {
    const file = await readGameFile(directory, fingerprint.path);
    if (!file) return false;
    try {
      const digest = createHash('sha256');
      for await (const chunk of createReadStream(file)) digest.update(chunk);
      if (digest.digest('hex') !== fingerprint.sha256) return false;
    } catch {
      return false;
    }
  }
  return true;
}

export async function findExecutables(directory: string, name: string): Promise<string[]> {
  const candidates: string[] = [];
  const pending = [{ path: '', depth: 0 }];
  for (let index = 0; index < pending.length && index < 128; index++) {
    const { path, depth } = pending[index]!;
    const entries = await readdir(join(directory, path), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const item = path ? path + '/' + entry.name : entry.name;
      if (entry.isFile() && /\.exe$/i.test(entry.name) && !bundleHelpers.test(entry.name)) candidates.push(item);
      if (entry.isDirectory() && depth < 3 && (depth > 0 || !/^(?:_redist|redist|installer|\.git)$/i.test(entry.name))) {
        pending.push({ path: item, depth: depth + 1 });
      }
    }
  }

  const normalized = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const title = normalized(name);
  const rank = (path: string) => {
    const stem = normalized(basename(path, '.exe'));
    const mode = /(?:^|\/)(?:MP|Multiplayer|DedicatedServer)\//i.test(path) ? 12 : 0;
    return mode + (stem === title ? 0 : stem.startsWith(title) ? 1 : 2) + (path.includes('/') ? 3 : 0);
  };
  return candidates.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b)).slice(0, 12);
}

export class GameLibrary {
  private operation: Promise<unknown> = Promise.resolve();
  private sources = new Map<string, Source>();
  private executables = new Map<string, string>();

  constructor(
    private readonly statePath: string,
    private readonly catalogDirectory: string,
    private readonly steamRoot: () => Promise<string | null>,
  ) {}

  private serialize<T>(run: () => Promise<T>): Promise<T> {
    const result = this.operation.then(run);
    this.operation = result.catch(() => {});
    return result;
  }

  list() {
    return this.serialize(() => this.scan());
  }

  addFolder(path: string) {
    return this.serialize(async () => {
      const directory = await realpath(resolve(path));
      if (!(await stat(directory)).isDirectory()) throw new Error('Selecione uma pasta de jogo.');
      const entryId = idFor({ directory });
      const state = await readState(this.statePath);
      const folders = state.folders.some((item) => pathKey(item) === pathKey(directory)) ? state.folders : [...state.folders, directory];
      const steamRoot = await this.steamRoot();
      const games = steamRoot ? await listSteamGames(steamRoot) : [];
      const steamIds = await Promise.all(games.map(async (game) => {
        const installed = await realpath(game.directory).catch(() => game.directory);
        return pathKey(installed) === pathKey(directory) ? 'steam-' + game.appId : null;
      }));
      const hidden = state.hidden.filter((id) => id !== entryId && !steamIds.includes(id));
      await saveState(this.statePath, { folders, hidden });
      return this.scan();
    });
  }

  hide(id: string) {
    return this.serialize(async () => {
      const source = this.sources.get(id);
      if (!source) return this.scan();
      const state = await readState(this.statePath);
      const folders = state.folders.filter((folder) => pathKey(folder) !== pathKey(source.directory));
      const hidden = source.steam ? [...new Set([...state.hidden, id])] : state.hidden;
      await saveState(this.statePath, { folders, hidden });
      return this.scan();
    });
  }

  getGameDirectory(id: string) {
    return this.sources.get(id)?.directory;
  }

  getArtworkSource(id: string) {
    const source = this.sources.get(id);
    return source ? { steam: source.steam, executable: this.executables.get(id) } : null;
  }

  private async scan(): Promise<LibraryEntry[]> {
    const [state, catalog, steamRoot] = await Promise.all([
      readState(this.statePath), readCatalog(this.catalogDirectory), this.steamRoot(),
    ]);
    const steamGames = steamRoot ? await listSteamGames(steamRoot) : [];
    const sources: Source[] = [];
    const used = new Set<string>();
    for (const steam of steamGames) {
      const directory = await realpath(steam.directory).catch(() => steam.directory);
      used.add(pathKey(directory));
      if (!state.hidden.includes('steam-' + steam.appId)) sources.push({ directory, steam });
    }
    for (const directory of state.folders) {
      const canonical = await realpath(directory).catch(() => directory);
      if (!used.has(pathKey(canonical))) {
        used.add(pathKey(canonical));
        sources.push({ directory: canonical });
      }
    }

    const recommendations = await readRecommendations(this.catalogDirectory).catch(() => []);
    const entries: LibraryEntry[] = [];
    const currentSources = new Map<string, Source>();
    const executables = new Map<string, string>();
    for (const source of sources) {
      const id = idFor(source);
      const base = await inspect(source, catalog);
      const match = base.status !== 'unavailable'
        ? await availableInstallation(source.directory, recommendations).catch(() => null) : null;
      const entry = LibraryEntrySchema.parse(match ? { ...base, installation: match,
        status: base.compatibility ? 'verified' : 'experimental', reason: match.name + ' · ' + match.version + ' · ' + match.summary } : base);
      currentSources.set(id, source);
      if (entry.executable) executables.set(id, join(source.directory, entry.executable.path));
      entries.push(entry);
    }
    this.sources = currentSources;
    this.executables = executables;
    return entries.sort((left, right) => left.name.localeCompare(right.name, 'pt-BR'));
  }
}

async function inspect(source: Source, catalog: CatalogProfile[]): Promise<LibraryEntry> {
  const { directory, steam } = source;
  const name = steam?.name ?? basename(directory);
  const base = {
    id: idFor(source), name, source: steam ? 'steam' as const : 'manual' as const,
    ...(steam?.buildId ? { buildId: steam.buildId } : {}),
  };
  const detection = await detectEngine(directory, steam ? {
    source: 'steam', steam: { appId: steam.appId, buildId: steam.buildId, name: steam.name },
  } : { source: 'manual' }).catch(() => null);
  if (!detection) return {
    ...base, engine: 'Desconhecida', evidence: [], status: 'unavailable',
    reason: 'A pasta está indisponível. Confira o local e atualize a Biblioteca.', profile: null, compatibility: null,
  };
  const engine = detection.engine.name === 'Unknown' ? 'Desconhecida' : detection.engine.name;
  if (detection.signals.anticheat.length) return {
    ...base, engine, evidence: [...detection.engine.evidence, ...detection.signals.anticheat], status: 'unavailable',
    reason: 'Anticheat detectado. A instalação de modificadores está bloqueada.', profile: null, compatibility: null,
  };

  const candidates = buildCandidates(catalog, steam);
  const declared = steam ? candidates
    .filter(({ build }) => build.store === 'steam' && build.appId === steam.appId)
    .map(({ build }) => build.exe.replaceAll('\\', '/')) : [];
  const forecast = await findExecutables(directory, name);
  const configured = new Set(candidates.map(({ build }) => pathKey(build.exe.replaceAll('\\', '/'))));
  const possibleMatches = [...new Set([...declared, ...forecast.filter((path) => configured.has(pathKey(path)))])];
  let executable: Executable | undefined;
  let matched: (typeof candidates)[number] | undefined;
  for (const path of possibleMatches) {
    const inspected = await readExecutable(directory, path);
    if (!inspected) continue;
    executable ??= inspected;
    matched = candidates.find(({ build }) => build.sha256 === inspected.identity.sha256
      && pathKey(build.exe.replaceAll('\\', '/')) === pathKey(path)
      && (build.store === 'manual' || !steam?.buildId || build.buildId === steam.buildId));
    if (matched) {
      executable = inspected;
      break;
    }
  }

  if (!executable) {
    for (const path of forecast) {
      executable = await readExecutable(directory, path) ?? undefined;
      if (executable) break;
    }
  }

  const info = {
    ...base, engine, evidence: detection.engine.evidence,
    ...(detection.engine.family === 'Unity' && executable?.identity.strings?.ProductVersion
      ? { engineVersion: executable.identity.strings.ProductVersion } : {}),
    ...(executable ? { executable: { path: executable.path, sha256: executable.identity.sha256, machine: executable.identity.machine } } : {}),
  };
  if (!matched) return {
    ...info, status: 'needs-adaptation', profile: null, compatibility: null,
    reason: declared.length ? 'Build diferente do catálogo. Use um build compatível ou adapte o perfil.'
      : 'Nenhum perfil compatível com este executável foi encontrado.',
  };

  const { level, runtime, knownIssues } = matched.entry.profile;
  const evidence = matched.entry.evidence;
  const knownBuild = Boolean(steam?.buildId && matched.build.store === 'steam') || Boolean(evidence?.fingerprints?.length);
  const compatibility = knownBuild && evidence?.buildSha256 === matched.build.sha256
    && await matchesFingerprints(directory, evidence) ? evidence : null;
  return {
    ...info, profile: { level, runtime, knownIssues }, compatibility,
    status: compatibility ? 'verified' : 'experimental',
    reason: compatibility ? 'Build e evidência de teste correspondem ao catálogo.'
      : 'Perfil compatível. A prova de multiplayer para este build ainda está pendente no catálogo.',
  };
}
