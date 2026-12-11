import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { GameLibrary } from '../src/library/library-service.js';
import { findSteamRoot, listSteamGames, parseKeyValues } from '../src/library/steam.js';

let root: string;
let steam: string;
let catalog: string;
let state: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tandem-library-'));
  steam = join(root, 'steam');
  catalog = join(root, 'catalog');
  state = join(root, 'user-data', 'library.json');
  await mkdir(join(steam, 'steamapps'), { recursive: true });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function vdfPath(path: string) {
  return path.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
}

function pe(marker = 1) {
  const bytes = Buffer.alloc(256);
  bytes.write('MZ');
  bytes.writeUInt32LE(0x80, 0x3c);
  bytes.writeUInt32LE(0x4550, 0x80);
  bytes.writeUInt16LE(0x8664, 0x84);
  bytes.writeUInt8(marker, 255);
  return bytes;
}

const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function install(library: string, id: string, build: string, directory: string, name: string, bytes = pe()) {
  const apps = join(library, 'steamapps');
  const game = join(apps, 'common', directory);
  await mkdir(game, { recursive: true });
  await writeFile(join(game, 'fixture.exe'), bytes);
  await writeFile(join(apps, 'appmanifest_' + id + '.acf'), `"AppState" { "appid" "${id}" "buildid" "${build}" "name" "${name}" "installdir" "${directory}" }`);
  return game;
}

async function addProfile(build: object, verified = false, evidence: object = {}) {
  const folder = join(catalog, 'synthetic-game');
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'profile.yaml'), stringify({
    schema: 'tandem.profile/1', slug: 'synthetic-game', name: 'Synthetic Game',
    runtime: 'native', engine: { name: 'Synthetic Engine' }, builds: [build], level: 'L2', tickHz: 30,
    player: { locate: { kind: 'hook', value: 'fixture' }, puppet: { strategy: 'marker', value: 'fixture' } },
    entities: [], events: [], knownIssues: [],
  }));
  if (verified) {
    await writeFile(join(folder, 'compatibility.json'), JSON.stringify({
      schema: 'tandem.compatibility/1', buildSha256: hash(pe()), modVersion: '1.0.0',
      source: 'https://example.test/releases/1', testedPlayers: 2, capabilities: ['Movimento'],
      testedAt: '2026-12-10', method: 'Fixture sintética', ...evidence,
    }));
  }
}

it.each(['old', 'new'])('discovers Steam and parses %s library VDF, ignoring runtimes and bad manifests', async (format) => {
  const extra = join(root, 'other-library');
  const paths = format === 'old' ? `"1" "${vdfPath(extra)}"` : `"1" { "path" "${vdfPath(extra)}" "apps" { "123" "20" } }`;
  await writeFile(join(steam, 'steamapps', 'libraryfolders.vdf'), `// comment\n"LiBrArYfOlDeRs" { ${paths} }`);
  await install(extra, '123', '40', 'Fixture', 'Synthetic Steam Game');
  await install(steam, '228980', '1', 'Redist', 'Steamworks Common Redistributables');
  await writeFile(join(steam, 'steamapps', 'appmanifest_999.acf'), '"AppState" { "appid" "999"');
  expect(await findSteamRoot(undefined, async () => steam, 'win32')).toBe(steam);
  expect(await listSteamGames(steam)).toEqual([
    { appId: '123', buildId: '40', name: 'Synthetic Steam Game', directory: join(extra, 'steamapps', 'common', 'Fixture'), steamRoot: steam },
  ]);
});

it('parses escaped quoted strings and rejects a partial VDF', () => {
  expect(parseKeyValues(String.raw`"name" "Test \"title\"" "path" "D:\\Library"`).get('name')).toBe('Test "title"');
  expect(() => parseKeyValues('"libraryfolders" {')).toThrow('Unterminated');
});

