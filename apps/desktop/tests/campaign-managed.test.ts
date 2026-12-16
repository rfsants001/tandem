import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect } from 'vitest';
import { managedScripts, publicMethods } from '../src/campaign/managed-index.js';

function assembly() {
  const data = Buffer.alloc(1200);
  const pe = 128;
  data.write('MZ');
  data.writeUInt32LE(pe,60);
  data.write('PE',pe);
  data.writeUInt16LE(1,pe+6);
  data.writeUInt16LE(224,pe+20);
  data.writeUInt16LE(0x10b,pe+24);
  data.writeUInt32LE(0x2000,pe+24+96+14*8);
  const section = pe+24+224;
  data.writeUInt32LE(0x2000,section+12);
  data.writeUInt32LE(688,section+16);
  data.writeUInt32LE(512,section+20);
  data.writeUInt32LE(0x2080,520);
  data.writeUInt32LE(512,524);
  const m = data.subarray(640);
  m.write('BSJB');
  m.writeUInt32LE(4,12);
  m.writeUInt16LE(2,22);
  m.writeUInt32LE(128,24); m.writeUInt32LE(200,28); m.write('#~',32);
  m.writeUInt32LE(384,36); m.writeUInt32LE(128,40); m.write('#Strings',44);
  m.write('\0Player\0Equip\0Hidden\0Move\0',384);
  const tables = m.subarray(128);
  tables[8] = 0x45;
  tables.writeUInt32LE(1,24);
  tables.writeUInt32LE(1,28);
  tables.writeUInt32LE(3,32);
  const type = 36 + 10;
  tables.writeUInt16LE(1,type+4);
  tables.writeUInt16LE(1,type+12);
  for (const [n, ix] of [8,14,21].entries()) {
    const row = type+14+14*n;
    tables.writeUInt16LE(n===1?1:6,row+6);
    tables.writeUInt16LE(ix,row+8);
  }
  return data;
}

it('finds public MethodDef IDs only and bounds the metadata streams', () => {
  const sample = assembly();
  expect(publicMethods(sample)).toEqual([{name:'Managed.Player.Equip', id:1},{name:'Managed.Player.Move', id:3}]);
  for (const at of [0,60,128,520,524,640,664,768+32]) {
    const invalid = Buffer.from(sample);
    invalid.writeUInt32LE(0xffffffff,at);
    expect(()=>publicMethods(invalid)).toThrow();
  }
});

it('includes the game assembly alongside Assembly-CSharp and excludes non-game dependencies', async () => {
  const root = await mkdtemp(join(tmpdir(),'tandem-managed-'));
  try {
    const dir = join(root,'Sample_Data','Managed');
    await mkdir(dir,{recursive:true});
    for (const name of ['Assembly-CSharp','SampleWorld','Other','Sample.Localization','UnityEngine']) {
      await writeFile(join(dir,name+'.dll'),assembly());
    }
    const modules = await managedScripts(root,'Sample.exe');
    expect(modules.map(m=>m.name)).toEqual(['Assembly-CSharp','SampleWorld']);
    expect(modules[1]!.symbols[0]!.name).toBe('SampleWorld.Player.Equip');
    await expect(managedScripts(root,'../Sample.exe')).rejects.toThrow();
  } finally { await rm(root,{recursive:true,force:true}); }
});
