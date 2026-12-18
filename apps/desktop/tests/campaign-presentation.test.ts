import { expect, it, vi } from 'vitest';
import { connectNative } from '../src/campaign/native-session.js';
import { channels, hash, type NativeTable } from '../src/campaign/native-map.js';
import type { Frame } from '../src/campaign/runtime.js';

function setup(skip?: string) {
  const table: NativeTable = {
    build: hash('build'), schema: 'tandem.native/1', machine: 'x86', fingerprint: hash('surface'),
    engine: 'Test', modules: [{ name: 'SDK', digest: hash('mod') }], sampleHz: 60, bufferMs: 50,
    routes: channels.map((op,i) => ({ op, module: 1, index: i+1, symbol: 'Sample.' + op })).filter(r => r.op !== skip),
  };
  let now = 0;
  const hostFrames: Frame[] = [], requests: unknown[] = [];
  const poses: unknown[] = [], returns: unknown[] = [];
  const hostDraw = vi.fn(), guestDraw = vi.fn();
  const save = vi.fn(() => true);
  const common = {
    build: table.build, fingerprint: table.fingerprint, engine: table.engine, machine: table.machine, run:'test-1',
    supports: () => true, supportsRoute: () => true, suppressLocalEffects: () => true, hostTimeMs: () => now,
    resolves: (_kind: string, id: string) => id !== 'unavailable', reconcile: () => true,
  };
  const owner = {
    ...common, role: 'host' as const, scene: 'first', authorize: () => true, persist: save,
    display: hostDraw, sendVisual: (p: unknown) => poses.push(p), send: (p: unknown) => hostFrames.push(p as Frame),
  };
  const peer = {
    ...common, role: 'guest' as const, isolateGuest: () => true,
    display: guestDraw, sendVisual: (p: unknown) => returns.push(p), send: (p: unknown) => requests.push(p),
  };
  const host = connectNative(table, owner);
  const guest = connectNative(table, peer);
  if (host.role !== 'host') throw Error('No host');
  host.broadcast();
  function barrier() {
    const frame = hostFrames.at(-1)!;
    expect(frame.waiting).toBe(true);
    expect(guest.receive(frame)).toBe(true);
    expect(guest.ready(frame.seq)).toBe(true);
    expect(host.ready(frame.seq)).toBe(true);
    expect(host.receive(requests.pop())).toBe(true);
    expect(guest.receive(hostFrames.at(-1))).toBe(true);
  }
  barrier();
  const index = (op:string) => table.routes.find(r => r.op === op)!.index;
  return { host, guest, hostFrames, requests, poses, returns, hostDraw, guestDraw, barrier, save,
    clock: (t: number) => { now = t; }, index, table, peer, owner };
}

const sample = {
  x: 0, y: 1, z: 2, warp: 0, yaw: 179, pitch: 0, model:'scout', skin:'forest', left:'orb', right:'custom.item',
  movement:{ name:'run', started:0, duration:800, loop:true },
  action:{ name:'use', started:0, duration:300, loop:false },
  power:{ name:'pulse', started:0, duration:200, loop:false },
};

it('interpolates both players, holds each hand independently, seeks clips and expires effects without world writes', () => {
  const {host,guest,clock,poses,returns,hostFrames,requests,save} = setup();
  clock(100);
  expect(host.present(sample)).toBe(true);
  expect(guest.present({...sample, right:null, model:'other'})).toBe(true);
  expect(host.receiveVisual(returns[0])).toBe(true);
  expect(guest.receiveVisual(poses[0])).toBe(true);
  expect(guest.receiveVisual(poses[0])).toBe(false);
  expect(host.receiveVisual(poses[0])).toBe(false);
  clock(120);
  host.present({...sample, x:2, yaw:-179, left:null, right:'new'});
  guest.receiveVisual(poses[1]);
  clock(160);
  expect(guest.draw()).toMatchObject({x:1, yaw:180, left:'orb', right:'custom.item', action:{name:'use'},power:{name:'pulse'}});
  expect(host.draw()).toMatchObject({model:'other',right:null});
  clock(170);
  expect(guest.draw()).toMatchObject({x:2, left:null, right:'new', movement:{progress:0.15}});
  clock(420);
  expect(guest.draw()).toMatchObject({power:null,action:null});
  clock(900);
  expect(guest.draw()).toBeNull();
  expect(host.draw()).toBeNull();
  expect(save).not.toHaveBeenCalled();
  expect(requests).toHaveLength(0);
  expect(hostFrames.at(-1)!.state.facts).toEqual([]);
});

