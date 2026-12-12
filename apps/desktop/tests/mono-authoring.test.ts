import { expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateOptions } from '../src/authoring/ollama.js';
import { analyzeMono, defaultMonoOptions, MonoOptions, MonoRecipe } from '../src/authoring/mono.js';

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

it('recognizes monolithic Unity Mono x64 without UnityPlayer.dll or netstandard', async () => {
  const root = await mkdtemp(join(tmpdir(), 'tandem-mono-legacy-'));
  try {
    const managed = join(root, 'Game_Data', 'Managed');
    await mkdir(managed, { recursive: true });
    const exe = Buffer.alloc(96);
    exe.write('MZ');
    exe.writeUInt32LE(64, 60);
    exe.writeUInt32LE(0x4550, 64);
    exe.writeUInt16LE(0x8664, 68);
    await writeFile(join(root, 'Game.exe'), exe);
    const refs = ['mscorlib.dll', 'System.dll', 'System.Core.dll', 'UnityEngine.dll'];
    await Promise.all([...refs, 'Assembly-CSharp.dll'].map((name) => writeFile(join(managed, name), name)));
    const analysis = await analyzeMono(root);
    expect(analysis.gameReferences).toEqual(refs);
    expect(analysis.engine).toBe('Unity (Mono, legacy)');
    await writeFile(join(managed, 'UnityEngine.CoreModule.dll'), 'modular layout');
    await expect(analyzeMono(root)).rejects.toThrow('Unity Mono está incompleto');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
