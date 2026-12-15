import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ChatGPTPlan } from '../src/authoring/chatgpt-plan.js';

it('registers via loopback, validates identity, refreshes the plan, and uses only completed responses', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'tandem-chatgpt-test-'));
  const issuer = 'https://auth.openai.com';
  const api = 'https://api.openai.com/v1';
  const id = 'oaiapp_fixture';
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let nonce = '';
  let sawRefresh = false;
  let finished = true;
  let rejected = false;
  const scope = 'chatgpt.tokens.use.direct resource.invoke';
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const service: typeof fetch = async (request, init) => {
    if (request === issuer + '/.well-known/openid-configuration') return Response.json({
      issuer, jwks_uri: issuer + '/jwks', revocation_endpoint: issuer + '/revoke',
    });
    if (request === issuer + '/jwks') return Response.json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'fixture' }] });
    if (request === issuer + '/revoke') {
      expect(String(init?.body)).toContain('token=refresh-2');
      return new Response();
    }
    if (request === issuer + '/api/accounts/oauth/token') {
      const form = new URLSearchParams(String(init?.body));
      expect(form.get('client_id')).toBe(id);
      if (form.get('grant_type') === 'refresh_token') {
        expect(form.get('refresh_token')).toBe('refresh-1');
        sawRefresh = true;
        return Response.json({ access_token: 'access-2', refresh_token: 'refresh-2', expires_in: 3600 });
      }
      expect(form.get('code')).toBe('one-time-code');
      expect(form.get('code_verifier')).toMatch(/^[\w-]{43}$/);
      const jwt = encode({ alg: 'RS256', kid: 'fixture' }) + '.' + encode({
        iss: issuer, aud: id, sub: 'subject', nonce, exp: Date.now() / 1000 + 120, email: 'fixture@example.com',
      });
      return Response.json({ access_token: 'access-1', refresh_token: 'refresh-1', expires_in: 1, scope,
        id_token: jwt + '.' + sign('sha256', Buffer.from(jwt), privateKey).toString('base64url') });
    }
    expect(init?.headers).toMatchObject({ authorization: 'Bearer access-2' });
    if (request === api + '/models') return Response.json({
      models: [{ slug: 'fixture', display_name: 'Fixture', visibility: 'list' },
        { slug: 'hidden', display_name: 'Hidden', visibility: 'hidden' }],
    });
    expect(request).toBe(api + '/responses');
    expect(init?.headers).toMatchObject({ accept: 'text/event-stream' });
    expect(JSON.parse(String(init?.body))).toEqual({
      model: 'fixture', input: [{ role: 'user', content: 'prompt' }], store: false, stream: true,
    });
    if (rejected) return Response.json({ error: {
      code: 'subscription_sharing_unsupported_capability', param: 'input', message: 'private prompt text',
    } }, { status: 400, headers: { 'x-request-id': 'req_fixture' } });
    return new Response('data: {"type":"response.output_text.delta","delta":"{}"}\n\n'
      + (finished ? 'data: {"type":"response.completed","response":{"usage":{"input_tokens":17,"output_tokens":2}}}\n\n' : ''));
  };
  const plan = new ChatGPTPlan(join(directory, 'vault'), {
    encrypt: async (text) => Buffer.from(text), decrypt: async (data) => data.toString(),
  }, async (login) => {
    const url = new URL(login);
    expect(url.searchParams.get('client_id')).toBe('dynamic_agent_client');
    expect(url.searchParams.get('ext_agent_host_id')).toMatch(/^urn:uuid:/);
    nonce = url.searchParams.get('nonce')!;
    const redirect = new URL(url.searchParams.get('redirect_uri')!);
    redirect.search = 'code=one-time-code&client_id=' + id;
    redirect.searchParams.set('state', 'invalid');
    expect((await fetch(redirect)).status).toBe(404);
    redirect.searchParams.set('state', url.searchParams.get('state')!);
    expect((await fetch(redirect)).status).toBe(200);
  }, service);
  try {
    expect(await plan.connect()).toMatchObject({ active: id, profiles: [{ email: 'fixture@example.com', sharing: true }] });
    expect(await plan.models()).toEqual([{ id: 'fixture', label: 'Fixture' }]);
    expect(sawRefresh).toBe(true);
    let counters;
    expect(await plan.generate('fixture', 'prompt', usage => { counters = usage; })).toBe('{}');
    expect(counters).toEqual({ input_tokens: 17, output_tokens: 2 });
    finished = false;
    await expect(plan.generate('fixture', 'prompt')).rejects.toThrow('interrompida');
    rejected = true;
    await expect(plan.generate('fixture', 'prompt')).rejects.toThrow(
      /^O ChatGPT recusou os parâmetros desta geração\. \(400 · subscription_sharing_unsupported_capability · input · req_fixture\)$/);
    expect(await plan.disconnect()).toBe(true);
    expect(await plan.status()).toMatchObject({ active: id, profiles: [{ sharing: false, connected: false }] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
