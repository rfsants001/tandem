import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { AiUsage, tokenCounts, type ReportUsage } from '../src/authoring/ai-usage.js';

it('keeps missing counters distinct from zero and avoids double-counting cached input', () => {
  expect(tokenCounts(undefined)).toEqual({});
  expect(tokenCounts({ prompt_eval_count: 0, eval_count: 11 })).toMatchObject({ input: 0, output: 11 });
  expect(tokenCounts({ input_tokens: 8, input_tokens_details: { cached_tokens: 4 } })).toMatchObject({ input: 8, cached: 4 });
  expect(tokenCounts({ input_tokens: 8, cache_creation_input_tokens: 3, cache_read_input_tokens: 4 }))
    .toMatchObject({ input: 15, cached: 4 });
});

it('reuses validated answers by evidence, respects local limits, and stores only usage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tandem-usage-'));
  try {
    const file = join(dir, 'meter.json');
    const meter = new AiUsage(file);
    expect(await meter.select(['full', 'unit-mini'])).toBe('unit-mini');
    await meter.settings({ daily: 20, preferred: 'full' });
    expect(await meter.select(['full', 'unit-mini'])).toBe('full');
    const generate = vi.fn(async (report: ReportUsage) => {
      report({ input_tokens: 8, output_tokens: 2 });
      return 'private-answer';
    });
    const request = (build: number) => meter.run('codex-account', 'full', 'receita', ['private-question', build], generate);
    await request(1);
    await request(1);
    await request(2);
    expect(generate).toHaveBeenCalledTimes(2);
    await expect(request(3)).rejects.toThrow('Limite diário');
    expect(await new AiUsage(file).settings()).toMatchObject({ hits: 1, calls: 2, input: 16, output: 4, partial: 0 });
    expect(await readFile(file, 'utf8')).not.toContain('private-');
    await meter.settings({ daily: 0, preferred: '' });
    await expect(meter.run('ollama', 'fixture', 'guia', 2, async () => { throw new Error('failed'); })).rejects.toThrow('failed');
    expect(await meter.settings()).toMatchObject({ calls: 3, partial: 1 });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
