import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BrowserWindow } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { registerWorkflow } from '../src/main/workflow-ipc.js';
import { operations } from '../src/campaign/rules.js';

type Handler = (event: { sender: unknown; senderFrame: unknown }, ...args: unknown[]) => Promise<unknown>;
const harness = vi.hoisted(() => ({
  handlers: new Map<string, Handler>(),
  home: '',
  data: '',
  windowsVpn: false,
  vpn: true,
  launch: vi.fn(),
  closed: vi.fn(async () => {}),
  unlocked: vi.fn(async () => {}),
  copy: vi.fn(),
  confirm: vi.fn(async () => ({ response: 1 })),
  pick: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { isPackaged: true, getPath: (name: string) => name === 'home' ? harness.home : harness.data, getVersion: () => '0.0.6' },
  ipcMain: { handle: (channel: string, fn: Handler) => harness.handlers.set(channel, fn) },
  dialog: { showMessageBox: harness.confirm, showOpenDialog: harness.pick },
  BrowserWindow: {},
  clipboard: { writeText: harness.copy },
  safeStorage: {},
  shell: {},
}));

vi.mock('node:os', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:os')>(),
  networkInterfaces: () => harness.vpn ? {
    Tailscale: [{ address: '100.64.0.20', netmask: '255.255.255.255', family: 'IPv4', internal: false }],
    Ethernet: [{ address: '192.168.1.7', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
  } : {},
}));

vi.mock('../src/online/windows-network.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/online/windows-network.js')>(),
  readWindowsNetwork: async () => ({
    interfaces: harness.windowsVpn ? [{
      name: 'Ethernet 3', description: 'ZeroTier Virtual Port',
      addresses: [{ address: '10.22.0.7', netmask: '255.255.255.0' }],
    }] : [],
    running: ['ZeroTierOneService'],
    zeroTierNetworks: harness.windowsVpn ? [{ status: 'OK', assignedAddresses: ['10.22.0.7/24'] }] : [],
  }),
}));

vi.mock('../src/mods/delivery.js', async (load) => ({
  ...await load<typeof import('../src/mods/delivery.js')>(), ensureGameClosed: harness.closed,
}));
vi.mock('../src/online/save-profile.js', async (load) => ({
  ...await load<typeof import('../src/online/save-profile.js')>(), checkSaveLocks: harness.unlocked,
}));
vi.mock('node:child_process', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:child_process')>(),
  spawn: harness.launch,
}));

const hash = (data: string) => createHash('sha256').update(data).digest('hex');
const originalEnv = Object.getOwnPropertyDescriptor(process, 'resourcesPath');
let root: string | undefined;

afterEach(async () => {
  if (originalEnv) Object.defineProperty(process, 'resourcesPath', originalEnv);
  else Reflect.deleteProperty(process, 'resourcesPath');
  if (root) await rm(root, { recursive: true, force: true });
  harness.handlers.clear();
  vi.unstubAllGlobals();
});

