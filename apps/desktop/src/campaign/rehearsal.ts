import { createGuest, createHost, type Checkpoint, type Frame } from './runtime.js';
import type { CampaignMod, Operation } from './rules.js';

// Test the selected model's event bindings without a running game or any disk writes.
export function rehearse(mod: CampaignMod, revision: string) {
  const connection = { build: mod.build, revision, run: 'trial' };
  const action = (op: Operation, id: string, value?: string) => ({
    event: mod.rules.bindings.find(row => row.op === op)!.event, id, ...(value ? { value } : {}),
  });
  const checks: string[] = [];
  const saves: Checkpoint[] = [];
  function requireState(ok: unknown) {
    if (!ok) throw new Error('O ensaio da campanha falhou. Nenhum arquivo foi aplicado.');
  }
  const bridge = {
    reconcile: () => true,
    authorize: () => true,
    persist: (save: Checkpoint) => { saves.push(save); return true; },
  };
  const host = createHost(mod, connection, bridge, 'first');
  let replica: Frame | undefined;
  const guest = createGuest(mod, connection, {
    isolateGuest: () => true, reconcile: f => { replica = f; return true; },
  });
  function send() {
    const snapshot = host.snapshot();
    requireState(guest.receive(JSON.parse(JSON.stringify(snapshot))));
    requireState(!guest.receive(snapshot));
    requireState(JSON.stringify(snapshot) === JSON.stringify(replica));
  }
  function barrier(time: number) {
    const seq = host.snapshot().seq;
    send();
    requireState(host.localReady(seq, time) && host.snapshot().waiting);
    requireState(host.remoteReady(guest.acknowledge(seq), time));
    requireState(!host.snapshot().waiting);
    send();
  }
  barrier(0);
  requireState(host.local(action('spawn', 'unit')));
  send();
  const take = guest.request(action('collect', 'unit'));
  requireState(host.remote(take) && !host.remote(take));
  requireState(!host.local(action('collect', 'unit')) && !host.local(action('spawn', 'unit')));
  requireState(host.local(action('spawn', 'actor')) && host.local(action('defeat', 'actor')));
  requireState(!host.local(action('defeat', 'actor')));
  send();
  requireState(host.remote(guest.request(action('objective', 'step'))));
  requireState(host.local(action('reward', 'grant')) && !host.local(action('reward', 'grant')));
  requireState(host.local(action('choice', 'path', 'a')) && !host.local(action('choice', 'path', 'b')));
  checks.push('Coleta, objetivo, decisão e recompensa sem repetição');
  requireState(host.local(action('travel', 'transition', 'second')));
  requireState(!host.remote(take));
  barrier(100);
  requireState(replica?.state.scene === 'second');
  requireState(host.local(action('cinematic', 'intro')));
  barrier(200);
  const start = 200 + mod.rules.startDelayMs;
  requireState(host.cue(start, 0)?.play && !guest.cue(start - 1, 0)?.play);
  requireState(guest.cue(start + 900, 0)?.seekTo === 900);
  requireState(host.disconnect(start + 1000));
  requireState(!host.remote(take));
  barrier(start + 2000);
  requireState(guest.cue(start + 2000 + mod.rules.startDelayMs, 0)?.seekTo === 1000);
  requireState(host.control('pause', start + 4200));
  send();
  requireState(!guest.cue(start + 4200, 0)?.play);
  requireState(host.control('resume', start + 4300));
  barrier(start + 4400);
  requireState(host.control('skip', start + 5000));
  send();
  requireState(guest.cue(start + 5000, 0)?.skip);
  const ending = host.snapshot().seq;
  requireState(host.localReady(ending, start + 5100));
  requireState(host.remoteReady(guest.acknowledge(ending), start + 5100));
  send();
  requireState(!host.local(action('cinematic', 'intro')));
  requireState(JSON.stringify(guest.metrics()) === JSON.stringify(host.metrics()));
  checks.push('Troca de mapa, pausa, retomada e salto de cena com contadores iguais');
  requireState(!guest.request(action('checkpoint', 'slot')));
  requireState(host.local(action('checkpoint', 'slot')) && saves.length === 1);
  const restored = createHost(mod, { ...connection, run: 'reloaded' }, bridge, 'second', saves[0]);
  requireState(JSON.stringify(restored.snapshot().state) === JSON.stringify(host.snapshot().state));
  requireState(!restored.remote(take));
  checks.push('Gravação exclusiva do host e recarga do progresso em memória');
  return checks;
}
