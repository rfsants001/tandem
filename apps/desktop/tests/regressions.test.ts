import { mkdtemp, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AiUsage } from '../src/authoring/ai-usage.js';
import { GameMarker } from '../src/online/session-guard.js';
import { skyrimPort, skyrimVersionForBuild } from '../src/online/skyrim-together.js';
import { sessionRules } from '../src/installer/transaction.js';
import { listSaveMarkers, snapshotSaveTree } from '../src/online/save-tree.js';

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
