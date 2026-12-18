import { createHash } from 'node:crypto';
import { z } from 'zod';

const option = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('integer'), min: z.int(), max: z.int() }),
  z.object({ kind: z.literal('choice'), values: z.array(z.string().regex(/^[A-Za-z0-9_-]+$/)).min(1) }),
]);

export const recipeSchema = z.strictObject({
  schema: z.literal('tandem.authoring/1'),
  destination: z.string().regex(/^BepInEx\/config\/[A-Za-z0-9][A-Za-z0-9._-]*\.cfg$/),
  section: z.string().regex(/^[A-Za-z0-9_-]+$/),
  shared: z.array(z.strictObject({
    section: z.enum(['Rules', 'Balance']), key: z.string().regex(/^[A-Za-z][A-Za-z0-9]+$/),
    default: z.union([z.number(), z.string()]), min: z.number().optional(), max: z.number().optional(),
    integer: z.boolean().optional(), choices: z.array(z.string().regex(/^[A-Za-z0-9_-]+$/)).optional(),
  })).max(12).optional(),
  defaults: z.record(z.string(), z.union([z.int(), z.string()])).optional(),
  options: z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/), option),
});
type Recipe = z.infer<typeof recipeSchema>;

export function suggestedSettings(recipe: Recipe) {
  const fields = Object.entries(recipe.options).map(([key, rule]) => [
    key,
    rule.kind === 'integer' ? z.int().min(rule.min).max(rule.max) : z.enum(rule.values),
  ]);
  return z.strictObject(Object.fromEntries(fields));
}

function sharedValue(rule: NonNullable<Recipe['shared']>[number], value: string | number) {
  if (rule.choices) {
    const option = rule.choices.find(item => item.toLowerCase() === String(value).toLowerCase());
    if (option) return option;
  } else if (/^\d+(?:\.\d+)?$/.test(String(value)) && rule.min !== undefined && rule.max !== undefined) {
    const parsed = Number(value);
    if (parsed >= rule.min && parsed <= rule.max && (!rule.integer || Number.isSafeInteger(parsed))) return parsed;
  }
  throw new Error('Regra fora dos limites. Confira ' + rule.key + '.');
}

// Encode only approved rule values, in schema order. A local HUD or a comment never leaves this PC.
export function shareSettings(recipe: Recipe, bytes: Buffer) {
  const found = new Map<string, string>();
  let section = '';
  for (const raw of bytes.toString('utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) section = line.toLowerCase();
    const match = line.match(/^([\w-]+)\s*=\s*([\w.-]+)$/);
    if (!match) continue;
    const key = section + match[1]!.toLowerCase();
    if (found.has(key) && (section === '[rules]' || section === '[balance]')) throw new Error('Há regras repetidas. Revise a configuração.');
    found.set(key, match[2]!);
  }
  const obj = Object.fromEntries(Object.entries(recipe.options).map(([key, rule]) => {
    const value = found.get('[' + recipe.section.toLowerCase() + ']' + key.toLowerCase()) ?? recipe.defaults?.[key];
    return [key,rule.kind === 'integer' && value !== undefined ? Number(value) : value];
  }));
  const result = suggestedSettings(recipe).safeParse(obj);
  if (!result.success) throw new Error('Regras locais inválidas. Revise a configuração do jogo.');
  const values = Object.keys(recipe.options).map(key=>result.data[key] as string | number);
  for (const rule of recipe.shared ?? []) {
    values.push(sharedValue(rule, found.get(('[' + rule.section + ']' + rule.key).toLowerCase()) ?? rule.default));
  }
  return values;
}

export function settingsFromInvite(recipe: Recipe, values: (string | number)[]) {
  const keys = Object.keys(recipe.options);
  const extra = recipe.shared ?? [];
  if (values.length !== keys.length && values.length !== keys.length + extra.length) {
    throw new Error('As regras do convite são de outra versão.');
  }
  const input = Object.fromEntries(keys.map((key,i) => [key,values[i]]));
  if (!suggestedSettings(recipe).safeParse(input).success) throw new Error('Regras do convite inválidas.');
  return compileRecipe(recipe, input, values.slice(keys.length));
}

export function compileRecipe(recipe: Recipe, input: unknown, shared?: (string | number)[]) {
  const values = suggestedSettings(recipe).parse(input);
  const groups = new Map([[recipe.section, Object.entries(values).map(([name, value]) => name + ' = ' + value)]]);
  if (shared) (recipe.shared ?? []).forEach((rule, i) => {
    const entries = groups.get(rule.section) ?? [];
    entries.push(rule.key + ' = ' + sharedValue(rule, shared[i] ?? rule.default));
    groups.set(rule.section, entries);
  });
  const bytes = Buffer.from([...groups].map(([section, entries]) => '[' + section + ']\n' + entries.join('\n') + '\n').join(''));
  return {
    bytes,
    file: { path: recipe.destination, sha256: createHash('sha256').update(bytes).digest('hex'), bucket: 'payload' as const },
    preview: bytes.toString('utf8'),
  };
}
