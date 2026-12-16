import { z } from 'zod';
import { readDiscovery } from './catalog.js';

export const StoreAppId = z.string().regex(/^[1-9]\d{0,9}$/);
export const LookupTerm = z.string().trim().min(2).max(96);
const itemSchema = z.object({ type: z.literal('app'), id: z.int().positive(), name: z.string().min(1).max(200) });
const steam = 'https://store.steampowered.com';
const wikidata = 'https://query.wikidata.org/sparql';
const product = z.object({
  type: z.literal('game'), name: z.string().min(1).max(200),
  platforms: z.object({ windows: z.boolean() }),
  categories: z.array(z.object({ id: z.int(), description: z.string() })).default([]),
});

async function json(endpoint: string, params: Record<string, string>, fetcher: typeof fetch) {
  const url = new URL(endpoint);
  url.search = new URLSearchParams(params).toString();
  const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(6500),
    headers: { accept: 'application/json', 'user-agent': 'Tandem/0.0.8 (https://github.com/rfsants001/tandem)' } });
  if (!response.ok) throw new Error('Não foi possível consultar a fonte pública agora.');
  return response.json() as Promise<unknown>;
}

export async function searchGames(term: string, fetcher = fetch) {
  const request = LookupTerm.parse(term);
  const results = z.object({ items: z.array(z.unknown()).default([]) }).parse(await json(
    steam + '/api/storesearch/', { term: request, l: 'portuguese', cc: 'BR' }, fetcher));
  return results.items.flatMap((value) => {
    const result = itemSchema.safeParse(value);
    return result.success ? [{ id: String(result.data.id), name: result.data.name }] : [];
  }).slice(0, 8);
}

async function lookupEngine(id: string, fetcher: typeof fetch) {
  const query = `SELECT ?game ?engineLabel WHERE {
    ?game wdt:P1733 "${id}" .
    ?game wdt:P408 ?engine .
    SERVICE wikibase:label { bd:serviceParam wikibase:language "pt,en". }
  } LIMIT 8`;
  const value = await json(wikidata, { query, format: 'json' }, fetcher);
  const result = z.object({ results: z.object({ bindings: z.array(z.object({
    game: z.object({ value: z.string().regex(/^http:\/\/www\.wikidata\.org\/entity\/Q\d+$/) }),
    engineLabel: z.object({ value: z.string().min(1).max(100) }),
  })) }) }).parse(value);
  const found = result.results.bindings.filter(({ engineLabel }) => !/^Q\d+$/.test(engineLabel.value));
  if (!found.length || new Set(found.map(({ game }) => game.value)).size !== 1) return null;
  const names = [...new Set(found.map(({ engineLabel }) => engineLabel.value))];
  return { names, url: 'https://www.wikidata.org/wiki/' + found[0]!.game.value.split('/').pop() };
}

export async function lookupGame(id: string, directory: string, fetcher = fetch) {
  const appId = StoreAppId.parse(id);
  const curated = (await readDiscovery(directory)).find((entry) => entry.steamId === appId);
  const details = json(steam + '/api/appdetails', { appids: appId, l: 'english', cc: 'BR' }, fetcher);
  const engine = curated ? Promise.resolve(null) : lookupEngine(appId, fetcher).catch(() => null);
  const [data, community] = await Promise.all([details, engine]);
  const response = z.record(z.string(), z.object({ success: z.boolean(), data: z.unknown().optional() })).parse(data);
  const app = product.safeParse(response[appId]?.data);
  if (!response[appId]?.success || !app.success) throw new Error('O resultado selecionado não é uma ficha de jogo disponível na Steam.');
  const { name, categories, platforms } = app.data;
  const nativeCoop = categories.filter(({ description }) => /co[- ]?op/i.test(description)).map(({ description }) => description);
  const remotePlayTogether = categories.some(({ description }) => description.toLowerCase() === 'remote play together');
  const engines = curated ? [curated.engine] : community?.names ?? [];
  const assessment = !platforms.windows ? 'A ficha não indica uma versão Windows.'
    : curated?.status === 'needs-adaptation' ? 'Ficha de pesquisa. Ainda falta integrar o jogo.'
    : curated ? 'Há uma ficha no Tandem. A instalação ainda depende do build.'
      : !engines.length ? 'Sem evidência suficiente. Identifique a engine e o runtime no build instalado.'
        : engines.some((value) => /unity/i.test(value)) ? 'Candidato a análise. Confirme Unity Mono ou IL2CPP no build.'
          : 'A engine tem referência pública. O suporte precisa ser demonstrado com um adaptador para o build.';
  return {
    name, windows: platforms.windows, nativeCoop, remotePlayTogether, engines, assessment,
    evidence: curated?.capabilities ?? [],
    sources: [{ label: 'Ficha na Steam', url: steam + '/app/' + appId },
      ...(community ? [{ label: 'Engine no Wikidata', url: community.url }] : [])],
  };
}
