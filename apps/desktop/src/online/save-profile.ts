import { lstat, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';
import { RelativePathSchema } from '@tandem/contracts';

const profileRecord = z.strictObject({ home: z.string().min(1), saveDirectory: RelativePathSchema });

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
      throw new Error('O save aponta para fora do perfil de teste.');
    }
  }
  return { profile, path: current };
}

export async function enrollSaveProfile(home: string, directory: string, record: string) {
  const { profile, path } = await checkedSavePath(home, directory);
  const entries = await readdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  if (entries.length) throw new Error('Já existem arquivos do jogo neste perfil. Use um perfil Windows descartável e vazio.');
  await writeFile(record, JSON.stringify({ home: profile, saveDirectory: directory }), { flag: 'wx', mode: 0o600 });
}

export async function assertSaveProfile(home: string, directory: string, record: string) {
  const value = await readFile(record, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new Error('Cadastre um perfil Windows descartável antes de abrir o jogo.');
    throw error;
  });
  const approved = profileRecord.parse(JSON.parse(value));
  const { profile } = await checkedSavePath(home, directory);
  if (approved.home !== profile || approved.saveDirectory !== directory) {
    throw new Error('A sessão exige o perfil Windows descartável cadastrado.');
  }
}
