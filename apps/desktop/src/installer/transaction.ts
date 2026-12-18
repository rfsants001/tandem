import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { HudConfig } from './hud-config.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const entry = z.object({ path: z.string(), sha256: digest, bucket: z.enum(['payload', 'notices']) });
export const stagedPackage = z.object({
  schema: z.literal('tandem.external-package/1'),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  release: z.object({ version: z.string(), sha256: digest }),
  buildCandidate: z.object({ files: z.array(entry.omit({ bucket: true })).min(1) }),
  files: z.array(entry).min(1).max(1024),
  hud: HudConfig.optional(),
});
type Package = z.infer<typeof stagedPackage>;
export type { Package };
type BuildFile = Package['buildCandidate']['files'][number];
type BuildDifference = BuildFile & { actual: string | null };

export class GameBuildMismatch extends Error {
  constructor(differences: BuildDifference[]) {
    const description = differences.map(({ path, sha256, actual }) => [
      path + (actual ? ' · SHA-256 diferente' : ' · arquivo ausente'),
      'Esperado: ' + sha256,
      ...(actual ? ['Encontrado: ' + actual] : []),
    ].join('\n'));
    super(['O build do jogo selecionado não corresponde ao pacote do mod.', ...description].join('\n\n'));
  }
}
const change = z.object({ path: z.string(), after: digest, before: digest.nullable() });
const journalSchema = z.object({
  target: z.string(),
  slug: z.string(),
  releaseVersion: z.string().optional(),
  buildFiles: z.array(entry.omit({ bucket: true })).min(1).optional(),
  hudPath: HudConfig.shape.path.optional(),
  managedIni: z.string().regex(/\.(ini|cfg)$/i).optional(),
  phase: z.enum(['applying', 'installed', 'restoring']),
  files: z.array(change),
  verified: z.array(entry.omit({ bucket: true }).extend({ runtimeConfig: z.boolean() })).optional(),
  directories: z.array(z.string()),
  rollback: z.array(change).optional(),
});
type Journal = z.infer<typeof journalSchema>;
export type InstallPlan = { slug: string; version: string; changes: z.infer<typeof change>[] };

const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;

