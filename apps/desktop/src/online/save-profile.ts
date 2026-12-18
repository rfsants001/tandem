import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { RelativePathSchema } from '@tandem/contracts';

export const ProgressFile = RelativePathSchema.refine((file) => !/[\\/]/.test(file));

export async function checkedSavePath(home: string, directory: string) {
  const profile = await realpath(home);
  let current = profile;
  for (const part of RelativePathSchema.parse(directory).split(/[\\/]/)) {
    if (!part || part === '.' || part === '..') throw new Error('Local de save inválido.');
    current = join(current, part);
    const info = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (!info) continue;
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('A pasta do save contém um link ou um caminho não permitido.');
    const location = relative(profile, await realpath(current));
    if (!location || isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) {
      throw new Error('O save aponta para fora do perfil Windows.');
    }
  }
  return current;
}

async function saveLocation(home: string, directory: string, progressFile: string) {
  const file = ProgressFile.parse(progressFile);
  const path = join(await checkedSavePath(home, directory), file);
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (info && !info.isFile()) throw new Error('O save do jogo aponta para um link ou caminho não permitido.');
  return { path, exists: info !== null };
}

export async function hasGameSave(home: string, directory: string, progressFile: string) {
  return (await saveLocation(home, directory, progressFile)).exists;
}

export async function saveBytes(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > 64 * 1024 * 1024) throw new Error('Arquivo de save inválido ou maior que 64 MiB.');
  return readFile(path);
}

export async function writeVerified(path: string, bytes: Buffer) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
    if (!bytes.equals(await readFile(temporary))) {
      throw new Error('Não foi possível verificar a cópia do save.');
    }
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function backupGameSave(home: string, directory: string, progressFile: string, destination: string) {
  const { path, exists } = await saveLocation(home, directory, progressFile);
  if (!exists) return null;
  const bytes = await saveBytes(path);
  await mkdir(destination, { recursive: true });
  const backup = join(destination, new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID() + '.sav');
  await writeVerified(backup, bytes);
  return backup;
}

export async function restoreGameSave(home: string, directory: string, progressFile: string, destination: string, backup: string, guard: () => Promise<void> = async () => {}) {
  const backupRoot = await realpath(destination);
  const resolved = await realpath(backup);
  const location = relative(backupRoot, resolved);
  if (!/^\d{4}-[0-9TZ.-]+-[a-f0-9-]{36}\.sav$/.test(location) || !(await lstat(backup)).isFile()) {
    throw new Error('Selecione um backup criado pelo Tandem para este jogo.');
  }
  await guard();
  const bytes = await saveBytes(resolved);
  const { path } = await saveLocation(home, directory, progressFile);
  const previous = await backupGameSave(home, directory, progressFile, destination);
  await mkdir(dirname(path), { recursive: true });
  await guard();
  const current = await saveLocation(home, directory, progressFile);
  if (current.exists !== Boolean(previous) || (previous && !(await saveBytes(previous)).equals(await saveBytes(path)))) {
    throw new Error('O progresso mudou durante a restauração. Feche o jogo e tente novamente.');
  }
  await writeVerified(path, bytes);
}
