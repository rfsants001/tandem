import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID, createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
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

const fingerprint = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// A preservation flag alone is insufficient. Keep a verified, crash-recoverable baseline.
export async function protectGuest(home: string, directory: string, file: string, destination: string) {
  const path = await backupGameSave(home, directory, file, destination);
  if (!path) return null;
  return { name: basename(path), digest: fingerprint(await saveBytes(path)) };
}

export async function finishGuest(home: string, directory: string, file: string, destination: string,
  baseline: Awaited<ReturnType<typeof protectGuest>>, guard: () => Promise<void>) {
  await guard();
  const current = await saveLocation(home, directory, file);
  const bytes = current.exists ? await saveBytes(current.path) : null;
  if (!baseline) {
    if (!bytes) return false;
    // Keep a newly created guest file outside the game. Never unlink on copy failure.
    const copy = await backupGameSave(home, directory, file, destination);
    if (!copy) throw new Error('O save mudou ao sair.');
    await guard();
    if (!(await saveBytes(current.path)).equals(await saveBytes(copy))) throw new Error('O save mudou ao sair.');
    await rename(current.path, copy + '.guest');
    return true;
  }
  if (bytes && fingerprint(bytes) === baseline.digest) return false;
  if (basename(baseline.name) !== baseline.name) throw new Error('Cópia de entrada inválida.');
  const original = join(destination, baseline.name);
  if (fingerprint(await saveBytes(original)) !== baseline.digest) throw new Error('A cópia de entrada foi alterada.');
  await restoreGameSave(home, directory, file, destination, original, guard);
  if (fingerprint(await saveBytes(current.path)) !== baseline.digest) throw new Error('Confira o backup do convidado.');
  return true;
}

export function progressContract(build: string, profile: { saveTree?: unknown; progressFile?: string; saveDirectory?: string }) {
  const strategy = profile.saveTree ? 'isolated-profile' : profile.saveDirectory && profile.progressFile ? 'restore-file' : 'unmanaged';
  return {
    build, strategy, hostReadsCurrent: strategy !== 'unmanaged', checkpoint: strategy === 'unmanaged' ? 'unknown' : 'game',
    guest: strategy === 'isolated-profile' ? 'temporary' : strategy === 'restore-file' ? 'verified-return' : 'unknown',
    solo: strategy === 'unmanaged' ? 'unknown' : 'original', hostOnlyValidated: false,
  };
}

// Probe the local save through exclusive Windows file handles before detaching the tree.
// All game-specific values travel as data and are never part of the PowerShell program.
export async function checkSaveLocks(home: string, directory: string, file?: string) {
  const path = await checkedSavePath(home, directory);
  const windows = process.env.SystemRoot;
  if (process.platform !== 'win32' || !windows || !isAbsolute(windows)) throw new Error('Verificação de save exige Windows.');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$script:count = 0",
    "function Test-TandemSaveItem($item, $depth) {",
    "  $script:count++",
    "  if ($script:count -gt 4097 -or $depth -gt 8 -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'invalid' }",
    "  if ($item.PSIsContainer) {",
    "    foreach ($child in (Get-ChildItem -LiteralPath $item.FullName -Force)) { Test-TandemSaveItem $child ($depth+1) }",
    "  } else {",
    "    $handle = [IO.File]::Open($item.FullName, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::None)",
    "    $handle.Dispose()",
    "  }",
    "}",
    "if (Test-Path -LiteralPath $env:TANDEM_SAVE_PATH) { Test-TandemSaveItem (Get-Item -LiteralPath $env:TANDEM_SAVE_PATH -Force) 0 }",
    "Write-Output 'OK'",
  ].join('\n');
  const probe = await promisify(execFile)(join(windows, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 20000, windowsHide: true, env: { ...process.env, TANDEM_SAVE_PATH: file ? join(path, ProgressFile.parse(file)) : path },
    }).catch(() => null);
  if (probe?.stdout.trim() !== 'OK') throw new Error('O save está em uso ou não pôde ser verificado. Feche o jogo e aguarde a sincronização.');
}
