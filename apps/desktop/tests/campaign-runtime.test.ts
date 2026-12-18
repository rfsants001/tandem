import { describe, expect, it, vi } from 'vitest';
import { operations, readMod } from '../src/campaign/rules.js';
import { createGuest, createHost, encodeCheckpoint, decodeCheckpoint, type Checkpoint } from '../src/campaign/runtime.js';
import { rehearse } from '../src/campaign/rehearsal.js';

const connection = { build: 'a'.repeat(64), revision: 'b'.repeat(64), run: 'session-a' };
const mod = readMod({
  schema: 'tandem.campaign/1', build: connection.build,
  rules: {
    bindings: operations.map(op => ({ event: 'game.' + op, op })),
    guestChoice: false, startDelayMs: 350, maxDriftMs: 100,
  },
});
function pair() {
  const engine = { reconcile: vi.fn(() => true), authorize: vi.fn(() => true), persist: vi.fn<(save: Checkpoint) => boolean>(() => true) };
  const host = createHost(mod, connection, engine, 'one');
  const guest = createGuest(mod, connection, { isolateGuest: () => true, reconcile: () => true });
  function start(now: number) {
    const f = host.snapshot();
    expect(guest.receive(f)).toBe(true);
    expect(host.remoteReady(guest.acknowledge(f.seq), now)).toBe(true);
    expect(host.localReady(f.seq, now)).toBe(true);
    expect(guest.receive(host.snapshot())).toBe(true);
  }
  start(0);
  return { host, guest, engine, start };
}

