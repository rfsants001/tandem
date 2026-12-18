import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AiUsage } from '../src/authoring/ai-usage.js';
import { finishGuest, protectGuest, progressContract } from '../src/online/save-profile.js';
import { recipeSchema, shareSettings, settingsFromInvite } from '../src/authoring/recipe.js';
import { sanitizeDiagnostic } from '../src/online/diagnostics.js';
import { GameMarker } from '../src/online/session-guard.js';
import { skyrimPort, skyrimVersionForBuild } from '../src/online/skyrim-together.js';
import { sessionRules } from '../src/installer/transaction.js';
import { retireAutomatic, listSaveMarkers, restoreSaveTree, markerManifest, snapshotSaveTree } from '../src/online/save-tree.js';

let root: string;
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'tandem-check-'))); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it('matches four-part Windows versions without discarding a nonzero revision', () => {
  for (const build of ['1.6.1170', '1.6.1179', '1.7.104']) {
    expect(skyrimVersionForBuild(build + '.0')).toBe(build);
    expect(skyrimVersionForBuild(build + '.1')).not.toBe(build);
  }
});
it('reads the configured port and rejects an invalid or ambiguous value', async () => {
  const folder = join(root, 'Data/SkyrimTogetherReborn/config');
  await mkdir(folder, { recursive: true });
  const config = join(folder, 'STServer.ini');
  await writeFile(config, '[General]\r\nuPort = 11444 ; LAN\r\n');
  expect(await skyrimPort(root)).toBe(11444);
  for (const value of ['70000', 'no', '1234\nuPort=4321']) {
    await writeFile(config, 'uPort=' + value);
    await expect(skyrimPort(root)).rejects.toThrow('inválida');
  }
});
it('compares gameplay settings independently of HUD and default serialization', () => {
  const defaults = sessionRules('[Interface]\nColor=Cyan', true);
  expect(sessionRules('[Interface]\nColor=Amber\n[Rules]\nReadyPolicy = All', true)).toEqual(defaults);
  expect(sessionRules('[Rules]\nReadyPolicy = Majority', true)).not.toEqual(defaults);
  expect(sessionRules('[Balance]\nScaleWithPlayers = true', true)).not.toEqual(defaults);
});
it('keeps older manual markers visible alongside automatic backups', async () => {
  await mkdir(join(root, 'Saves'));
  await writeFile(join(root, 'Saves', 'slot'), 'fixture');
  const backups = join(root, 'backups');
  await snapshotSaveTree(root, 'Saves', backups, 'manual');
  for (let i = 0; i < 51; i++) await snapshotSaveTree(root, 'Saves', backups, 'Antes da sessão');
  expect((await listSaveMarkers(backups)).some(m => m.label === 'manual')).toBe(true);
});
it('archives only unreadable markers and keeps a valid game under protection', async () => {
  const game = new GameMarker(root);
  game.start({ pid: process.pid, slug: 'test-game', backup: true });
  await expect(game.archiveUnreadable()).rejects.toThrow('identificada');
  await writeFile(join(root, 'game-session.json'), '{');
  await game.archiveUnreadable();
  expect(await game.load()).toBeUndefined();
  const archived = (await readdir(root)).find(name => name.endsWith('.invalid'))!;
  expect(await readFile(join(root, archived), 'utf8')).toBe('{');
});
it('pauses further uncached generations with an active limit and missing counters', async () => {
  const file = join(root, 'meter.json');
  const meter = new AiUsage(file);
  await meter.settings({ daily: 100, preferred: '' });
  const run = (index: number) => meter.run('ollama', 'fixture', 'receita', index, async () => 'ok');
  await run(1);
  expect(await run(1)).toBe('ok');
  await expect(run(2)).rejects.toThrow('incompleta');
  await expect(meter.archiveUnreadable()).rejects.toThrow('disponível');
  await writeFile(file, '{');
  await meter.archiveUnreadable();
  await expect(run(2)).rejects.toThrow('incompleta');
  await meter.settings({ daily: 0, preferred: '' });
  expect(await run(2)).toBe('ok');
});

it('keeps the Steam metadata of this PC, validates the build and restores both slots on undo', async () => {
  const saves = join(root, 'Saves'), dest = join(root, 'backups');
  await mkdir(join(saves, 'deep'), { recursive: true });
  const slots = ['a', 'deep/b'];
  for (const value of ['A', 'B']) {
    for (const slot of slots) await writeFile(join(saves, slot), slot + value);
    for (const folder of ['', 'deep']) await writeFile(join(saves, folder, 'steam_autocloud.vdf'), 'marker' + value);
    if (value === 'A') await snapshotSaveTree(root, 'Saves', dest, value, { kind: 'manual', build: 'build' });
  }
  const target = markerManifest(dest, (await listSaveMarkers(dest))[0]!.id);
  await expect(restoreSaveTree(root, 'Saves', dest, target, undefined, 'other')).rejects.toThrow('build');
  for (const n of [1, 3, 4]) {
    let checks = 0;
    await expect(restoreSaveTree(root, 'Saves', dest, target, async () => {
      if (++checks === n) throw new Error('aberto');
    })).rejects.toThrow('aberto');
    expect(await readFile(join(saves, 'a'), 'utf8')).toBe('aB');
  }
  await restoreSaveTree(root, 'Saves', dest, target, undefined, 'build');
  for (const slot of slots) expect(await readFile(join(saves, slot), 'utf8')).toBe(slot + 'A');
  const undo = (await listSaveMarkers(dest))[0]!;
  expect(undo).toMatchObject({ undo: true, build: 'build', bytes: 9 });
  await restoreSaveTree(root, 'Saves', dest, markerManifest(dest, undo.id));
  for (const slot of slots) expect(await readFile(join(saves, slot), 'utf8')).toBe(slot + 'B');
  for (const folder of ['', 'deep']) expect(await readFile(join(saves, folder, 'steam_autocloud.vdf'), 'utf8')).toBe('markerB');
});

