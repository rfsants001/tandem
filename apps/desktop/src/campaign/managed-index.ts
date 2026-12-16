import { createHash } from 'node:crypto';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join, relative } from 'node:path';

const invalid = () => new Error('Metadados de script incompatíveis com esta versão do leitor.');
const maxFile = 64 * 1024 * 1024;

// ECMA-335 II.22-24. Read public method names and their MethodDef row IDs, never load game code.
export function publicMethods(file: Buffer) {
  if (file.length < 128 || file.length > maxFile || file.readUInt16LE(0) !== 0x5a4d) throw invalid();
  const pe = file.readUInt32LE(60);
  if (pe + 24 >= file.length || file.readUInt32LE(pe) !== 0x4550) throw invalid();
  const count = file.readUInt16LE(pe+6);
  const first = pe + 24 + file.readUInt16LE(pe+20);
  if (count > 96 || first + count*40 > file.length) throw invalid();
  function resolve(address: number) {
    for (let n = 0; n < count; n++) {
      const section = first + n * 40;
      const inside = address - file.readUInt32LE(section+12);
      if (inside >= 0 && inside < file.readUInt32LE(section+16)) {
        const at = file.readUInt32LE(section+20) + inside;
        if (at < file.length) return at;
      }
    }
    throw invalid();
  }
  const magic = file.readUInt16LE(pe+24);
  if (![0x10b,0x20b].includes(magic)) throw invalid();
  const cli = pe + 24 + (magic === 0x10b ? 96 : 112) + 14 * 8;
  if (cli+8 > first) throw invalid();
  const header = resolve(file.readUInt32LE(cli));
  if (header+16 > file.length) throw invalid();
  const start = resolve(file.readUInt32LE(header+8));
  const size = file.readUInt32LE(header+12);
  if (size < 24 || start + size > file.length || file.readUInt32LE(start) !== 0x424a5342) throw invalid();
  const root = file.subarray(start,start+size);
  let offset = 16 + root.readUInt32LE(12);
  if (offset+4 > root.length) throw invalid();
  const streams = root.readUInt16LE(offset+2);
  offset += 4;
  let strings: Buffer | undefined, tables: Buffer | undefined;
  if (streams > 32) throw invalid();
  for (let i = 0; i < streams; i++) {
    if (offset+9 > size) throw invalid();
    const address = root.readUInt32LE(offset);
    const length = root.readUInt32LE(offset+4);
    const end = root.indexOf(0,offset+8);
    if (address+length > size || end < 0 || end-offset > 40) throw invalid();
    const name = root.toString('utf8',offset+8,end);
    if (name === '#~') tables = root.subarray(address,address+length);
    if (name === '#Strings') strings = root.subarray(address,address+length);
    offset = (end + 4) & ~3;
  }
  if (!tables || !strings || tables.length < 24) throw invalid();
  const flags = tables[6]!;
  const textWidth = flags & 1 ? 4 : 2, guidWidth = flags & 2 ? 4 : 2, blobWidth = flags & 4 ? 4 : 2;
  const rows = new Array<number>(64).fill(0);
  offset = 24;
  for (let i = 0; i < rows.length; i++) {
    if (tables[8 + (i>>3)]! & (1 << (i%8))) {
      if (offset + 4 > tables.length) throw invalid();
      rows[i] = tables.readUInt32LE(offset);
      offset += 4;
    }
  }
  if (rows[0] !== 1 || rows[3] || rows[5] || rows[2]! > 160000 || rows[6]! > 160000) throw invalid();
  const index = (id:number) => rows[id]! >= 65536 ? 4 : 2;
  const coded = (...ids:number[]) => ids.some(i => rows[i]! >= 16384) ? 4 : 2;
  const typeSize = 4 + 2 * textWidth + coded(2,1,27) + index(4) + index(6);
  const methodSize = 8 + textWidth + blobWidth + index(8);
  const types = offset + 2 + textWidth + guidWidth*3 + rows[1]! * (coded(0,26,35,1) + 2*textWidth);
  const methods = types + rows[2]! * typeSize + rows[4]! * (2 + textWidth + blobWidth);
  if (methods + rows[6]! * methodSize > tables.length) throw invalid();
  const word = (pos:number) => {
    const at = tables!.readUIntLE(pos,textWidth);
    if (at >= strings!.length) throw invalid();
    const end = strings!.subarray(at,at+96).indexOf(0);
    const name = end < 0 ? '' : strings!.toString('utf8',at,at+end);
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : '';
  };
  const firstMethod = (i:number) => tables!.readUIntLE(types + (i+1)*typeSize - index(6), index(6));
  const result = new Map<string,number>();
  for (let i=0; i<rows[2]!; i++) {
    const owner = word(types+i*typeSize+4);
    const begin = firstMethod(i);
    const until = i+1 < rows[2]! ? firstMethod(i+1) : rows[6]!+1;
    if (begin < 1 || until < begin || until > rows[6]!+1) throw invalid();
    if (!owner || /^(?:AotStubs|Generated|Editor|Test)|ViewModel$/i.test(owner)) continue;
    for (let id=begin; id<until; id++) {
      const method = methods + (id-1)*methodSize;
      // Skip private, property/event accessors, compiler-generated special members and abstract declarations.
      if ((tables.readUInt16LE(method+6) & 0xc07) !== 6) continue;
      const fn = word(method+8);
      const name = 'Managed.' + owner + '.' + fn;
      if (fn && name.length <= 96) result.set(name, result.has(name) ? 0 : id);
    }
  }
  return [...result].filter(([,id]) => !!id).map(([name,id]) => ({name,id}));
}

export async function managedScripts(directory: string, exe: string) {
  const root = await realpath(directory);
  if (!/^[^\\/:]+\.exe$/i.test(exe)) throw invalid();
  const dir = join(root, exe.slice(0,-4)+'_Data','Managed');
  const actual = await realpath(dir).catch(() => null);
  if (!actual) return [];
  if (relative(root,actual) !== relative(root,dir)) throw invalid();
  const prefix = exe.slice(0,-4).toLowerCase().replace(/[^a-z0-9]/g,'').slice(0,4);
  const entries = (await readdir(dir,{withFileTypes:true})).filter(file => {
    if (!file.isFile() || !/^[a-z][a-z0-9_-]{0,62}\.dll$/i.test(file.name)) return false;
    return /^(Assembly-CSharp|Game|Gameplay|Main|GameLogic|GamePlayCore)\.dll$/i.test(file.name)
      || (prefix.length === 4 && file.name.toLowerCase().startsWith(prefix) && !/^(?:system|unity|mono)/i.test(file.name));
  }).sort((a,b) => a.name.localeCompare(b.name,'en'));
  if (entries.length > 12) throw invalid();
  const result = [];
  let total = 0;
  for (const entry of entries) {
    const file = join(dir, entry.name);
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > maxFile || (total += stat.size) > 128*1024*1024
      || relative(root,await realpath(file)) !== relative(root,file)) throw invalid();
    const handle = await open(file,'r');
    try {
      const bytes = Buffer.alloc(stat.size);
      if ((await handle.read(bytes,0,bytes.length,0)).bytesRead !== stat.size) throw invalid();
      const name = entry.name.slice(0,-4);
      const symbols = publicMethods(bytes).map(m => ({ ...m, name: m.name.replace(/^Managed\./,name+'.') }))
        .filter(m => m.name.length <= 96);
      result.push({ name, digest:createHash('sha256').update(bytes).digest('hex'), symbols });
    } finally { await handle.close(); }
  }
  return result;
}