describe('campaign protocol', () => {
  it('runs a two-peer rehearsal with an actual JSON round trip', () => {
    expect(rehearse(mod, connection.revision)).toHaveLength(3);
  });
  it('accepts one winner across peer races and retransmissions, including different event names', () => {
    const { host, guest } = pair();
    for (let i = 0; i < 40; i++) {
      const id = 'instance-' + i;
      expect(host.local({ event: 'game.spawn', id })).toBe(true);
      guest.receive(host.snapshot());
      const event = { event: 'game.collect', id };
      const request = guest.request(event);
      const first = i % 2 ? host.local(event) : host.remote(request);
      expect(first).toBe(true);
      expect(host.remote(request)).toBe(false);
      expect(host.local({ event: 'game.defeat', id })).toBe(false);
      expect(host.local(event)).toBe(false);
      expect(host.local({ event: 'game.spawn', id })).toBe(false);
    }
    expect(host.snapshot().state.facts.filter(f => f.kind === 'collect')).toHaveLength(40);
  });
  it('blocks guest saves even with a well-formed message and aborts when isolation fails', () => {
    expect(() => createGuest(mod, connection, { isolateGuest: () => false, reconcile: () => true })).toThrow();
    const { host, guest, engine } = pair();
    for (const op of ['checkpoint', 'reward', 'spawn', 'cinematic', 'travel', 'choice']) {
      const action = { event: 'game.' + op, id: 'key', ...(['travel', 'choice'].includes(op) ? { value: 'x' } : {}) };
      expect(guest.request(action)).toBeNull();
      expect(host.remote({ run: connection.run, revision: connection.revision, seq: host.snapshot().seq, action })).toBe(false);
    }
    expect(engine.persist).not.toHaveBeenCalled();
  });
  it('waits for both sides on pause/resume/skip and rejects stale readiness', () => {
    const { host, guest, start } = pair();
    host.local({ event: 'game.cinematic', id: 'intro' });
    start(100);
    expect(host.control('pause', 1050)).toBe(true);
    expect(host.cue(4000, 0)).toMatchObject({ play: false, seekTo: 600 });
    expect(host.control('resume', 5000)).toBe(true);
    const old = host.snapshot();
    guest.receive(old);
    const stale = guest.acknowledge(old.seq);
    host.disconnect(5200);
    expect(host.remoteReady(stale, 5300)).toBe(false);
    start(6000);
    expect(host.cue(6350, 650)).toMatchObject({ play: true, seekTo: null });
    expect(host.control('skip', 6500)).toBe(true);
    expect(host.local({ event: 'game.checkpoint', id: 'one' })).toBe(false);
    start(6600);
    expect(guest.receive(old)).toBe(false);
    expect(guest.cue(6700, 0)).toBeNull();
    expect(host.local({ event: 'game.cinematic', id: 'intro' })).toBe(false);
  });
  it('freezes both movie clocks on link loss until the new barrier is acknowledged', () => {
    const { host, guest, start } = pair();
    expect(host.local({ event: 'game.cinematic', id: 'intro' })).toBe(true);
    start(100);
    expect(guest.cue(1100, 0)).toMatchObject({ play: true, seekTo: 650 });
    expect(guest.disconnect(1100)).toBe(true);
    expect(guest.cue(3000, 0)).toBeNull();
    expect(host.disconnect(1150)).toBe(true);
    const next = host.snapshot();
    expect(guest.receive(next)).toBe(true);
    expect(guest.acknowledge(next.seq - 1)).toBeNull();
    expect(host.localReady(next.seq, 3000)).toBe(true);
    expect(host.remoteReady(guest.acknowledge(next.seq), 3000)).toBe(true);
    expect(guest.receive(host.snapshot())).toBe(true);
    expect(guest.cue(3300, 0)).toMatchObject({ play: false, seekTo: 700 });
    expect(guest.cue(3500, 0)).toEqual(host.cue(3500, 0));
  });
  it('keeps guest writes blocked when the engine rejects pause and refuses an old acknowledgement', () => {
    const { host } = pair();
    const reconcile = vi.fn(() => true);
    const guest = createGuest(mod, connection, { isolateGuest: () => true, reconcile });
    expect(guest.receive(host.snapshot())).toBe(true);
    reconcile.mockReturnValueOnce(false);
    expect(guest.disconnect(500)).toBe(false);
    expect(guest.request({ event:'game.objective', id:'x' })).toBeNull();
    expect(host.disconnect(600)).toBe(true);
    expect(guest.receive(host.snapshot())).toBe(true);
    expect(guest.disconnect(700)).toBe(true);
    expect(guest.acknowledge(host.snapshot().seq)).toBeNull();
  });
  it('fails closed while disconnect cannot pause the engine and requires a fresh load barrier', () => {
    const { host, guest, start, engine } = pair();
    const action = { event: 'game.objective', id: 'step' };
    const queued = guest.request(action);
    engine.reconcile.mockReturnValueOnce(false);
    expect(host.disconnect(1)).toBe(false);
    expect(host.local(action)).toBe(false);
    expect(host.remote(queued)).toBe(false);
    expect(host.local({ event: 'game.checkpoint', id: 'save' })).toBe(false);
    expect(host.disconnect(2)).toBe(true);
    expect(host.remote(queued)).toBe(false);
    start(5);
    expect(host.local(action)).toBe(true);
  });
  it('rejects ledger rewrites, duplicate facts, contradictory outcomes and invalid travel on restore', () => {
    const { host, guest, engine } = pair();
    host.local({ event: 'game.spawn', id: 'item' });
    const current = host.snapshot();
    expect(guest.receive(current)).toBe(true);
    const next = { ...current, seq: current.seq + 1 };
    const item = { kind: 'spawn', id: 'item' } as const;
    for (const state of [
      { ...current.state, facts: [item, item] },
      { ...current.state, facts: [{ ...item, kind: 'collect' as const }] },
      { ...current.state, facts: [item, { ...item, kind: 'collect' as const }, { ...item, kind: 'defeat' as const }] },
      { ...current.state, generation: 1 },
      { ...current.state, generation: 1, facts: [item, { id: 'travel', kind: 'travel' as const, value: 'other' }] },
    ]) {
      expect(guest.receive({ ...next, state })).toBe(false);
      expect(() => createHost(mod, connection, engine, 'one', { revision: connection.revision, state })).toThrow();
    }
    expect(guest.receive({ ...next, state: { ...current.state, facts: [] } })).toBe(false);
    expect(guest.receive(null)).toBe(false);
    host.local({ event: 'game.collect', id: 'item' });
    expect(guest.receive(host.snapshot())).toBe(true);
  });
  it('persists each checkpoint request once, including after reload, then permits later progress', () => {
    const { host, engine } = pair();
    const checkpoint = { event: 'game.checkpoint', id: 'save' };
    expect(host.local(checkpoint)).toBe(true);
    expect(host.local(checkpoint)).toBe(false);
    const save = vi.mocked(engine.persist).mock.calls.at(0)![0];
    const restored = createHost(mod, { ...connection, run: 'new' }, engine, 'one', save);
    restored.localReady(0, 1);
    restored.remoteReady({ run: 'new', revision: connection.revision, seq: 0 }, 1);
    expect(restored.local(checkpoint)).toBe(false);
    expect(restored.local({ event: 'game.objective', id: 'next' })).toBe(true);
    expect(restored.local(checkpoint)).toBe(true);
    expect(engine.persist).toHaveBeenCalledTimes(2);
  });
  it('rejects foreign builds, sessions and revisions and checks host-side gameplay permission', () => {
    const { host, guest, engine } = pair();
    expect(() => createHost(mod, { ...connection, build: '0'.repeat(64) }, engine, 'one')).toThrow();
    const cmd = guest.request({ event: 'game.objective', id: 'q1' })!;
    expect(host.remote({ ...cmd, run: 'old' })).toBe(false);
    expect(host.remote({ ...cmd, revision: 'd'.repeat(64) })).toBe(false);
    expect(host.remote({ ...cmd, actor: 'host' })).toBe(false);
    engine.authorize.mockReturnValueOnce(false);
    expect(host.remote(cmd)).toBe(false);
    expect(host.snapshot().state.facts).toEqual([]);
    engine.reconcile.mockReturnValueOnce(false);
    expect(host.remote(cmd)).toBe(false);
    expect(host.remote(cmd)).toBe(true);
    const before = host.snapshot();
    engine.persist.mockReturnValueOnce(false);
    expect(host.local({ event: 'game.checkpoint', id: 'save' })).toBe(false);
    expect(host.snapshot()).toEqual(before);
  });
});

