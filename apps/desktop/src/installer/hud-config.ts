import { z } from 'zod';

const key = z.string().regex(/^[A-Za-z][A-Za-z0-9]*$/);
export const HudConfig = z.strictObject({
  format: z.literal('bepinex-ini'),
  path: z.string().regex(/^BepInEx\/config\/[A-Za-z0-9][A-Za-z0-9._-]*\.cfg$/),
  section: z.string().regex(/^[A-Za-z0-9_-]+$/),
  keys: z.strictObject({ corner: key, palette: key, size: key, language: key })
    .refine((keys) => new Set(Object.values(keys)).size === 4, 'Chaves do HUD precisam ser distintas.'),
});

export const HudOptions = z.strictObject({
  corner: z.enum(['BottomRight', 'BottomLeft', 'TopRight', 'TopLeft', 'Off']),
  palette: z.enum(['Neon', 'Amber', 'Mono']),
  size: z.enum(['Compact', 'Normal', 'Large']),
  language: z.enum(['Portuguese', 'English']),
});
export type HudOptions = z.infer<typeof HudOptions>;
export const defaultHudOptions: HudOptions = {
  corner: 'BottomRight', palette: 'Neon', size: 'Normal', language: 'Portuguese',
};

export function readHudOptions(config: z.infer<typeof HudConfig>, original: Buffer | null) {
  const options = { ...defaultHudOptions };
  let inside = false;
  for (const line of original?.toString('utf8').split(/\r?\n/) ?? []) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/)?.[1];
    if (header !== undefined) inside = header === config.section;
    if (!inside) continue;
    const match = line.match(/^\s*([A-Za-z][A-Za-z0-9]*)\s*=\s*([A-Za-z0-9_-]+)\s*$/);
    if (!match) continue;
    const field = (Object.keys(config.keys) as (keyof HudOptions)[]).find((name) => config.keys[name] === match[1]);
    if (!field) continue;
    const parsed = HudOptions.safeParse({ ...options, [field]: match[2] });
    if (parsed.success) Object.assign(options, parsed.data);
  }
  return options;
}

function mergeSection(source: string, section: string, entries: ReadonlyMap<string, string>) {
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source ? source.split(/\r?\n/) : [];
  const output: string[] = [];
  const pending = new Map(entries);
  let inside = false;
  let found = false;
  const appendPending = () => {
    for (const [name, value] of pending) output.push(name + ' = ' + value);
    pending.clear();
  };
  for (const line of lines) {
    const header = line.match(/^\s*\[([^\]]+)\]\s*$/)?.[1];
    if (header !== undefined) {
      if (inside) appendPending();
      inside = header === section;
      found ||= inside;
    }
    const name = inside ? line.match(/^\s*([A-Za-z][A-Za-z0-9]*)\s*=/)?.[1] : undefined;
    if (name && entries.has(name)) {
      if (pending.has(name)) output.push(name + ' = ' + pending.get(name));
      pending.delete(name);
    } else output.push(line);
  }
  if (!found) {
    if (output.length && output.at(-1)) output.push('');
    output.push('[' + section + ']');
  }
  appendPending();
  if (output.at(-1) !== '') output.push('');
  return output.join(newline);
}

export function compileHud(config: z.infer<typeof HudConfig>, options: HudOptions, original: Buffer | null, variant?: Buffer) {
  const text = (buffer: Buffer | undefined | null) => buffer?.toString('utf8').replace(/^\uFEFF/, '') ?? '';
  let current = text(original);
  if (variant) {
    const sections = new Map<string,Map<string,string>>();
    let section = '';
    for (const line of text(variant).trimEnd().split('\n')) {
      const header = line.match(/^\[([A-Za-z0-9_-]+)\]$/)?.[1];
      if (header) {
        if (sections.has(header) || header.toLowerCase() === config.section.toLowerCase()) throw new Error('Seção inválida na variante.');
        section = header;
        sections.set(section, new Map());
        continue;
      }
      const match = line.match(/^([A-Za-z][A-Za-z0-9]*) = ([A-Za-z0-9_-]+|\d+\.\d+)$/);
      const fields = sections.get(section);
      if (!fields || !match || fields.has(match[1]!)) throw new Error('A variante contém uma configuração inválida.');
      fields.set(match[1]!, match[2]!);
    }
    for (const [group, fields] of sections) current = mergeSection(current, group, fields);
  }
  const entries = new Map(Object.entries(config.keys).map(([field, name]) => [name, options[field as keyof HudOptions]]));
  return Buffer.from(mergeSection(current, config.section, entries));
}
