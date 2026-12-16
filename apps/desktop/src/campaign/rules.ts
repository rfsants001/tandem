import { z } from 'zod';

export const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/);
export const operations = ['spawn', 'collect', 'defeat', 'objective', 'reward', 'choice', 'travel', 'cinematic', 'checkpoint'] as const;
const operation = z.enum(operations);
export type Operation = z.infer<typeof operation>;
export const intent = z.strictObject({
  event: key, id: key, value: key.optional(),
});
export type Intent = z.infer<typeof intent>;

// A provider maps observed event names to operations. It cannot supply code, paths or write permissions.
export const proposal = z.strictObject({
  bindings: z.array(z.strictObject({ event: key, op: operation })).min(operations.length).max(24),
  guestChoice: z.boolean(),
  startDelayMs: z.int().min(150).max(2000),
  maxDriftMs: z.int().min(30).max(250),
});
export type Proposal = z.infer<typeof proposal>;
export const campaignMod = z.strictObject({
  schema: z.literal('tandem.campaign/1'), build: digest, rules: proposal,
});
export type CampaignMod = z.infer<typeof campaignMod>;

export function readMod(data: unknown): CampaignMod {
  const mod = campaignMod.parse(data);
  const bindings = mod.rules.bindings;
  const names = new Set(bindings.map(b => b.event.toLowerCase()));
  if (names.size !== bindings.length || operations.some(op => !bindings.some(binding => binding.op === op))) {
    throw new Error('A IA omitiu uma mecânica ou repetiu nomes de eventos. Gere de novo.');
  }
  return mod;
}

export function resolveEvent(mod: CampaignMod, input: unknown) {
  const result = intent.safeParse(input);
  if (!result.success) return null;
  const action = result.data;
  const op = mod.rules.bindings.find(b => b.event === action.event)?.op;
  if (!op || (op === 'choice' || op === 'travel') !== (action.value !== undefined)) {
    return null;
  }
  return { ...action, op };
}
