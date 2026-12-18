import { writeFile, mkdtemp, readFile, rm } from 'node:fs/promises';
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

it('reserves before sending, skips blocked calls and reuses cached results without reserving', async()=>{
  const root = await mkdtemp(join(tmpdir(),'tandem-budget-'));
  try {
    const file = join(root,'usage.json');
    const meter = new AiUsage(file);
    await meter.settings({daily:730, preferred:'', strict:true, history:true});
    let sent = 0;
    const call = (id:number, ceiling?:number) => meter.run('ollama','local','ajuste',id,async report=>{
      await report.reserve!('private',ceiling);
      sent++;
      report({input_tokens:90,output_tokens:60});
      return id;
    });
    await expect(call(0)).rejects.toThrow('teto');
    await call(1,100);
    await call(1,100);
    await expect(call(2,100)).rejects.toThrow('Saldo');
    expect(sent).toBe(1);
    expect(await meter.settings()).toMatchObject({balance:580, reserved:0, calls:1, hits:1, partial:0});
    const saved = JSON.parse(await readFile(file,'utf8'));
    expect(JSON.stringify(saved)).not.toContain('private');
    saved.day = '2001-01-01';
    await writeFile(file,JSON.stringify(saved));
    expect(await meter.settings()).toMatchObject({balance:730, history:[{calls:1,input:90,output:60}]});
    expect((await meter.settings({daily:0,preferred:''})).history).toEqual([]);
  } finally { await rm(root,{recursive:true,force:true}); }
});
