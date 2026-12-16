import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { archiveOptions, inspectArchive } from '../src/campaign/native-archive.js';
import { compileRoutes, currentNative, indexSurface, nativePrompt, nativeSurface, readNative, saveNative, verifyRoutes } from '../src/campaign/native-authoring.js';
import { channels, encodeRoutes, hash } from '../src/campaign/native-map.js';
import { scriptFunctions } from '../src/campaign/unreal-index.js';

const build = { build: '1'.repeat(64), machine: 'x86' as const, title: 'Sample', executable: 'private.exe',
  catalogId: null, engine: 'Unreal Engine 2', fingerprint: 'a'.repeat(64), events: [] as string[] };

function makePackage() {
  const words = ['None', 'Class', 'Function', 'Player', 'Equip'];
  const names = Buffer.concat(words.map(w => Buffer.concat([
    Buffer.from([w.length + 1]), Buffer.from(w + '\0', 'utf16le'), Buffer.alloc(8),
  ])));
  const imports = Buffer.alloc(19);
  imports[5] = 1;
  imports[14] = 2;
  const entries = Buffer.alloc(56);
  entries[10] = 3;
  entries[28] = 0x81;
  entries[30] = 1;
  entries[38] = 4;
  const header = Buffer.alloc(36);
  header.writeUInt32LE(0x9e2a83c1);
  header.writeUInt16LE(143, 4);
  header.writeUInt16LE(59, 6);
  header.writeUInt32LE(words.length, 12);
  header.writeUInt32LE(36, 16);
  header.writeUInt32LE(2, 20);
  header.writeUInt32LE(36 + names.length + imports.length, 24);
  header.writeUInt32LE(1, 28);
  header.writeUInt32LE(36 + names.length, 32);
  return Buffer.concat([header, names, imports, entries]);
}

const checksum = (data: Buffer) => createHash('sha256').update(data).digest('hex');

it('keeps the script preview separate from the installed game and rechecks every build', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tandem-preview-'));
  try {
    const installed = makePackage();
    const changed = Buffer.from(installed);
    changed.write('Spawn', changed.indexOf(Buffer.from('Equip','utf16le')), 'utf16le');
    const dir = join(root, 'System');
    await mkdir(dir);
    const game = join(dir,'SampleGame.u');
    await writeFile(game, installed);
    const file = join(root,'package.7z');
    const bytes = Buffer.from('fixture archive');
    await writeFile(file, bytes);
    const pin = { program: 'private.exe', buildLabel: 'local', build: build.build, original: checksum(installed),
      archive: checksum(bytes), script: 'Game/System/SampleGame.u' };
    const entry = { id: 'demo', name: 'Example', version: '2', source: 'https://example.com/mod', steamIds: ['12'],
      executables: ['private.exe'], supportedExecutable: 'private.exe', releases: [], dependencies: [],
      connection: {mode:'steam-friends', join:'friends'}, scriptReview: pin };
    const catalog = join(root, 'mod-recommendations.json');
    await writeFile(catalog, JSON.stringify({ entries:[entry] }));
    const base = await nativeSurface(root, build);
    expect(await archiveOptions(root, build, base.modules)).toHaveLength(1);
    expect(await archiveOptions(root, {...build, build:hash('other')}, base.modules)).toEqual([]);
    expect(await archiveOptions(root, build, [{name:'SampleGame', digest:hash('other')}])).toEqual([]);
    let cleaned = '';
    let checked = false;
    const index = await inspectArchive(file, pin, async copy => {
      expect(copy).not.toBe(file);
      expect(await readFile(copy)).toEqual(bytes);
      cleaned = copy;
      checked = true;
    }, async (copy, member) => {
      expect(checked).toBe(true);
      expect(copy).toBe(cleaned);
      expect(member).toBe(pin.script);
      return changed;
    });
    await expect(stat(cleaned)).rejects.toMatchObject({code:'ENOENT'});
    expect(await readFile(game)).toEqual(installed);
    const overlay = await nativeSurface(root, build, index);
    expect(base.candidates.map(c => c.op)).toEqual(['equip']);
    expect(overlay.candidates.map(c => c.op)).toEqual(['spawn']);
    const table = compileRoutes(build, overlay, {routes:[{slot:0,op:'spawn'}],sampleHz:30,bufferMs:100});
    expect(() => verifyRoutes(build,base,table)).toThrow();
    expect(nativePrompt(build,overlay)).not.toContain(pin.archive);
    expect(nativePrompt(build,overlay)).not.toContain(pin.script);
    await writeFile(game,changed);
    await expect(nativeSurface(root,build,index)).rejects.toThrow('original');
    expect((await nativeSurface(root,build)).fingerprint).not.toBe(overlay.fingerprint);
    await writeFile(catalog,JSON.stringify({entries:[{...entry,scriptReview:{...pin,script:'../SampleGame.u'}}]}));
    await expect(archiveOptions(root,build,base.modules)).rejects.toThrow();
  } finally { await rm(root,{recursive:true,force:true}); }
});

