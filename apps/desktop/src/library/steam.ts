import { execFile } from 'node:child_process';
import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

type KeyValues = Map<string, string | KeyValues>;
const runtimeIds = new Set(['228980', '1070560', '1391110', '1493710', '1628350']);

export interface SteamGame {
  appId: string;
  buildId: string;
  name: string;
  directory: string;
  steamRoot: string;
}

export function parseKeyValues(text: string): KeyValues {
  const tokens: string[] = [];
  const lexer = /\s+|\/\/[^\r\n]*|"(?:\\["\\]|[^"])*"|[{}]|[^\s{}"]+/gy;
  let offset = 0;
  while (offset < text.length) {
    lexer.lastIndex = offset;
    const match = lexer.exec(text);
    if (!match) throw new Error('Invalid Valve KeyValues token');
    const token = match[0];
    offset = lexer.lastIndex;
    if (/^\s/.test(token) || token.startsWith('//')) continue;
    tokens.push(token);
  }

  let index = 0;
  const decode = (token: string) => token.startsWith('"') ? token.slice(1, -1).replace(/\\(["\\])/g, '$1') : token;
  function parse(depth: number): KeyValues {
    if (depth > 32) throw new Error('Valve KeyValues nested too deeply');
    const values: KeyValues = new Map();
    while (index < tokens.length) {
      const key = tokens[index++]!;
      if (key === '}' && depth > 0) return values;
      const value = tokens[index++];
      if (key === '{' || key === '}' || !value || value === '}') throw new Error('Invalid Valve KeyValues pair');
      const entry = value === '{' ? parse(depth + 1) : decode(value);
      values.set(decode(key).toLowerCase(), entry);
    }
    if (depth > 0) throw new Error('Unterminated Valve KeyValues section');
    return values;
  }
  return parse(0);
}

async function readKeyValues(path: string) {
  try {
    const info = await stat(path);
    if (!info.isFile() || info.size > 4 * 1024 * 1024) return null;
    return parseKeyValues(await readFile(path, 'utf8'));
  } catch {
    return null;
  }
}

async function windowsSteamPath(): Promise<string | undefined> {
  try {
    const { stdout } = await promisify(execFile)('reg.exe', ['query', 'HKCU\\Software\\Valve\\Steam', '/v', 'SteamPath'], {
      windowsHide: true, timeout: 2000,
    });
    return /^\s*SteamPath\s+REG_SZ\s+(.+)$/im.exec(stdout)?.[1]?.trim();
  } catch {
    return undefined;
  }
}

export async function findSteamRoot(explicit?: string, registry = windowsSteamPath, platform = process.platform): Promise<string | null> {
  const paths = explicit ? [explicit] : platform === 'win32'
    ? [await registry(), ...[process.env['ProgramFiles(x86)'], process.env.ProgramFiles].flatMap((base) => base ? [join(base, 'Steam')] : [])]
    : [join(homedir(), '.steam', 'steam'), join(homedir(), '.local', 'share', 'Steam')];
  for (const path of paths) {
    if (path && await stat(join(path, 'steamapps')).then((entry) => entry.isDirectory(), () => false)) return resolve(path);
  }
  return null;
}

export async function listSteamGames(root: string): Promise<SteamGame[]> {
  const config = await readKeyValues(join(root, 'steamapps', 'libraryfolders.vdf'));
  const folders = config?.get('libraryfolders');
  const libraries = new Set([resolve(root)]);
  if (folders instanceof Map) {
    for (const [key, value] of folders) {
      const path = typeof value === 'string' ? value : value.get('path');
      if (/^\d+$/.test(key) && typeof path === 'string' && isAbsolute(path)) libraries.add(resolve(path));
    }
  }

  const games = new Map<string, SteamGame>();
  for (const library of libraries) {
    const steamapps = join(library, 'steamapps');
    const files = await readdir(steamapps, { withFileTypes: true }).catch(() => []);
    for (const file of files) {
      const manifestId = /^appmanifest_(\d+)\.acf$/i.exec(file.name)?.[1];
      if (!file.isFile() || !manifestId || runtimeIds.has(manifestId) || games.has(manifestId)) continue;
      const data = (await readKeyValues(join(steamapps, file.name)))?.get('appstate');
      if (!(data instanceof Map)) continue;
      const appId = data.get('appid');
      const buildId = data.get('buildid');
      const name = data.get('name');
      const installDirectory = data.get('installdir');
      if (appId !== manifestId || typeof name !== 'string' || !name.trim()
        || typeof installDirectory !== 'string' || !/^[^/\\:\u0000]+$/.test(installDirectory) || /^[. ]+$/.test(installDirectory)
        || /^steam linux runtime\b/i.test(name) || /^proton(?:\s|$)/i.test(name)) continue;
      const directory = join(steamapps, 'common', installDirectory);
      if (!await stat(directory).then((entry) => entry.isDirectory(), () => false)) continue;
      games.set(appId, { appId, buildId: typeof buildId === 'string' && /^\d+$/.test(buildId) ? buildId : '', name, directory, steamRoot: root });
    }
  }
  return [...games.values()];
}