it('keeps AI catalog drafts out of installation and rechecks both the selected build and the revision', async () => {
  root = await mkdtemp(join(tmpdir(), 'tandem-story-'));
  const resources = join(root, 'resources');
  const game = join(root, 'game');
  harness.home = join(root, 'home');
  harness.data = join(harness.home, 'data');
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: resources });
  for (const dir of [game, harness.data, join(resources, 'catalog')]) await mkdir(dir, { recursive: true });
  await writeFile(join(resources, 'catalog/discovery.json'), await readFile(join(__dirname, '../../../games/discovery.json')));
  const exe = join(game, 'Bioshock2HD.exe');
  const data = Buffer.alloc(256);
  data.write('MZ');
  data.writeUInt32LE(128, 60);
  data.writeUInt32LE(0x4550, 128);
  data.writeUInt16LE(0x14c, 132);
  await writeFile(exe, data);
  const rules = {
    bindings: operations.map(op => ({ op, event: 'fixture.' + op })),
    guestChoice: false, startDelayMs: 400, maxDriftMs: 120,
  };
  const model = vi.fn(async () => Response.json({ message: { content: JSON.stringify(rules) } }));
  vi.stubGlobal('fetch', model);
  const frame = {};
  const webContents = { mainFrame: frame, send: vi.fn() };
  const draft = 'catalog-409720';
  const id = 'steam-409720';
  registerWorkflow({ webContents } as unknown as BrowserWindow, key => key === id ? game : undefined, 'win32');
  const invoke = (name: string, ...args: unknown[]) =>
    harness.handlers.get('tandem:workflow.' + name)!({ sender: webContents, senderFrame: frame }, ...args);
  const inspect = async (key: string) => await invoke('campaignInfo', key) as {
    info: { fingerprint: string; build?: string }; draftRevision?: string;
  };
  await expect(inspect('catalog-123456789')).rejects.toThrow();
  const source = await inspect(draft);
  expect(source.info.build).toBeUndefined();
  const generated = await invoke('generateCampaign', draft, source.info.fingerprint, 'ollama', 'fixture-model') as {
    revision: string;
  };
  expect(generated).toMatchObject({ rules });
  expect(await inspect(draft)).toMatchObject({ current: generated });
  await expect(invoke('exportCampaign', draft, source.info.fingerprint, generated.revision)).rejects.toThrow();
  await expect(invoke('importCampaign', draft, source.info.fingerprint)).rejects.toThrow();
  const installed = await inspect(id);
  expect(installed.draftRevision).toBe(generated.revision);
  const bind = (fingerprint: string, revision: string) => invoke('bindCampaign', id, fingerprint, revision);
  await expect(bind(installed.info.fingerprint, hash('old'))).rejects.toThrow('rascunho');
  data[255] = 1;
  await writeFile(exe, data);
  await expect(bind(installed.info.fingerprint, generated.revision)).rejects.toThrow('build');
  const updated = await inspect(id);
  const linked = await bind(updated.info.fingerprint, generated.revision);
  expect(linked).toMatchObject({ mod: { build: updated.info.build, rules } });
  expect(await inspect(id)).toMatchObject({ current: linked });
  await expect(bind(updated.info.fingerprint, generated.revision)).rejects.toThrow();
  expect(model).toHaveBeenCalledTimes(1);
  expect(await readdir(game)).toEqual(['Bioshock2HD.exe']);
});