it('rejects wrong, replaced, unscanned and malformed archive content before using any symbols', async () => {
  const dir = await mkdtemp(join(tmpdir(),'tandem-untrusted-'));
  try {
    const data = Buffer.from('known content');
    const file = join(dir,'f.zip');
    const pin = { program:'private.exe', buildLabel:'local', build:build.build, original:hash('game'),
      archive:checksum(data), script:'Game/System/Sample.u' };
    const scan = vi.fn(async () => {});
    const extract = vi.fn(async () => Buffer.from('invalid'));
    await writeFile(file,Buffer.from('other content'));
    await expect(inspectArchive(file,pin,scan,extract)).rejects.toThrow('SHA-256');
    expect(scan).not.toHaveBeenCalled();
    await writeFile(file,data);
    await expect(inspectArchive(file,pin,async () => {throw Error('scan failure');},extract)).rejects.toThrow('scan failure');
    await expect(inspectArchive(file,pin,copy=>writeFile(copy,'other content'),extract)).rejects.toThrow('mudou');
    expect(extract).not.toHaveBeenCalled();
    await expect(inspectArchive(file,pin,scan,extract)).rejects.toThrow('Unreal');
    expect(extract).toHaveBeenCalledTimes(1);
    expect(await readFile(file)).toEqual(data);
  } finally { await rm(dir,{recursive:true,force:true}); }
});

it('reads function exports and owner names without treating every string in the package as an event', () => {
  const data = makePackage();
  expect(scriptFunctions(data, 'SampleGame')).toEqual([{ name: 'SampleGame.Player.Equip', id: 2 }]);
  for (let cut = 0; cut < data.length; cut++) {
    expect(() => scriptFunctions(data.subarray(0, cut), 'Sample')).toThrow();
  }
  for (const at of [0, 4, 6, 12, 16, 20, 24, 28, 32, 36]) {
    const broken = Buffer.from(data);
    broken.writeUInt32LE(0xffffffff, at);
    expect(() => scriptFunctions(broken, 'Sample')).toThrow();
  }
});

it('pins native selectors to the loaded modules and executable independently of the AI', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tandem-map-'));
  try {
    const info = { ...build, events: channels.map(op => 'Sample.' + op).sort() };
    const surface = await nativeSurface(dir, info);
    const prompt = nativePrompt(info, surface);
    for (const value of [info.build, info.fingerprint, info.executable, dir]) expect(prompt).not.toContain(value);
    const plan = { routes: surface.candidates.map(({op},slot) => ({op,slot})), sampleHz: 40, bufferMs: 80 };
    const table = compileRoutes(info, surface, plan);
    expect(table.routes).toHaveLength(channels.length);
    const packed = encodeRoutes(table);
    expect(packed.byteLength).toBe(72 + 12 * channels.length);
    expect(packed.subarray(40,72).toString('hex')).toBe(hash(table));
    for (const [i, entry] of table.routes.entries()) {
      expect(packed.readUInt32LE(72 + 12*i)).toBe(entry.module);
      expect(packed.readUInt32LE(76 + 12*i)).toBe(entry.index);
      expect(packed.readUInt32LE(80 + 12*i)).toBe(i+1);
    }
    await saveNative(dir, info, surface, table);
    expect((await currentNative(dir, info, surface)).current).toEqual(table);
    for (const routes of [[], [{ op:'equip', slot:255 }], [{op:'checkpoint',slot:0}], [plan.routes[0],plan.routes[0]]]) {
      expect(() => compileRoutes(info, surface, { ...plan, routes })).toThrow();
    }
    expect(() => compileRoutes(info, surface, { ...plan, dll: 'external' })).toThrow();
    expect(() => verifyRoutes({ ...info, build: hash('other') }, surface, table)).toThrow();
    const other = await nativeSurface(dir, { ...info, events: [...info.events, 'Sample.Changed'] });
    expect(() => verifyRoutes(info, other, table)).toThrow();
    const file = join(dir, 'map.tandemnative');
    const tampered = structuredClone(table);
    tampered.routes[0]!.index = 999;
    await writeFile(file, JSON.stringify(tampered));
    await expect(readNative(file, info, surface)).rejects.toThrow();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('separates save/load/menu operations and invalidates the map when only a package changes', () => {
  const item = { name: 'Demo', digest: hash(1), symbols: [
    'Demo.Actor.PostCheckpointRestore', 'Demo.Menu.EnableSaveGameOption', 'Demo.Manager.RequestCompleted',
    'Demo.Player.Equip', 'Demo.UI.LaunchChoiceUI', 'Demo.Manager.SaveSettings',
  ].map((name,i) => ({name,id:i+1})) };
  const surface = indexSurface(build,[item]);
  expect(surface.candidates.map(x => x.op)).toEqual(['equip']);
  expect(indexSurface(build,[{...item,digest:hash(2)}]).fingerprint).not.toBe(surface.fingerprint);
});
