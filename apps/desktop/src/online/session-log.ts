import { open, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';

export const Observation = z.strictObject({
  flag: z.string().regex(/^--[a-z][a-z0-9-]*=\d+$/),
  linePrefix: z.string().min(1).max(120),
  statePattern: z.string().min(1).max(300),
  roles: z.strictObject({ host: z.string(), client: z.string(), offline: z.string() }),
  transport: z.string().min(1),
  maxPlayers: z.number().int().min(2).max(32),
  startupTimeoutSeconds: z.number().int().min(15).max(600).default(300),
  checksMovement: z.boolean().default(false),
});
type Observation = z.infer<typeof Observation>;
export type NetworkSample = { backlog?: number; rttP95Ms?: number; jitterMs?: number; jitterP95Ms?: number; actionMs?: number; actionP95Ms?: number; stalls: number; sendFailures: number; rttMs?: number; framePeakMs?: number };
export type SessionStatus =
  | { state: 'idle' | 'waiting' | 'startup-timeout' | 'stale' | 'route-lost' | 'closed' | 'left' }
  | { state: 'hosting' | 'connected'; count: number; players: { slot: number; name: string }[]; network?: NetworkSample; movementObserved?: boolean; world?: 'ready' | 'syncing' | 'paused' | 'none'; save?: 'host' | 'isolated' | 'unknown'; revoked?: boolean; scene?: 'same' | 'different' | 'unknown' };

function networkSample(suffix: string): NetworkSample | undefined {
  const sections = suffix.split(' | ');
  const net = sections[1];
  if (!net?.startsWith('net: ')) return undefined;
  const value = (name: string) => {
    const token = net.split(' ').find((field) => field.startsWith(name + '='));
    const number = token?.slice(name.length + 1);
    return number && /^[0-9]{1,9}$/.test(number) ? Number(number) : undefined;
  };
  const backlog = value('backlog');
  const stalls = value('stalls');
  const sendFailures = value('sendFail');
  const rttMs = value('rttMs');
  const framePeak = sections.find((section) => section.startsWith('Debug: '))
    ?.match(/\bframeMs avg=[\d.,]+ max=([0-9]{1,7})(?:\s|$)/)?.[1];
  if ((backlog === undefined && value('jitterMs') === undefined) || stalls === undefined || sendFailures === undefined) return undefined;
  return {
    ...(backlog === undefined ? {} : { backlog }), stalls, sendFailures,
    ...Object.fromEntries(['rttP95Ms', 'jitterMs', 'jitterP95Ms', 'actionMs', 'actionP95Ms']
      .map(field => [field, value(field)]).filter(([, number]) => number !== undefined)),
    ...(rttMs === undefined ? {} : { rttMs }),
    ...(framePeak === undefined ? {} : { framePeakMs: Number(framePeak) }),
  };
}

export function describeSample(sample: NetworkSample) {
  return 'Fila de rede: ' + (sample.backlog ?? 'indisponível') + ' · pausas reportadas: ' + sample.stalls + ' · falhas de envio: ' + sample.sendFailures
    + ' · RTT: ' + (sample.rttMs === undefined ? 'indisponível' : sample.rttMs + ' ms')
    + ([['RTT p95', sample.rttP95Ms], ['Variação', sample.jitterMs], ['Variação p95', sample.jitterP95Ms],
      ['Confirmação', sample.actionMs], ['Confirmação p95', sample.actionP95Ms]] as const)
      .map(([name, ms]) => ms === undefined ? '' : ' · ' + name + ' ' + ms + ' ms').join('')
    + (sample.framePeakMs === undefined ? '' : ' · pico de frame na amostra: ' + sample.framePeakMs + ' ms');
}

async function openLog(root: string, logPath: string) {
  const path = await realpath(join(root, logPath)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!path) return undefined;
  const location = relative(root, path);
  if (!location || isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) {
    throw new Error('O log aponta para fora da pasta do jogo.');
  }
  return open(path, 'r');
}

const tailLimit = 64 * 1024;
const stateTimeout = 12_000;

export async function observeSession(root: string, logPath: string, config: Observation, role: 'host' | 'client') {
  const pattern = new RegExp(config.statePattern);
  const startedAt = Date.now();
  const initial = await openLog(root, logPath);
  const before = await initial?.stat().then(async (info) => {
    if (!info.isFile()) throw new Error('O log selecionado não é um arquivo.');
    const anchor = Buffer.alloc(Math.min(info.size, 256));
    await initial.read(anchor, 0, anchor.length, info.size - anchor.length);
    return { info, anchor };
  }).finally(() => initial.close());
  let last: { observedAt: number; status: SessionStatus } | undefined;
  let lastLine: string | undefined;
  let wasOnline = false;

  return async (now = Date.now()): Promise<SessionStatus> => {
    const file = await openLog(root, logPath);
    if (file) {
      try {
        const info = await file.stat();
        if (!info.isFile()) throw new Error('O log selecionado não é um arquivo.');
        const sameFile = before && info.ino === before.info.ino && info.dev === before.info.dev;
        const unchanged = sameFile && info.size === before.info.size && info.mtimeMs === before.info.mtimeMs;
        if (!unchanged) {
          const start = Math.max(0, info.size - tailLimit);
          const content = Buffer.alloc(info.size - start);
          const { bytesRead } = await file.read(content, 0, content.length, start);
          const text = content.toString('utf8', 0, bytesRead);
          const lines = text.split('\n');
          lines.pop(); // Wait for the writer to finish the current line.
          const entry = lines.findLastIndex((line) => line.startsWith(config.linePrefix));
          if (entry >= 0) {
            const line = lines[entry]!;
            const parsed = pattern.exec(line);
            const match = parsed?.groups;
            const position = start + (entry ? 1 + Buffer.byteLength(lines.slice(0, entry).join('\n')) : 0);
            // BepInEx can reopen the same file with truncation. Compare a boundary sample before skipping old lines.
            let oldEntry = false;
            if (sameFile && position < before.info.size && info.size >= before.info.size) {
              const anchor = Buffer.alloc(before.anchor.length);
              await file.read(anchor, 0, anchor.length, before.info.size - anchor.length);
              oldEntry = anchor.equals(before.anchor);
            }
            // Later unrelated appends must not renew the same observation.
            const identity = [info.dev, info.ino, position, line].join('|');
            if (match && !oldEntry && lastLine !== identity) {
              lastLine = identity;
              const count = Number(match.count);
              if (match.role === config.roles.offline && wasOnline) {
                last = { observedAt: Math.min(now, info.mtimeMs), status: { state: 'left' } };
              }
              if (parsed && match.role === config.roles[role] && match.transport === config.transport
                && Number.isInteger(count) && count >= (role === 'host' ? 1 : 2) && count <= config.maxPlayers) {
                wasOnline = true;
                const players = Array.from((match.roster ?? '').matchAll(/(?:^|,)([^,\r\n]{1,80})#(\d{1,2})(?=,|$)/g), (peer) => ({
                  slot: Number(peer[2]),
                  name: peer[1]!.replace(/[\p{Cc}\p{Cf}]/gu, '').trim(),
                }));
                const validRoster = players.length === count && new Set(players.map(({ slot }) => slot)).size === count
                  && players.every(({ name, slot }) => name && slot < config.maxPlayers);
                const suffix = line.slice(parsed.index + parsed[0].length);
                const network = networkSample(suffix);
                const observation = config.checksMovement ? suffix.match(/^(?: \| net: [A-Za-z0-9= ]{1,300})? \| proof: movementRx=([01])(?: scene=(same|different|unknown))?(?: world=(ready|syncing|paused|none) save=(host|isolated|unknown) access=(open|closed))?\s*$/) : null;
                const scene = observation?.[2] as 'same' | 'different' | 'unknown' | undefined;
                const proof = config.checksMovement
                  ? { movementObserved: observation?.[1] === '1' && (scene === undefined || scene === 'same'), ...(scene ? { scene } : {}),
                      ...(observation?.[3] ? { world: observation[3] as 'ready' | 'syncing' | 'paused' | 'none',
                        save: observation[4] as 'host' | 'isolated' | 'unknown', revoked: observation[5] === 'closed' } : {}) }
                  : {};
                last = {
                  observedAt: Math.min(now, info.mtimeMs),
                  status: { state: count > 1 ? 'connected' : 'hosting', count, players: validRoster ? players : [], ...proof, ...(network ? { network } : {}) },
                };
              }
            }
          }
        }
      } finally {
        await file.close();
      }
    }
    if (!last) return { state: now - startedAt >= config.startupTimeoutSeconds * 1000 ? 'startup-timeout' : 'waiting' };
    if (last.status.state === 'left') return last.status;
    return now - last.observedAt <= stateTimeout ? last.status : { state: 'stale' };
  };
}