it('reconciles 100 races per action, a checkpoint and a missing delta without replaying effects', () => {
  let saved: Checkpoint | undefined;
  const bridge = { reconcile: () => true, authorize: () => true, reconcileDelta: () => true,
    persist: (c: Checkpoint) => { saved = c; return true; } };
  const host = createHost(mod, connection, bridge, 'one');
  const guest = createGuest(mod, connection, { ...bridge, isolateGuest: () => true });
  const sync = () => guest.receive(JSON.parse(JSON.stringify(host.update())));
  sync();
  host.localReady(0, 0);
  host.remoteReady(guest.acknowledge(0), 1);
  sync();
  for (const kind of ['collect', 'defeat', 'objective']) {
    for (let i = 0; i < 100; i++) {
      const id = kind + i;
      if (kind !== 'objective') {
        expect(host.local({event:'game.spawn', id})).toBe(true);
        expect(sync()).toBe(true);
      }
      const action = { event:'game.' + kind, id };
      const request = guest.request(action);
      expect(i % 2 === 1 ? host.remote(request) : host.local(action)).toBe(true);
      expect(host.remote(request)).toBe(false);
      expect(host.local(action)).toBe(false);
      expect(sync()).toBe(true);
      expect(sync()).toBe(false);
      expect(host.local({ event:'game.reward', id })).toBe(true);
      expect(host.local({ event:'game.reward', id })).toBe(false);
      expect(sync()).toBe(true);
    }
  }
  expect(guest.snapshot()).toEqual(host.snapshot());
  expect(guest.metrics()).toEqual(host.metrics());
  for (const peer of [host, guest]) {
    const facts = peer.snapshot()!.state.facts;
    expect(facts.filter(f => f.kind === 'reward')).toHaveLength(300);
    expect(facts.filter(f => f.owner === 'guest')).toHaveLength(150);
  }
  host.local({ event:'game.spawn', id:'lost' });
  host.local({ event:'game.collect', id:'lost' });
  expect(sync()).toBe(false);
  expect(guest.needsSnapshot()).toBe(true);
  expect(guest.request({event:'game.objective', id:'x'})).toBeNull();
  expect(guest.receive(host.snapshot())).toBe(true);
  expect(guest.snapshot()).toEqual(host.snapshot());
  expect(host.local({ event:'game.checkpoint', id:'slot' })).toBe(true);
  const compact = encodeCheckpoint(saved!);
  expect(compact.byteLength).toBeLessThan(JSON.stringify(saved).length);
  expect(() => decodeCheckpoint(compact.subarray(0, compact.length - 1))).toThrow();
  const restored = createHost(mod, connection, bridge, 'one', compact);
  expect(restored.snapshot().state).toEqual(guest.snapshot()!.state);
  restored.localReady(0, 1);
  restored.remoteReady({seq:0, revision:connection.revision, run:connection.run}, 1);
  expect(restored.local({event:'game.reward', id:'collect0'})).toBe(false);
});

it('bounds normal traffic after 10000 durable facts', () => {
  const bridge = { reconcile: () => true, authorize: () => true, reconcileDelta: () => true, persist: () => true };
  const host = createHost(mod, connection, bridge, 'one', { revision: connection.revision,
    state: { generation: 0, scene: 'one', facts: Array.from({ length: 10000 }, (_, i) => ({kind:'spawn', id:'x'+i})) } });
  const guest = createGuest(mod, connection, { ...bridge, isolateGuest: () => true });
  guest.receive(host.snapshot());
  host.localReady(0, 0);
  host.remoteReady(guest.acknowledge(0), 1);
  guest.receive(host.snapshot());
  const times: number[] = [], client: number[] = [];
  let max = 0;
  for (let i = 0; i < 120; i++) {
    const start = performance.now();
    const ok = host.local({ event: 'game.collect', id: 'x' + i });
    const encoded = JSON.stringify(host.update());
    const mid = performance.now();
    const received = guest.receive(JSON.parse(encoded));
    if (i >= 20) { client.push(performance.now()-mid); times.push(mid-start); }
    expect(ok && received).toBe(true);
    max = Math.max(max, Buffer.byteLength(encoded));
  }
  const p95 = (values: number[]) => values.sort((a,b)=>a-b)[94]!;
  console.log('campaign p95 host/guest ms and peak bytes', p95(times), p95(client), max);
  expect(p95(times)).toBeLessThan(8);
  expect(max).toBeLessThanOrEqual(4096);
  expect(guest.snapshot()).toEqual(host.snapshot());
});
