import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, realpath } from 'node:fs/promises';
import { readPeIdentity } from '@tandem/engine-detector';
import { safeFile } from './mono.js';

export async function analyzeIl2Cpp(directory: string) {
  const root = await realpath(directory);
  const items = await readdir(root, { withFileTypes: true });
  const executables = items.filter((entry) => entry.isFile() && /^[\w .'-]+\.exe$/i.test(entry.name)
    && items.some((folder) => folder.isDirectory() && folder.name === entry.name.slice(0, -4) + '_Data'));
  if (executables.length !== 1) throw new Error('Identifique um único executável IL2CPP acompanhado da pasta _Data.');
  const executable = executables[0]!.name;
  const paths = [executable, 'UnityPlayer.dll', 'GameAssembly.dll',
    executable.slice(0, -4) + '_Data/il2cpp_data/Metadata/global-metadata.dat'];
  const canonical = await Promise.all(paths.map((path) => safeFile(root, path)));
  const [launcher, gameAssembly] = await Promise.all([readPeIdentity(canonical[0]!), readPeIdentity(canonical[2]!)]);
  if (launcher.machine !== 'x64' || gameAssembly.machine !== 'x64') {
    throw new Error('O fluxo de pacotes IL2CPP requer executável e GameAssembly para Windows x64.');
  }
  const files = await Promise.all(canonical.map(async (file, index) => {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return { path: paths[index]!, sha256: hash.digest('hex') };
  }));
  const build = createHash('sha256').update(JSON.stringify(files)).digest('hex');
  return { runtime: 'bepinex-il2cpp' as const, executable, build };
}
