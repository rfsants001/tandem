import { attach } from './module.js';
import { channels, decodeTable, hash, type NativeTable } from './native-map.js';
import { presentation, type VisualBridge } from './presentation.js';
import { operations, type Intent } from './rules.js';
import type { Frame, Delta } from './runtime.js';

type NativeEngine = Parameters<typeof attach>[1] & VisualBridge & {
  // Measured by the adapter from the running build and the actually loaded module list.
  fingerprint: string;
  engine: string;
  machine: string;
  // Binds an SDK callback and confirms its signature and semantics, not just a name match.
  supportsRoute(route: NativeTable['routes'][number]): boolean;
  // Engine must suppress original duplicate effects and provide authoritative events.
  suppressLocalEffects(): boolean;
};

export function connectNative(input: unknown, game: NativeEngine) {
  const table = decodeTable(input);
  if (game.build !== table.build || game.fingerprint !== table.fingerprint || game.machine !== table.machine ||
    game.engine !== table.engine) throw new Error('A integração não corresponde à engine ou ao build em execução.');
  const routes = table.routes;
  const missing = channels.filter(channel => !routes.some(r => r.op === channel));
  if (missing.length) throw new Error('Integração incompleta. Eventos pendentes: ' + missing.join(', '));
  if (routes.some(r => game.supportsRoute({ ...r }) !== true || game.supports(r.symbol, r.op) !== true)) {
    throw new Error('O jogo não confirmou todos os vínculos da integração.');
  }
  if (game.suppressLocalEffects() !== true) throw new Error('O jogo não consegue impedir efeitos duplicados.');
  const variant = hash(table);
  const visuals = presentation(game, variant, table.sampleHz, table.bufferMs);
  const reconcile = (frame: Frame) => {
    const copy = structuredClone(frame);
    if (game.reconcile(frame) !== true) return false;
    visuals.transition(copy);
    return true;
  };
  const mod = {
    schema: 'tandem.campaign/1', build: table.build, rules: {
      bindings: operations.map(op => ({ op, event: routes.find(r => r.op === op)!.symbol })),
      guestChoice: false, startDelayMs: Math.max(350, 4 * table.bufferMs), maxDriftMs: table.bufferMs,
    },
  };
  const bridge = {
    run: game.run, build: game.build, hostTimeMs: () => game.hostTimeMs(), send: (message: unknown) => game.send(message),
    ...(game.reconcileDelta ? { reconcileDelta: (message: Delta) => {
      const sequence = message.seq;
      if (!game.reconcileDelta!(message)) return false;
      visuals.advance(sequence);
      return true;
    } } : {}),
    supports: (event: string, op: string) => game.supports(event, op), reconcile,
  };
  const session = attach(mod, game.role === 'host' ? {
    ...bridge, role: 'host', scene: game.scene, ...(game.save ? { save: game.save } : {}),
    ...(game.persistCompact ? { persistCompact: (bytes: Uint8Array) => game.persistCompact!(bytes) } : {}),
    authorize: (role, action) => game.authorize(role, action), persist: save => game.persist(save),
  } : { ...bridge, role: 'guest', isolateGuest: () => game.isolateGuest() }, variant);
  const { event, ...rest } = session;
  let lastClock = -1, maxDrift = 0, corrections = 0;
  return {
    ...rest,
    // The engine reports its player time on each tick. Only the authenticated host clock
    // determines when playback may start. Measuring a rehearsal never upgrades a build.
    synchronize(localPositionMs: number) {
      const now = game.hostTimeMs();
      if (!Number.isSafeInteger(now) || now < lastClock) {
        session.onDisconnect();
        visuals.suspend();
        throw new Error('Relógio do host inválido. Reconecte antes de continuar.');
      }
      lastClock = now;
      const command = session.cue(localPositionMs);
      if (command && command.seekTo !== null) {
        maxDrift = Math.max(maxDrift, Math.abs(command.seekTo - localPositionMs));
        corrections++;
      }
      return command;
    },
    evidence: () => ({ build: table.build, routes: variant, role: game.role,
      world: session.worldMetrics(), corrections, maxDrift, clock: lastClock }),
    // The bridge forwards the numeric IDs reported by the SDK. Only world events enter the ledger.
    observe(module: number, index: number, data: Omit<Intent, 'event'>) {
      const route = routes.find(r => r.module === module && r.index === index);
      if (!route || !operations.some(op => op === route.op)) return false;
      return event({ ...data, event: route.symbol });
    },
    present: visuals.publish, receiveVisual: visuals.receive, draw: visuals.draw, metrics: visuals.metrics,
    onDisconnect() {
      visuals.suspend();
      return session.onDisconnect();
    },
  };
}
