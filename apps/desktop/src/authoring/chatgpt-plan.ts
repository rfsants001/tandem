import type { ReportUsage } from './ai-usage.js';
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';

const issuer = 'https://auth.openai.com';
const resource = 'https://api.openai.com/v1';
const permission = 'chatgpt.tokens.use.direct';
const clientId = z.string().regex(/^oaiapp_[a-zA-Z0-9_-]+$/);
const tokens = z.object({
  access_token: z.string().min(1), refresh_token: z.string().min(1).optional(),
  id_token: z.string().min(1).optional(), expires_in: z.number().positive(), scope: z.string().optional(),
});
const profile = z.object({
  id: clientId, subject: z.string().optional(), email: z.string().optional(),
  credentials: tokens.extend({ expiresAt: z.number() }).optional(),
});
const storage = z.object({ host: z.string(), active: clientId.optional(), profiles: z.array(profile) });
type State = z.infer<typeof storage>;
const random = () => randomBytes(32).toString('base64url');
const hasPlan = (scope?: string) => scope?.split(/\s+/).includes(permission) === true;
type Vault = { encrypt(text: string): Promise<Buffer>; decrypt(data: Buffer): Promise<string> };

async function generationError(response: Response) {
  const body = await response.json().catch(() => null);
  const scalar = z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/);
  const error = z.object({ error: z.object({ code: scalar.optional(), param: scalar.optional() }) })
    .safeParse(body).data?.error;
  const request = scalar.safeParse(response.headers.get('x-request-id')).data;
  const context = [String(response.status), error?.code, error?.param, request].filter(Boolean).join(' · ');
  let message = 'O ChatGPT recusou a geração. Confira a conta e o modelo.';
  if (response.status === 429) message = 'Limite do ChatGPT atingido. Confira o uso da assinatura.';
  else if (response.status === 401) message = 'A sessão do ChatGPT não foi aceita. Reconecte a conta em Configurações.';
  else if (error?.code === 'subscription_sharing_user_not_eligible') {
    message = 'A conta ou o workspace selecionado não oferece uso do plano nesta integração.';
  } else if (response.status === 403) message = 'O ChatGPT bloqueou o acesso desta conta ou workspace.';
  else if (response.status === 503) message = 'A geração pelo plano ChatGPT está temporariamente indisponível.';
  else if (error?.code === 'model_not_found' || error?.param === 'model') {
    message = 'O modelo selecionado não está disponível nesta conta. Escolha outro modelo.';
  } else if (response.status === 400) message = 'O ChatGPT recusou os parâmetros desta geração.';
  return new Error(message + ' (' + context + ')');
}

async function json(url: string, init?: RequestInit, fetcher = fetch) {
  const response = await fetcher(url, { signal: AbortSignal.timeout(12_000), redirect: 'error', ...init });
  if (!response.ok) {
    if (response.status === 429) throw new Error('Limite do ChatGPT atingido. Confira o uso da assinatura.');
    if ([400, 401, 403].includes(response.status)) throw new Error('Acesso recusado pelo ChatGPT. Reconecte a conta e confira a permissão de uso do plano.');
    throw new Error('O ChatGPT está indisponível. Tente novamente.');
  }
  return response.json() as Promise<unknown>;
}

async function discover(fetcher: typeof fetch) {
  const metadata = z.object({
    issuer: z.literal(issuer), jwks_uri: z.url(), revocation_endpoint: z.url(),
  }).parse(await json(issuer + '/.well-known/openid-configuration', undefined, fetcher));
  if ([metadata.jwks_uri, metadata.revocation_endpoint].some((url) => new URL(url).origin !== issuer)) {
    throw new Error('Configuração de autenticação inesperada.');
  }
  return metadata;
}

