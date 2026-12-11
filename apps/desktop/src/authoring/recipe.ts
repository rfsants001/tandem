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
