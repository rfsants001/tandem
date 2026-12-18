import { appendFile, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { Observation, observeSession } from '../src/online/session-log.js';

let root: string;
const logPath = 'logs/runtime.log';
const config = Observation.parse({
  flag: '--session-log=2',
  linePrefix: '[Info   :Fixture Runtime] [STATE] ',
  statePattern: "\\[STATE\\] role=(?<role>\\w+) transport=(?<transport>\\w+) players=(?<count>\\d+) peers=(?<roster>.{0,512}?) sent=\\d+ recv=\\d+",
  roles: { host: 'Host', client: 'Client', offline: 'Offline' },
  transport: 'Direct',
  maxPlayers: 4,
});
const line = (state: string) => config.linePrefix + state + '\n';
const online = line('role=Host transport=Direct players=2 peers=Host Fixture#0,Guest Fixture#1 sent=42 recv=52');
const offline = line('role=Offline transport=none players=1 peers= sent=0 recv=0');

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'tandem-session-')));
  await mkdir(join(root, 'logs'));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it('ignores an old session and recognizes only a newly reported party and its departure', async () => {
  const log = join(root, logPath);
  await writeFile(log, online);
  const observe = await observeSession(root, logPath, config, 'host');
  expect(await observe()).toEqual({ state: 'waiting' });
  await appendFile(log, 'unrelated output\n');
  expect(await observe()).toEqual({ state: 'waiting' });
  await appendFile(log, line('role=Host transport=Direct players=1 peers=Host Fixture#0 sent=0 recv=0'));
  expect(await observe()).toMatchObject({ state: 'hosting', count: 1 });
  await appendFile(log, online);
  expect(await observe()).toEqual({
    state: 'connected', count: 2, players: [{ slot: 0, name: 'Host Fixture' }, { slot: 1, name: 'Guest Fixture' }],
  });
  await appendFile(log, offline);
  expect(await observe()).toEqual({ state: 'left' });
});

it('handles rewritten logs and expires a report while unrelated lines continue', async () => {
  const log = join(root, logPath);
  await writeFile(log, 'old startup output\n' + offline);
  const observe = await observeSession(root, logPath, config, 'host');
  await writeFile(log, 'new startup output\n' + online);
  expect(await observe()).toMatchObject({ state: 'connected', count: 2 });
  await appendFile(log, 'unrelated output\n');
  expect(await observe(Date.now() + 13_000)).toEqual({ state: 'stale' });
});

it('requires the selected role and transport and does not expose duplicate roster identities', async () => {
  const log = join(root, logPath);
  const observe = await observeSession(root, logPath, config, 'client');
  await appendFile(log, online);
  expect(await observe()).toEqual({ state: 'waiting' });
  await appendFile(log, line('role=Client transport=Steam players=2 peers=A#0,B#1 sent=0 recv=0'));
  expect(await observe()).toEqual({ state: 'waiting' });
  await appendFile(log, line('role=Client transport=Direct players=2 peers=A#0,B#0 sent=0 recv=0'));
  expect(await observe()).toEqual({ state: 'connected', count: 2, players: [] });
});

it('refuses to follow a log outside the selected game', async () => {
  const game = join(root, 'game');
  await mkdir(game);
  await symlink(join(root, 'logs'), join(game, 'logs'), 'junction');
  await writeFile(join(root, logPath), online);
  await expect(observeSession(game, logPath, config, 'host')).rejects.toThrow('fora da pasta');
});

it('expires startup waiting and reads available network counters without inventing RTT', async () => {
  const log = join(root, logPath);
  const observe = await observeSession(root, logPath, config, 'host');
  expect(await observe(Date.now() + 301_000)).toEqual({ state: 'startup-timeout' });
  const counters = ' | net: transport=Direct sendFail=3 backlog=17 stalls=2';
  await writeFile(log, online.trimEnd() + counters + '\n');
  expect(await observe()).toMatchObject({ state: 'connected', network: { backlog: 17, stalls: 2, sendFailures: 3 } });
  expect(await observe()).not.toHaveProperty('network.rttMs');
  await appendFile(log, online.trimEnd() + counters + ' rttMs=41 | flow: state=Running | Debug: frameMs avg=16,3 max=79\n');
  expect(await observe()).toMatchObject({ state: 'connected', network: { rttMs: 41, framePeakMs: 79 } });
});

it('suppresses movement proof when scenes differ and supports earlier movement probes', async () => {
  const log = join(root, logPath);
  const observe = await observeSession(root, logPath, { ...config, checksMovement: true }, 'host');
  const report = (proof: string) => online.trimEnd() + ' | proof: ' + proof + '\n';
  await writeFile(log, report('movementRx=1 scene=different'));
  expect(await observe()).toMatchObject({ state: 'connected', movementObserved: false, scene: 'different' });
  await appendFile(log, report('movementRx=1 scene=same'));
  expect(await observe()).toMatchObject({ movementObserved: true, scene: 'same' });
  await appendFile(log, report('movementRx=1 scene=same world=paused save=isolated access=closed'));
  expect(await observe()).toMatchObject({ state: 'connected', world: 'paused', save: 'isolated', revoked: true });
  await appendFile(log, report('movementRx=1'));
  expect(await observe()).toMatchObject({ movementObserved: true });
  expect(await observe()).not.toHaveProperty('scene');
});

it('keeps movement proof alongside measured network and action timings', async () => {
  const observe = await observeSession(root, logPath, { ...config, checksMovement: true }, 'host');
  await writeFile(join(root, logPath), online.trimEnd()
    + ' | net: stalls=0 sendFail=0 rttMs=5 rttP95Ms=7 jitterMs=2 jitterP95Ms=4 actionMs=60 actionP95Ms=95 | proof: movementRx=1 scene=same\n');
  expect(await observe()).toMatchObject({ movementObserved: true, scene: 'same',
    network: { stalls: 0, rttMs: 5, rttP95Ms: 7, jitterP95Ms: 4, actionMs: 60, actionP95Ms: 95 } });
});
