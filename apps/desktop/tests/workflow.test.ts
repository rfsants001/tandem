import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir, type NetworkInterfaceInfo } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Installer, stagedPackage, trustedManifest } from '../src/installer/transaction.js';
import { sanitizeDiagnostic } from '../src/online/diagnostics.js';
import { createRouteFinder, detectRoutes, validPeer } from '../src/online/routes.js';
import { assertSaveProfile, enrollSaveProfile } from '../src/online/save-profile.js';

const hash = (text: string | Buffer) => createHash('sha256').update(text).digest('hex');
let root: string;
let target: string;
let source: string;
let journal: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'tandem-transaction-'));
  target = join(root, 'synthetic-copy');
  source = join(root, 'payload');
  journal = join(root, 'journals');
  await mkdir(target);
  await mkdir(join(source, 'mod'), { recursive: true });
  await writeFile(join(target, 'game.fixture'), 'build');
  await writeFile(join(target, 'save.sav'), 'keep');
  await writeFile(join(target, 'loader.fixture'), 'original');
  await writeFile(join(source, 'loader.fixture'), 'loader');
  await writeFile(join(source, 'mod/plugin.fixture'), 'plugin');
});

afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function fixture() {
  return stagedPackage.parse({
    schema: 'tandem.external-package/1', slug: 'test-game',
    release: { version: '1.0.0', sha256: hash('release') },
    buildCandidate: { files: [{ path: 'game.fixture', sha256: hash('build') }] },
    files: [
      { path: 'loader.fixture', sha256: hash('loader'), bucket: 'payload' },
      { path: 'mod/plugin.fixture', sha256: hash('plugin'), bucket: 'payload' },
    ],
  });
}

it('installs and restores a synthetic copy without deleting save or game files', async () => {
  const installer = new Installer(journal);
  const pkg = fixture();
  const plan = await installer.plan(target, source, pkg);
  expect(plan.changes).toHaveLength(2);
  await installer.apply(target, source, pkg, plan);
  expect(await installer.installedSlug(target)).toBe('test-game');
  expect(await readFile(join(target, 'loader.fixture'), 'utf8')).toBe('loader');
  expect(await new Installer(journal).restore(target)).toEqual({ conflicts: [] });
  expect(await readFile(join(target, 'loader.fixture'), 'utf8')).toBe('original');
  expect(await readFile(join(target, 'game.fixture'), 'utf8')).toBe('build');
  expect(await readFile(join(target, 'save.sav'), 'utf8')).toBe('keep');
  await expect(readFile(join(target, 'mod/plugin.fixture'))).rejects.toHaveProperty('code', 'ENOENT');
});

it('rolls back when a second write fails and allows retry', async () => {
  const installer = new Installer(journal, (file) => {
    if (file === 'mod/plugin.fixture') throw new Error('simulated interrupted write');
  });
  const pkg = fixture();
  const plan = await installer.plan(target, source, pkg);
  await expect(installer.apply(target, source, pkg, plan)).rejects.toThrow('simulated');
  expect(await readFile(join(target, 'loader.fixture'), 'utf8')).toBe('original');
  expect(await installer.status(target)).toBeNull();
  await new Installer(journal).apply(target, source, pkg, plan);
});

it('recovers a persisted interrupted installation after the app restarts', async () => {
  const installer = new Installer(journal);
  const pkg = fixture();
  await installer.apply(target, source, pkg, await installer.plan(target, source, pkg));
  const [entry] = await readdir(journal);
  const statePath = join(journal, entry!, 'state.json');
  const state = JSON.parse(await readFile(statePath, 'utf8'));
  await writeFile(statePath, JSON.stringify({ ...state, phase: 'applying' }));
  const restarted = new Installer(journal);
  expect(await restarted.status(target)).toBe('applying');
  expect(await restarted.restore(target)).toEqual({ conflicts: [] });
  expect(await readFile(join(target, 'loader.fixture'), 'utf8')).toBe('original');
});

it('keeps external edits during restore and retains the manifest', async () => {
  const pkg = fixture();
  const installer = new Installer(journal);
  await installer.apply(target, source, pkg, await installer.plan(target, source, pkg));
  await writeFile(join(target, 'loader.fixture'), 'user edit');
  await expect(installer.installedSlug(target)).rejects.toThrow('mudou');
  expect(await installer.restore(target)).toEqual({ conflicts: ['loader.fixture'] });
  expect(await readFile(join(target, 'loader.fixture'), 'utf8')).toBe('user edit');
  expect(await installer.status(target)).toBe('restoring');
});