it('verifies only a matching Steam build and falls back to adaptation after a build changes', async () => {
  const game = await install(steam, '6123', '40', 'Fixture', 'Synthetic Game');
  await writeFile(join(game, 'UnityPlayer.dll'), '');
  await writeFile(join(game, 'GameAssembly.dll'), '');
  await addProfile({ store: 'steam', appId: '6123', buildId: '40', exe: 'fixture.exe', sha256: hash(pe()) }, true);
  const library = new GameLibrary(state, catalog, async () => steam);
  expect(await library.list()).toMatchObject([
    { id: 'steam-6123', engine: 'Unity (IL2CPP)', buildId: '40', status: 'verified', compatibility: { testedPlayers: 2 } },
  ]);
  await install(steam, '6123', '41', 'Fixture', 'Synthetic Game');
  expect(await library.list()).toMatchObject([{ buildId: '41', status: 'needs-adaptation', profile: null }]);
  await install(steam, '6123', '40', 'Fixture', 'Synthetic Game', pe(2));
  expect(await library.list()).toMatchObject([{ buildId: '40', status: 'needs-adaptation', profile: null }]);
});

it('marks a matching profile without proof as experimental and blocks anticheat', async () => {
  const game = join(root, 'manual-game');
  await mkdir(game);
  await writeFile(join(game, 'fixture.exe'), pe());
  await addProfile({ store: 'manual', exe: 'fixture.exe', sha256: hash(pe()) });
  const library = new GameLibrary(state, catalog, async () => null);
  expect(await library.addFolder(game)).toMatchObject([{ status: 'experimental', compatibility: null }]);
  await mkdir(join(game, 'EasyAntiCheat'));
  expect(await library.list()).toMatchObject([{ status: 'unavailable', profile: null }]);
});

it('persists manual folders, handles a moved folder and removes only the reference', async () => {
  const game = join(root, 'manual-game');
  await mkdir(game);
  const original = pe();
  await writeFile(join(game, 'fixture.exe'), original);
  const library = new GameLibrary(state, catalog, async () => null);
  const [entry] = await library.addFolder(game);
  expect(entry).toMatchObject({ status: 'needs-adaptation', executable: { sha256: hash(original) } });
  const restarted = new GameLibrary(state, catalog, async () => null);
  expect(await restarted.list()).toHaveLength(1);
  expect(restarted.getGameDirectory(entry!.id)).toBe(await realpath(game));
  expect(restarted.getGameDirectory('unknown')).toBeUndefined();
  const moved = join(root, 'moved-game');
  await rename(game, moved);
  expect(await restarted.list()).toMatchObject([{ status: 'unavailable' }]);
  expect(await restarted.hide(entry!.id)).toEqual([]);
  expect(restarted.getGameDirectory(entry!.id)).toBeUndefined();
  expect(await readFile(join(moved, 'fixture.exe'))).toEqual(original);
});

it('hides a Steam entry persistently and re-adds it without changing the game', async () => {
  const game = await install(steam, '123', '2', 'Fixture', 'Test Game');
  const library = new GameLibrary(state, catalog, async () => steam);
  expect(await library.list()).toHaveLength(1);
  expect(await library.hide('steam-123')).toEqual([]);
  expect(await new GameLibrary(state, catalog, async () => steam).list()).toEqual([]);
  expect(await library.addFolder(game)).toMatchObject([{ id: 'steam-123', source: 'steam' }]);
  expect(await readFile(join(game, 'fixture.exe'))).toEqual(pe());
});

it('requires an extra fingerprint to verify a game without a known Steam build', async () => {
  const game = join(root, 'manual-game');
  await mkdir(game);
  await writeFile(join(game, 'fixture.exe'), pe());
  await writeFile(join(game, 'logic.fixture'), 'game logic');
  const build = { store: 'manual', exe: 'fixture.exe', sha256: hash(pe()) };
  await addProfile(build, true);
  const library = new GameLibrary(state, catalog, async () => null);
  expect(await library.addFolder(game)).toMatchObject([{ status: 'experimental' }]);
  await addProfile(build, true, { fingerprints: [{ path: 'logic.fixture', sha256: hash(Buffer.from('game logic')) }] });
  expect(await library.list()).toMatchObject([{ status: 'verified' }]);
  await writeFile(join(game, 'logic.fixture'), 'changed game logic');
  expect(await library.list()).toMatchObject([{ status: 'experimental', compatibility: null }]);
});
