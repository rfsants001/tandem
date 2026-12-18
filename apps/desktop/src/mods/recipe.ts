import { createHash } from 'node:crypto';
import { z } from 'zod';

export const digest = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
export const hash = z.string().regex(/^[a-f0-9]{64}$/);
const tag = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(80);
const path = z.string().max(220).regex(/^[\w][\w .'-]*(?:\/[\w][\w .'-]*)*$/)
  .refine(p => p.split('/').every(x => !/[ .]$/.test(x) && !/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(x)));
const file = z.strictObject({ path, sha256: hash });
const name = z.string().regex(/^[a-zA-Z][\w-]{0,47}$/);
export const selection = z.strictObject({ key: name, enabled: z.boolean() });
export type Selection = z.infer<typeof selection>;
const field = selection.extend({ section: name, label: z.string().min(1).max(96) });
const official = z.url({ protocol: /^https$/ }).max(480).refine(raw => {
  const url = new URL(raw);
  return !url.username && !url.password && !url.port && !url.hash && !url.search &&
    /^[a-z0-9.-]+\.[a-z]+$/.test(url.hostname);
});
const nexus = z.strictObject({ domain: z.string().regex(/^[a-z0-9-]{1,64}$/),
  mod: z.int().positive(), file: z.int().positive() });
const archive = z.strictObject({
  title: z.string().min(1).max(100), sha256: hash, bytes: z.int().positive().max(256 * 1024 * 1024),
  nexus: nexus.optional(), url: official.optional(),
  members: z.array(file.extend({ member: path, original: hash.optional() })).min(1).max(96),
}).refine(x => Boolean(x.nexus) !== Boolean(x.url));
export type Archive = z.infer<typeof archive>;
export const recipeSchema = z.strictObject({
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  label: z.string().min(1).max(72),
  checks: z.array(file).min(1).max(24),
  archives: z.array(archive).min(1).max(8),
  config: z.strictObject({
    path: path.refine(x => /\.(ini|cfg)$/i.test(x)), fields: z.array(field).min(1).max(16),
  }).optional(),
}).refine(r => {
  const paths = [...r.checks.map(c => c.path), ...r.archives.flatMap(a => a.members.map(m => m.path)),
    ...(r.config ? [r.config.path] : [])].map(p => p.toLowerCase());
  const keys = r.config?.fields.map(f => f.key.toLowerCase()) ?? [];
  return r.checks.some(file => /\.exe$/i.test(file.path)) && new Set(paths).size === paths.length &&
    new Set(keys).size === keys.length && !paths.some(p => /(^|\/)(saves?|saved|savegames?|savedgames?|profiles?|userdata)(\/|$)|\.(sav|save|bsg|ess|bat|cmd|ps1|lnk)$/i.test(p));
});
export type Recipe = z.infer<typeof recipeSchema>;
export function fingerprint(id: string, recipe: Recipe) {
  return digest(JSON.stringify([id, recipeSchema.parse(recipe)]));
}
export function normalize(recipe: Recipe, input: Selection[]) {
  const fields = recipe.config?.fields ?? [];
  if (input.length > fields.length || new Set(input.map(x => x.key)).size !== input.length ||
    input.some(x => !fields.some(f => f.key === x.key))) throw new Error('Opções fora do catálogo para esta versão.');
  return fields.map(f => ({ key: f.key, enabled: input.find(x => x.key === f.key)?.enabled ?? f.enabled }));
}

// An invitation is a reference to local catalog data, never a command, credential, host path or URL.
const code = z.strictObject({ id: tag, pin: hash, flags: z.string().regex(/^[01]{0,16}$/) });
export function encodeSetup(id: string, pin: string, config: Selection[]) {
  const data = code.parse({ id, pin, flags: config.map(f => Number(f.enabled)).join('') });
  return 'TMOD1.' + Buffer.from(JSON.stringify(data)).toString('base64url');
}
export function decodeSetup(value: string) {
  try {
    if (!/^TMOD1\.[\w-]{1,400}$/.test(value)) throw new Error();
    const raw = Buffer.from(value.slice(6), 'base64url');
    const result = code.parse(JSON.parse(raw.toString()));
    if (raw.toString('base64url') !== value.slice(6)) throw new Error();
    return result;
  } catch { throw new Error('Código de preparação inválido. Copie novamente no PC do anfitrião.'); }
}
export function invitedOptions(id: string, recipe: Recipe, value: string) {
  const data = decodeSetup(value);
  if (data.id !== id || data.pin !== fingerprint(id, recipe) || data.flags.length !== (recipe.config?.fields.length ?? 0)) {
    throw new Error('O código exige outra versão do jogo, do catálogo ou do mod.');
  }
  return (recipe.config?.fields ?? []).map((field, i) => ({ key: field.key, enabled: data.flags[i] === '1' }));
}

// Keep unrelated lines, including local controls. No generative values or executable scripts.
export function sectionName(line: string) {
  const source = line.trim();
  if (!source.startsWith('[')) return null;
  const name = /^\[([^\[\]\r\n]+)\]\s*(?:[;#].*)?$/.exec(source)?.[1]?.trim();
  if (!name) throw new Error('Cabeçalho INI ambíguo. Arquivo preservado.');
  return name.toLowerCase();
}

export function configBytes(recipe: Recipe, before: Buffer | null, input: Selection[]) {
  const values = normalize(recipe, input);
  const text = before?.toString('utf8') ?? '';
  if (/[\0\ufffd]/.test(text)) throw new Error('Codificação de configuração incompatível. Arquivo preservado.');
  const newline = text.includes('\n') && !text.includes('\r\n') ? '\n' : '\r\n';
  const lines = text ? text.replace(/\r?\n$/, '').split(/\r?\n/) : [];
  for (const { section, key } of recipe.config?.fields ?? []) {
    const value = Number(values.find(v => v.key === key)!.enabled);
    const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    const heads = lines.flatMap((line,i) => sectionName(line) === section.toLowerCase() ? [i] : []);
    if (heads.length > 1) throw new Error('Seção repetida. Configuração preservada.');
    const start = heads[0] ?? (lines.push('[' + section + ']') - 1);
    let found = false;
    let i = start + 1;
    for (; i < lines.length && sectionName(lines[i]!) === null; i++) {
      const line = lines[i]!;
      if (!eq(line.split('=')[0]!.trim(), key)) continue;
      if (found || !/^[\w\s-]+=\s*[01]\s*(?:[;#].*)?$/.test(line)) throw new Error('Valor não reconhecido ou duplicado. Configuração preservada.');
      lines[i] = line.replace(/(=\s*)[01]/, (_, prefix) => prefix + value);
      found = true;
    }
    if (!found) lines.splice(i, 0, key + '=' + value);
  }
  return Buffer.from(lines.join(newline) + newline);
}
