import type { ReportUsage } from './ai-usage.js';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { detectEngine, readPeIdentity } from '@tandem/engine-detector';
import { z } from 'zod';
import { generateOptions, localModels } from './ollama.js';
import { trustedManifest, type Package } from '../installer/transaction.js';

const exec = promisify(execFile);
const references = ['mscorlib.dll', 'netstandard.dll', 'System.dll', 'System.Core.dll', 'UnityEngine.dll',
  'UnityEngine.CoreModule.dll', 'UnityEngine.IMGUIModule.dll', 'UnityEngine.PhysicsModule.dll'];
const requiredReferences = ['mscorlib.dll', 'System.dll', 'System.Core.dll', 'UnityEngine.dll'];
const unityModules = references.filter((name) => name.startsWith('UnityEngine.') && name.endsWith('Module.dll'));
const adapterFiles = ['TandemPoseLink.cs', 'TandemPosePlugin.cs', 'TandemPoseAvatar.cs', 'TandemPoseKayKit.cs', 'TandemSessionHud.cs'];
const worldAdapters = [{
  source: 'TandemPoseDinoBones.cs',
  factory: 'DinoBonesWorld.Open(host, report)',
  save: { key: 'dinobones', directory: 'AppData/LocalLow/Indie Souls Studio/DinoBones/Saves' },
  files: [
    { name: 'DinoMuseum.dll', sha256: '8a3959acf4ea44f934b8d095471158539108350b5a75f4c2b81f14c85d617f6e' },
    { name: 'IndieSouls.Runtime.dll', sha256: 'a3188ea4830d1ffc37606bf14030bb38b0b1642de2e01ecba0c7672f0e045d76' },
  ],
}];
const avatarResources = ['scout.bin', 'robot.bin', 'orb.bin', 'archaeologist.bin'];
const sha = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const file = z.strictObject({ path: z.string().regex(/^[\w .'-]+(?:\/[\w .'-]+)*$/), sha256: digest });
export const MonoOptions = z.strictObject({
  anchor: z.enum(['camera', 'player-tag']),
  rate: z.enum(['10', '15', '20', '30']),
  color: z.enum(['cyan', 'amber']),
});
export const defaultMonoOptions = { anchor: 'camera', rate: '30', color: 'cyan' } as const;
export const MonoRecipe = z.strictObject({
  schema: z.literal('tandem.mono-pose/1'),
  build: digest,
  options: MonoOptions,
});
export const SharedMonoMod = z.strictObject({
  schema: z.literal('tandem.shared-mod/1'),
  package: z.string().regex(/^lab-[a-f0-9]{24}-[a-f0-9]{12}$/),
  recipe: MonoRecipe,
});
type Analysis = Awaited<ReturnType<typeof analyzeMono>>;
type Recipe = z.infer<typeof MonoRecipe>;
const pinSchema = z.strictObject({ manifest: digest, recipe: MonoRecipe, executable: z.string().regex(/^[\w .'-]+\.exe$/i) });
const runtimePin = z.strictObject({ version: z.string(), archive: digest, files: z.array(file).min(5).max(128) });

export async function safeFile(root: string, name: string) {
  const proposed = join(root, name);
  const canonical = await realpath(proposed);
  const within = relative(root, canonical);
  if (!within || isAbsolute(within) || within === '..' || within.startsWith('..' + sep) || within !== relative(root, proposed)) {
    throw new Error('Um arquivo do build ou runtime aponta para fora do local esperado.');
  }
  const stat = await lstat(proposed);
  if (!stat.isFile() || stat.size > 512 * 1024 * 1024) throw new Error('Arquivo de build ou runtime inválido.');
  return canonical;
}

export async function analyzeMono(directory: string) {
  const root = await realpath(directory);
  const detected = await detectEngine(root);
  if (detected.signals.anticheat.length) throw new Error('Anticheat detectado. A criação de mod está bloqueada para este jogo.');
  if (detected.suggestedRuntime !== 'bepinex-mono') {
    throw new Error('O fluxo de criação atual requer um jogo Unity Mono para Windows x64.');
  }
  const names = await readdir(root, { withFileTypes: true });
  const candidates = names.filter((entry) => entry.isFile() && /\.exe$/i.test(entry.name)
    && names.some((other) => other.isDirectory() && other.name === entry.name.slice(0, -4) + '_Data'));
  if (candidates.length !== 1 || !/^[\w .'-]+\.exe$/i.test(candidates[0]!.name)) {
    throw new Error('Identifique uma pasta com um único executável Unity acompanhado da pasta _Data.');
  }
  const executable = candidates[0]!.name;
  const managed = executable.slice(0, -4) + '_Data/Managed';
  const identity = await readPeIdentity(await safeFile(root, executable));
  if (identity.machine !== 'x64') throw new Error('O executável do jogo precisa ser x64.');
  const assemblies = new Set(await readdir(join(root, managed)));
  const modular = assemblies.has('UnityEngine.CoreModule.dll');
  const gameReferences = references.filter((name) => requiredReferences.includes(name) || assemblies.has(name));
  if (modular && !unityModules.every((name) => assemblies.has(name))) {
    throw new Error('O build Unity Mono está incompleto. Confira os módulos de renderização, interface e física.');
  }
  const hasUnityPlayer = names.some((entry) => entry.isFile() && entry.name === 'UnityPlayer.dll');
  const paths = [executable, ...(hasUnityPlayer ? ['UnityPlayer.dll'] : []), ...[...gameReferences, 'Assembly-CSharp.dll']
    .map((name) => managed + '/' + name)];
  const files = await Promise.all(paths.map(async (path) => ({ path, sha256: sha(await readFile(await safeFile(root, path))) })));
  const identityFiles = files.filter(({ path }) => path !== managed + '/UnityEngine.PhysicsModule.dll');
  // Recipe identity binds the exact build. Adapter eligibility binds the assemblies
  // that implement gameplay and saving, even if an unrelated build file changes.
  const world = worldAdapters.find((candidate) => candidate.files.every(({ name }) => assemblies.has(name)));
  const worldFiles = world ? await Promise.all(world.files.map(async ({ name }) => {
    const path = managed + '/' + name;
    return { path, sha256: sha(await readFile(await safeFile(root, path))) };
  })) : [];
  const verifiedWorld = world?.files.every((file, index) => file.sha256 === worldFiles[index]?.sha256) ? world : undefined;
  return { root, executable, managed, files: [...files, ...worldFiles], gameReferences,
    build: sha(JSON.stringify([...identityFiles, ...worldFiles])), engine: detected.engine.name, world: verifiedWorld };
}

async function compiler(root: string) {
  if (!isAbsolute(root)) throw new Error('Instale o SDK .NET 8 x64 oficial para compilar o mod.');
  const dotnet = join(root, process.platform === 'win32' ? 'dotnet.exe' : 'dotnet');
  const versions = await readdir(join(root, 'sdk')).catch(() => []);
  const version = versions.filter((name) => /^8\.0\.\d+$/.test(name))
    .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))[0];
  if (!version) throw new Error('Instale o SDK .NET 8 x64 oficial para compilar o mod.');
  return { dotnet, csc: join(root, 'sdk', version, 'Roslyn', 'bincore', 'csc.dll') };
}

export class MonoAuthoring {
  constructor(private readonly store: string, private readonly assets: string,
    private readonly sdkRoot = process.env.ProgramFiles ? join(process.env.ProgramFiles, 'dotnet') : '') {}

  async propose(analysis: Analysis, model: string, generate?: (prompt: string) => Promise<string>, report?: ReportUsage): Promise<Recipe> {
    const prompt = 'Planeje um marcador visual da posição do outro jogador em um jogo Unity Mono x64. '
      + 'Use camera por padrão e player-tag só se houver evidência. Prefira 30 Hz para uma LAN fluida. Escolha a frequência e a cor. '
      + JSON.stringify({ engine: analysis.engine, mechanic: 'remote-position-marker' });
    if (!generate && !(await localModels()).includes(model)) throw new Error('Escolha um modelo local disponível no Ollama.');
    let answer: unknown;
    if (generate) {
      const text = await generate(prompt + '\nResponda apenas com um objeto JSON que siga este esquema. Não gere código nem comandos.\n'
        + JSON.stringify(z.toJSONSchema(MonoOptions)));
      try { answer = JSON.parse(text); } catch { throw new Error('A IA não retornou uma receita JSON válida.'); }
    } else answer = await generateOptions(model, prompt, MonoOptions, fetch, report);
    const validated = MonoOptions.safeParse(answer);
    if (!validated.success) throw new Error('A IA retornou parâmetros fora do esquema da receita.');
    const options = validated.data;
    return { schema: 'tandem.mono-pose/1', build: analysis.build, options };
  }

  async build(directory: string, input: unknown, expectedPackage?: string) {
    const recipe = MonoRecipe.parse(input);
    const analysis = await analyzeMono(directory);
    if (analysis.build !== recipe.build) throw new Error('A receita foi criada para outro build do jogo.');
    const assets = await realpath(this.assets);
    const bundledCompiler = join(assets, 'compiler');
    const compilerRoot = process.platform === 'win32' && await lstat(join(bundledCompiler, 'dotnet.exe')).catch(() => null)
      ? bundledCompiler : this.sdkRoot;
    const { dotnet, csc } = await compiler(compilerRoot);
    const runtime = await realpath(join(assets, 'bepinex-mono')).catch(() => {
      throw new Error('O runtime BepInEx Mono aprovado não está incluído nesta distribuição.');
    });
    const pinned = runtimePin.parse(JSON.parse(await readFile(join(assets, 'bepinex-mono.json'), 'utf8')));
    const world = analysis.world;
    const compileSources = world ? [...adapterFiles, world.source] : adapterFiles;
    const sources = await Promise.all([...compileSources, ...avatarResources].map(async (name) => ({
      name, bytes: await readFile(await safeFile(assets, name)),
    })));
    const revision = sha(JSON.stringify([recipe.options, pinned.archive, analysis.files, sources.map(({ bytes }) => sha(bytes))])).slice(0, 12);
    const slug = 'lab-' + recipe.build.slice(0, 24) + '-' + revision;
    if (expectedPackage && slug !== expectedPackage) {
      throw new Error('A receita compartilhada não corresponde a esta versão do adaptador. Atualize os dois PCs para a mesma versão do Tandem.');
    }
    await mkdir(this.store, { recursive: true });
    const pending = await mkdtemp(join(this.store, '.build-'));
    try {
      const payload = join(pending, 'payload');
      for (const item of pinned.files) {
        const path = await safeFile(runtime, item.path);
        const bytes = await readFile(path);
        if (sha(bytes) !== item.sha256) throw new Error('Falha de integridade no runtime BepInEx aprovado.');
        const destination = join(payload, item.path);
        await mkdir(resolve(destination, '..'), { recursive: true });
        await writeFile(destination, bytes);
      }
      for (const { name, bytes } of sources) await writeFile(join(pending, name), bytes);
      const identity = Array.from(Buffer.from(recipe.build, 'hex')).join(',');
      await writeFile(join(pending, 'Recipe.cs'), 'namespace Tandem.MonoAdapter { internal static class Recipe { '
        + 'internal static readonly byte[] Build = new byte[] {' + identity + '}; '
        + 'internal const int Hz = ' + recipe.options.rate + '; '
        + 'internal static readonly bool PlayerTag = ' + (recipe.options.anchor === 'player-tag') + '; '
        + 'internal static readonly bool Amber = ' + (recipe.options.color === 'amber') + '; '
        + 'internal static SessionWorld OpenWorld(bool host, System.Action<string> report) { return '
        + (world?.factory ?? 'null') + '; } } }');
      const path = 'BepInEx/plugins/Tandem.Pose.dll';
      const output = join(payload, path);
      await mkdir(resolve(output, '..'), { recursive: true });
      const gameRefs = await Promise.all(analysis.gameReferences.map((name) => safeFile(analysis.root, analysis.managed + '/' + name)));
      if (world) {
        for (const file of world.files) {
          const reference = await safeFile(analysis.root, analysis.managed + '/' + file.name);
          if (sha(await readFile(reference)) !== file.sha256) throw new Error('O jogo mudou durante a compilação.');
          gameRefs.push(reference);
        }
        gameRefs.push(await safeFile(payload, 'BepInEx/core/0Harmony.dll'));
      }
      const loader = join(payload, 'BepInEx', 'core', 'BepInEx.dll');
      try {
        await exec(dotnet, [csc, '-nologo', '-noconfig', '-nostdlib+', '-target:library', '-deterministic+',
          '-out:' + output, ...[...gameRefs, loader].map((name) => '-reference:' + name),
          ...avatarResources.map((name) => '-resource:' + join(pending, name) + ',' + name),
          ...[...compileSources, 'Recipe.cs'].map((name) => join(pending, name))],
        { cwd: pending, timeout: 60_000, windowsHide: true, maxBuffer: 128 * 1024 });
      } catch (error) {
        const details = (error as { stdout?: string }).stdout?.split(/\r?\n/).filter((line) => line.includes('error CS')).slice(0, 3)
          .map((line) => line.replace(/^.*?error CS/, 'CS')).join('\n');
        throw new Error('Não foi possível compilar o adaptador Mono.' + (details ? '\n' + details : ' Confira o SDK .NET 8.'));
      }
      const pkg: Package = {
        schema: 'tandem.external-package/1', slug, release: { version: '1.8.0', sha256: pinned.archive },
        buildCandidate: { files: analysis.files },
        files: [...pinned.files, { path, sha256: sha(await readFile(output)) }].map((item) => ({ ...item, bucket: 'payload' })),
        hud: {
          format: 'bepinex-ini', path: 'BepInEx/config/org.tandem.pose.cfg', section: 'Interface',
          keys: { corner: 'SessionBadgeCorner', palette: 'SessionBadgePalette', size: 'SessionBadgeSize', language: 'SessionBadgeLanguage' },
        },
      };
      const manifest = JSON.stringify(pkg);
      await writeFile(join(pending, 'manifest.json'), manifest);
      await writeFile(join(pending, 'draft.json'), JSON.stringify({ manifest: sha(manifest), recipe, executable: analysis.executable }));
      for (const name of [...compileSources, ...avatarResources, 'Recipe.cs']) await rm(join(pending, name));
      await rename(pending, join(this.store, slug)).catch(async (error: NodeJS.ErrnoException) => {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code ?? '') || !await this.find(slug)) throw error;
      });
      return (await this.find(slug))!;
    } finally {
      await rm(pending, { recursive: true, force: true });
    }
  }

  async find(slug: string) {
    if (!/^lab-[a-f0-9]{24}-[a-f0-9]{12}$/.test(slug)) return undefined;
    const root = join(this.store, slug);
    const record = await readFile(join(root, 'draft.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!record) return undefined;
    const pin = pinSchema.parse(JSON.parse(record));
    const pkg = trustedManifest(await readFile(join(root, 'manifest.json')), { [slug]: pin.manifest });
    const save = worldAdapters.find((adapter) => adapter.files.every(({ name, sha256 }) =>
      pkg.buildCandidate.files.some((file) => file.path === pin.executable.slice(0, -4) + '_Data/Managed/' + name
        && file.sha256 === sha256)))?.save;
    return { pkg, payload: join(root, 'payload'), executable: pin.executable, recipe: pin.recipe, save };
  }
}
