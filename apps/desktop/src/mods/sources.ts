import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { digest, type Archive } from './recipe.js';

export const agent = 'Tandem/0.0.8';
const api = 'https://api.nexusmods.com';
export const credential = z.string().trim().min(12).max(1024).regex(/^[!-~]+$/);
export function nexusHeaders(key: string) {
  return { apikey: credential.parse(key), 'Application-Name': 'Tandem', 'Application-Version': agent.split('/')[1]!,
    'User-Agent': agent, Accept: 'application/json' };
}
export async function bounded(response: Response, limit: number) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel().catch(() => {});
    throw new Error('Resposta indisponível ou acima do tamanho permitido.');
  }
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > limit) throw new Error('Resposta maior do que o limite.');
      chunks.push(value);
    }
    return Buffer.concat(chunks);
  } finally { await reader.cancel().catch(() => {}); }
}
export async function query(url: string, fetcher: typeof fetch, init: RequestInit = {}, limit = 2_000_000) {
  const response = await fetcher(url, { headers: { 'User-Agent': agent }, ...init,
    signal: AbortSignal.timeout(9000), redirect: 'error', credentials: 'omit' });
  return JSON.parse((await bounded(response, limit)).toString('utf8')) as unknown;
}
export async function validateNexus(key: string, fetcher = fetch) {
  try {
    const data = await query(api + '/v1/users/validate.json', fetcher, { headers: nexusHeaders(key) }, 65536);
    return z.object({is_premium: z.boolean()}).parse(data).is_premium ? 'premium' as const : 'free' as const;
  } catch { throw new Error('O Nexus não confirmou a conta. Verifique a conexão e a autorização.'); }
}
export function sourcePage(archive: Archive) {
  const n = archive.nexus;
  return n ? 'https://www.nexusmods.com/' + n.domain + '/mods/' + n.mod + '?tab=files&file_id=' + n.file : archive.url!;
}
class HashMismatch extends Error {}
export function checkBytes(input: Buffer, archive: Archive) {
  if (input.length !== archive.bytes || digest(input) !== archive.sha256) {
    throw new HashMismatch('O tamanho ou o SHA-256 do download não confere. O jogo foi preservado.');
  }
  return input;
}
export async function localArchive(path: string, archive: Archive) {
  const info = await lstat(path);
  if (!info.isFile() || info.size !== archive.bytes) throw new Error('Escolha o arquivo original desta versão.');
  const handle = await open(path, 'r');
  try {
    const bytes = Buffer.alloc(archive.bytes);
    if ((await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length) throw new Error('Download incompleto.');
    return checkBytes(bytes, archive);
  } finally { await handle.close(); }
}

// Match only completed archives of the published length. No user file names or paths leave this process.
export async function findLocal(folder: string, archive: Archive, rejected = new Map<string, string>()) {
  const files = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const matches = [];
  for (const item of files) {
    if (!item.isFile() || !/\.(zip|7z|rar)$/i.test(item.name)) continue;
    const path = join(folder, item.name);
    const info = await lstat(path).catch(() => null);
    if (!info?.isFile() || info.size !== archive.bytes) continue;
    const stamp = [archive.sha256, info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
    if (rejected.get(path) !== stamp) matches.push({path, time: info.mtimeMs, stamp});
  }
  matches.sort((a,b) => b.time - a.time);
  for (let offset = 0; offset < matches.length; offset += 8) {
    for (const {path, stamp} of matches.slice(offset, offset + 8)) {
      try { return await localArchive(path, archive); }
      catch (error) {
        // A sharing violation or a short read is transient. Only cache a definitive mismatch.
        if (error instanceof HashMismatch) rejected.set(path, stamp);
      }
    }
    await new Promise<void>(resolve => setImmediate(resolve));
  }
  return null;
}

function approved(url: URL, archive: Archive) {
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = url.hostname;
  if (archive.nexus) return host.endsWith('.nexusmods.com') || host.endsWith('.nexus-cdn.com');
  const origin = new URL(archive.url!).hostname;
  return host === origin || (origin === 'github.com' && ['release-assets.githubusercontent.com',
    'objects.githubusercontent.com'].includes(host)) || (origin === 'thunderstore.io' && host.endsWith('.thunderstore.io'));
}

export async function download(archive: Archive, key?: string, fetcher = fetch): Promise<Buffer | null> {
  let url = archive.url;
  if (archive.nexus) {
    if (!key) return null;
    const n = archive.nexus;
    if (await validateNexus(key, fetcher) !== 'premium') return null;
    try {
      const links = await query(api + '/v1/games/' + n.domain + '/mods/' + n.mod + '/files/' + n.file + '/download_link.json',
        fetcher, { headers: nexusHeaders(key) }, 131072);
      url = z.array(z.object({ URI: z.string().max(4096) })).parse(links).find(l => approved(new URL(l.URI), archive))?.URI;
    } catch { throw new Error('O Nexus não liberou o link. Use o download manual da versão indicada.'); }
  }
  // Signed URLs and credentials must never reach logs, the renderer, the AI or a different origin.
  try {
    let next = new URL(url!);
    const signal = AbortSignal.timeout(100_000);
    for (let n = 0; n < 5; n++) {
      if (!approved(next, archive)) break;
      const response = await fetcher(next, { redirect: 'manual', credentials: 'omit', signal,
        headers: { 'User-Agent': agent } });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (!location) break;
        next = new URL(location, next);
        continue;
      }
      return checkBytes(await bounded(response, archive.bytes), archive);
    }
  } catch { /* Never pass signed CDN errors to the caller. */ }
  throw new Error('Não foi possível obter um download íntegro da fonte autorizada. Escolha o arquivo oficial.');
}
