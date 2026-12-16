import { describe, expect, it, vi } from 'vitest';
import { operations, readMod } from '../src/campaign/rules.js';
import { createGuest, createHost } from '../src/campaign/runtime.js';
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
  const engine = { reconcile: vi.fn(() => true), authorize: vi.fn(() => true), persist: vi.fn(() => true) };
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
