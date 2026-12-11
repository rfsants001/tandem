import { app, BrowserWindow, clipboard, dialog, ipcMain, safeStorage, shell } from 'electron';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { RelativePathSchema } from '@tandem/contracts';
import { hasGameSave, ProgressFile } from '../online/save-profile.js';
import { mkdir, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join, relative, sep } from 'node:path';
import { detectEngine } from '@tandem/engine-detector';
import { z } from 'zod';
import { AccountProvider, ApiProvider, listProviderModels, testAccount } from '../authoring/provider-setup.js';
import { localModels, draftPilot, generateOptions } from '../authoring/ollama.js';
import { compileRecipe, recipeSchema, suggestedSettings } from '../authoring/recipe.js';
import { LibraryIdSchema } from '../shared/library.js';
import { GameBuildMismatch, Installer, trustedManifest, type InstallPlan } from '../installer/transaction.js';
import { createRouteFinder, Mode, validPeer } from '../online/routes.js';
import { DiagnosticLog } from '../online/diagnostics.js';
import { Observation, observeSession, type SessionStatus } from '../online/session-log.js';

async function requestGameClose(child: ChildProcess, program: string) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const windows = process.env.SystemRoot;
  if (!windows || !isAbsolute(windows)) throw new Error('Não foi possível localizar os recursos de sessão do Windows.');
  const command = [
    '$ErrorActionPreference = "Stop"',
    '$game = Get-Process -Id ' + child.pid,
    'if ($game.Path -ne $env:TANDEM_SESSION_EXE -or -not $game.CloseMainWindow()) { exit 1 }',
  ].join('\n');
  const powerShell = join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  await new Promise<void>((resolve, reject) => {
    execFile(powerShell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], {
      windowsHide: true, timeout: 5000, env: { ...process.env, TANDEM_SESSION_EXE: program },
    }, (error) => error ? reject(new Error('Use o menu do jogo para sair da sessão ou fechar a janela.')) : resolve());
  });
}

const settings = z.strictObject({
  mode: Mode,
  theme: z.enum(['dark', 'light', 'system']),
  ai: z.enum(['off', 'ollama', 'codex-api', 'codex-account', 'claude-api', 'claude-account']),
});
const defaults = { mode: 'lan', theme: 'dark', ai: 'off' } as const;
const sessionSchema = z.object({
  transport: z.literal('direct-tcp'),
  ipVersion: z.literal(4),
  defaultPort: z.number().int().min(1).max(65535),
  hostFlag: z.string().regex(/^--[a-z][a-z0-9-]+$/),
  joinFlag: z.string().regex(/^--[a-z][a-z0-9-]+$/),
});
const request = z.strictObject({
  role: z.enum(['host', 'client']),
  mode: Mode.optional(),
  local: z.string(),
  remote: z.string().optional(),
  remotePort: z.int().min(1).max(65535).optional(),
  gameId: LibraryIdSchema.optional(),
});

