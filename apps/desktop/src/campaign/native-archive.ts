import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, open, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, posix } from 'node:path';
import { promisify } from 'node:util';
import { readRecommendations, type ScriptReview } from '../library/mod-recommendations.js';
import { scriptFunctions } from './unreal-index.js';
import type { CampaignBuild } from './authoring.js';

const maxBytes = 96 * 1024 * 1024;
const sha = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
export const scriptName = (pin: ScriptReview) => posix.parse(pin.script).name;

export async function archiveOptions(catalog: string, info: CampaignBuild, modules: {name: string; digest: string}[]) {
  if (info.events.length || !info.engine.startsWith('Unreal')) return [];
  const entries = await readRecommendations(catalog).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  return entries.flatMap(({id, name, version, source, scriptReview: pin}) => {
    if (!pin || pin.build !== info.build || posix.basename(pin.program).toLowerCase() !== info.executable.toLowerCase()
      || !modules.some(m => m.name === scriptName(pin) && m.digest === pin.original)) return [];
    return [{ id, name, version, source, pin }];
  });
}

// Only the selected script is read on stdout. No archive member is written or loaded.
export async function readScriptMember(file: string, member: string) {
  const system = process.env.SystemRoot;
  if (process.platform !== 'win32' || !system || !isAbsolute(system)) {
    throw new Error('A análise de arquivos compactados requer Windows.');
  }
  try {
    const result = await promisify(execFile)(join(system, 'System32', 'tar.exe'), ['-xOf', file, '--', member],
      { encoding: 'buffer', windowsHide: true, timeout: 45000, maxBuffer: maxBytes });
    return result.stdout;
  } catch { throw new Error('Não foi possível ler o script oficial. Preserve o arquivo compactado original.'); }
}

export async function inspectArchive(file: string, pin: ScriptReview, scan: (copy: string) => Promise<void>,
  extract = readScriptMember) {
  const info = await lstat(file);
  if (!info.isFile() || info.size < 1 || info.size > maxBytes || !/\.(?:zip|7z|rar)$/i.test(file)) {
    throw new Error('Escolha o arquivo compactado original do mod, com até 96 MB.');
  }
  const handle = await open(file, 'r');
  const bytes = Buffer.alloc(info.size);
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.size !== bytes.length ||
        (await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length || sha(bytes) !== pin.archive) {
      throw new Error('O SHA-256 não corresponde ao arquivo publicado para esta versão. Análise interrompida.');
    }
  } finally { await handle.close(); }
  const dir = await mkdtemp(join(tmpdir(), 'tandem-review-'));
  try {
    const copy = join(dir, 'source' + file.slice(file.lastIndexOf('.')).toLowerCase());
    await writeFile(copy, bytes, { flag: 'wx', mode: 0o600 });
    await scan(copy);
    const checked = await lstat(copy);
    if (!checked.isFile() || checked.size !== bytes.length || sha(await readFile(copy)) !== pin.archive) {
      throw new Error('O pacote mudou durante a verificação.');
    }
    const data = await extract(copy, pin.script);
    const name = scriptName(pin);
    const symbols = scriptFunctions(data, name);
    const digest = sha(data);
    if (!symbols.length || digest === pin.original) throw new Error('O mod não forneceu um script diferente e reconhecível.');
    return { original: pin.original, archive: pin.archive, patch: { name, digest, symbols } };
  } finally { await rm(dir, {force: true, recursive: true}); }
}
export type ArchiveIndex = Awaited<ReturnType<typeof inspectArchive>>;
