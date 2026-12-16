import { z } from 'zod';
import { digest, intent, key, readMod, resolveEvent, type Intent, type Operation } from './rules.js';

const tick = z.int().nonnegative();
const fact = z.strictObject({
  kind: z.enum(['spawn', 'collect', 'defeat', 'objective', 'choice', 'reward', 'travel', 'cinematic']),
  id: key, value: key.optional(),
});
const progress = z.strictObject({
  scene: key, generation: tick, facts: z.array(fact).max(50000),
}).refine(({ scene, generation, facts }) => {
  const seen = new Set<string>();
  let moves = 0;
  let lastScene;
  for (const { kind, id, value } of facts) {
    if (seen.has(kind + ':' + id)) return false;
    if ((kind === 'choice' || kind === 'travel') !== (value !== undefined)) return false;
    if (kind === 'collect' || kind === 'defeat') {
      if (!seen.has('spawn:' + id) || seen.has('collect:' + id) || seen.has('defeat:' + id)) return false;
    }
    if (kind === 'travel') { moves++; lastScene = value; }
    seen.add(kind + ':' + id);
  }
  return generation === moves && (!moves || scene === lastScene);
}, 'Progresso de campanha inconsistente.');
const movie = z.strictObject({
  id: key, phase: z.enum(['loading', 'playing', 'paused', 'ending']),
  offset: tick, start: tick, skip: z.boolean(),
});
const frame = z.strictObject({
  run: key, revision: digest, seq: tick, state: progress,
  waiting: z.boolean(), movie: movie.nullable(),
}).refine(({ waiting, movie, state }) => {
  if (!movie) return true;
  if (!waiting && movie.phase !== 'playing' && movie.phase !== 'paused') return false;
  if ((waiting && movie.phase === 'playing') || (movie.skip && movie.phase !== 'ending')) return false;
  return !state.facts.some(f => f.kind === 'cinematic' && f.id === movie.id);
});
const checkpoint = z.strictObject({ revision: digest, state: progress, lastRequest: key.optional() });
const request = z.strictObject({
  run: key, revision: digest, seq: tick, action: intent,
});
export type Frame = z.infer<typeof frame>;
export type Checkpoint = z.infer<typeof checkpoint>;
type Movie = z.infer<typeof movie>;
type Actor = 'host' | 'guest';
type Resolved = NonNullable<ReturnType<typeof resolveEvent>>;
type Connection = { run: string; revision: string; build: string };

// Apply absolute state by persistent object ID. Never replay the full list as imperative rewards.
export interface CampaignBridge {
  // Reserve a private, disposable guest world before reading any remote data.
  isolateGuest(): boolean;
  reconcile(state: Frame): boolean;
}
export interface HostBridge extends Pick<CampaignBridge, 'reconcile'> {
  // The game checks ownership, range, progression, and the actual live scene.
  authorize(actor: Actor, event: Resolved): boolean;
  // Commit the game save and the matching ledger as a single host checkpoint.
  persist(save: Checkpoint): boolean;
}

function position(m: Movie, now: number) {
  return m.offset + (m.phase === 'playing' ? Math.max(0, now - m.start) : 0);
}

// Call on both peers with the transport's shared monotonic host clock.
export function movieCue(snapshot: Frame, hostTime: number, localPosition: number, maxDrift: number) {
  const m = snapshot.movie;
  if (!m) return null;
  const at = position(m, tick.parse(hostTime));
  return {
    id: m.id, phase: m.phase, skip: m.skip,
    play: m.phase === 'playing' && hostTime >= m.start,
    seekTo: Math.abs(at - tick.parse(localPosition)) > maxDrift ? at : null,
  };
}

function connect(raw: unknown, connection: Connection) {
  const mod = readMod(raw);
  key.parse(connection.run);
  digest.parse(connection.revision);
  if (mod.build !== connection.build) throw new Error('Build de campanha diferente.');
  return mod;
}
function accepts(f: Frame, c: Pick<Connection, 'run' | 'revision'>) {
  return f.run === c.run && f.revision === c.revision;
}
function guestAllowed(op: Operation, choice: boolean) {
  return op === 'collect' || op === 'defeat' || op === 'objective' || (op === 'choice' && choice);
}

