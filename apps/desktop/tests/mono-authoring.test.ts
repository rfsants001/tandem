import { expect, it, vi } from 'vitest';
import { generateOptions } from '../src/authoring/ollama.js';
import { defaultMonoOptions, MonoOptions, MonoRecipe } from '../src/authoring/mono.js';

it('rejects executable material and unbounded settings in a shared recipe', () => {
  const recipe = { schema: 'tandem.mono-pose/1', build: 'a'.repeat(64), options: defaultMonoOptions };
  expect(MonoRecipe.safeParse(recipe).success).toBe(true);
  expect(MonoRecipe.safeParse({ ...recipe, source: '../plugin.dll' }).success).toBe(false);
  expect(MonoRecipe.safeParse({ ...recipe, options: { ...defaultMonoOptions, rate: '9000' } }).success).toBe(false);
});

it('requires the local model to return only allowed recipe values', async () => {
  const fetcher = vi.fn(async () => Response.json({ message: {
    content: JSON.stringify({ ...defaultMonoOptions, code: 'unexpected material' }),
  } })) as unknown as typeof fetch;
  await expect(generateOptions('test-model', 'Create a marker', MonoOptions, fetcher)).rejects.toThrow();
});
