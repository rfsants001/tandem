import { execFile } from 'node:child_process';
import { delimiter, isAbsolute, join } from 'node:path';
import { stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { z } from 'zod';

export const ApiProvider = z.enum(['codex-api', 'claude-api']);
export const AccountProvider = z.enum(['codex-account', 'claude-account']);
export type ApiProvider = z.infer<typeof ApiProvider>;
export type AccountProvider = z.infer<typeof AccountProvider>;

const ApiModels = z.object({ data: z.array(z.object({ id: z.string().min(1) })) });
const ClaudeStatus = z.object({ authMethod: z.string() });

export async function listProviderModels(provider: ApiProvider, key: string, fetcher = fetch) {
  const endpoint = provider === 'codex-api'
    ? 'https://api.openai.com/v1/models'
    : 'https://api.anthropic.com/v1/models';
  const headers: Record<string, string> = provider === 'claude-api'
    ? { 'x-api-key': key, 'anthropic-version': '2026-10-21' }
    : { authorization: 'Bearer ' + key };
  const response = await fetcher(endpoint, { headers, redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (response.status === 401 || response.status === 403) throw new Error('A chave foi recusada ou não tem acesso para listar modelos.');
  if (!response.ok) throw new Error('O serviço de IA não respondeu como esperado.');
  return ApiModels.parse(await response.json()).data.map(({ id }) => id).sort();
}

export function isSubscription(provider: AccountProvider, status: string) {
  if (provider === 'codex-account') {
    return status.split(/\r?\n/).some((line) => /^logged in using chatgpt\s*$/i.test(line.trim()));
  }
  try {
    return ClaudeStatus.safeParse(JSON.parse(status)).data?.authMethod === 'claude.ai';
  } catch {
    return false;
  }
}

async function findExecutable(tool: 'codex' | 'claude') {
  const filename = process.platform === 'win32' ? tool + '.exe' : tool;
  const pathVariable = Object.entries(process.env).find(([name]) => name.toLowerCase() === 'path')?.[1] ?? '';
  for (const directory of pathVariable.split(delimiter).map((value) => value.replace(/^"|"$/g, ''))) {
    if (!isAbsolute(directory)) continue;
    const path = join(directory, filename);
    if (await stat(path).then((item) => item.isFile(), () => false)) return path;
  }
  return null;
}

export async function testAccount(provider: AccountProvider, cwd: string) {
  const codex = provider === 'codex-account';
  const program = await findExecutable(codex ? 'codex' : 'claude');
  if (!program) return 'missing' as const;
  try {
    const { stdout, stderr } = await promisify(execFile)(program, codex ? ['login', 'status'] : ['auth', 'status'], {
      cwd, timeout: 5000, maxBuffer: 64 * 1024, windowsHide: true,
    });
    return isSubscription(provider, codex ? stdout + '\n' + stderr : stdout) ? 'ready' as const : 'login' as const;
  } catch {
    return 'login' as const;
  }
}
