import { expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { lookupGame, searchGames } from '../src/library/game-lookup.js';

const catalog = fileURLToPath(new URL('../../../games', import.meta.url));

it('finds Steam titles by name and excludes store bundles', async () => {
  const service = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [
    { type: 'bundle', id: 100, name: 'Bundle' }, { type: 'app', id: 620, name: 'Portal 2' },
  ] }));
  await expect(searchGames('Portal 2', service)).resolves.toEqual([{ id: '620', name: 'Portal 2' }]);
  const url = service.mock.calls[0]![0] as URL;
  expect(url.origin).toBe('https://store.steampowered.com');
  expect(url.searchParams.get('term')).toBe('Portal 2');
});

it('reports curated evidence and tries public engine metadata for an unknown game', async () => {
  const service = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === 'query.wikidata.org') return Response.json({ results: { bindings: [{
      game: { value: 'http://www.wikidata.org/entity/Q1470238' }, engineLabel: { value: 'Source' },
    }] } });
    const id = url.searchParams.get('appids')!;
    return Response.json({ [id]: { success: true, data: { type: 'game', name: 'Fixture',
      platforms: { windows: true }, categories: [{ id: 38, description: 'Online Co-op' }] } } });
  });
  await expect(lookupGame('5064340', catalog, service)).resolves.toMatchObject({
    engines: ['Unity Mono'], assessment: expect.stringContaining('depende do build'),
  });
  await expect(lookupGame('5133900', catalog, service)).resolves.toMatchObject({
    engines: ['Unity IL2CPP'], evidence: expect.arrayContaining(['Pacote CanEmAll-Coop 0.1.3']),
  });
  await expect(lookupGame('620', catalog, service)).resolves.toMatchObject({
    engines: ['Source'], nativeCoop: ['Online Co-op'],
    assessment: expect.stringContaining('precisa ser demonstrado'),
  });
});

it('keeps the engine unknown if Wikidata lacks evidence or is unavailable', async () => {
  const service = vi.fn<typeof fetch>().mockImplementation(async (input) => {
    if (String(input).includes('wikidata')) return new Response(null, { status: 503 });
    return Response.json({ '420': { success: true, data: { type: 'game', name: 'Fixture', platforms: { windows: true } } } });
  });
  await expect(lookupGame('420', catalog, service)).resolves.toMatchObject({
    engines: [], assessment: expect.stringContaining('Sem evidência suficiente'),
  });
  await expect(lookupGame('1" }', catalog, service)).rejects.toThrow();
});
