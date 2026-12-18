import { randomUUID, createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { z } from 'zod';
import { checkedSavePath, saveBytes, writeVerified } from './save-profile.js';

export async function snapshotSaveTree(home: string, directory: string, destination: string, label?: string,
  options: { kind?: 'manual' | 'auto' | 'undo'; build?: string | undefined; before?: Map<string, string> } = {}) {
  const source = await checkedSavePath(home, directory);
  const stat = await readdir(source, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!stat?.length) return false;
  const files: { path: string; digest: string }[] = [];
  let entries = 0;
  let bytes = 0;
  await mkdir(destination, { recursive: true });
  const temporary = await mkdtemp(join(destination, '.snapshot-'));
  async function visit(parts: string[]) {
    const current = directory + (parts.length ? '/' + parts.join('/') : '');
    const folder = await checkedSavePath(home, current);
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      if (++entries > 4096 || parts.length >= 8) throw new Error('A árvore do save excede o limite do backup.');
      if (entry.name.toLowerCase() === 'steam_autocloud.vdf') {
        if (!entry.isFile()) throw new Error('Marcador local da Steam inválido.');
        continue;
      }
      const components = [...parts, entry.name];
      if (entry.isDirectory()) {
        await visit(components);
      } else {
        if (!entry.isFile()) throw new Error('A pasta do save contém um arquivo fora do formato esperado.');
        const content = await saveBytes(join(folder, entry.name));
        bytes += content.length;
        if (bytes > 128 * 1024 * 1024) throw new Error('O backup do save excede 128 MiB.');
        const file = join(temporary, 'files', ...components);
        await mkdir(join(temporary, 'files', ...parts), { recursive: true });
        await writeVerified(file, content);
        const path = components.join('/');
        const digest = createHash('sha256').update(content).digest('hex');
        files.push({ path, digest });
        options.before?.set(path, digest);
      }
    }
  }
  try {
    await visit([]);
    if (!files.length) return false;
    await writeVerified(join(temporary, 'manifest.json'), Buffer.from(JSON.stringify(snapshotManifest.parse({
      schema: 1, files, label, bytes, kind: options.kind, build: options.build,
    }), null, 2)));
    const name = new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID();
    await rename(temporary, join(destination, name));
    return true;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

const snapshotName = /^\d{4}-[0-9TZ.-]+-[a-f0-9-]{36}$/;
const snapshotManifest = z.strictObject({
  schema: z.literal(1),
  kind: z.enum(['manual', 'auto', 'undo']).optional(),
  build: z.string().max(96).optional(),
  bytes: z.int().nonnegative().optional(),
  label: z.string().trim().min(1).max(80).optional(),
  files: z.array(z.strictObject({
    path: z.string().min(1).max(512),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  })).min(1).max(4096),
});

export async function listSaveMarkers(destination: string, limit = 50) {
  const entries = await readdir(destination, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const folders = entries.filter((entry) => entry.isDirectory() && snapshotName.test(entry.name))
    .map(({ name }) => name).sort().reverse();
  // A long sequence of automatic snapshots must not displace every manual marker.
  const manual: { id: string; label: string; undo: boolean; build?: string | undefined; bytes?: number | undefined }[] = [];
  const automatic: typeof manual = [];
  const undo: typeof manual = [];
  let invalid = 0;
  for (const name of folders) {
    try {
      const path = join(destination, name, 'manifest.json');
      if ((await lstat(path)).size > 4 * 1024 * 1024) { invalid++; continue; }
      const data = snapshotManifest.parse(JSON.parse((await saveBytes(path)).toString('utf8')));
      const filesRoot = await lstat(join(destination, name, 'files'));
      if (!filesRoot.isDirectory()) { invalid++; continue; }
      const label = data.label || 'Cópia anterior';
      const isAuto = data.kind ? data.kind === 'auto' :
        ['Antes da sessão', 'Após a sessão', 'Após interrupção · conferir antes de restaurar'].includes(label);
      const target = data.kind === 'undo' ? undo : isAuto ? automatic : manual;
      if (target !== automatic || automatic.length < limit) {
        target.push({ id: name, label, undo: target === undo, build: data.build, bytes: data.bytes });
      }
    } catch { invalid++; }
  }
  if (invalid && !undo.length && !manual.length && !automatic.length) {
    throw new Error('Cópias incompletas ou inválidas. Confira a pasta de backups antes de continuar.');
  }
  return [...undo, ...manual, ...automatic].map(item => ({ ...item, invalid }));
}

// Only snapshots explicitly created as automatic by this version are eligible.
// Manual, undo, interrupted, legacy, unrecognised and incomplete copies stay in place.
export async function retireAutomatic(destination: string, retain: number, trash: (folder: string) => Promise<void>) {
  if (![10, 50, 100].includes(retain)) return 0;
  const entries = await readdir(destination, { withFileTypes: true });
  const names = entries.filter(e => e.isDirectory() && snapshotName.test(e.name)).map(e => e.name).sort().reverse();
  let kept = 0, retired = 0;
  for (const name of names) {
    const folder = await checkedSavePath(destination, name);
    const marker = markerManifest(destination, name);
    const data = await saveBytes(marker).then(bytes => snapshotManifest.parse(JSON.parse(bytes.toString('utf8')))).catch(() => null);
    if (data?.kind !== 'auto' || !['Antes da sessão','Após a sessão'].includes(data.label ?? '')) continue;
    if (++kept <= retain) continue;
    const contents = await readdir(folder);
    if (contents.length !== 2 || !contents.includes('files') || !contents.includes('manifest.json')) continue;
    const valid = await completeSnapshot(folder, data.files);
    if (!valid) continue;
    await trash(folder);
    retired++;
  }
  return retired;
}

async function completeSnapshot(folder: string, files: { path:string; digest:string }[]) {
  try {
    const base = await checkedSavePath(folder, 'files');
    const remaining = new Map(files.map(f => [f.path, f.digest]));
    let count = 0;
    async function visit(parts: string[]): Promise<boolean> {
      const path = parts.length ? await checkedSavePath(base, parts.join('/')) : base;
      for (const item of await readdir(path, { withFileTypes:true })) {
        if (++count > 4096 || parts.length >= 8) return false;
        const key = [...parts, item.name];
        if (item.isDirectory()) { if (!await visit(key)) return false; }
        else {
          if (!item.isFile() || !remaining.has(key.join('/'))) return false;
          const actual = createHash('sha256').update(await saveBytes(join(path, item.name))).digest('hex');
          if (remaining.get(key.join('/')) !== actual) return false;
          remaining.delete(key.join('/'));
        }
      }
      return true;
    }
    return remaining.size === files.length && await visit([]) && remaining.size === 0;
  } catch { return false; }
}

export function markerManifest(destination: string, id: string) {
  if (!snapshotName.test(id)) throw new Error('Marcador de progresso inválido.');
  return join(destination, id, 'manifest.json');
}

const restorePrefix = (directory: string) => '.tandem-restore-' + directory + '-';

export async function recoverInterruptedSaveRestore(home: string, directory: string) {
  const current = await checkedSavePath(home, directory);
  const present = await lstat(current).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (present) return false;
  const prefix = restorePrefix(basename(current));
  const parent = dirname(current);
  const entries = await readdir(parent, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const candidates: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const previous = await checkedSavePath(parent, entry.name + '/previous');
    const info = await lstat(previous).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (info?.isDirectory()) candidates.push(previous);
  }
  if (!candidates.length) return false;
  if (candidates.length > 1) throw new Error('Há mais de uma restauração interrompida. Confira os backups antes de continuar.');
  await rename(candidates[0]!, current);
  return true;
}

// The cloud marker belongs to this machine. Copy it only from the just-detached local tree.
async function verifyPrevious(previous: string, replacement: string, expected: Map<string, string>) {
  let count = 0, metadata = 0;
  async function visit(parts: string[]) {
    const dir = parts.length ? await checkedSavePath(previous, parts.join('/')) : previous;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++count > 4096 || parts.length >= 8) throw new Error('A árvore de save mudou.');
      const components = [...parts, entry.name];
      if (entry.isDirectory()) { await visit(components); continue; }
      if (!entry.isFile()) throw new Error('Arquivo de save inesperado.');
      const bytes = await saveBytes(join(dir, entry.name));
      if (entry.name.toLowerCase() === 'steam_autocloud.vdf') {
        metadata += bytes.length;
        if (metadata > 4 * 1024 * 1024) throw new Error('Metadados da Steam excedem o limite.');
        const folder = join(replacement, ...parts);
        await mkdir(folder, { recursive: true });
        await writeVerified(join(folder, entry.name), bytes);
      } else {
        const key = components.join('/');
        if (createHash('sha256').update(bytes).digest('hex') !== expected.get(key)) {
          throw new Error('O progresso mudou durante a troca. Tente novamente.');
        }
        expected.delete(key);
      }
    }
  }
  await visit([]);
  if (expected.size) throw new Error('Faltam arquivos do save atual.');
}

export async function restoreSaveTree(home: string, directory: string, destination: string, manifest: string,
  guard: () => Promise<void> = async () => {}, build?: string) {
  const backupRoot = await realpath(destination);
  const selected = await realpath(manifest);
  const snapshot = dirname(selected);
  if (basename(selected) !== 'manifest.json' || !snapshotName.test(relative(backupRoot, snapshot))
    || !(await lstat(manifest)).isFile()) {
    throw new Error('Selecione o manifesto de um backup criado pelo Tandem para este jogo.');
  }
  const raw = await saveBytes(selected);
  if (raw.length > 4 * 1024 * 1024) throw new Error('Manifesto de backup maior que 4 MiB.');
  const { files, build: savedBuild } = snapshotManifest.parse(JSON.parse(raw.toString('utf8')));
  if (savedBuild && build && savedBuild !== build) throw new Error('O backup é de outro build. Confira a versão do jogo.');
  await guard();
  await recoverInterruptedSaveRestore(home, directory);
  const current = await checkedSavePath(home, directory);
  const parent = dirname(current);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, restorePrefix(basename(current))));
  const replacement = join(staging, 'replacement');
  const previous = join(staging, 'previous');
  const seen = new Set<string>();
  let bytes = 0;
  let moved = false;
  try {
    for (const entry of files) {
      const parts = entry.path.split('/');
      if (parts.length > 8 || parts.some((part) => !part || /[\\:*?"<>|\x00-\x1f]/.test(part)
        || /[. ]$/.test(part) || /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
        || part.toLowerCase() === 'steam_autocloud.vdf') || seen.has(entry.path.toLowerCase())) {
        throw new Error('O manifesto contém um caminho de save inválido ou duplicado.');
      }
      seen.add(entry.path.toLowerCase());
      const filename = parts.pop()!;
      const source = await checkedSavePath(snapshot, ['files', ...parts].join('/'));
      const contents = await saveBytes(join(source, filename));
      bytes += contents.length;
      if (bytes > 128 * 1024 * 1024 || createHash('sha256').update(contents).digest('hex') !== entry.digest) {
        throw new Error('O conteúdo do backup diverge do manifesto.');
      }
      const target = join(replacement, ...parts);
      await mkdir(target, { recursive: true });
      await writeVerified(join(target, filename), contents);
    }
    const before = new Map<string, string>();
    await guard();
    await snapshotSaveTree(home, directory, destination, 'Antes da restauração', { kind: 'undo', before, build });
    await guard();
    try {
      await rename(current, previous);
      moved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    try {
      if (moved) await verifyPrevious(previous, replacement, before);
      else if (before.size) throw new Error('Pasta de save alterada. Cópia anterior preservada.');
      await guard();
      await rename(replacement, current);
    } catch (error) {
      if (moved) {
        await rename(previous, current).catch(() => {
          throw new Error('A troca do save falhou. O progresso anterior está em ' + previous + '.');
        });
        moved = false;
      }
      throw error;
    }
    moved = false;
  } finally {
    if (!moved) await rm(staging, { recursive: true, force: true });
  }
}