async function identity(jwt: string, id: string, nonce: string, fetcher: typeof fetch) {
  const [head, body, signature, extra] = jwt.split('.');
  if (!head || !body || !signature || extra !== undefined) throw new Error('Identidade do ChatGPT inválida.');
  const header = z.object({ alg: z.literal('RS256'), kid: z.string() }).parse(
    JSON.parse(Buffer.from(head, 'base64url').toString('utf8')));
  const { jwks_uri } = await discover(fetcher);
  const jwks = z.object({ keys: z.array(z.object({
    kid: z.string(), kty: z.string(), alg: z.string().optional(), use: z.string().optional(),
    n: z.string().optional(), e: z.string().optional(),
  })) }).parse(await json(jwks_uri, undefined, fetcher));
  const key = jwks.keys.find((item) => item.kid === header.kid && item.kty === 'RSA' && item.n && item.e
    && (!item.alg || item.alg === 'RS256') && (!item.use || item.use === 'sig'));
  if (!key?.n || !key.e || !verify('sha256', Buffer.from(head + '.' + body),
    createPublicKey({ key: { kty: 'RSA', n: key.n, e: key.e }, format: 'jwk' }), Buffer.from(signature, 'base64url'))) {
    throw new Error('Assinatura da identidade do ChatGPT inválida.');
  }
  const claims = z.object({
    iss: z.literal(issuer), aud: z.union([z.literal(id), z.tuple([z.literal(id)])]), sub: z.string().min(1),
    exp: z.number(), nonce: z.literal(nonce), email: z.string().optional(),
  }).parse(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')));
  if (claims.exp * 1000 <= Date.now()) throw new Error('A autenticação do ChatGPT expirou.');
  return claims;
}

async function authorize(openBrowser: (url: string) => Promise<void>, params: URLSearchParams) {
  const state = params.get('state');
  const callbackPath = '/auth/callback';
  let complete: (query: URLSearchParams) => void = () => {};
  const server = createServer((request, response) => {
    const url = URL.parse(request.url ?? '/', 'http://127.0.0.1');
    const valid = request.method === 'GET' && url?.origin === 'http://127.0.0.1' && url.pathname === callbackPath
      && url.searchParams.getAll('state').length === 1 && url.searchParams.get('state') === state;
    response.writeHead(valid ? 200 : 404, { 'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store', connection: 'close' });
    response.end(valid ? 'Volte ao Tandem para conferir a conexão.' : 'Solicitação inválida.');
    if (valid) complete(url.searchParams);
  });
  let timer: NodeJS.Timeout | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Falha ao iniciar o login local.');
    const redirect = 'http://127.0.0.1:' + address.port + callbackPath;
    params.set('redirect_uri', redirect);
    const result = new Promise<URLSearchParams>((resolve, reject) => {
      complete = resolve;
      timer = setTimeout(() => reject(new Error('Tempo de login esgotado. Tente novamente.')), 120_000);
    });
    const [query] = await Promise.all([result, openBrowser(issuer + '/api/accounts/authorize?' + params)]);
    if (query.has('error')) throw new Error('Autorização do ChatGPT cancelada ou recusada.');
    return { query, redirect };
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

export class ChatGPTPlan {
  constructor(private readonly file: string, private readonly vault: Vault,
    private readonly openBrowser: (url: string) => Promise<void>, private readonly fetcher = fetch) {}

  private async read(): Promise<State> {
    const file = await readFile(this.file).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    return file ? storage.parse(JSON.parse(await this.vault.decrypt(file)))
      : { host: 'urn:uuid:' + randomUUID(), profiles: [] };
  }

  private async save(state: State) {
    await mkdir(dirname(this.file), { recursive: true });
    const temp = this.file + '.' + randomUUID();
    try {
      await writeFile(temp, await this.vault.encrypt(JSON.stringify(state)), { mode: 0o600, flag: 'wx' });
      await rename(temp, this.file);
    } finally {
      await rm(temp, { force: true });
    }
  }

  private async exchange(params: Record<string, string>) {
    return tokens.parse(await json(issuer + '/api/accounts/oauth/token', {
      method: 'POST', body: new URLSearchParams({ ...params, resource }),
    }, this.fetcher));
  }

  async status() {
    const { profiles, active } = await this.read();
    return { active, profiles: profiles.map(({ id, email, credentials }) => ({
      id, email, connected: Boolean(credentials), sharing: hasPlan(credentials?.scope),
    })) };
  }

  async connect(choose?: string) {
    const state = await this.read();
    const previous = state.profiles.find(({ id }) => id === choose);
    if (choose && !previous) throw new Error('Conexão do ChatGPT não encontrada.');
    await this.save(state);
    const verifier = random();
    const nonce = random();
    const { query, redirect } = await authorize(this.openBrowser, new URLSearchParams({
      client_id: previous?.id ?? 'dynamic_agent_client', ext_agent_host_id: state.host,
      ...(previous ? {
        ...(previous.email ? { login_hint: previous.email } : {}),
        ...(previous.credentials?.id_token ? { id_token_hint: previous.credentials.id_token } : {}),
      } : { agent_name_hint: 'Tandem' }),
      response_type: 'code', scope: 'openid profile email offline_access resource.invoke ' + permission,
      resource, nonce, state: random(), code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }));
    const id = clientId.parse(query.get('client_id') ?? previous?.id);
    const code = query.get('code');
    const existing = state.profiles.find((item) => item.id === id);
    if (!code || (previous && id !== previous.id)) throw new Error('A autorização retornou uma conexão diferente.');
    if (!existing) {
      state.profiles.push({ id });
      await this.save(state);
    }
    const credentials = await this.exchange({ grant_type: 'authorization_code', client_id: id,
      code, redirect_uri: redirect, code_verifier: verifier });
    if (!credentials.id_token) throw new Error('O ChatGPT não retornou uma identidade verificável.');
    const claims = await identity(credentials.id_token, id, nonce, this.fetcher);
    if (existing?.subject && existing.subject !== claims.sub) throw new Error('A conta retornada não corresponde à conexão original.');
    await this.save({ ...state, active: id, profiles: state.profiles.map((item) => item.id === id
      ? { id, subject: claims.sub, email: claims.email,
        credentials: { ...credentials, expiresAt: Date.now() + credentials.expires_in * 1000 } } : item) });
    return this.status();
  }

  async select(id: string) {
    const state = await this.read();
    if (!state.profiles.some((item) => item.id === id)) throw new Error('Conexão do ChatGPT não encontrada.');
    await this.save({ ...state, active: id });
    return this.status();
  }

  async disconnect() {
    const state = await this.read();
    const active = state.profiles.find(({ id }) => id === state.active);
    if (!active?.credentials) return true;
    const refresh = active.credentials.refresh_token;
    let revoked = !refresh;
    try {
      if (refresh) {
        const { revocation_endpoint } = await discover(this.fetcher);
        const response = await this.fetcher(revocation_endpoint, {
          method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
          body: new URLSearchParams({ client_id: active.id, token: refresh, token_type_hint: 'refresh_token' }),
        });
        revoked = response.status === 200;
      }
    } catch {
      revoked = false;
    } finally {
      active.credentials = undefined;
      await this.save(state);
    }
    return revoked;
  }

  private async access() {
    const state = await this.read();
    const active = state.profiles.find(({ id }) => id === state.active);
    const credentials = active?.credentials;
    if (!active || !credentials || !hasPlan(credentials.scope)) {
      throw new Error('Conecte o ChatGPT e autorize o uso da assinatura.');
    }
    if (credentials.expiresAt > Date.now() + 60_000) return credentials.access_token;
    if (!credentials.refresh_token) throw new Error('Reconecte sua conta do ChatGPT.');
    const next = await this.exchange({ grant_type: 'refresh_token', client_id: active.id,
      refresh_token: credentials.refresh_token });
    active.credentials = { ...credentials, ...next, expiresAt: Date.now() + next.expires_in * 1000 };
    await this.save(state);
    if (!hasPlan(active.credentials.scope)) throw new Error('Autorize o uso do plano do ChatGPT.');
    return active.credentials.access_token;
  }

  async models() {
    const data = z.object({ models: z.array(z.object({
      slug: z.string(), display_name: z.string(), visibility: z.string().optional(),
    })) }).parse(await json(resource + '/models', {
      headers: { authorization: 'Bearer ' + await this.access() },
    }, this.fetcher));
    return data.models.filter(({ visibility }) => visibility === 'list')
      .map(({ slug: id, display_name: label }) => ({ id, label }));
  }

  async generate(model: string, prompt: string, report?: ReportUsage) {
    const body = JSON.stringify({ model, input: [{ role: 'user', content: prompt }], stream: true, store: false });
    await report?.reserve?.(body);
    const response = await this.fetcher(resource + '/responses', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(90_000),
      headers: { authorization: 'Bearer ' + await this.access(), 'content-type': 'application/json', accept: 'text/event-stream' },
      body,
    });
    if (!response.ok) throw await generationError(response);
    if (!response.body) throw new Error('O ChatGPT retornou uma resposta vazia.');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let text = '';
    let pending = '';
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        pending += chunk.value;
        if (pending.length > 256_000) throw new Error('Resposta do ChatGPT grande demais.');
        const lines = pending.split('\n');
        pending = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data:') || line.trim() === 'data: [DONE]') continue;
          const event = z.object({ type: z.string(), delta: z.string().optional(), response: z.object({ usage: z.unknown() }).nullish() })
            .parse(JSON.parse(line.slice(5)));
          if (event.response?.usage) report?.(event.response.usage);
          if (event.type === 'response.completed') return text;
          if (event.type === 'response.output_text.delta') text += event.delta ?? '';
          if (text.length > 4096 || ['response.failed', 'response.incomplete', 'error'].includes(event.type)) {
            throw new Error('O ChatGPT não concluiu uma receita válida.');
          }
        }
      }
      throw new Error('A resposta do ChatGPT foi interrompida.');
    } finally {
      await reader.cancel().catch(() => {});
    }
  }
}
