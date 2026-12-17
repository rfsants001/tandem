import { z } from 'zod';
import { nexusHeaders, query } from './sources.js';

const text = z.string().trim().min(1).max(120).regex(/^[^\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/);
const component = z.string().regex(/^[\w][\w.-]{0,79}$/);
// "Online" alone often describes cosmetics, soundtrack packs or community links.
const coop = /multi[ _-]?player|co[ _-]?op(?:erativ[eo])?(?![a-z])|play(?:ing)? (?:online|together|with friends)|(?:campaign|adventure) together|online (?:mode|play|coop)|up to \d+ players/i;
const summary = (raw:string) => raw.replace(/https?:\/\/\S+|[\x00-\x1f\u202a-\u202e\u2066-\u2069]/gi,' ').trim().slice(0,156);
export type Listing = { id: string; source: string; name: string; version: string; origin: string; description?: string };
const titleKey = (name: string) => name.normalize('NFKD').replace(/[^\w\s-]/g, '').trim().toLowerCase();

async function github(title: string, fetcher: typeof fetch): Promise<Listing[]> {
  const q = '"' + title + '" (multiplayer OR coop OR together) in:name,description';
  const data = await query('https://api.github.com/search/repositories?per_page=8&sort=stars&q=' +
    encodeURIComponent(q.replace(/[()]/g, '')), fetcher);
  const candidates = z.object({ items: z.array(z.unknown()) }).parse(data).items.flatMap(item => {
    const repo = z.object({ full_name: z.string().regex(/^[\w-]+\/[\w][\w.-]{0,78}$/),
      archived: z.literal(false), fork: z.literal(false), description: z.string().nullable() }).safeParse(item);
    if (!repo.success) return [];
    const name = repo.data.full_name;
    const words = name + ' ' + (repo.data.description ?? '');
    if ((!coop.test(words) && !/together/i.test(name)) || !titleKey(words).replace(/[-_\s]+/g, '').includes(titleKey(title).replace(/[-_\s]+/g, ''))) return [];
    return [{name,description:summary(repo.data.description ?? '')}];
  }).slice(0,4);
  return Promise.all(candidates.map(async ({name,description}) => {
    const latest = await query('https://api.github.com/repos/' + name + '/releases/latest', fetcher).catch(() => null);
    const tag = z.object({tag_name: component}).safeParse(latest);
    return { id: 'gh-' + name, name, description, version: tag.success ? tag.data.tag_name : 'sem versão confirmada',
      origin: 'GitHub', source: 'https://github.com/' + name + '/releases' };
  }));
}

async function thunderstore(title: string, fetcher: typeof fetch): Promise<Listing[]> {
  const slug = titleKey(title).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!slug) return [];
  const base = 'https://thunderstore.io/c/' + slug + '/';
  const entries = z.array(z.unknown()).parse(await query(base + 'api/v1/package/', fetcher, {}, 12_000_000));
  const found: Listing[] = [];
  const version = z.object({version_number: component, description: z.string().max(1024), is_active: z.literal(true)});
  for (const row of entries) {
    const pkg = z.object({name: component, owner: component, is_deprecated: z.literal(false),
      versions: z.array(z.unknown()).min(1)}).safeParse(row);
    if (!pkg.success) continue;
    const {owner, name, versions} = pkg.data;
    const current = version.safeParse(versions[0]);
    if (!current.success || (!coop.test(name + ' ' + current.data.description) && !/together/i.test(name))) continue;
    found.push({ id: 'ts-' + owner + '-' + name, name: owner + '/' + name, version: current.data.version_number,
      origin: 'Thunderstore', description:summary(current.data.description), source: base + 'p/' + owner + '/' + name + '/' });
    if (found.length >= 6) break;
  }
  return found;
}

async function nexus(title: string, key: string, domain: string | undefined, fetcher: typeof fetch): Promise<Listing[]> {
  const filter = { ...(domain ? {gameDomainName: [{value: domain, op: 'EQUALS'}]} :
    {gameName: [{value: title, op: 'WILDCARD'}]}), status: [{value: 'published',op:'EQUALS'}],
    filter: [{op: 'OR', filter: ['coop','co-op','multiplayer','together'].map(value => ({ name:[{op:'WILDCARD',value}]}))}] };
  const result = await query('https://api.nexusmods.com/v2/graphql', fetcher, {
    method: 'POST', headers: {...nexusHeaders(key), 'Content-Type':'application/json'},
    body: JSON.stringify({ query: 'query Tandem($filter: ModsFilter!) { mods(filter:$filter,count:8) { nodes { name modId version adult game { domainName } } } }', variables: {filter} }),
  });
  const data = z.object({data: z.object({mods: z.object({nodes: z.array(z.unknown())})})}).parse(result);
  return data.data.mods.nodes.flatMap(node => {
    const item = z.object({ name: text, modId: z.int().positive(), version: text, adult: z.literal(false),
      game: z.object({domainName: z.string().regex(/^[a-z0-9-]+$/)}) }).safeParse(node);
    if (!item.success || (domain && item.data.game.domainName !== domain) || !/multi[ _-]?player|co[ _-]?op|together/i.test(item.data.name)) return [];
    const { name, version, game, modId } = item.data;
    return [{id: 'nx-' + game.domainName + '-' + modId, name, version, origin: 'Nexus Mods',
      source: 'https://www.nexusmods.com/' + game.domainName + '/mods/' + modId}];
  });
}

// User-initiated, bounded queries. Online results cannot supply installation instructions.
export async function research(title: string, key?: string, domain?: string, fetcher = fetch) {
  const term = title.replace(/\s*[:·-]?\s*(?:legacy|special|definitive) edition$/i, '').trim();
  if (!titleKey(term) || /[\x00-\x1f\\/:"]{2}|[\\/]/.test(term)) throw new Error('Use apenas o nome público do jogo.');
  const jobs: [string, Promise<Listing[]>][] = [['GitHub', github(term,fetcher)], ['Thunderstore', thunderstore(term,fetcher)]];
  if (key) jobs.push(['Nexus Mods', nexus(term,key,domain,fetcher)]);
  const done = await Promise.allSettled(jobs.map(([,p])=>p));
  return { items: done.flatMap(x => x.status === 'fulfilled' ? x.value : []),
    unavailable: done.flatMap((x,i) => x.status === 'rejected' ? [jobs[i]![0]] : []), nexus: Boolean(key) };
}