it('hides peers in movies, during travel and on disconnect, rejecting earlier scenes, unknown assets and role spoofing', () => {
  const {host,guest,clock,poses,index,barrier,guestDraw,hostFrames}=setup();
  clock(30);
  expect(host.present({...sample,left:'unavailable'})).toBe(false);
  host.present(sample);
  guest.receiveVisual(poses[0]);
  guest.draw();
  expect(host.observe(1,index('cinematic'),{id:'start'})).toBe(true);
  clock(50);
  barrier();
  expect(guestDraw).toHaveBeenLastCalledWith(null);
  expect(guest.present(sample)).toBe(false);
  expect(host.present(sample)).toBe(false);
  expect(guest.draw()).toBeNull();
  clock(700);
  if (host.role !== 'host') throw Error('host');
  expect(host.control('end')).toBe(true);
  barrier();
  expect(guest.receiveVisual(poses[0])).toBe(false);
  expect(host.observe(1,index('travel'),{id:'gate',value:'second'})).toBe(true);
  barrier();
  expect(hostFrames.at(-1)!.state.scene).toBe('second');
  clock(800);
  host.present(sample);
  const valid = poses.at(-1) as Record<string, unknown>;
  for(const patch of [{time:10000},{generation:0},{scene:'wrong'},{actor:'guest'},{run:'other'},
    {body:{...sample, right:'unavailable'}},{body:{...sample,model:'../bad'}},{body:{...sample,x:Infinity}},
    {body:{...sample,grant:true}},{revision:hash('wrong')}]) expect(guest.receiveVisual({...valid,...patch})).toBe(false);
  expect(guest.receiveVisual(valid)).toBe(true);
  expect(guest.draw()).not.toBeNull();
  guest.onDisconnect();
  expect(guest.draw()).toBeNull();
  expect(guest.receiveVisual(valid)).toBe(false);
});

it('resists packet jitter, loss and reordering without rewinding, then snaps on teleport', () => {
  const {host,guest,clock,poses} = setup();
  let last = -1;
  for (let i=0;i<300;i++){
    const time = 500 + 20 * i;
    clock(time);
    expect(host.present({...sample,x:i/10})).toBe(true);
    clock(time + (i*13)%18);
    if (i%12!==1) expect(guest.receiveVisual(poses[i])).toBe(true);
    if (i>2) expect(guest.receiveVisual(poses[i-2])).toBe(false);
    const peer=guest.draw()!;
    expect(peer.x).toBeGreaterThanOrEqual(last);
    if (last >= 0) expect(peer.x-last).toBeLessThan(0.23);
    last=peer.x;
  }
  expect(guest.metrics()).toMatchObject({received:275,gaps:25,dropped:297});
  expect(guest.metrics().bufferMs).toBeLessThanOrEqual(90);
  clock(6550);
  host.present({...sample,warp:1,x:888});
  guest.receiveVisual(poses.at(-1));
  expect(guest.draw()?.x).toBe(888);
});

it('freezes guest actions and rejects delayed pre-reconnect visuals even on the same tick', () => {
  const {host,guest,clock,index,hostFrames,requests,poses,barrier,save} = setup();
  if (host.role !== 'host') throw Error('host');
  clock(20);
  expect(host.present(sample)).toBe(true);
  expect(host.observe(1,index('spawn'),{id:'item'})).toBe(true);
  const late = hostFrames.at(-1)!;
  expect(guest.onDisconnect()).toBe(true);
  expect(guest.receive(late)).toBe(false);
  expect(guest.observe(1,index('collect'),{id:'item'})).toBe(false);
  expect(guest.present(sample)).toBe(false);
  expect(requests).toHaveLength(0);
  expect(host.onDisconnect()).toBe(true);
  host.broadcast();
  barrier();
  expect(guest.receiveVisual(poses[0])).toBe(false);
  expect(host.present(sample)).toBe(true);
  expect(guest.receiveVisual(poses[1])).toBe(true);
  expect(guest.draw()?.right).toBe('custom.item');
  expect(guest.observe(1,index('collect'),{id:'item'})).toBe(true);
  expect(host.receive(requests[0])).toBe(true);
  expect(host.receive(requests[0])).toBe(false);
  expect(host.observe(1,index('checkpoint'),{id:'../bad'})).toBe(false);
  expect(save).not.toHaveBeenCalled();
});

it('requires supported live callbacks, full coverage, the same build and guest isolation', () => {
  expect(() => setup('checkpoint')).toThrow('checkpoint');
  const {table,peer}=setup();
  for (const patch of [{machine:'x64'}, {build:hash('another')}, {engine:'Another'}, {fingerprint:hash('old')},
    {supportsRoute:()=>false},{isolateGuest:()=>false},{suppressLocalEffects:()=>false}]) {
    expect(()=>connectNative(table,{...peer,...patch})).toThrow();
  }
});

it('keeps guest collection proposals distinct from animation events and writes a checkpoint only once on the host', () => {
  const {host,guest,hostFrames,requests,index,save}=setup();
  expect(host.observe(1,index('spawn'),{id:'p1'})).toBe(true);
  guest.receive(hostFrames.at(-1));
  expect(guest.observe(1,index('collect'),{id:'p1'})).toBe(true);
  expect(host.receive(requests[0])).toBe(true);
  expect(host.receive(requests[0])).toBe(false);
  expect(host.observe(1,index('collect'),{id:'p1'})).toBe(false);
  expect(host.observe(1,index('action'),{id:'p1'})).toBe(false);
  expect(guest.observe(1,index('checkpoint'),{id:'slot'})).toBe(false);
  expect(host.observe(1,index('checkpoint'),{id:'slot'})).toBe(true);
  expect(host.observe(1,index('checkpoint'),{id:'slot'})).toBe(false);
  expect(guest.receive(hostFrames.at(-1))).toBe(true);
  expect(guest.evidence().world).toEqual(host.evidence().world);
  expect(guest.evidence().world?.total).toMatchObject({spawn:1, collect:1});
  expect(guest.synchronize(0)).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
});
