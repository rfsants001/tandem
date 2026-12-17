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

// Encode only approved rule values, in schema order. A local HUD or a comment never leaves this PC.
export function shareSettings(recipe: Recipe, bytes: Buffer) {
  const found = new Map<string, string>();
  let section = '';
  for (const raw of bytes.toString('utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('[')) section = line.toLowerCase();
    if (section !== '[' + recipe.section.toLowerCase() + ']') continue;
    const match = line.match(/^([\w-]+)\s*=\s*([\w-]+)$/);
    if (!match) continue;
    const key = match[1]!.toLowerCase();
    if (found.has(key)) return undefined;
    found.set(key, match[2]!);
  }
  const obj = Object.fromEntries(Object.entries(recipe.options).map(([key, rule]) => {
    const value = found.get(key.toLowerCase());
    return [key,rule.kind === 'integer' && value !== undefined ? Number(value) : value];
  }));
  const result = suggestedSettings(recipe).safeParse(obj);
  if (result.success) return Object.keys(recipe.options).map(key=>result.data[key] as string | number);
}

export function settingsFromInvite(recipe: Recipe, values: (string | number)[]) {
  const keys = Object.keys(recipe.options);
  if (values.length !== keys.length) throw new Error('As regras do convite são de outra versão.');
  return compileRecipe(recipe, Object.fromEntries(keys.map((key,i) => [key,values[i]])));
}

export function compileRecipe(recipe: Recipe, input: unknown) {
  const values = suggestedSettings(recipe).parse(input);
  const bytes = Buffer.from('[' + recipe.section + ']\n'
    + Object.entries(values).map(([name, value]) => name + ' = ' + value).join('\n') + '\n');
  return {
    bytes,
    file: { path: recipe.destination, sha256: createHash('sha256').update(bytes).digest('hex'), bucket: 'payload' as const },
    preview: bytes.toString('utf8'),
  };
}
