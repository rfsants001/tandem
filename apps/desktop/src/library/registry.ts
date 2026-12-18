import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { recipeSchema, type Recipe, fingerprint } from '../mods/recipe.js';
import { GameBuildMismatch, verifyBuildFiles } from '../installer/transaction.js';

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const scriptReview = z.strictObject({
  program: z.string().max(256).regex(/^(?:[a-z0-9_][a-z0-9_ .'-]*\/)*[a-z0-9_][a-z0-9_ .'-]*\.exe$/i),
  buildLabel: z.string().min(1).max(48), build: sha, original: sha, archive: sha,
  script: z.string().max(256).regex(/^(?:[a-z0-9_][a-z0-9_ .'-]*\/)*[a-z_][a-z0-9_]{0,63}\.u$/i),
});
export type ScriptReview = z.infer<typeof scriptReview>;

const entry = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/), name: z.string().min(1).max(100), version: z.string().min(1).max(32),
  source: z.url({ protocol: /^https$/ }), steamIds: z.array(z.string().regex(/^\d+$/)),
  executables: z.array(z.string().regex(/^[\w .'-]+\.exe$/i)),
  supportedExecutable: z.string().regex(/^[\w .'-]+\.exe$/i),
  github: z.string().regex(/^[\w.-]+\/[\w.-]+$/).optional(),
  scriptReview: scriptReview.optional(),
  installs: z.array(recipeSchema).min(1).max(16).optional(),
  packageSlug: z.string().regex(/^[a-z0-9-]+$/).optional(),
  connection: z.union([
    z.strictObject({
      mode: z.enum(['direct', 'dedicated-server']), transport: z.enum(['tcp', 'udp']),
      port: z.int().min(1).max(65535), join: z.string().min(1).max(100),
    }),
    z.strictObject({ mode: z.literal('steam-friends'), join: z.string().min(1).max(100) }),
  ]),
  dependencies: z.array(z.strictObject({ name: z.string().min(1).max(100), delivery: z.enum(['bundled', 'separate']) })),
  releases: z.array(z.strictObject({ build: z.string().regex(/^\d+\.\d+\.\d+$/),
    variant: z.string(), dependency: z.string() })),
});

export async function readRecommendations(catalog: string) {
  const { entries } = z.strictObject({ entries: z.array(entry) }).parse(
    JSON.parse(await readFile(join(catalog, 'mod-recommendations.json'), 'utf8')));
  return entries;
}

export type Candidate = z.infer<typeof entry>;

export async function matchesRecipe(target: string, recipe: Recipe, verify = verifyBuildFiles) {
  try { await verify(target, recipe.checks); return true; }
  catch (e) { if (e instanceof GameBuildMismatch) return false; throw e; }
}

export function installationEvidence(candidate: Candidate, recipe: Recipe) {
  return {
    id: candidate.id, name: candidate.name, version: recipe.version, source: candidate.source,
    mode: candidate.connection.mode, pin: fingerprint(candidate.id, recipe),
    installation: 'available' as const, coop: 'testing' as const, save: 'unverified' as const,
    summary: 'Instalação disponível · Co-op em teste · Save do host sem validação',
  };
}

export async function availableInstallation(target: string, candidates: Candidate[]) {
  for (const candidate of candidates) {
    for (const recipe of candidate.installs ?? []) {
      if (await matchesRecipe(target, recipe)) return installationEvidence(candidate, recipe);
    }
  }
  return null;
}
