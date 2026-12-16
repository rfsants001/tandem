import { spawnSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

export async function buildNative(root) {
  const run = (file, args) => {
    const r = spawnSync(file, args, { windowsHide: true, stdio: 'inherit' });
    if (r.error || r.status !== 0) throw r.error ?? new Error(file + ' failed.');
  };
  const out = join(root, 'dist/main');
  await mkdir(out, { recursive: true });
  if (['clang', 'lld-link'].some(bin => spawnSync(bin, ['--version'], { windowsHide: true }).error)) {
    if (process.env.TANDEM_REQUIRE_NATIVE === '1') throw new Error('Native build requires clang and lld-link.');
    console.warn('Missing clang or lld-link. Native export disabled in this build.');
    return;
  }
  const work = await mkdtemp(join(tmpdir(), 'tandem-native-'));
  try {
    for (const [machine, target] of [['x86', 'i686'], ['x64', 'x86_64']]) {
      const file = join(work, machine + '.obj');
      run('clang', ['--target=' + target + '-pc-windows-msvc', '-Wall', '-Wextra', '-Werror',
        '-std=c11', '-O2', '-ffreestanding', '-c', join(root, 'native/TandemRouter.c'), '-o', file]);
      run('lld-link', ['/dll', '/noentry', '/nodefaultlib', '/dynamicbase', '/nxcompat', '/Brepro',
        '/implib:' + join(work, machine + '.lib'), '/out:' + join(out, 'TandemRouter-' + machine + '.dll'), file]);
    }
    await copyFile(join(root, 'native/TandemRouter.h'), join(out, 'TandemRouter.h'));
  } finally { await rm(work, { recursive: true, force: true }); }
}