it('checks reviewed state, source hashes, build and prohibited save paths', async () => {
  const pkg = fixture();
  const installer = new Installer(journal);
  const plan = await installer.plan(target, source, pkg);
  await writeFile(join(target, 'loader.fixture'), 'changed after review');
  await expect(installer.apply(target, source, pkg, plan)).rejects.toThrow('mudaram');
  const forbidden = fixture();
  forbidden.files.push({ path: 'save.sav', sha256: hash('any'), bucket: 'payload' });
  await expect(installer.plan(target, source, forbidden)).rejects.toThrow('protegida');
  await writeFile(join(source, 'loader.fixture'), 'tampered');
  await expect(installer.plan(target, source, pkg)).rejects.toThrow('SHA-256');
  await writeFile(join(target, 'game.fixture'), 'wrong build');
  await expect(installer.plan(target, source, pkg)).rejects.toThrow('build');
});

it('refuses unpinned manifests', () => {
  const data = Buffer.from(JSON.stringify(fixture()));
  expect(trustedManifest(data, { 'test-game': hash(data) }).slug).toBe('test-game');
  expect(() => trustedManifest(data, { 'test-game': hash('wrong') })).toThrow('catálogo');
});

function network(address: string, netmask: string): NetworkInterfaceInfo {
  return { address, netmask, family: 'IPv4', mac: '', internal: false, cidr: null };
}

it('detects both providers and refuses LAN fallback or an unreachable address after VPN loss', () => {
  const virtual = { Tailscale: [network('100.64.0.20', '255.255.255.255')], 'ZeroTier One': [network('10.33.0.3', '255.255.255.0')] };
  const interfaces = { Ethernet: [network('192.168.1.2', '255.255.255.0')], ...virtual };
  const [tailscale] = detectRoutes('tailscale', interfaces);
  const [zerotier] = detectRoutes('zerotier', interfaces);
  expect(validPeer('tailscale', tailscale!, '100.64.0.21')).toBe(true);
  expect(validPeer('tailscale', tailscale!, '192.168.1.3')).toBe(false);
  expect(validPeer('zerotier', zerotier!, '10.33.0.12')).toBe(true);
  expect(validPeer('zerotier', zerotier!, '10.99.0.12')).toBe(false);
  expect(detectRoutes('tailscale', { Ethernet: interfaces.Ethernet })).toEqual([]);
  expect(detectRoutes('lan', interfaces).map(({ name }) => name)).toEqual(['Ethernet']);
});

it('uses the Windows adapter description or a locally assigned ZeroTier address, never the service alone', async () => {
  const interfaces = {
    'Ethernet 3': [network('10.42.0.47', '255.255.255.0')],
    'Ethernet 4': [network('10.43.0.47', '255.255.255.0')],
    'Ethernet 5': [network('169.254.10.8', '255.255.0.0')],
  };
  const snapshot = {
    interfaces: [
      { name: 'ETHERNET 3', description: 'ZeroTier Virtual Port', addresses: [] },
      { name: 'Ethernet 5', description: 'ZeroTier Virtual Port', addresses: [] },
    ],
    running: ['ZeroTierOneService'],
    zeroTierNetworks: [{ status: 'OK', assignedAddresses: ['10.43.0.47/24', '10.44.0.7/24'] }],
  };
  const zeroTier = detectRoutes('zerotier', interfaces, snapshot);
  expect(zeroTier.map(({ address }) => address)).toEqual(['10.42.0.47', '10.43.0.47']);
  expect(detectRoutes('lan', interfaces, snapshot)).toEqual([]);
  const getRoutes = createRouteFinder(async () => ({ ...snapshot, zeroTierNetworks: [], interfaces: [] }), () => ({}));
  expect(await getRoutes(true)).toEqual({ available: [], zeroTierIssue: 'not-joined' });
});

it('sanitizes credentials, paths and addresses before export', () => {
  const source = ['token=syntheticsecret', 'C:\\Users\\Example\\game.log', 'peer 10.33.0.7', 'Steam 76561198000000000', 'author test@example.test', 'safe event'].join('\n');
  const clean = sanitizeDiagnostic(source);
  for (const secret of ['syntheticsecret', 'Example', '10.33.0.7', '76561198000000000', 'test@example.test']) expect(clean).not.toContain(secret);
  expect(clean).toContain('safe event');
});

