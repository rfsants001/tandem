// Executed beside the freshly bundled runtime in an isolated test directory.
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { start } = require('./campaign.cjs');
const mod = JSON.parse(fs.readFileSync(path.join(__dirname, 'campaign.tandemcampaign'), 'utf8'));
const { bindings, startDelayMs } = mod.rules;
const action = (op, id, value) => ({ event: bindings.find(b => b.op === op).event, id, ...(value ? { value } : {}) });
let now = 0;
let outbound;
const common = {
  build: mod.build, run: 'fixture-1', hostTimeMs: () => now, send: packet => { outbound = packet; },
  supports: (name, op) => bindings.some(b => b.event === name && b.op === op),
};

function runGuest() {
  let applied;
  let isolated = false;
  const guest = start({
    ...common, role: 'guest', isolateGuest: () => { isolated = true; return true; },
    reconcile(frame) { assert.ok(isolated); applied = frame; return true; },
    persist() { throw Error('Guest attempted to save'); },
  });
  process.on('message', ({ command, input, time }) => {
    now = time;
    outbound = null;
    let result;
    if (command === 'frame') result = guest.receive(input);
    else if (command === 'event') result = guest.event(input);
    else if (command === 'ready') result = guest.ready(input);
    else if (command === 'cue') result = guest.cue(input);
    else throw Error('Unknown command');
    process.send({ result, outbound, applied });
  });
  process.on('disconnect', () => process.exit(0));
}

async function runHost() {
  const peer = fork(__filename, ['guest'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  const timeout = setTimeout(() => { peer.kill(); throw Error('Peer timeout'); }, 12000);
  const request = async (command, input) => {
    const next = once(peer, 'message');
    peer.send({ command, input, time: now });
    return (await next)[0];
  };
  const dir = fs.mkdtempSync(path.join(__dirname, 'session-'));
  const savePath = path.join(dir, 'host.json');
  const guestPath = path.join(dir, 'guest.json');
  fs.writeFileSync(guestPath, 'untouched');
  let saves = 0;
  const bridge = {
    ...common, role: 'host', scene: 'first', authorize: () => true, reconcile: () => true,
    persist(save) {
      saves++;
      fs.writeFileSync(savePath, JSON.stringify(save));
      return true;
    },
  };
  try {
    const host = start(bridge);
    async function replicate() {
      host.broadcast();
      const packet = outbound;
      const copy = await request('frame', packet);
      assert.equal(copy.result, true);
      assert.deepEqual(copy.applied, packet);
      assert.equal((await request('frame', packet)).result, false);
      return packet;
    }
    async function barrier() {
      const f = await replicate();
      assert.equal(f.waiting, true);
      assert.equal(host.ready(f.seq), true);
      const ack = await request('ready', f.seq);
      assert.equal(host.receive(ack.outbound), true);
      assert.equal(host.receive(ack.outbound), false);
      assert.equal((await replicate()).waiting, false);
    }
    await barrier();
    assert.ok(host.event(action('spawn', 'sample')));
    await replicate();
    const guest = await request('event', action('collect', 'sample'));
    assert.ok(host.receive(guest.outbound));
    assert.equal(host.receive(guest.outbound), false);
    assert.equal(host.event(action('collect', 'sample')), false);
    assert.equal(host.event(action('spawn', 'sample')), false);
    assert.ok(host.event(action('reward', 'unique')));
    assert.equal(host.event(action('reward', 'unique')), false);
    const world = await replicate();
    assert.equal(world.state.facts.length, 3);
    assert.ok(host.event(action('travel', 'gate', 'second')));
    await barrier();
    assert.ok(host.event(action('cinematic', 'movie')));
    await barrier();
    now = startDelayMs - 1;
    assert.equal((await request('cue', 0)).result.play, false);
    now += 851;
    assert.deepEqual((await request('cue', 0)).result, host.cue(0));
    assert.equal(host.cue(0).seekTo, 850);
    assert.ok(host.onDisconnect());
    now += 15000;
    await barrier();
    now += startDelayMs;
    assert.equal((await request('cue', 0)).result.seekTo, 850);
    assert.ok(host.control('end'));
    await barrier();
    assert.equal(host.event(action('cinematic', 'movie')), false);
    const checkpoint = action('checkpoint', 'slot');
    assert.equal((await request('event', checkpoint)).result, false);
    assert.ok(host.event(checkpoint));
    assert.equal(host.event(checkpoint), false);
    const final = await replicate();
    assert.equal(saves, 1);
    assert.equal(fs.readFileSync(guestPath, 'utf8'), 'untouched');
    const save = JSON.parse(fs.readFileSync(savePath, 'utf8'));
    const restored = start({ ...bridge, run: 'fixture-2', scene: 'second', save });
    restored.broadcast();
    assert.deepEqual(outbound.state, final.state);
    assert.equal(restored.receive(guest.outbound), false);
    console.log('Two processes agreed. One collection, one reward, one movie, one host write, guest unchanged.');
  } finally {
    clearTimeout(timeout);
    if (peer.connected) peer.disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[2] === 'guest') runGuest();
else runHost().catch(error => { console.error(error); process.exitCode = 1; });
