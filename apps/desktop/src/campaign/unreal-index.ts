import { createHash } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';

const maxBytes = 96 * 1024 * 1024;
const identifier = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const invalid = () => new Error('Índice de pacote Unreal inválido ou formato sem suporte.');
const headerBytes = 36;

// Read only the identifier tables of UE2 packages with the wide-name / 64-bit flag layout.
// Exports are candidates for an adapter. They are not addresses or evidence of live events.
export function scriptFunctions(data: Buffer, module: string) {
  if (data.length < headerBytes || data.length > maxBytes || !identifier.test(module)
    || data.readUInt32LE(0) !== 0x9e2a83c1 || data.readUInt16LE(4) !== 143 || data.readUInt16LE(6) !== 59) throw invalid();
  const rows = (at: number) => {
    const count = data.readUInt32LE(at);
    if (count > 160000) throw invalid();
    return count;
  };
  const names = rows(12), exports = rows(20), imports = rows(28);
  const dict = data.readUInt32LE(16), refs = data.readUInt32LE(32), records = data.readUInt32LE(24);
  if (dict < headerBytes || dict >= refs || refs > records || records > data.length) throw invalid();
  let cursor = dict;
  let limit = refs;
  function take(n: number) {
    if (n < 0 || cursor + n > limit) throw invalid();
    cursor += n;
    return cursor - n;
  }
  function int() { return data.readInt32LE(take(4)); }
  function compact() {
    const first = data[take(1)]!;
    let more = first & 64;
    let value = first & 63;
    for (let shift = 6; more; shift += 7) {
      if (shift > 27) throw invalid();
      const b = data[take(1)]!;
      value += (b & 127) * 2 ** shift;
      more = b & 128;
    }
    if (value > 0x7fffffff) throw invalid();
    return first & 128 ? -value : value;
  }
  const words: string[] = [];
  for (let i = 0; i < names; i++) {
    const length = Math.abs(compact());
    if (length === 0 || length > 2048) throw invalid();
    const start = take(length * 2);
    if (data.readUInt16LE(cursor - 2) !== 0) throw invalid();
    words.push(length > 65 ? '' : data.toString('utf16le', start, cursor - 2));
    take(8);
  }
  function label() {
    const word = words[compact()];
    if (word === undefined) throw invalid();
    return int() === 0 ? word : '';
  }
  const foreign: string[] = [];
  cursor = refs;
  limit = records;
  for (let i = 0; i < imports; i++) {
    label();
    label();
    int();
    foreign.push(label());
  }
  const entries: { type: number; outer: number; name: string }[] = [];
  cursor = records;
  limit = data.length;
  for (let i = 0; i < exports; i++) {
    const type = compact();
    compact();
    const outer = int();
    take(4);
    const name = label();
    take(8);
    const bytes = compact();
    const at = bytes ? compact() : 0;
    if (bytes < 0 || at < 0 || at + bytes > data.length || type < -imports || type > exports
      || outer < -imports || outer > exports) throw invalid();
    take(4);
    entries.push({ type, outer, name });
  }
  const resolve = (ref: number) => ref < 0 ? foreign[-1 - ref] : entries[ref - 1]?.name;
  const unique = new Map<string, number>();
  for (const [i, e] of entries.entries()) {
    if (resolve(e.type) !== 'Function' || !identifier.test(e.name)) continue;
    const owner = resolve(e.outer);
    if (!owner || !identifier.test(owner)) continue;
    const symbol = module + '.' + owner + '.' + e.name;
    if (symbol.length <= 96) unique.set(symbol, unique.has(symbol) ? 0 : i + 1);
  }
  return [...unique].filter(([, id]) => id > 0).map(([name, id]) => ({ name, id }));
}

export async function scanScripts(directory: string) {
  const root = await realpath(directory);
  const locations = ['Build/Final/BakedScripts/pc', 'BakedScripts/pc', 'System', 'Binaries/Win32/BakedScripts/pc'];
  for (const path of locations) {
    const folder = join(root, path);
    const stat = await lstat(folder).catch(() => null);
    if (!stat?.isDirectory() || relative(root, await realpath(folder)) !== relative(root, folder)) continue;
    const files = (await readdir(folder, { withFileTypes: true }))
      .filter(f => f.isFile() && /^[a-z_][a-z0-9_]{0,63}\.u$/i.test(f.name)).sort((a,b) => a.name.localeCompare(b.name, 'en'));
    if (files.length > 64) throw invalid();
    const modules = [];
    let total = 0;
    for (const file of files) {
      const target = join(folder, file.name);
      if (relative(folder, await realpath(target)) !== file.name) throw invalid();
      const handle = await open(target, 'r');
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > maxBytes || (total += info.size) > 256 * 1024 * 1024) throw invalid();
        const bytes = Buffer.alloc(info.size);
        if ((await handle.read(bytes, 0, info.size, 0)).bytesRead !== info.size) throw invalid();
        if (bytes.length < 8 || bytes.readUInt32LE(0) !== 0x9e2a83c1
          || bytes.readUInt16LE(4) !== 143 || bytes.readUInt16LE(6) !== 59) continue;
        const name = file.name.slice(0, -2);
        const symbols = scriptFunctions(bytes, name);
        modules.push({ name, digest: createHash('sha256').update(bytes).digest('hex'), symbols });
      } finally { await handle.close(); }
    }
    if (modules.length) return modules;
  }
  return [];
}
