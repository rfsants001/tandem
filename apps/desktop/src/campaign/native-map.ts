import { createHash } from 'node:crypto';
import { z } from 'zod';
import { digest, key, operations } from './rules.js';

export const channels = [...operations, 'pose', 'equip', 'animation', 'ability', 'action'] as const;
export type Channel = typeof channels[number];
const channel = z.enum(channels);
export const routing = z.strictObject({
  routes: z.array(z.strictObject({ op: channel, slot: z.int().nonnegative().max(255) })).max(channels.length),
  sampleHz: z.int().min(20).max(60), bufferMs: z.int().min(40).max(160),
});
export const nativeTable = z.strictObject({
  schema: z.literal('tandem.native/1'), build: digest, fingerprint: digest,
  machine: z.enum(['x86', 'x64']), engine: z.string().min(1).max(96),
  modules: z.array(z.strictObject({ name: key, digest })).min(1).max(64),
  routes: z.array(z.strictObject({ op: channel, symbol: key,
    module: z.int().min(1).max(64), index: z.int().min(1).max(160000) })).max(channels.length),
  sampleHz: routing.shape.sampleHz, bufferMs: routing.shape.bufferMs,
});
export type NativeTable = z.infer<typeof nativeTable>;

export function hash(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

export function decodeTable(input: unknown) {
  const table = nativeTable.parse(input);
  const distinct = new Set(table.routes.map(r => r.module + ':' + r.index));
  if (distinct.size !== table.routes.length || new Set(table.routes.map(r => r.op)).size !== distinct.size
    || new Set(table.routes.map(r => r.symbol)).size !== distinct.size || table.routes.some(r => r.module > table.modules.length)
    || new Set(table.modules.map(m => m.name.toLowerCase())).size !== table.modules.length) {
    throw new Error('Mapeamento nativo ambíguo.');
  }
  return table;
}

// The compiled router only consumes bounded numeric selectors. No generated source or function pointers.
export function encodeRoutes(raw: NativeTable) {
  const table = decodeTable(raw);
  const bytes = Buffer.alloc(72 + table.routes.length * 12);
  bytes.write('TNR1');
  bytes.writeUInt32LE(table.routes.length, 4);
  bytes.write(table.fingerprint, 8, 'hex');
  bytes.write(hash(table), 40, 'hex');
  table.routes.forEach((r, i) => {
    bytes.writeUInt32LE(r.module, 72 + i * 12);
    bytes.writeUInt32LE(r.index, 76 + i * 12);
    bytes.writeUInt32LE(channels.indexOf(r.op) + 1, 80 + i * 12);
  });
  return bytes;
}