it('does not discard an external write that happens after the safety copy', async () => {
  const dest = join(root, 'backups'), path = join(root, 'Saves', 'slot');
  await mkdir(join(root, 'Saves'));
  await writeFile(path, 'A');
  await snapshotSaveTree(root, 'Saves', dest);
  let checks = 0;
  const target = markerManifest(dest, (await listSaveMarkers(dest))[0]!.id);
  await expect(restoreSaveTree(root, 'Saves', dest, target, async () => {
    if (++checks === 3) await writeFile(path, 'active');
  })).rejects.toThrow('mudou');
  expect(await readFile(path, 'utf8')).toBe('active');
});

it.each([true, false])('keeps host progress and recovers the guest after restart (existing %s)', async (exists) => {
  const file = 'save.sav', dest = join(root, 'guest-copies');
  for (const role of ['host', 'guest']) await mkdir(join(root, role));
  const player = join(root, 'guest', file);
  if (exists) await writeFile(player, 'guest-start');
  const guest = await protectGuest(root, 'guest', file, dest);
  const marker = new GameMarker(root);
  marker.start({ slug: 'fixture', pid: 10, build: 'a'.repeat(64), backup: false, guest });
  await writeFile(player, 'shared-session');
  await writeFile(join(root, 'host', file), 'host-checkpoint');
  const stored = await new GameMarker(root).load();
  const check = () => finishGuest(root, 'guest', file, dest, stored!.guest!, async () => {});
  expect(await check()).toBe(true);
  expect(await check()).toBe(false);
  if (exists) expect(await readFile(player, 'utf8')).toBe('guest-start');
  else expect(await readdir(join(root, 'guest'))).toEqual([]);
  expect(await readFile(join(root, 'host', file), 'utf8')).toBe('host-checkpoint');
  expect(progressContract('unknown', {})).toMatchObject({ guest: 'unknown', hostOnlyValidated: false });
});

it.each(['true','false'])('round trips per-player scaling %s independently of local HUD and rule defaults', async scale => {
  const recipe = recipeSchema.parse(JSON.parse(await readFile(new URL('../../../games/can-em-all/authoring.json', import.meta.url),'utf8')));
  for (const prefix of ['', '[Rules]\nRespawnSeconds = 15\nReadyPolicy = Majority\nReadyTimeoutSeconds = 45\n']) {
    const cfg = prefix + '[Balance]\nWorkloadExponent = 1.20\nPerfCap = 500\nPaceMode = Free\nScaleConveyor = true\nScaleWithPlayers = ' + scale + '\n[HUD]\nColor = lime\n';
    const rules = shareSettings(recipe, Buffer.from(cfg));
    expect(rules).toHaveLength(10);
    const edited = settingsFromInvite(recipe,rules);
    expect(edited.preview).not.toContain('lime');
    expect(sessionRules(edited.preview,true)).toEqual(sessionRules(cfg,true));
  }
});

it('removes session proofs and every invitation format from diagnostics',()=>{
  const result = sanitizeDiagnostic('TDM1.secretX STR1.secretY TMOD1.secretZ TANDEM_SESSION_PROOF=key.secret 192.168.1.1');
  expect(result).not.toMatch(/secret|192|TDM|STR1|TMOD|key/);
});

it('only retires intact auto snapshots after explicit selection', async()=>{
  const backups = join(root,'copies');
  await mkdir(join(root,'Saves'));
  await writeFile(join(root,'Saves','slot'),'fixture');
  for (const kind of ['manual','undo','auto'] as const) {
    await snapshotSaveTree(root,'Saves',backups, 'Após a sessão',{kind});
  }
  const first = new Set(await readdir(backups));
  for (let i=0;i<12;i++) await snapshotSaveTree(root,'Saves',backups,'Após a sessão',{kind:'auto'});
  const retired:string[] = [];
  const trash = async (path:string) => {retired.push(path);};
  expect(await retireAutomatic(backups, 0, trash)).toBe(0);
  expect(await retireAutomatic(backups, 10, trash)).toBe(3);
  for(const path of retired) expect(JSON.parse(await readFile(join(path,'manifest.json'),'utf8')).kind).toBe('auto');
  expect(first.size).toBe(3);
});
