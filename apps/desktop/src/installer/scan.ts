import { execFile } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

export async function scanModPayload(payload: string) {
  if (process.platform !== 'win32') throw new Error('A instalação no jogo exige verificação no Windows.');
  const data = process.env.ProgramData ?? '';
  const programs = process.env.ProgramFiles ?? '';
  const platform = join(data, 'Microsoft', 'Windows Defender', 'Platform');
  const versions = isAbsolute(data) ? await readdir(platform, { withFileTypes: true }).catch(() => []) : [];
  const paths = versions.filter((entry) => entry.isDirectory() && /^\d+(?:\.\d+){3}-\d+$/.test(entry.name))
    .map((entry) => entry.name).sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))
    .map((name) => join(platform, name, 'MpCmdRun.exe'));
  if (isAbsolute(programs)) paths.push(join(programs, 'Windows Defender', 'MpCmdRun.exe'));
  for (const scanner of paths) {
    if (!(await stat(scanner).catch(() => null))?.isFile()) continue;
    try {
      await execute(scanner, ['-Scan', '-ScanType', '3', '-File', payload, '-DisableRemediation'], {
        windowsHide: true, timeout: 120_000, maxBuffer: 128 * 1024,
      });
      return;
    } catch {
      throw new Error('O Microsoft Defender não liberou o pacote por detecção ou erro de verificação. Confira o estado do antivírus.');
    }
  }
  throw new Error('Microsoft Defender indisponível. O pacote precisa passar pela verificação antes da instalação.');
}