export function registerWorkflow(
  window: BrowserWindow,
  getGameDirectory: (id: string) => string | undefined,
  platform = process.platform,
) {
  const userData = app.getPath('userData');
  const home = app.getPath('home');
  const preferencesFile = join(userData, 'settings.json');
  const copies = join(userData, 'test-copies');
  const catalog = app.isPackaged ? join(process.resourcesPath, 'catalog') : join(app.getAppPath(), '../../games');
  const installer = new Installer(join(userData, 'install-journals'));
  const log = new DiagnosticLog();
  const findRoutes = createRouteFinder();
  let prepared: { target: string; payload: string; pkg: ReturnType<typeof trustedManifest>; plan: InstallPlan; gameId?: string; generated?: ReadonlyMap<string, Buffer> } | undefined;
  let nextLaunch: { root: string; slug: string; argument: string; mode: Mode; address: string; role: 'host' | 'client'; endpoint: string } | undefined;
  let active: {
    child: ChildProcess; program: string; root: string; mode: Mode; address: string; hostEndpoint?: string;
    observe: Awaited<ReturnType<typeof observeSession>>;
  } | undefined;
  let lastStatus: SessionStatus['state'] = 'idle';
  let queue: Promise<unknown> = Promise.resolve();
  log.add('Tandem ' + app.getVersion() + ' iniciado.');

  async function preferences() {
    try {
      return settings.parse(JSON.parse(await readFile(preferencesFile, 'utf8')));
    } catch {
      return defaults;
    }
  }

  function register(channel: string, handler: (...args: unknown[]) => unknown) {
    ipcMain.handle('tandem:workflow.' + channel, (event, ...args) => {
      if (event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        throw new Error('Origem da solicitação inválida.');
      }
      const operation = queue.then(async () => {
        try {
          return await handler(...args);
        } catch (failure) {
          log.add(failure instanceof GameBuildMismatch ? failure.message : 'Falha em ' + channel + '.');
          throw failure;
        }
      });
      queue = operation.catch(() => {});
      return operation;
    });
  }

  async function testCopy(path: string) {
    const [target, root, data] = await Promise.all([realpath(path), realpath(copies), realpath(userData)]);
    const inside = relative(root, target);
    if (relative(data, root) !== 'test-copies' || !inside || isAbsolute(inside) || inside === '..' || inside.startsWith('..' + sep)) {
      throw new Error('Selecione uma cópia dentro da pasta de testes do Tandem.');
    }
    if ((await detectEngine(target)).signals.anticheat.length) throw new Error('Anticheat detectado na cópia de teste.');
    return target;
  }

  async function selectedTarget(id: string) {
    const directory = getGameDirectory(id);
    if (!directory) throw new Error('Selecione o jogo na Biblioteca.');
    const target = await realpath(directory);
    if ((await detectEngine(target)).signals.anticheat.length) throw new Error('Anticheat detectado na pasta do jogo.');
    return target;
  }

  async function pickCopy() {
    await mkdir(copies, { recursive: true });
    const picked = await dialog.showOpenDialog(window, {
      title: 'Selecionar cópia de teste', properties: ['openDirectory'], defaultPath: copies,
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    return testCopy(picked.filePaths[0]);
  }

  async function sessionMetadata(slug: string) {
    const descriptor: unknown = JSON.parse(await readFile(join(catalog, slug, 'external-package.json'), 'utf8'));
    return z.object({ session: sessionSchema, buildCandidate: z.object({
      files: z.array(z.object({ path: z.string(), sha256: z.string() })).min(1),
    }), acceptance: z.object({
      logPath: z.string().regex(/^[a-z0-9_-]+(?:\/[a-z0-9_.-]+)+$/i),
      loadMarker: z.string().min(1),
    }) }).parse(descriptor);
  }

  register('openCopies', async (...args) => {
    z.tuple([]).parse(args);
    await mkdir(copies, { recursive: true });
    if (await shell.openPath(copies)) throw new Error('Não foi possível abrir a pasta de cópias de teste.');
  });
  async function catalogPins() {
    const pins: Record<string, string> = Object.create(null);
    for (const folder of await readdir(catalog, { withFileTypes: true })) {
      if (!folder.isDirectory()) continue;
      const data = await readFile(join(catalog, folder.name, 'package-pin.json'), 'utf8').catch(() => null);
      if (data) pins[folder.name] = z.object({ manifestSha256: z.string() }).parse(JSON.parse(data)).manifestSha256;
    }
    return pins;
  }

  register('detectAi', async (...args) => {
    z.tuple([]).parse(args);
    try {
      return { available: true, models: await localModels() };
    } catch {
      return { available: false, models: [] };
    }
  });

  function keyPath(provider: string) {
    return join(userData, provider + '.credential');
  }

  register('testAiProvider', async (...args) => {
    const [provider, key] = z.tuple([z.union([ApiProvider, AccountProvider]), z.string().trim().max(512).optional()]).parse(args);
    const account = AccountProvider.safeParse(provider);
    if (account.success) return { status: await testAccount(account.data, userData), models: [] };
    const api = ApiProvider.parse(provider);
    if (key && platform !== 'win32') throw new Error('O cofre de credenciais desta versão exige Windows.');
    let credential = key;
    if (!credential) {
      const encrypted = await readFile(keyPath(api)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (encrypted) credential = (await safeStorage.decryptStringAsync(encrypted)).result;
    }
    if (!credential) return { status: 'key-required', models: [] };
    const models = await listProviderModels(api, credential);
    if (key) {
      if (!await safeStorage.isAsyncEncryptionAvailable()) throw new Error('O Windows não disponibilizou o cofre de credenciais.');
      const path = keyPath(api);
      await mkdir(userData, { recursive: true });
      try {
        await writeFile(path + '.tmp', await safeStorage.encryptStringAsync(key), { mode: 0o600 });
        await rename(path + '.tmp', path);
      } finally {
        await rm(path + '.tmp', { force: true });
      }
    }
    return { status: 'ready', models };
  });

  register('removeAiKey', async (...args) => {
    const [provider] = z.tuple([ApiProvider]).parse(args);
    await rm(keyPath(provider), { force: true });
  });

  register('draftPilot', async (...args) => {
    const [id, model] = z.tuple([LibraryIdSchema, z.string().min(1).max(160)]).parse(args);
    const target = await selectedTarget(id);
    if (!(await localModels()).includes(model)) throw new Error('Selecione um modelo disponível no Ollama.');
    if (!app.isPackaged) throw new Error('O pacote do piloto precisa estar presente no app empacotado.');
    const root = join(process.resourcesPath, 'pilot-package');
    const pkg = trustedManifest(await readFile(join(root, 'manifest.json')), await catalogPins());
    const plan = await installer.plan(target, join(root, 'payload'), pkg);
    const { session } = await sessionMetadata(pkg.slug);
    const draft = await draftPilot(model, { game: pkg.slug, slug: pkg.slug, port: session.defaultPort });
    return { ...draft, files: plan.changes.length };
  });

  register('createVariant', async (...args) => {
    const [gameId, model, requestText] = z.tuple([
      LibraryIdSchema, z.string().min(1).max(160), z.string().trim().min(1).max(500),
    ]).parse(args);
    prepared = undefined;
    const progress = (stage: string) => window.webContents.send('tandem:variant.progress', stage);
    progress('Verificando o jogo e o pacote');
    const target = await selectedTarget(gameId);
    if (!app.isPackaged) throw new Error('O pacote do piloto precisa estar presente no app empacotado.');
    if (!(await localModels()).includes(model)) throw new Error('Selecione um modelo disponível no Ollama.');
    const root = join(process.resourcesPath, 'pilot-package');
    const pkg = trustedManifest(await readFile(join(root, 'manifest.json')), await catalogPins());
    const payload = join(root, 'payload');
    await installer.verifyBuild(target, pkg.buildCandidate.files);
    if (await installer.status(target)) throw new Error('Restaure o pacote anterior antes de criar a variante.');
    const recipe = recipeSchema.parse(JSON.parse(await readFile(join(catalog, pkg.slug, 'authoring.json'), 'utf8')));
    progress('Gerando parâmetros com Ollama');
    const suggested = await generateOptions(model, requestText, suggestedSettings(recipe));
    progress('Validando a variante e preparando a revisão');
    const compiled = compileRecipe(recipe, suggested);
    const generated = new Map([[compiled.file.path, compiled.bytes]]);
    const variant = { ...pkg, files: [...pkg.files, compiled.file] };
    const plan = await installer.plan(target, payload, variant, generated);
    prepared = { target, payload, pkg: variant, plan, gameId, generated };
    return { plan, preview: compiled.preview };
  });

  register('packageStatus', async (...args) => {
    const [id] = z.tuple([LibraryIdSchema]).parse(args);
    const directory = getGameDirectory(id);
    if (!directory) throw new Error('Selecione o jogo na Biblioteca.');
    return installer.status(await realpath(directory));
  });
  register('plan', async (...args) => {
    const [gameId] = z.tuple([LibraryIdSchema.optional()]).parse(args);
    prepared = undefined;
    let file = app.isPackaged ? join(process.resourcesPath, 'pilot-package', 'manifest.json') : '';
    if (!file || !await stat(file).then((entry) => entry.isFile(), () => false)) {
      const picked = await dialog.showOpenDialog(window, {
        title: 'Selecionar manifesto do pacote preparado', properties: ['openFile'],
        filters: [{ name: 'Manifesto JSON', extensions: ['json'] }],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;
      file = picked.filePaths[0];
    }
    if (basename(file) !== 'manifest.json' || (await stat(file)).size > 512 * 1024) throw new Error('Selecione o manifesto do pacote preparado.');
    const pkg = trustedManifest(await readFile(file), await catalogPins());
    const target = gameId ? await selectedTarget(gameId) : await pickCopy();
    if (!target) return null;
    const prior = await installer.status(target);
    if (prior) throw new Error('Há uma instalação ou recuperação nesta cópia. Use Restaurar cópia antes de continuar.');
    const payload = join(file, '..', 'payload');
    const plan = await installer.plan(target, payload, pkg);
    prepared = { target, pkg, payload, plan, ...(gameId ? { gameId } : {}) };
    log.add('Plano validado para ' + pkg.slug + '.');
    return plan;
  });
  register('apply', async (...args) => {
    z.tuple([]).parse(args);
    if (!prepared) throw new Error('Revise o plano antes de aplicar.');
    const { target, payload, pkg, plan, gameId, generated } = prepared;
    prepared = undefined;
    if (active?.root === target) throw new Error('Feche o jogo antes de aplicar o pacote.');
    if (gameId) {
      const answer = await dialog.showMessageBox(window, {
        type: 'warning', buttons: ['Cancelar', 'Aplicar no jogo'], defaultId: 0, cancelId: 0,
        message: 'Aplicar o pacote na pasta do jogo selecionado?',
        detail: 'Feche o jogo antes de continuar. Você poderá decidir se quer usar o progresso atual antes de abrir a partida.',
      });
      if (answer.response !== 1) return false;
    }
    if ((gameId ? await selectedTarget(gameId) : await testCopy(target)) !== target) throw new Error('O destino mudou depois da revisão.');
    await installer.apply(target, payload, pkg, plan, generated);
    log.add('Pacote aplicado no destino revisado.');
    return true;
  });
  register('restore', async (...args) => {
    const [gameId] = z.tuple([LibraryIdSchema.optional()]).parse(args);
    const target = gameId ? await selectedTarget(gameId) : await pickCopy();
    if (!target) return null;
    if (active?.root === target) throw new Error('Feche o jogo antes de restaurar o pacote.');
    if (!await installer.status(target)) throw new Error('A cópia selecionada não tem uma instalação gerenciada.');
    const result = await installer.restore(target);
    log.add(result.conflicts.length ? 'Restauração parcial: arquivos modificados foram preservados.' : 'Cópia restaurada.');
    return result;
  });
  register('initialSetup', async (...args) => {
    z.tuple([]).parse(args);
    try {
      await stat(preferencesFile);
      return { preferences: await preferences(), automatic: false };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    const [models, network] = await Promise.all([localModels().catch(() => []), findRoutes()]);
    const modes = [...new Set(network.available.flatMap(({ mode }) => mode === 'lan' ? [] : [mode]))];
    const value = settings.parse({
      ...defaults,
      ai: models.length ? 'ollama' : 'off',
      mode: modes.length === 1 ? modes[0] : defaults.mode,
    });
    await mkdir(userData, { recursive: true });
    try {
      await writeFile(preferencesFile, JSON.stringify(value), { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      return { preferences: await preferences(), automatic: false };
    }
    return { preferences: value, automatic: true, models };
  });
  register('savePreferences', async (...args) => {
    const [value] = z.tuple([settings]).parse(args);
    await mkdir(userData, { recursive: true });
    await writeFile(preferencesFile + '.tmp', JSON.stringify(value));
    await rename(preferencesFile + '.tmp', preferencesFile);
    return value;
  });
  register('routes', async (...args) => {
    const [refresh] = z.tuple([z.boolean().optional()]).parse(args);
    const [{ mode }, network] = await Promise.all([preferences(), findRoutes(refresh)]);
    return { mode, ...network };
  });
  const routeExists = async (mode: Mode, address: string) =>
    (await findRoutes()).available.some((route) => route.mode === mode && route.address === address);

  async function lifecycle(slug: string) {
    const path = join(catalog, slug, 'lifecycle.json');
    return z.strictObject({
      saveDirectory: RelativePathSchema, progressFile: ProgressFile,
      guestPreservesSave: z.boolean().default(false), executable: RelativePathSchema, observation: Observation,
    })
      .parse(JSON.parse(await readFile(path, 'utf8')));
  }

  register('launchSession', async (...args) => {
    z.tuple([]).parse(args);
    if (platform !== 'win32') throw new Error('A sessão do jogo é iniciada pelo Tandem para Windows.');
    if (!nextLaunch) throw new Error('Prepare a conexão primeiro.');
    if (active) throw new Error('Feche o jogo aberto pelo Tandem antes de iniciar outra sessão.');
    const { root, slug, argument, mode, address, role, endpoint } = nextLaunch;
    const { executable, saveDirectory, progressFile, guestPreservesSave, observation } = await lifecycle(slug);
    if (!await routeExists(mode, address)) throw new Error('A rota selecionada foi perdida.');
    if (await installer.installedSlug(root) !== slug) throw new Error('O pacote instalado mudou.');
    const { buildCandidate, acceptance } = await sessionMetadata(slug);
    if (!buildCandidate.files.some((file) => file.path === executable)) throw new Error('Executável fora do manifesto.');
    await installer.verifyBuild(root, buildCandidate.files);
    const program = await realpath(join(root, executable));
    const location = relative(root, program);
    if (isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) throw new Error('Executável fora da pasta do jogo.');
    if ((role === 'host' || !guestPreservesSave) && await hasGameSave(home, saveDirectory, progressFile)) {
      const answer = await dialog.showMessageBox(window, {
        type: 'warning', buttons: ['Cancelar', 'Usar save atual'], cancelId: 0, defaultId: 0,
        message: 'Abrir a sessão com o progresso atual do jogo?',
        detail: 'O jogo pode atualizar este save durante a sessão. Faça uma cópia do progresso antes de confirmar se quiser preservá-lo.',
      });
      if (answer.response !== 1) return false;
      if (!await routeExists(mode, address)) throw new Error('A rota selecionada foi perdida.');
    }
    const observe = await observeSession(root, acceptance.logPath, observation, role);
    const child = spawn(program, [argument, observation.flag], { cwd: root, shell: false, detached: true, stdio: 'ignore' });
    await new Promise<void>((resolve, reject) => {
      child.once('error', () => reject(new Error('Não foi possível abrir o jogo.')));
      child.once('spawn', resolve);
    });
    active = { child, program, root, mode, address, observe, ...(role === 'host' ? { hostEndpoint: endpoint } : {}) };
    lastStatus = 'waiting';
    child.once('exit', () => {
      if (active?.child === child) {
        active = undefined;
        lastStatus = 'closed';
        log.add('Jogo encerrado. Sessão finalizada.');
      }
    });
    child.unref();
    nextLaunch = undefined;
    log.add(role === 'host' ? 'Jogo iniciado como anfitrião.' : 'Jogo iniciado como convidado.');
    return true;
  });

  register('sessionStatus', async (...args): Promise<SessionStatus> => {
    z.tuple([]).parse(args);
    const current = active;
    if (!current) return { state: lastStatus === 'closed' ? 'closed' : 'idle' };
    const status = await routeExists(current.mode, current.address)
      ? await current.observe() : { state: 'route-lost' } as const;
    if (active !== current) return { state: 'closed' };
    if (lastStatus !== status.state) {
      lastStatus = status.state;
      const details = { idle: '', waiting: '', stale: 'O mod deixou de atualizar o estado.',
        'route-lost': 'A rota da sessão foi perdida.', closed: '', left: 'O mod confirmou a saída.',
        hosting: 'O mod está hospedando e aguardando participantes.', connected: 'O mod confirmou a sessão multiplayer.' };
      if (details[status.state]) log.add(details[status.state]);
    }
    return status;
  });

  register('leaveSession', async (...args) => {
    z.tuple([]).parse(args);
    const current = active;
    if (!current) return false;
    await requestGameClose(current.child, current.program);
    return true;
  });

  register('sessionPlan', async (...args) => {
    nextLaunch = undefined;
    const [choice] = z.tuple([request]).parse(args);
    const mode = choice.mode ?? (await preferences()).mode;
    const route = (await findRoutes()).available.find((candidate) => candidate.mode === mode && candidate.address === choice.local);
    if (!route) throw new Error('A rota de rede foi perdida. Verifique a conexão selecionada.');
    const target = choice.gameId ? await selectedTarget(choice.gameId) : await pickCopy();
    if (!target) return null;
    if (await installer.status(target) !== 'installed') throw new Error('Aplique o pacote no jogo primeiro.');
    const installedPackage = await installer.installedSlug(target);
    const { session, buildCandidate } = await sessionMetadata(installedPackage);
    if (!await routeExists(mode, route.address)) throw new Error('A rota mudou durante a seleção da cópia.');
    await installer.verifyBuild(target, buildCandidate.files);
    if (choice.role === 'client' && (!choice.remote || !validPeer(mode, route, choice.remote))) {
      throw new Error('Informe um IPv4 válido para a rede selecionada.');
    }
    if (choice.role === 'client' && choice.remotePort !== undefined && choice.remotePort !== session.defaultPort) {
      throw new Error('A porta do convite não corresponde à porta deste mod.');
    }
    const address = (choice.role === 'host' ? route.address : choice.remote) + ':' + session.defaultPort;
    const argument = choice.role === 'host' ? session.hostFlag + '=' + session.defaultPort : session.joinFlag + '=' + address;
    log.add('Parâmetros de sessão preparados via ' + mode + '.');
    nextLaunch = { root: target, slug: installedPackage, argument, mode, address: route.address, role: choice.role, endpoint: address };
    return { address, argument, participants: null };
  });
  register('copySessionAddress', (...args) => {
    z.tuple([]).parse(args);
    const endpoint = active ? active.hostEndpoint : nextLaunch?.role === 'host' ? nextLaunch.endpoint : undefined;
    if (!endpoint) throw new Error('Prepare a sessão como anfitrião antes de copiar o endereço.');
    clipboard.writeText(endpoint);
  });
  register('runtimeDiagnostic', async (...args) => {
    const [gameId] = z.tuple([LibraryIdSchema.optional()]).parse(args);
    const target = gameId ? await selectedTarget(gameId) : await pickCopy();
    if (!target) return null;
    const slug = await installer.installedSlug(target);
    const { acceptance } = await sessionMetadata(slug);
    const logFile = await realpath(join(target, acceptance.logPath)).catch(() => null);
    if (!logFile) return 'Nenhum log do runtime encontrado no jogo.';
    const location = relative(target, logFile);
    if (!location || isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) {
      throw new Error('O log aponta para fora da cópia de teste.');
    }
    const file = await open(logFile, 'r');
    try {
      const metadata = await file.stat();
      if (!metadata.isFile()) throw new Error('O log selecionado não é um arquivo.');
      const tail = Buffer.alloc(Math.min(64 * 1024, metadata.size));
      const { bytesRead } = await file.read(tail, 0, tail.length, metadata.size - tail.length);
      const text = tail.toString('utf8', 0, bytesRead);
      const loaded = text.includes(acceptance.loadMarker);
      const errors = text.match(/\[(?:Error|Fatal)\s*:/gi)?.length ?? 0;
      const summary = 'Runtime · ' + slug + ': ' + (loaded ? 'carregamento identificado' : 'marcador de carregamento ausente no trecho lido')
        + ' · ' + errors + ' erros no trecho recente.';
      log.add(summary);
      return summary;
    } finally {
      await file.close();
    }
  });
  register('diagnostic', (...args) => {
    z.tuple([]).parse(args);
    return log.export();
  });
  register('copyDiagnostic', (...args) => {
    z.tuple([]).parse(args);
    clipboard.writeText(log.export());
    return true;
  });
}
