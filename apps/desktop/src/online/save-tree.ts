import { randomUUID, createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { z } from 'zod';
import { checkedSavePath, saveBytes, writeVerified } from './save-profile.js';

export async function snapshotSaveTree(home: string, directory: string, destination: string) {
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
      if (entry.name.toLowerCase() === 'steam_autocloud.vdf') continue;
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
        files.push({ path: components.join('/'), digest: createHash('sha256').update(content).digest('hex') });
      }
    }
  }
  try {
    await visit([]);
    if (!files.length) return false;
    await writeVerified(join(temporary, 'manifest.json'), Buffer.from(JSON.stringify({ schema: 1, files }, null, 2)));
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
  files: z.array(z.strictObject({
    path: z.string().min(1).max(512),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  })).min(1).max(4096),
});

export async function restoreSaveTree(home: string, directory: string, destination: string, manifest: string) {
  const backupRoot = await realpath(destination);
  const selected = await realpath(manifest);
  const snapshot = dirname(selected);
  if (basename(selected) !== 'manifest.json' || !snapshotName.test(relative(backupRoot, snapshot))
    || !(await lstat(manifest)).isFile()) {
    throw new Error('Selecione o manifesto de um backup criado pelo Tandem para este jogo.');
  }
  const raw = await saveBytes(selected);
  if (raw.length > 4 * 1024 * 1024) throw new Error('Manifesto de backup maior que 4 MiB.');
  const { files } = snapshotManifest.parse(JSON.parse(raw.toString('utf8')));
  const current = await checkedSavePath(home, directory);
  const parent = dirname(current);
  await mkdir(parent, { recursive: true });
  const staging = await mkdtemp(join(parent, '.tandem-restore-'));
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
    await snapshotSaveTree(home, directory, destination);
    try {
      await rename(current, previous);
      moved = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    try {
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
