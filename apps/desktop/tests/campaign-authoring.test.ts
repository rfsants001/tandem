import { beforeEach, afterEach, expect, it } from 'vitest';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { findExecutables } from '../src/library/library-service.js';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { campaignPrompt, importCampaign, inspectCampaign, loadCampaign, reviewCampaign, saveCampaign } from '../src/campaign/authoring.js';
import { operations } from '../src/campaign/rules.js';
import { attach } from '../src/campaign/module.js';

let root: string;
const catalog = join(__dirname, '../../../games');
const rules = {
  bindings: operations.map(op => ({ event: 'fixture.' + op, op })),
  guestChoice: false, startDelayMs: 500, maxDriftMs: 120,
};
function exe(machine: number, marker = 0) {
  const data = Buffer.alloc(256);
  data.write('MZ');
  data.writeUInt32LE(128, 60);
  data.writeUInt32LE(0x4550, 128);
  data.writeUInt16LE(machine, 132);
  data[255] = marker;
  return data;
}
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'tandem-campaign-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it.each([
  ['409720', 'Build/Final', 'Bioshock2HD.exe', 0x8664, 'BioShock 2: Legacy Edition'],
  ['409710', 'Build/Final', 'BioshockHD.exe', 0x8664, 'BioShock: Legacy Edition'],
  ['8870', 'Binaries/Win32', 'BioShockInfinite.exe', 0x14c, 'BioShock Infinite: Legacy Edition'],
  ['8850', 'SP/Builds/Binaries', 'Bioshock2.exe', 0x14c, 'BioShock 2'],
  ['7670', 'Builds/Release', 'Bioshock.exe', 0x14c, 'BioShock'],
] as const)('identifies the campaign build for Steam %s using synthetic files, never a launcher alone', async (id, folder, file, machine, title) => {
  await writeFile(join(root, 'LauncherPatcher.exe'), exe(machine));
  await expect(inspectCampaign(root, 'steam-' + id, catalog)).rejects.toThrow('não encontrado');
  const dir = join(root, folder);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, file), exe(machine));
  const info = await inspectCampaign(root, 'steam-' + id, catalog);
  expect(info).toMatchObject({ title, executable: file, events: [], machine: machine === 0x14c ? 'x86' : 'x64' });
  const prompt = campaignPrompt(info);
  expect(prompt).toContain(title);
  for (const privateField of [root, info.fingerprint, info.build, file]) expect(prompt).not.toContain(privateField);
  const json = { schema: 'tandem.campaign/1', build: info.build, rules };
  const checked = reviewCampaign(info, json);
  expect(checked.checks).toHaveLength(3);
  const storage = join(root, 'modules');
  await saveCampaign(storage, info, checked.mod);
  expect(await loadCampaign(storage, info)).toEqual(checked);
  const saved = join(storage, (await readdir(storage))[0]!);
  expect(await importCampaign(saved, info)).toEqual(checked);
  await writeFile(join(dir, file), exe(machine, 1));
  const updated = await inspectCampaign(root, 'steam-' + id, catalog);
  expect(await loadCampaign(storage, updated)).toBeNull();
  await expect(importCampaign(saved, updated)).rejects.toThrow('mudou');
});

it('never selects the multiplayer executable when both modes use the same name', async () => {
  const target = 'Builds/Binaries/Bioshock2.exe';
  const load = () => inspectCampaign(root, 'steam-8850', catalog);
  await mkdir(join(root, 'MP/Builds/Binaries'), { recursive: true });
  await writeFile(join(root, 'MP', target), exe(0x14c, 1));
  await expect(load()).rejects.toThrow('não encontrado');
  const sp = exe(0x14c, 2);
  await mkdir(join(root, 'SP/Builds/Binaries'), { recursive: true });
  await writeFile(join(root, 'SP', target), sp);
  expect((await findExecutables(root, 'BioShock 2'))[0]).toBe('SP/' + target);
  expect((await load()).build).toEqual(createHash('sha256').update(sp).digest('hex'));
  await expect(inspectCampaign(root, 'steam-409720', catalog)).rejects.toThrow('não encontrado');
});

it('accepts a distinct game and pins its event inventory without trusting paths, scripts or duplicate operations', async () => {
  await writeFile(join(root, 'demo.exe'), exe(0x8664));
  const read = () => inspectCampaign(root, 'steam-9001', catalog);
  const info = await read();
  const events = rules.bindings.map(b => b.event);
  const file = join(root, 'tandem-events.json');
  const api = { schema: 'tandem.events/1', executableSha256: info.build, events };
  await writeFile(file, JSON.stringify(api));
  const verified = await read();
  expect(verified.fingerprint).not.toEqual(info.fingerprint);
  const mod = { schema: 'tandem.campaign/1', build: info.build, rules };
  const review = (patch: object) => reviewCampaign(verified, { ...mod, rules: { ...rules, ...patch } });
  expect(review({}).checks).toHaveLength(3);
  expect(() => review({ onLoad: 'script' })).toThrow();
  expect(() => review({ bindings: [...rules.bindings, rules.bindings[0]] })).toThrow();
  expect(() => review({ bindings: [...rules.bindings, { event: 'missing', op: 'reward' }] })).toThrow('ausente');
  await writeFile(file, JSON.stringify({ ...api, events: [...events, '../data'] }));
  await expect(read()).rejects.toThrow('inventário');
  await writeFile(file, JSON.stringify({ ...api, executableSha256: '0'.repeat(64) }));
  await expect(read()).rejects.toThrow('inventário');
});

it('connects the exported interface to two engine adapters and prevents a guest checkpoint', () => {
  const build = 'c'.repeat(64);
  const mod = { schema: 'tandem.campaign/1', build, rules };
  const outbound: unknown[] = [];
  const inbound: unknown[] = [];
  const common = { build, run: 'game-01', hostTimeMs: () => 100, supports: () => true, reconcile: () => true };
  const host = attach(mod, { ...common, role: 'host', scene: 'first', authorize: () => true,
    persist: () => true, send: message => outbound.push(message) });
  const guest = attach(mod, { ...common, role: 'guest', isolateGuest: () => true, send: message => inbound.push(message) });
  if (host.role !== 'host' || guest.role !== 'guest') throw Error('role');
  host.broadcast();
  guest.receive(outbound.shift());
  guest.ready(0);
  host.ready(0);
  host.receive(inbound.shift());
  guest.receive(outbound.pop());
  host.event({ event: 'fixture.spawn', id: 'book' });
  guest.receive(outbound.pop());
  expect(guest.event({ event: 'fixture.collect', id: 'book' })).toBe(true);
  expect(host.receive(inbound.at(-1))).toBe(true);
  expect(host.receive(inbound.at(-1))).toBe(false);
  expect(guest.event({ event: 'fixture.checkpoint', id: 'slot' })).toBe(false);
  expect(() => attach(mod, { ...common, role: 'guest', supports: () => false, isolateGuest: () => true, send: () => {} })).toThrow('integração');
});
