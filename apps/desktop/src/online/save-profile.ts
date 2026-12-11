import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { RelativePathSchema } from '@tandem/contracts';

export const ProgressFile = RelativePathSchema.refine((file) => !/[\\/]/.test(file));

async function checkedSavePath(home: string, directory: string) {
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

export async function hasGameSave(home: string, directory: string, progressFile: string) {
  const file = ProgressFile.parse(progressFile);
  const path = join(await checkedSavePath(home, directory), file);
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (info && !info.isFile()) throw new Error('O save do jogo aponta para um link ou caminho não permitido.');
  return info !== null;
}
