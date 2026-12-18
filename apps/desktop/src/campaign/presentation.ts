import { z } from 'zod';
import { key, digest } from './rules.js';
import type { Frame } from './runtime.js';

const mark = z.int().nonnegative();
const coordinate = z.number().min(-1e7).max(1e7);
const clip = z.strictObject({ name: key, started: mark, duration: z.int().min(1).max(120000), loop: z.boolean() });
const body = z.strictObject({
  x: coordinate, y: coordinate, z: coordinate,
  yaw: z.number().min(-360).max(360), pitch: z.number().min(-90).max(90),
  model: key, skin: key.nullable(), left: key.nullable(), right: key.nullable(),
  movement: clip, action: clip.nullable(), power: clip.nullable(),
  // The adapter increments this for explicit teleports. Positions are in meters.
  warp: mark,
});
type Body = z.infer<typeof body>;
const packet = z.strictObject({
  kind: z.literal('tandem.presentation/1'), actor: z.enum(['host', 'guest']),
  revision: digest, run: key, generation: mark, scene: key, seq: mark, serial: mark, time: mark, body,
});
type Packet = z.infer<typeof packet>;
type Clip = z.infer<typeof clip>;
type AssetKind = 'model' | 'skin' | 'item' | 'animation' | 'effect';
function sample(c: Clip | null, at: number) {
  if (!c || c.started > at) return null;
  const elapsed = at - c.started;
  if (!c.loop && elapsed >= c.duration) return null;
  return { name: c.name, started: c.started, progress: (elapsed % c.duration) / c.duration, loop: c.loop };
}
function interpolate(a: Packet, b: Packet, at: number) {
  const from = a.body, to = b.body;
  const t = b.time > a.time ? Math.min(1, Math.max(0, (at - a.time) / (b.time - a.time))) : 0;
  const mix = (x: number, y: number) => x + t * (y - x);
  const yaw = from.yaw + (((to.yaw - from.yaw + 900) % 360) - 180) * t;
  return {
    x: mix(from.x,to.x), y: mix(from.y,to.y), z: mix(from.z,to.z), yaw, pitch: mix(from.pitch,to.pitch),
    model: from.model, skin: from.skin, left: from.left, right: from.right,
    movement: sample(from.movement, at), action: sample(from.action, at), power: sample(from.power, at),
  };
}
export interface VisualBridge {
  // Must resolve only local, already authorized assets. The transport never sends meshes or paths.
  resolves(kind: AssetKind, id: string): boolean;
  // A single non-interactive peer, keyed by actor. Seek clips by progress; never fire gameplay events.
  display(peer: ReturnType<typeof interpolate> | null): void;
  sendVisual(data: unknown): void;
  hostTimeMs(): number;
  role: 'guest' | 'host';
  run: string;
}

export function presentation(bridge: VisualBridge, revision: string, sampleHz: number, bufferMs: number) {
  const frames: Packet[] = [];
  let scene = '';
  let generation = -1;
  let enabled = false;
  let epoch = -1;
  let seq = -1;
  let minSeq = 0;
  let serial = 0;
  let lastSent = -Infinity;
  let playhead = 0;
  let visible = false;
  let newest: Packet | undefined;
  let received = 0, gaps = 0, dropped = 0, jitter = 0, transit = 0;
  let delay = bufferMs;
  const clock = () => mark.parse(bridge.hostTimeMs());
  function hide() {
    if (visible) bridge.display(null);
    visible = false;
  }
  function suspend() {
    enabled = false;
    frames.length = 0;
    newest = undefined;
    playhead = 0;
    delay = bufferMs;
    lastSent = -Infinity;
    jitter = 0;
    hide();
  }
  function allowed(value: Body) {
    const ok = (kind: AssetKind, id?: string | null) => !id || bridge.resolves(kind, id) === true;
    return ok('model', value.model) && ok('skin', value.skin) && ok('item', value.left) && ok('item', value.right)
      && ok('animation', value.movement.name) && ok('animation', value.action?.name) && ok('effect', value.power?.name);
  }
  return {
    advance(sequence: number) { if (enabled && sequence === seq + 1) seq = sequence; },
    transition(f: Frame) {
      seq = f.seq;
      if (f.waiting || f.movie) {
        // Pre-barrier poses can arrive after resume, even in the same clock tick.
        minSeq = seq + 1;
        suspend();
        return;
      }
      if (enabled && f.state.scene === scene && f.state.generation === generation) return;
      suspend();
      scene = f.state.scene;
      generation = f.state.generation;
      epoch = clock();
      enabled = true;
    },
    suspend,
    publish(input: Body) {
      if (!enabled) return false;
      const time = clock();
      if (time - lastSent < Math.floor(1000 / sampleHz)) return false;
      const value = body.safeParse(input);
      if (!value.success || !allowed(value.data)) return false;
      const message: Packet = { kind: 'tandem.presentation/1', actor: bridge.role, run: bridge.run, revision,
        generation, scene, seq, serial: ++serial, time, body: value.data };
      lastSent = time;
      bridge.sendVisual(message);
      return true;
    },
    receive(payload: unknown) {
      if (!enabled) return false;
      const result = packet.safeParse(payload);
      if (!result.success) return false;
      const p = result.data;
      const now = clock();
      const elapsed = now - p.time;
      if (p.actor === bridge.role || p.revision !== revision || p.run !== bridge.run || p.generation !== generation
        || p.scene !== scene || p.seq < minSeq || p.time < epoch || elapsed < -30 || elapsed > 600
        || (newest && (p.serial <= newest.serial || p.time <= newest.time))
        || [p.body.movement, p.body.action, p.body.power].some(c => c && c.started > p.time)
        || !allowed(p.body)) {
        dropped++;
        return false;
      }
      if (newest) {
        gaps += Math.min(1000, p.serial - newest.serial - 1);
        jitter += (Math.abs(elapsed - transit) - jitter) / 16;
        const prev = newest.body;
        const b = p.body;
        if (b.warp !== prev.warp || p.time - newest.time > 300 ||
          Math.hypot(b.x - prev.x, b.y - prev.y, b.z - prev.z) > 12) {
          frames.length = 0;
          playhead = 0;
        }
      }
      transit = elapsed;
      // Follow measured jitter gradually. Never wind back a character while increasing the buffer.
      const goal = Math.min(230, Math.max(bufferMs, transit + 1000 / sampleHz + 2 * jitter));
      delay += Math.max(-1, Math.min(5, goal - delay));
      newest = p;
      frames.push(p);
      while (frames.length > 32) frames.shift();
      received++;
      return true;
    },
    draw() {
      const now = clock();
      if (!enabled || !newest || now - newest.time > 550 || !frames.length) { hide(); return null; }
      playhead = Math.max(playhead, now - delay);
      while (frames.length > 1 && frames[1]!.time <= playhead) frames.shift();
      const left = frames[0]!;
      const right = frames[1] ?? left;
      const peer = interpolate(left, right, Math.max(left.time, playhead));
      bridge.display(peer);
      visible = true;
      return peer;
    },
    metrics: () => ({ received, dropped, gaps, jitterMs: Math.round(jitter), bufferMs: Math.round(delay),
      ageMs: newest ? clock() - newest.time : null }),
  };
}