export function createGuest(raw: unknown, connection: Connection, bridge: CampaignBridge) {
  const mod = connect(raw, connection);
  if (bridge.isolateGuest() !== true) throw new Error('Gravação local do convidado ainda ativa.');
  let current: Frame | undefined;
  let applying = false;
  let offline = false;
  let resumeSeq: number | undefined;
  return {
    disconnect(now: number) {
      offline = true;
      resumeSeq = undefined;
      if (applying) return false;
      if (!current) return true;
      // Freeze a private copy. Only a newer host load barrier can unlock this replica.
      const frozen = structuredClone(current);
      frozen.waiting = true;
      if (frozen.movie?.phase === 'playing') {
        frozen.movie.offset = position(frozen.movie, tick.parse(now));
        frozen.movie.phase = 'loading';
      }
      applying = true;
      try { return bridge.reconcile(frozen) === true; }
      finally { applying = false; }
    },
    receive(payload: unknown) {
      if (applying) return false;
      const result = frame.safeParse(payload);
      if (!result.success) return false;
      const next = result.data;
      if (offline && !next.waiting) return false;
      if (!accepts(next, connection) || (current && current.seq >= next.seq)) return false;
      // Progress within a session is append-only. A save reload requires a fresh run.
      if (current) {
        const old = current.state;
        if (old.generation === next.state.generation && old.scene !== next.state.scene) return false;
        if (old.facts.some(({ kind, id, value }, index) => {
          const row = next.state.facts[index];
          return !row || row.kind !== kind || row.id !== id || row.value !== value;
        })) return false;
      }
      applying = true;
      try {
        if (bridge.reconcile(structuredClone(next)) !== true) return false;
        current = next;
        if (offline) resumeSeq = next.seq;
        return true;
      } finally { applying = false; }
    },
    request(input: Intent) {
      if (applying || offline || !current || current.waiting || current.movie) return null;
      const action = resolveEvent(mod, input);
      if (!action || !guestAllowed(action.op, mod.rules.guestChoice)) return null;
      return { run: current.run, revision: current.revision, seq: current.seq, action: intent.parse(input) };
    },
    // Only acknowledge the exact frame after the engine reports the load / end has completed.
    acknowledge(seq: number) {
      if (applying || !current?.waiting || current.seq !== seq || (offline && seq !== resumeSeq)) return null;
      offline = false;
      resumeSeq = undefined;
      return { run: current.run, revision: current.revision, seq };
    },
    cue(now: number, localPosition: number) {
      return current && !offline ? movieCue(current, now, localPosition, mod.rules.maxDriftMs) : null;
    },
  };
}

const ack = request.omit({ action: true });

