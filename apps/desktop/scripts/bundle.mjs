// Empacota main e preload em CJS single-file (preload com sandbox: true não importa módulos locais).
// Mesmo padrão do babelforge (apps/desktop/scripts/bundle.mjs).
import { build } from 'esbuild';
import { buildNative } from './native-router.mjs';
import { rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
await rm(`${root}dist`, { recursive: true, force: true });
await buildNative(root);
await build({ bundle: true, platform: 'node', format: 'cjs', target: 'node22', minify: true,
  entryPoints: [root + '/src/campaign/plugin.ts'], outfile: root + '/dist/main/campaign.cjs' });
const nexus = process.env.TANDEM_NEXUS_APPLICATION || '';
if (nexus && !/^[a-z0-9_-]{1,64}$/.test(nexus)) throw new Error('Invalid Nexus application slug');
const common = { define: { __NEXUS_APPLICATION__: JSON.stringify(nexus) }, bundle: true, platform: 'node', format: 'cjs', target: 'node22', sourcemap: true, external: ['electron'], logLevel: 'info' };
await build({ ...common, entryPoints: [`${root}src/main/main.ts`], outfile: `${root}dist/main/main.cjs` });
await build({ ...common, entryPoints: [`${root}src/preload/preload.ts`], outfile: `${root}dist/preload/preload.cjs` });

await build({ bundle: true, platform: 'browser', format: 'iife', entryPoints: [`${root}renderer/avatar-studio.js`],
  outfile: `${root}dist/renderer/avatar-studio.js`, logLevel: 'info' });