it('takes a synthetic pilot from AI review through VPN multiplayer and a reversible install', async () => {
  root = await mkdtemp(join(tmpdir(), 'tandem-pilot-flow-'));
  const game = join(root, 'game');
  const resources = join(root, 'resources');
  const packageRoot = join(resources, 'packages', 'fixture-pilot', '1.0.0');
  const catalog = join(resources, 'catalog', 'fixture-pilot');
  harness.home = join(root, 'disposable-home');
  harness.data = join(harness.home, 'AppData', 'Roaming', 'Tandem');
  const saveDirectory = 'AppData/LocalLow/Fixture/Pilot';
  const progress = join(harness.home, saveDirectory);
  const originalSave = join(progress, 'save.sav');
  Object.defineProperty(process, 'resourcesPath', { configurable: true, value: resources });
  for (const path of [game, packageRoot, catalog, harness.data, progress]) {
    await mkdir(path, { recursive: true });
  }
  await writeFile(join(progress, 'Player.log'), 'runtime log');
  await writeFile(join(progress, 'settings.sav'), 'settings');
  await writeFile(join(game, 'pilot.exe'), 'synthetic build');
  await mkdir(join(packageRoot, 'payload', 'runtime'), { recursive: true });
  await writeFile(join(packageRoot, 'payload', 'runtime', 'plugin.bin'), 'synthetic mod');
  const buildCandidate = { files: [{ path: 'pilot.exe', sha256: hash('synthetic build') }] };
  const configPath = 'BepInEx/config/fixture.cfg';
  const originalConfig = '# player preferences\n[Audio]\nVolume = 6\n\n[Interface]\nLanguage = English\n';
  await mkdir(join(game, 'BepInEx/config'), { recursive: true });
  await writeFile(join(game, configPath), originalConfig);
  const manifest = JSON.stringify({
    schema: 'tandem.external-package/1', slug: 'fixture-pilot',
    release: { version: '1.0.0', sha256: hash('release') },
    buildCandidate,
    files: [{ path: 'runtime/plugin.bin', sha256: hash('synthetic mod'), bucket: 'payload' }],
    hud: {
      format: 'bepinex-ini', path: configPath, section: 'Interface',
      keys: { corner: 'Corner', palette: 'Palette', size: 'Size', language: 'Language' },
    },
  });
  await writeFile(join(packageRoot, 'manifest.json'), manifest);
  const secondGame = join(root, 'another-game');
  const alternateRoot = join(resources, 'packages', 'fixture-pilot', '2.0.0');
  const secondRoot = join(resources, 'packages', 'second-game', '3.0.0');
  const secondCatalog = join(resources, 'catalog', 'second-game');
  await mkdir(secondGame);
  await writeFile(join(secondGame, 'other.exe'), 'second game');
  for (const path of [alternateRoot, secondRoot]) {
    await mkdir(join(path, 'payload', 'runtime'), { recursive: true });
    await writeFile(join(path, 'payload', 'runtime', 'plugin.bin'), 'synthetic mod');
  }
  const alternative = JSON.stringify({
    ...JSON.parse(manifest), release: { version: '2.0.0', sha256: hash('alternate release') },
    buildCandidate: { files: [{ path: 'pilot.exe', sha256: hash('alternate build') }] },
  });
  const secondManifest = JSON.stringify({
    ...JSON.parse(manifest), slug: 'second-game', release: { version: '3.0.0', sha256: hash('second release') },
    buildCandidate: { files: [{ path: 'other.exe', sha256: hash('second game') }] },
  });
  await writeFile(join(alternateRoot, 'manifest.json'), alternative);
  await writeFile(join(secondRoot, 'manifest.json'), secondManifest);
  await mkdir(secondCatalog);
  await writeFile(join(secondCatalog, 'package-pin.json'), JSON.stringify({ manifestSha256: hash(secondManifest) }));
  await writeFile(join(catalog, 'package-pin.json'), JSON.stringify({
    manifestSha256: hash(manifest), manifestSha256s: [hash(alternative)],
  }));
  await writeFile(join(catalog, 'external-package.json'), JSON.stringify({
    session: { transport: 'direct-tcp', ipVersion: 4, defaultPort: 27555, hostFlag: '--fixture-host', joinFlag: '--fixture-join' },
    buildCandidate, acceptance: { logPath: 'runtime/session.log', loadMarker: 'Fixture loaded' },
  }));
  await writeFile(join(catalog, 'lifecycle.json'), JSON.stringify({
    saveDirectory, progressFile: 'save.sav', guestPreservesSave: true, executable: 'pilot.exe',
    observation: {
      flag: '--fixture-state=2', linePrefix: '[Fixture] ',
      statePattern: 'role=(?<role>\\w+) transport=(?<transport>\\w+) players=(?<count>\\d+) peers=(?<roster>.*)',
      roles: { host: 'host', client: 'client', offline: 'offline' }, transport: 'Direct', maxPlayers: 4,
    },
  }));
  await writeFile(join(catalog, 'authoring.json'), JSON.stringify({
    schema: 'tandem.authoring/1', destination: 'BepInEx/config/fixture.cfg', section: 'Rules',
    options: { ReadyTimeout: { kind: 'integer', min: 5, max: 30 } },
  }));
  vi.stubGlobal('fetch', vi.fn(async (input: string) => Response.json(input.endsWith('/api/tags')
    ? { models: [{ name: 'fixture-model' }] }
    : { message: { content: JSON.stringify({ ReadyTimeout: 12 }) } })));
  const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
  harness.launch.mockImplementation(() => {
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  const frame = {};
  const webContents = { mainFrame: frame, send: vi.fn() };
  const gameId = 'steam-1000';
  const secondId = 'steam-1001';
  const directories = new Map([[gameId, game],[secondId, secondGame]]);
  const scan = vi.fn(async () => {});
  const busy = registerWorkflow({ webContents } as unknown as BrowserWindow, (id) => directories.get(id), 'win32', scan);
  const invoke = (name: string, ...args: unknown[]) =>
    harness.handlers.get('tandem:workflow.' + name)!({ sender: webContents, senderFrame: frame }, ...args);
  expect(await invoke('packageStatus', gameId)).toBeNull();
  expect(await invoke('plan', secondId)).toMatchObject({ slug: 'second-game', version: '3.0.0' });
  const otherHud = { corner: 'TopLeft', palette: 'Mono', size: 'Compact', language: 'English' };
  await expect(invoke('configureHud', gameId, otherHud)).rejects.toThrow('suporte a HUD');
  const firstReview = await invoke('configureHud', secondId, otherHud) as { reviewId: string };
  expect(firstReview).toMatchObject({ hud: otherHud });
  scan.mockRejectedValueOnce(new Error('Pacote bloqueado pelo antivírus.'));
  await expect(invoke('apply', firstReview.reviewId)).rejects.toThrow('bloqueado pelo antivírus');
  expect(await invoke('packageStatus', secondId)).toBeNull();
  expect(await invoke('plan', secondId)).toMatchObject({ slug: 'second-game' });
  const secondReview = await invoke('configureHud', secondId, otherHud) as { reviewId: string };
  await expect(invoke('apply', firstReview.reviewId)).rejects.toThrow('revisão mudou');
  expect(await invoke('apply', secondReview.reviewId)).toBe(true);
  expect(await readFile(join(secondGame, configPath), 'utf8')).toContain('Palette = Mono');
  await writeFile(join(secondGame, configPath), '[Interface]\nCorner = TopLeft\nPalette = Mono\n# rewritten by runtime\n');
  expect(await invoke('restore', secondId)).toEqual({ conflicts: [], preserved: [configPath] });
  expect(await invoke('packageStatus', secondId)).toBeNull();
  expect(await readFile(join(secondGame, configPath), 'utf8')).toContain('# rewritten by runtime');
  await writeFile(join(game, 'pilot.exe'), 'alternate build');
  expect(await invoke('plan', gameId)).toMatchObject({ slug: 'fixture-pilot', version: '2.0.0' });
  await writeFile(join(game, 'pilot.exe'), 'synthetic build');
  expect(await invoke('initialSetup')).toEqual({
    automatic: true, preferences: { ai: 'ollama', theme: 'dark', mode: 'tailscale' }, models: ['fixture-model'],
  });
  await invoke('savePreferences', { ai: 'ollama', theme: 'light', mode: 'tailscale' });
  expect(await invoke('initialSetup')).toEqual({
    automatic: false, preferences: { ai: 'ollama', theme: 'light', mode: 'tailscale' },
  });
  expect(await invoke('routes', true)).toMatchObject({ mode: 'tailscale', zeroTierIssue: 'not-joined' });
  harness.windowsVpn = true;
  expect(await invoke('routes', true)).toMatchObject({
    mode: 'tailscale', available: expect.arrayContaining([{ mode: 'zerotier', name: 'Ethernet 3', address: '10.22.0.7', netmask: '255.255.255.0' }]),
  });
  await writeFile(join(game, 'pilot.exe'), 'incompatible build');
  await expect(invoke('plan', gameId)).rejects.toThrow('pilot.exe · SHA-256 diferente');
  const diagnostic = await invoke('diagnostic');
  expect(diagnostic).toContain('Encontrado: ' + hash('incompatible build'));
  expect(diagnostic).not.toContain(game);
  await writeFile(join(game, 'pilot.exe'), 'synthetic build');
  expect(await invoke('detectAi')).toEqual({ available: true, models: ['fixture-model'] });
  expect(await invoke('createVariant', gameId, 'fixture-model', 'Use 12 seconds')).toMatchObject({
    preview: '[Rules]\nReadyTimeout = 12\n', plan: { hud: { language: 'English', palette: 'Neon' } },
  });
  const localHud = { corner: 'BottomLeft', palette: 'Amber', size: 'Large', language: 'Portuguese' };
  const appliedReview = await invoke('configureHud', gameId, localHud) as { reviewId: string };
  expect(appliedReview).toMatchObject({ hud: localHud });
  expect(webContents.send).toHaveBeenCalledTimes(3);
  expect(await invoke('apply', appliedReview.reviewId)).toBe(true);
  const config = await readFile(join(game, configPath), 'utf8');
  expect(config).toContain('[Audio]\nVolume = 6');
  expect(config).toContain('[Rules]\nReadyTimeout = 12');
  expect(config).toContain('Palette = Amber');
  expect(config).toContain('Corner = BottomLeft');
  expect(await invoke('packageStatus', gameId)).toBe('installed');
  await expect(invoke('sessionPlan', { role: 'host', mode: 'lan', local: '10.22.0.7', gameId })).rejects.toThrow('rota');
  expect(await invoke('sessionPlan', { role: 'host', mode: 'zerotier', local: '10.22.0.7', gameId })).toMatchObject({ address: '10.22.0.7:27555' });
  await invoke('copySessionAddress');
  expect(harness.copy).toHaveBeenLastCalledWith('10.22.0.7:27555');
  await invoke('copyInvite');
  const raw = String(harness.copy.mock.calls.at(-1)?.[0]);
  const decoded = JSON.parse(Buffer.from(raw.slice(5), 'base64url').toString('utf8'));
  expect(decoded.revision).toMatch(/^[a-f0-9]{64}$/);
  expect(decoded.rules).toEqual([12]);
  expect(JSON.stringify(decoded)).not.toContain('Amber');
  const wrong = 'TDM1.' + Buffer.from(JSON.stringify({ ...decoded, revision: '0'.repeat(64) })).toString('base64url');
  const client = join(harness.home,'guest-pilot');
  const guestId = 'steam-1002';
  await mkdir(client,{recursive:true});
  directories.set(guestId,client);
  await writeFile(join(client,'pilot.exe'),'synthetic build');
  await expect(invoke('planInvite',guestId,wrong)).rejects.toThrow('diferem');
  expect(await invoke('packageStatus',guestId)).toBeNull();
  await invoke('planInvite',guestId,raw);
  const guestPlan = await invoke('configureHud',guestId,otherHud) as {reviewId:string};
  expect(await invoke('apply',guestPlan.reviewId)).toBe(true);
  expect(await readFile(join(client,configPath),'utf8')).toContain('ReadyTimeout = 12');
  expect(await readFile(join(client,configPath),'utf8')).toContain('Palette = Mono');
  expect(await invoke('restore',guestId)).toEqual({conflicts:[]});
  await expect(invoke('sessionPlan', { role: 'client', mode: 'zerotier', local: '10.22.0.7', gameId, invite: wrong }))
    .rejects.toThrow('diferente do anfitrião');
  await invoke('sessionPlan', { role: 'host', mode: 'zerotier', local: '10.22.0.7', gameId });
  const confirmAfterApply = harness.confirm.mock.calls.length;
  expect(await invoke('launchSession')).toBe(true);
  await invoke('copySessionAddress');
  expect(harness.copy).toHaveBeenCalledTimes(3);
  expect(busy()).toBe(true);
  expect(harness.confirm).toHaveBeenCalledTimes(confirmAfterApply);
  expect(harness.launch).toHaveBeenCalledWith(await realpath(join(game, 'pilot.exe')), ['--fixture-host=27555', '--fixture-state=2'], expect.objectContaining({ shell: false }));
  const log = join(game, 'runtime', 'session.log');
  await writeFile(log, 'Fixture loaded\n[Fixture] role=host transport=Direct players=2 peers=Host#0,Guest#1\n');
  expect(await invoke('sessionStatus')).toMatchObject({ state: 'connected', count: 2 });
  expect(await invoke('runtimeDiagnostic', gameId)).toContain('carregamento identificado');
  await expect(invoke('restore', gameId)).rejects.toThrow('Feche o jogo');
  harness.windowsVpn = false;
  await invoke('routes', true);
  expect(await invoke('sessionStatus')).toEqual({ state: 'route-lost' });
  child.emit('exit', 0, null);
  expect(await invoke('sessionStatus')).toEqual({ state: 'closed' });
  harness.windowsVpn = true;
  await invoke('routes', true);
  await writeFile(originalSave, 'solo wallet');
  await invoke('sessionPlan', { role: 'host', mode: 'lan', local: '192.168.1.7', gameId });
  harness.confirm.mockResolvedValueOnce({ response: 0 });
  expect(await invoke('launchSession')).toBe(false);
  expect(harness.launch).toHaveBeenCalledTimes(1);
  await expect(invoke('launchSession')).resolves.toBe(true);
  expect(harness.confirm).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({
    buttons: ['Cancelar', 'Fazer backup e abrir'],
  }));
  const backups = join(harness.data, 'save-backups', 'fixture-pilot');
  const [backup] = await readdir(backups);
  expect(await readFile(join(backups, backup!), 'utf8')).toBe('solo wallet');
  await writeFile(originalSave, 'session wallet');
  child.emit('exit', 1, null);
  expect(busy()).toBe(true);
  expect(await invoke('sessionStatus')).toEqual({ state: 'closed' });
  expect(await readFile(originalSave, 'utf8')).toBe('session wallet');
  expect(busy()).toBe(false);
  const afterSession = await readdir(backups);
  expect(await Promise.all(afterSession.map((file) => readFile(join(backups, file), 'utf8'))))
    .toEqual(expect.arrayContaining(['solo wallet', 'session wallet']));
  harness.closed.mockRejectedValueOnce(new Error('Ainda aberto'));
  await expect(invoke('restoreSave', gameId)).rejects.toThrow('Ainda aberto');
  harness.unlocked.mockRejectedValueOnce(new Error('Arquivo em uso'));
  await expect(invoke('restoreSave', gameId)).rejects.toThrow('Arquivo em uso');
  expect(await readFile(originalSave, 'utf8')).toBe('session wallet');
  harness.pick.mockResolvedValueOnce({ canceled: false, filePaths: [join(backups, backup!)] });
  expect(await invoke('restoreSave', gameId)).toBe(true);
  expect(await readFile(originalSave, 'utf8')).toBe('solo wallet');
  expect(await readdir(backups)).toHaveLength(3);
  const confirmBeforeJoin = harness.confirm.mock.calls.length;
  const invite = { role: 'client', mode: 'zerotier', local: '10.22.0.7', remote: '10.22.0.8', gameId };
  await expect(invoke('sessionPlan', { ...invite, remotePort: 27556 })).rejects.toThrow('porta do convite');
  await invoke('sessionPlan', { ...invite, remotePort: 27555 });
  await expect(invoke('copySessionAddress')).rejects.toThrow('anfitrião');
  expect(await invoke('launchSession')).toBe(true);
  expect(harness.confirm).toHaveBeenCalledTimes(confirmBeforeJoin);
  expect(harness.launch).toHaveBeenLastCalledWith(await realpath(join(game, 'pilot.exe')),
    ['--fixture-join=10.22.0.8:27555', '--fixture-state=2'], expect.objectContaining({ shell: false }));
  await writeFile(originalSave, 'guest should not persist');
  child.emit('exit', 0, null);
  expect(await invoke('restore', gameId)).toEqual({ conflicts: [] });
  expect(await invoke('packageStatus', gameId)).toBeNull();
  await expect(readFile(join(game, 'runtime', 'plugin.bin'))).rejects.toHaveProperty('code', 'ENOENT');
  expect(await readFile(join(game, configPath), 'utf8')).toBe(originalConfig);
  expect(await readFile(originalSave, 'utf8')).toBe('solo wallet');
});