it('installs and rolls back an AI-generated variant without changing the pinned payload or saves', async () => {
  const { compileRecipe, recipeSchema } = await import('../src/authoring/recipe.js');
  const recipe = recipeSchema.parse({
    schema: 'tandem.authoring/1', destination: 'BepInEx/config/fixture.cfg', section: 'Rules',
    options: { ReadyPolicy: { kind: 'choice', values: ['All', 'Majority'] }, RespawnSeconds: { kind: 'integer', min: 0, max: 60 } },
  });
  const compiled = compileRecipe(recipe, { ReadyPolicy: 'All', RespawnSeconds: 12 });
  expect(() => compileRecipe(recipe, { ReadyPolicy: 'All\n[Other]', RespawnSeconds: 12 })).toThrow();
  expect(() => compileRecipe(recipe, { ReadyPolicy: 'All', RespawnSeconds: 100 })).toThrow();
  const pkg = fixture();
  pkg.files.push(compiled.file);
  const generated = new Map([[compiled.file.path, compiled.bytes]]);
  const installer = new Installer(journal);
  const plan = await installer.plan(target, source, pkg, generated);
  await installer.apply(target, source, pkg, plan, generated);
  expect(await readFile(join(target, compiled.file.path), 'utf8')).toBe('[Rules]\nReadyPolicy = All\nRespawnSeconds = 12\n');
  expect(await installer.restore(target)).toEqual({ conflicts: [] });
  await expect(readFile(join(target, compiled.file.path))).rejects.toHaveProperty('code', 'ENOENT');
  expect(await readFile(join(target, 'save.sav'), 'utf8')).toBe('keep');
});

it('requires a separate empty profile and keeps the original progress byte-for-byte', async () => {
  const original = join(root, 'original-home');
  const disposable = join(root, 'disposable-home');
  const save = 'AppData/LocalLow/Fictional/Game';
  const record = join(root, 'save-profile.json');
  await mkdir(join(original, save), { recursive: true });
  await mkdir(disposable);
  await writeFile(join(original, save, 'progress'), 'original wallet');
  await expect(assertSaveProfile(disposable, save, record)).rejects.toThrow('Cadastre');
  await expect(enrollSaveProfile(original, save, record)).rejects.toThrow('Já existem');
  await enrollSaveProfile(disposable, save, record);
  await expect(assertSaveProfile(original, save, record)).rejects.toThrow('cadastrado');
  await mkdir(join(disposable, save), { recursive: true });
  await writeFile(join(disposable, save, 'progress'), 'test wallet');
  await assertSaveProfile(disposable, save, record);
  expect(await readFile(join(original, save, 'progress'), 'utf8')).toBe('original wallet');
});

it('refuses a redirected disposable save directory', async () => {
  const disposable = join(root, 'disposable-home');
  const record = join(root, 'save-profile.json');
  await mkdir(disposable);
  await enrollSaveProfile(disposable, 'AppData/LocalLow', record);
  await symlink(target, join(disposable, 'AppData'), 'junction');
  await expect(assertSaveProfile(disposable, 'AppData/LocalLow', record)).rejects.toThrow('link');
});

it('revalidates unchanged package files and preserves a configuration rewritten by the runtime', async () => {
  const pkg = fixture();
  await writeFile(join(target, 'loader.fixture'), 'loader');
  const config = { path: 'mod/test.cfg', sha256: hash('[Rules]\nReady = All\n'), bucket: 'payload' as const };
  pkg.files.push(config);
  const generated = new Map([[config.path, Buffer.from('[Rules]\nReady = All\n')]]);
  const installer = new Installer(journal);
  const plan = await installer.plan(target, source, pkg, generated);
  expect(plan.changes.map(({ path }) => path)).not.toContain('loader.fixture');
  await installer.apply(target, source, pkg, plan, generated);
  await writeFile(join(target, config.path), '# Written by the runtime\n[Rules]\nReady = All\n');
  expect(await installer.installedSlug(target)).toBe('test-game');
  await writeFile(join(target, 'loader.fixture'), 'tampered');
  await expect(installer.installedSlug(target)).rejects.toThrow('mudou');
  expect(await installer.restore(target)).toEqual({ conflicts: [config.path] });
  expect(await readFile(join(target, config.path), 'utf8')).toContain('Written by the runtime');
});
