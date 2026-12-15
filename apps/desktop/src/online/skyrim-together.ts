import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readPeIdentity } from '@tandem/engine-detector';
import { z } from 'zod';
import type { Package } from '../installer/transaction.js';
import { safeFile } from '../authoring/mono.js';

export const skyrimVersion = '1.8.4';
export const skyrimSlug = 'skyrim-together-reborn';
export const skyrimLauncher = 'Data/SkyrimTogetherReborn/SkyrimTogether.exe';
export const skyrimServer = 'Data/SkyrimTogetherReborn/SkyrimTogetherServer.exe';
const archives = {
  official: '784d54bbb80fe34efbad467823ff2039563ea78cabc270f4ba0c67cdc0f2c9b1',
  '1170': '6cde45dd1fc81609c8ca42e3e14925a40d0e628b553716ed6c8ad96a770858ec',
} as const;
const executable = 'SkyrimSE.exe';
const pinsSchema = z.record(z.string(), z.string().regex(/^[a-f0-9]{64}$/));
const pinsManifest = z.strictObject({ official: pinsSchema, '1170': pinsSchema });

async function sha256(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export function skyrimVersionForBuild(version?: string) {
  return version?.replace(/^(\d+\.\d+\.\d+)\.0$/, '$1');
}

export async function skyrimBuild(root: string) {
  const local = await safeFile(root, executable).catch(() => null);
  const identity = local ? await readPeIdentity(local).catch(() => null) : null;
  const version = skyrimVersionForBuild(identity?.fileVersion ?? identity?.productVersion);
  const variant: keyof typeof archives | null = version === '1.7.104' ? 'official' : version === '1.6.1170' || version === '1.6.1179' ? '1170' : null;
  if (!version || !variant || identity?.machine !== 'x64') return null;
  const required = ['skse64_loader.exe', 'skse64_' + version.replaceAll('.', '_') + '.dll',
    'Data/SKSE/Plugins/versionlib-' + version.replaceAll('.', '-') + '-0.bin'];
  const missing = (await Promise.all(required.map(async (file) => await safeFile(root, file).catch(() => null) ? null : file)))
    .filter((file) => file !== null);
  return { version, sha256: identity.sha256, variant, missing };
}
type Build = NonNullable<Awaited<ReturnType<typeof skyrimBuild>>>;

export async function verifySkyrimRuntime(root: string, build: Build, catalog: string) {
  const pins = pinsManifest.parse(JSON.parse(await readFile(join(catalog, 'skyrim-together-pins.json'), 'utf8')));
  for (const [path, digest] of Object.entries(pins[build.variant])) {
    const file = await safeFile(root, 'Data/' + path).catch(() => null);
    if (!file || await sha256(file) !== digest) return false;
  }
  return true;
}

export async function stageSkyrimArchive(root: string, build: Build, file: string, cache: string) {
  const original = await lstat(file);
  if (!original.isFile() || original.size > 180 * 1024 * 1024 || !basename(file).toLowerCase().endsWith('.zip')) {
    throw new Error('Selecione o ZIP oficial de Skyrim Together Reborn 1.8.4.');
  }
  const system = process.env.SystemRoot;
  if (!system || !isAbsolute(system)) throw new Error('Não foi possível localizar os recursos de extração do Windows.');
  await mkdir(cache, { recursive: true });
  const temporary = await mkdtemp(join(cache, 'skyrim-'));
  try {
    const archive = join(temporary, 'package.zip');
    await copyFile(file, archive);
    if (await sha256(archive) !== archives[build.variant]) {
      throw new Error('Este ZIP não corresponde à variante oficial 1.8.4 para o build instalado.');
    }
    const payload = join(temporary, 'payload');
    const data = join(payload, 'Data');
    await mkdir(data, { recursive: true });
    await promisify(execFile)(join(system, 'System32', 'tar.exe'), ['-xf', archive, '-C', data], {
      windowsHide: true, timeout: 150_000,
    }).catch(() => { throw new Error('Não foi possível extrair o ZIP oficial com o tar do Windows.'); });
    await rm(archive);
    const files: Package['files'] = [];
    async function walk(directory: string) {
      for (const item of await readdir(join(payload, directory), { withFileTypes: true })) {
        const path = directory + '/' + item.name;
        if (item.isDirectory()) await walk(path);
        else if (item.isFile()) files.push({ path, bucket: 'payload', sha256: await sha256(join(payload, path)) });
        else throw new Error('O pacote contém um tipo de arquivo inesperado.');
      }
    }
    await walk('Data');
    if (files.length > 1024 || ![skyrimLauncher, skyrimServer].every((path) => files.some((item) => item.path === path))) {
      throw new Error('O pacote está incompleto.');
    }
    const canonical = await realpath(root);
    const pkg: Package = { schema: 'tandem.external-package/1', slug: skyrimSlug,
      release: { version: skyrimVersion, sha256: archives[build.variant] },
      buildCandidate: { files: [{ path: executable, sha256: build.sha256 }] }, files };
    return { payload, pkg, target: canonical };
  } catch (error) {
    await rm(temporary, { recursive: true, force: true });
    throw error;
  }
}

export async function skyrimPort(root: string) {
  const directory = dirname(skyrimServer);
  const file = await safeFile(root, directory + '/config/STServer.ini');
  const contents = await readFile(file, 'utf8');
  const setting = contents.split(/\r?\n/).filter(line => /^\s*uPort\b/i.test(line));
  if (!setting.length) return 10578;
  const port = setting.length === 1 ? Number(setting[0]!.match(/^\s*uPort\s*=\s*(\d+)\s*(?:[;#].*)?$/i)?.[1]) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('A porta configurada no servidor é inválida.');
  return port;
}
