import { randomUUID, createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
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