function parts(path: string) {
  const segments = path.split('/');
  if (segments.some((part) => !part || part === '.' || part === '..' || /[ .]$/.test(part)
    || reserved.test(part) || /[\x00-\x1f<>:"\\|?*]/.test(part))) throw new Error('Caminho inseguro no pacote.');
  return segments;
}

async function guarded(root: string, path: string) {
  let current = root;
  for (const segment of parts(path)) {
    current = join(current, segment);
    const metadata = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (metadata?.isSymbolicLink()) throw new Error('O pacote aponta para um link ou junção.');
    if (metadata) {
      const target = relative(root, await realpath(current));
      if (isAbsolute(target) || target === '..' || target.startsWith('..' + sep)) {
        throw new Error('O destino está fora da cópia de teste.');
      }
    }
  }
  return current;
}

async function checksum(path: string): Promise<string | null> {
  const metadata = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!metadata) return null;
  if (!metadata.isFile()) throw new Error('O caminho do pacote não é um arquivo comum.');
  const hash = createHash('sha256');
  for await (const data of createReadStream(path)) hash.update(data);
  return hash.digest('hex');
}

async function replaceFile(source: string | Buffer, target: string, expected: string) {
  const temporary = join(dirname(target), '.tandem-' + randomUUID() + '.tmp');
  try {
    if (typeof source === 'string') await copyFile(source, temporary);
    else await writeFile(temporary, source, { flag: 'wx' });
    if (await checksum(temporary) !== expected) throw new Error('O hash mudou durante a cópia.');
    await rename(temporary, target);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function trustedManifest(data: Buffer, pins: Record<string, string | string[]>) {
  const pkg = stagedPackage.parse(JSON.parse(data.toString('utf8')));
  const identity = createHash('sha256').update(data).digest('hex');
  const pin = pins[pkg.slug];
  if (Array.isArray(pin) ? !pin.includes(identity) : pin !== identity) {
    throw new Error('O manifesto do pacote não corresponde ao catálogo Tandem.');
  }
  return pkg;
}

// Match shared BepInEx settings. Missing entries in the pinned Can package use its shipped defaults.
export function sessionRules(text: string, canEmAll: boolean) {
  const values = new Map<string, string>();
  if (canEmAll) {
    values.set('rules.respawnseconds', '5');
    values.set('rules.readypolicy', 'all');
    values.set('rules.readytimeoutseconds', '60');
    values.set('rules.maxbetfraction', '1');
    values.set('balance.workloadexponent', '0.8');
    values.set('balance.pacemode', 'neutral');
    values.set('balance.perfcap', '1000');
    values.set('balance.scaleconveyor', 'false');
    values.set('balance.scalefirstbloodcounters', 'false');
    values.set('balance.scalewithplayers', 'false');
  }
  let section = '';
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) { section = line.match(/^\[([\w-]+)\]$/)?.[1]?.toLowerCase() ?? ''; continue; }
    if (section !== 'rules' && section !== 'balance') continue;
    const pair = line.match(/^([\w-]+)\s*=\s*(.*)$/);
    if (pair) {
      const value = pair[2]!.trim().toLowerCase();
      values.set(section + '.' + pair[1]!.toLowerCase(), /^\d+(\.\d+)?$/.test(value) ? String(Number(value)) : value);
    }
  }
  return [...values].sort();
}

type Verified = { path: string; sha256: string; runtimeConfig: boolean };
function sharedRevision(slug: string, files: Verified[], configs: ReadonlyMap<string, Buffer>) {
  const immutable = files.filter(file => !file.runtimeConfig).map(file => [file.path.toLowerCase(), file.sha256]);
  if (!immutable.length) throw new Error('O pacote não tem conteúdo fixo verificável.');
  for (const file of files.filter(file => file.runtimeConfig)) {
    const config = configs.get(file.path);
    if (!config) throw new Error('A configuração do mod desapareceu.');
    const rules = sessionRules(config.toString('utf8'), slug === 'can-em-all');
    if (rules.length) immutable.push([file.path.toLowerCase(), JSON.stringify(rules)]);
  }
  return createHash('sha256').update(JSON.stringify(immutable.sort())).digest('hex');
}

export function plannedRevision(pkg: Package, generated: ReadonlyMap<string, Buffer> = new Map()) {
  return sharedRevision(pkg.slug, pkg.files.filter(f => f.bucket === 'payload')
    .map(f => ({ ...f, runtimeConfig: generated.has(f.path) })), generated);
}

export async function verifyBuildFiles(target: string, files: BuildFile[]) {
  const root = await realpath(target);
  const differences: BuildDifference[] = [];
  for (const item of files) {
    const actual = await checksum(await guarded(root, item.path));
    if (actual !== item.sha256) differences.push({ ...item, actual });
  }
  if (differences.length) throw new GameBuildMismatch(differences);
}

export class Installer {
  constructor(private readonly journalRoot: string, private readonly beforeWrite: (path: string) => void = () => {}) {}

  async readConfig(target: string, name: string) {
    const path = await guarded(await realpath(target), name);
    const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info) return null;
    if (!info.isFile() || info.size > 256 * 1024) throw new Error('O arquivo de configuração do mod é inválido ou excede 256 KiB.');
    return readFile(path);
  }

  async plan(target: string, payload: string, pkg: Package, generated?: ReadonlyMap<string, Buffer>): Promise<InstallPlan> {
    const root = await realpath(target);
    const sourceRoot = await realpath(payload);
    const protectedPaths = new Set(pkg.buildCandidate.files.map(({ path }) => path.toLowerCase()));
    await this.verifyBuild(root, pkg.buildCandidate.files);
    const seen = new Set<string>();
    const changes: InstallPlan['changes'] = [];
    for (const file of pkg.files) {
      if (file.bucket !== 'payload') continue;
      const key = file.path.toLowerCase();
      if (seen.has(key) || protectedPaths.has(key) || /(?:^|\/)(?:saves?|savedgames)(?:\/|$)|\.(?:sav|save)$/i.test(key)) {
        throw new Error('O pacote tenta alterar uma área protegida ou repete um caminho.');
      }
      seen.add(key);
      const bytes = generated?.get(file.path);
      const sourceHash = bytes ? createHash('sha256').update(bytes).digest('hex') : await checksum(await guarded(sourceRoot, file.path));
      if (sourceHash !== file.sha256) throw new Error('Um arquivo do pacote não confere com seu SHA-256.');
      const before = await checksum(await guarded(root, file.path));
      if (bytes && before !== null && before !== file.sha256 && pkg.hud?.path !== file.path) {
        throw new Error('A variante exige uma configuração de mod nova para preservar a existente.');
      }
      if (before !== file.sha256) changes.push({ path: file.path, before, after: file.sha256 });
    }
    return { slug: pkg.slug, version: pkg.release.version, changes };
  }

  private async transactionPath(target: string) {
    const canonical = await realpath(target);
    const key = process.platform === 'win32' ? canonical.toLowerCase() : canonical;
    return join(this.journalRoot, createHash('sha256').update(key).digest('hex'));
  }

  private async save(path: string, journal: Journal) {
    const temporary = join(path, 'state.tmp');
    await writeFile(temporary, JSON.stringify(journal));
    await rename(temporary, join(path, 'state.json'));
  }

  async apply(target: string, payload: string, pkg: Package, reviewed: InstallPlan, generated?: ReadonlyMap<string, Buffer>, mutableIni?: string) {
    if (mutableIni && !/\.(ini|cfg)$/i.test(mutableIni)) throw new Error('Formato de configuração inválido.');
    const root = await realpath(target);
    const plan = await this.plan(root, payload, pkg, generated);
    if (JSON.stringify(plan) !== JSON.stringify(reviewed)) throw new Error('Os arquivos mudaram depois da revisão. Revise o plano novamente.');
    const payloadRoot = await realpath(payload);
    const path = await this.transactionPath(root);
    await mkdir(this.journalRoot, { recursive: true });
    await mkdir(path).catch(() => { throw new Error('Há uma instalação ou recuperação pendente nesta cópia.'); });
    const directories = new Set<string>();
    const verified = pkg.files.filter((file) => file.bucket === 'payload').map((file) => ({
      path: file.path, sha256: file.sha256, runtimeConfig: generated?.has(file.path) || file.path === mutableIni,
    }));
    const journal: Journal = {
      target: root, slug: pkg.slug, releaseVersion: pkg.release.version, buildFiles: pkg.buildCandidate.files,
      ...(pkg.hud && generated?.has(pkg.hud.path) ? { hudPath: pkg.hud.path } : {}),
      ...(mutableIni ? { managedIni: mutableIni } : {}),
      phase: 'applying', files: plan.changes, verified, directories: [],
    };
    try {
      await mkdir(join(path, 'backup'));
      for (const [index, file] of plan.changes.entries()) {
        const targetFile = await guarded(root, file.path);
        if (file.before) await replaceFile(targetFile, join(path, 'backup', String(index)), file.before);
        const segments = parts(file.path).slice(0, -1);
        for (let depth = 1; depth <= segments.length; depth++) {
          const parent = segments.slice(0, depth).join('/');
          const directory = await guarded(root, parent);
          const metadata = await lstat(directory).catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null;
            throw error;
          });
          if (!metadata) directories.add(parent);
          else if (!metadata.isDirectory()) throw new Error('O destino do pacote contém um arquivo no lugar de uma pasta.');
        }
      }
      journal.directories = [...directories];
      await this.save(path, journal);
      for (const directory of directories) await mkdir(await guarded(root, directory), { recursive: true });
      for (const file of plan.changes) {
        this.beforeWrite(file.path);
        const targetFile = await guarded(root, file.path);
        if (await checksum(targetFile) !== file.before) throw new Error('O arquivo mudou durante a aplicação.');
        await replaceFile(generated?.get(file.path) ?? await guarded(payloadRoot, file.path), targetFile, file.after);
      }
      journal.phase = 'installed';
      await this.save(path, journal);
    } catch (error) {
      if (await checksum(join(path, 'state.json'))) await this.restore(root);
      else await rm(path, { recursive: true });
      throw error;
    }
  }

  private async rollbackUpgrade(root: string, path: string, journal: Journal) {
    if (journal.target !== root || !journal.rollback) throw new Error('Atualização inválida.');
    for (const [index, file] of journal.rollback.entries()) {
      const target = await guarded(root, file.path);
      const actual = await checksum(target);
      if (actual === file.before) continue;
      if (actual !== file.after || !file.before) throw new Error('Arquivo alterado durante a recuperação do mod.');
      await replaceFile(join(path, 'previous-' + index), target, file.before);
    }
    const count = journal.rollback.length;
    delete journal.rollback;
    journal.phase = 'installed';
    await this.save(path, journal);
    await this.cleanPrevious(path, count);
  }

  private async cleanPrevious(path: string, count: number) {
    for (let i = 0; i < count; i++) await rm(join(path, 'previous-' + i), { force: true }).catch(() => {});
  }

  async upgrade(target: string, payload: string, pkg: Package, reviewed: InstallPlan,
    previous: string, generated?: ReadonlyMap<string, Buffer>, mutableIni?: string) {
    if (mutableIni && !/\.(ini|cfg)$/i.test(mutableIni)) throw new Error('Formato de configuração inválido.');
    const root = await realpath(target);
    const path = await this.transactionPath(root);
    const payloadRoot = await realpath(payload);
    const installed = await this.installedPackage(root);
    const plan = await this.plan(root, payloadRoot, pkg, generated);
    const old = journalSchema.parse(JSON.parse(await readFile(join(path, 'state.json'), 'utf8')));
    if (installed.slug !== previous || old.slug !== previous || !old.verified || old.phase !== 'installed'
      || JSON.stringify(plan) !== JSON.stringify(reviewed)) throw new Error('A instalação mudou. Revise novamente.');
    const verified = pkg.files.filter(file => file.bucket === 'payload').map(file => ({
      path: file.path, sha256: file.sha256, runtimeConfig: generated?.has(file.path) || file.path === mutableIni,
    }));
    if (verified.length !== old.verified.length || verified.some(file =>
      !old.verified?.some(other => other.path === file.path && other.runtimeConfig === file.runtimeConfig))) {
      throw new Error('A lista de arquivos mudou. A versão anterior foi preservada.');
    }
    // Keep original uninstall backups at their stable indices across any number of upgrades.
    const files = old.files.map(file => ({ ...file }));
    try {
      for (const [index, file] of plan.changes.entries()) {
        if (!file.before) throw new Error('Falta um arquivo do mod instalado.');
        const current = await guarded(root, file.path);
        await replaceFile(current, join(path, 'previous-' + index), file.before);
        const original = files.find(entry => entry.path === file.path);
        if (original) original.after = file.after;
        else {
          await replaceFile(current, join(path, 'backup', String(files.length)), file.before);
          files.push(file);
        }
      }
      await this.save(path, { ...old, phase: 'applying', rollback: plan.changes });
    } catch (error) {
      await this.cleanPrevious(path, plan.changes.length);
      throw error;
    }
    try {
      for (const file of plan.changes) {
        this.beforeWrite(file.path);
        const dest = await guarded(root, file.path);
        if (await checksum(dest) !== file.before) throw new Error('O arquivo mudou durante a atualização.');
        await replaceFile(generated?.get(file.path) ?? await guarded(payloadRoot, file.path), dest, file.after);
      }
      await this.save(path, { ...old, files, verified, slug: pkg.slug, releaseVersion: pkg.release.version,
        buildFiles: pkg.buildCandidate.files });
    } catch (error) {
      await this.rollbackUpgrade(root, path, { ...old, rollback: plan.changes });
      throw error;
    }
    await this.cleanPrevious(path, plan.changes.length);
  }

  verifyBuild = verifyBuildFiles;

  async installedSlug(target: string) {
    return (await this.installedPackage(target)).slug;
  }

  async installedPackage(target: string) {
    const root = await realpath(target);
    const path = join(await this.transactionPath(root), 'state.json');
    const journal = journalSchema.parse(JSON.parse(await readFile(path, 'utf8')));
    if (journal.phase !== 'installed' || journal.target !== root || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(journal.slug)) {
      throw new Error('A instalação da cópia de teste precisa ser revisada.');
    }
    const files = journal.verified ?? journal.files.map((file) => ({ path: file.path, sha256: file.after, runtimeConfig: false }));
    for (const file of files) {
      const current = await checksum(await guarded(root, file.path));
      if (!current || (current !== file.sha256 && !file.runtimeConfig)) {
        throw new Error('O conteúdo do mod mudou. Revise a instalação.');
      }
    }
    const configs = new Map<string, Buffer>();
    for (const file of files.filter(file => file.runtimeConfig)) {
      const config = await this.readConfig(root, file.path);
      if (!config) throw new Error('A configuração do mod desapareceu.');
      configs.set(file.path, config);
    }
    const revision = sharedRevision(journal.slug, files, configs);
    return { slug: journal.slug, version: journal.releaseVersion, buildFiles: journal.buildFiles, revision };
  }

  async status(target: string) {
    const path = join(await this.transactionPath(target), 'state.json');
    try {
      return journalSchema.parse(JSON.parse(await readFile(path, 'utf8'))).phase;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async restore(target: string) {
    const root = await realpath(target);
    const directory = await this.transactionPath(root);
    const journal = journalSchema.parse(JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')));
    if (resolve(journal.target) !== root) throw new Error('O backup pertence a outra cópia.');
    if (journal.rollback) {
      await this.rollbackUpgrade(root, directory, journal);
      return { conflicts: [], recovered: true };
    }
    const preserveHud = journal.phase !== 'applying' ? journal.hudPath : undefined;
    const preserveIni = journal.phase !== 'applying' ? journal.managedIni : undefined;
    journal.phase = 'restoring';
    await this.save(directory, journal);
    const conflicts: string[] = [];
    const preserved: string[] = [];
    for (let index = journal.files.length - 1; index >= 0; index--) {
      const file = journal.files[index]!;
      const path = await guarded(root, file.path);
      const current = await checksum(path);
      if (current === file.before) continue;
      if (current !== file.after) {
        const localConfig = file.before === null && file.path === preserveIni;
        if ((file.path === preserveHud || localConfig) && current !== null) preserved.push(file.path);
        else conflicts.push(file.path);
        continue;
      }
      if (file.before) await replaceFile(join(directory, 'backup', String(index)), path, file.before);
      else await rm(path);
    }
    for (const path of journal.directories.toSorted((a, b) => b.length - a.length)) {
      await rmdir(await guarded(root, path)).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT' && error.code !== 'ENOTEMPTY' && error.code !== 'EEXIST') throw error;
      });
    }
    if (!conflicts.length) await rm(directory, { recursive: true });
    return { conflicts, ...(preserved.length ? { preserved } : {}) };
  }
}
