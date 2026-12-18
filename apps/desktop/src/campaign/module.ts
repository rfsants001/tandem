import { createHash } from 'node:crypto';
import { readMod, type CampaignMod, type Intent } from './rules.js';
import { createGuest, createHost, type CampaignBridge, type Checkpoint, type HostBridge } from './runtime.js';

export function revisionOf(mod: CampaignMod) {
  return createHash('sha256').update(JSON.stringify(mod)).digest('hex');
}

// The adapter owns the authenticated session, stable object identities and the host clock.
// It must bind the complete event list, suppress local side effects and apply state by ID.
interface Adapter {
  build: string;
  run: string;
  hostTimeMs(): number;
  send(message: unknown): void;
  supports(event: string, operation: string): boolean;
}
interface Host extends Adapter, HostBridge { role: 'host'; scene: string; save?: Checkpoint | Uint8Array }
interface Guest extends Adapter, CampaignBridge { role: 'guest' }

export function attach(raw: unknown, game: Host | Guest, variant?: string) {
  const mod = readMod(raw);
  const revision = variant ? createHash('sha256').update(revisionOf(mod) + variant).digest('hex') : revisionOf(mod);
  const connection = { build: game.build, run: game.run, revision };
  if (mod.rules.bindings.some(b => game.supports(b.event, b.op) !== true)) {
    throw new Error('A integração do jogo não implementa todos os eventos da campanha.');
  }
  if (game.role === 'host') {
    const host = createHost(mod, connection, game, game.scene, game.save);
    const broadcast = () => game.send(host.snapshot());
    function publish(accepted: boolean) {
      if (accepted) game.send(host.update());
      return accepted;
    }
    return {
      role: game.role, revision, broadcast, worldMetrics: host.metrics,
      event: (intent: Intent) => publish(host.local(intent)),
      ready: (seq: number) => publish(host.localReady(seq, game.hostTimeMs())),
      receive(message: unknown) {
        const accepted = host.remoteReady(message, game.hostTimeMs()) || host.remote(message);
        // Recover on gaps and competing requests. Only committed changes travel as deltas.
        if (accepted) game.send(host.update());
        else broadcast();
        return accepted;
      },
      onDisconnect: () => host.disconnect(game.hostTimeMs()),
      cue: (positionMs: number) => host.cue(game.hostTimeMs(), positionMs),
      control: (command: Parameters<typeof host.control>[0]) => publish(host.control(command, game.hostTimeMs())),
    };
  }
  if (game.role !== 'guest') throw new Error('Papel inválido.');
  const guest = createGuest(mod, connection, game);
  function forward(message: unknown) {
    if (!message) return false;
    game.send(message);
    return true;
  }
  return {
    role: game.role, revision, worldMetrics: guest.metrics,
    event: (intent: Intent) => forward(guest.request(intent)),
    ready: (seq: number) => forward(guest.acknowledge(seq)),
    receive(message: unknown) {
      const ok = guest.receive(message);
      if (!ok && guest.needsSnapshot() && message && typeof message === 'object' && 'type' in message) game.send({ type: 'resync/1', run: game.run, revision });
      return ok;
    },
    onDisconnect: () => guest.disconnect(game.hostTimeMs()),
    cue: (positionMs: number) => guest.cue(game.hostTimeMs(), positionMs),
  };
}