export function createHost(raw: unknown, connection: Connection, bridge: HostBridge, scene: string, loaded?: Checkpoint) {
  const mod = connect(raw, connection);
  const saved = loaded && checkpoint.parse(loaded);
  if (saved && (saved.revision !== connection.revision || saved.state.scene !== scene)) {
    throw new Error('O save não pertence a esta revisão ou cena.');
  }
  let state: Frame = frame.parse({
    run: connection.run, revision: connection.revision, seq: 0, waiting: true, movie: null,
    state: saved?.state ?? { scene, generation: 0, facts: [] },
  });
  let ready = new Set<Actor>();
  let updating = false;
  let suspended = false;
  let lastRequest = saved?.lastRequest;
  if (bridge.reconcile(structuredClone(state)) !== true) throw new Error('Mundo do anfitrião indisponível.');

  // Callbacks may cause the game to emit events again. Never accept a nested write.
  function commit(next: Frame, saveId?: string) {
    if (updating) return false;
    updating = true;
    try {
      next.seq = state.seq + 1;
      const validated = frame.parse(next);
      if (saveId) {
        if (bridge.persist({ revision: state.revision, state: structuredClone(state.state), lastRequest: saveId }) !== true) return false;
        lastRequest = saveId;
      } else {
        if (bridge.reconcile(structuredClone(validated)) !== true) return false;
        if (validated.state.facts.length !== state.state.facts.length) lastRequest = undefined;
      }
      state = validated;
      ready = new Set();
      return true;
    } finally { updating = false; }
  }

  function apply(actor: Actor, input: unknown) {
    if (updating || suspended || state.waiting || state.movie) return false;
    const action = resolveEvent(mod, input);
    if (!action) return false;
    const { op, id, value } = action;
    if (actor === 'guest' && !guestAllowed(op, mod.rules.guestChoice)) return false;
    const exists = (kind: Operation) => state.state.facts.some(x => x.id === id && x.kind === kind);
    if (exists(op) || (op === 'checkpoint' && lastRequest === id)) return false;
    if ((op === 'collect' || op === 'defeat') && (!exists('spawn') || exists('collect') || exists('defeat'))) return false;
    if (op !== 'checkpoint' && state.state.facts.length >= 50000) return false;
    updating = true;
    try {
      if (bridge.authorize(actor, { ...action }) !== true) return false;
    } finally { updating = false; }
    const next = structuredClone(state);
    if (op === 'checkpoint') return commit(next, id);
    if (op === 'cinematic') {
      next.waiting = true;
      next.movie = { id, phase: 'loading', start: 0, offset: 0, skip: false };
    } else {
      next.state.facts.push({ id, kind: op, ...(value ? { value } : {}) });
      if (op === 'travel') {
        next.state.scene = value!;
        next.state.generation++;
        next.waiting = true;
      }
    }
    return commit(next);
  }

  function signal(actor: Actor, seq: number, now: number) {
    if (updating || suspended || !state.waiting || seq !== state.seq) return false;
    tick.parse(now);
    ready.add(actor);
    if (ready.size < 2) return true;
    const next = structuredClone(state);
    next.waiting = false;
    if (next.movie?.phase === 'ending') {
      next.state.facts.push({ id: next.movie.id, kind: 'cinematic' });
      next.movie = null;
    } else if (next.movie?.phase === 'loading') {
      next.movie.phase = 'playing';
      next.movie.start = now + mod.rules.startDelayMs;
    }
    return commit(next);
  }

  return {
    snapshot: () => structuredClone(state),
    local: (action: Intent) => apply('host', action),
    remote(payload: unknown) {
      const r = request.safeParse(payload);
      if (!r.success || !accepts(state, r.data) || r.data.seq !== state.seq) return false;
      return apply('guest', r.data.action);
    },
    localReady: (seq: number, now: number) => signal('host', seq, now),
    remoteReady(payload: unknown, now: number) {
      const r = ack.safeParse(payload);
      return r.success && accepts(state, r.data) && signal('guest', r.data.seq, now);
    },
    control(command: 'pause' | 'resume' | 'skip' | 'end', now: number) {
      if (updating || suspended || state.waiting || !state.movie) return false;
      tick.parse(now);
      const next = structuredClone(state);
      const m = next.movie!;
      if (command === 'pause' && m.phase === 'playing') {
        m.offset = position(m, now);
        m.phase = 'paused';
      } else if (command === 'resume' && m.phase === 'paused') {
        m.phase = 'loading';
        next.waiting = true;
      } else if (command === 'skip' || command === 'end') {
        m.skip = command === 'skip';
        m.phase = 'ending';
        next.waiting = true;
      } else return false;
      return commit(next);
    },
    disconnect(now: number) {
      // A failed game-side pause must not let either player keep changing the world.
      suspended = true;
      ready.clear();
      tick.parse(now);
      const next = structuredClone(state);
      next.waiting = true;
      if (next.movie?.phase === 'playing') {
        next.movie.offset = position(next.movie, now);
        next.movie.phase = 'loading';
      }
      const paused = commit(next);
      suspended = !paused;
      return paused;
    },
    cue: (now: number, localPosition: number) => suspended ? null : movieCue(state, now, localPosition, mod.rules.maxDriftMs),
  };
}
