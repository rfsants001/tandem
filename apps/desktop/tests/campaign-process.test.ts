import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { operations } from '../src/campaign/rules.js';

it('runs the distributed module with an independent guest process, saves, replays and reconnects', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tandem-process-'));
  try {
    await build({
      entryPoints: [join(__dirname, '../src/campaign/plugin.ts')],
      platform: 'node', bundle: true, format: 'cjs', outfile: join(dir, 'campaign.cjs'),
    });
    await copyFile(join(__dirname, 'fixtures/campaign-pair.cjs'), join(dir, 'pair.cjs'));
    for (const delay of [150, 2000]) {
      const rules = {
        bindings: operations.map(op => ({ op, event: 'fixture.' + op })),
        guestChoice: true, startDelayMs: delay, maxDriftMs: 100,
      };
      await writeFile(join(dir, 'campaign.tandemcampaign'), JSON.stringify({
        schema: 'tandem.campaign/1', build: 'a'.repeat(64), rules,
      }));
      const result = await promisify(execFile)(process.execPath, [join(dir, 'pair.cjs')], { timeout: 15000 });
      expect(result.stdout).toContain('one host write, guest unchanged');
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 35000);
