import { expect, it, vi } from 'vitest';
import { isSubscription, listProviderModels } from '../src/authoring/provider-setup.js';

it.each([
  ['codex-api', 'https://api.openai.com/v1/models'],
  ['claude-api', 'https://api.anthropic.com/v1/models'],
] as const)('tests %s against its official endpoint without allowing redirects', async (provider, url) => {
  const service = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ data: [{ id: 'fixture-model' }] }));
  expect(await listProviderModels(provider, 'fixture-key', service)).toEqual(['fixture-model']);
  expect(service).toHaveBeenCalledWith(url, expect.objectContaining({
    headers: expect.objectContaining(provider === 'claude-api' ? { 'x-api-key': 'fixture-key' }
      : { authorization: 'Bearer fixture-key' }), redirect: 'error',
  }));
});

it('returns a generic failure for rejected credentials without including their values', async () => {
  const service = vi.fn<typeof fetch>().mockResolvedValue(new Response('fixture-key', { status: 401 }));
  await expect(listProviderModels('codex-api', 'fixture-key', service)).rejects.toThrow('chave foi recusada');
});

it('distinguishes subscription logins from API credentials or malformed status', () => {
  expect(isSubscription('codex-account', 'Logged in using ChatGPT')).toBe(true);
  expect(isSubscription('codex-account', 'Logged in using an API key')).toBe(false);
  expect(isSubscription('claude-account', '{"authMethod":"claude.ai"}')).toBe(true);
  expect(isSubscription('claude-account', '{"authMethod":"api_key"}')).toBe(false);
  expect(isSubscription('claude-account', 'error')).toBe(false);
});
