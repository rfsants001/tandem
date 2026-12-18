import { lstat, readdir, readFile, rename, rm } from 'node:fs/promises';
import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const session = z.strictObject({
  pid: z.int().positive().max(0xffffffff),
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(96),
  version: z.string().regex(/^\d+\.\d+\.\d+$/).optional(),
  backup: z.boolean(),
  build: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  guest: z.strictObject({
    name: z.string().regex(/^\d{4}-[0-9TZ.-]+-[a-f0-9-]{36}\.sav$/),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
  }).nullable().optional(),
});
export type TrackedGame = z.infer<typeof session>;

export function isRunning(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

export class GameMarker {
  private readonly path: string;
  constructor(userData: string) { this.path = join(userData, 'game-session.json'); }

  start(game: TrackedGame) {
    writeFileSync(this.path + '.tmp', JSON.stringify(session.parse(game)), { mode: 0o600, flush: true });
    renameSync(this.path + '.tmp', this.path);
  }

  async load() {
    try { return session.parse(JSON.parse(await readFile(this.path, 'utf8'))); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw new Error('Não foi possível verificar a sessão anterior. Confira se o jogo foi encerrado.');
    }
  }

  async archiveUnreadable() {
    // An intact marker, including a still-running game, must always use the recovery path.
    const data = await readFile(this.path, 'utf8');
    let parsed: unknown;
    try { parsed = JSON.parse(data); } catch { parsed = null; }
    if (session.safeParse(parsed).success) throw new Error('A sessão está identificada. Reinicie para recuperar o backup.');
    await rename(this.path, this.path + '.' + Date.now() + '.invalid');
  }

  async clear() { await rm(this.path, { force: true }); }
}

// Only new per-process disposable profiles have both the random directory and a matching ownership marker.
export async function cleanProfiles(temp: string, running = isRunning) {
  const entries = await readdir(temp, { withFileTypes: true });
  for (const entry of entries) {
    const match = /^Tandem(?:Trial|Guest)-([1-9]\d{0,9})-[a-f0-9]{32}$/.exec(entry.name);
    if (!match || !entry.isDirectory() || entry.isSymbolicLink() || running(Number(match[1]))) continue;
    const root = join(temp, entry.name);
    try {
      const marker = join(root, '.tandem-session');
      const info = await lstat(marker);
      if (!info.isFile() || info.size > 128 || (await readFile(marker, 'utf8')).replace(/^\uFEFF/, '') !== entry.name) continue;
      if (!await safeTree(root, 0) || running(Number(match[1]))) continue;
      await rm(root, { recursive: true });
    } catch { /* Keep ambiguous or locked profiles for a later run. */ }
  }
}

async function safeTree(root: string, depth: number): Promise<boolean> {
  if (depth > 10 || !(await lstat(root)).isDirectory()) return false;
  for (const child of await readdir(root, { withFileTypes: true })) {
    if (child.isSymbolicLink() || (!child.isFile() && !child.isDirectory())) return false;
    if (child.isDirectory() && !await safeTree(join(root, child.name), depth + 1)) return false;
  }
  return true;
}
