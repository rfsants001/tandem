import { z } from 'zod';
import { GameProfileSchema, RelativePathSchema, Sha256Schema } from '@tandem/contracts';

export const LibraryIdSchema = z.string().regex(/^(?:steam-\d+|manual-[a-f0-9]{64})$/);
export const ArtKindSchema = z.enum(['cover', 'banner']);
export type ArtKind = z.infer<typeof ArtKindSchema>;

export const CatalogEvidenceSchema = z.strictObject({
  schema: z.literal('tandem.compatibility/1'),
  buildSha256: Sha256Schema,
  modVersion: z.string().min(1),
  source: z.url({ protocol: /^https$/ }),
  testedPlayers: z.int().min(2),
  testedAt: z.iso.date(),
  method: z.string().min(1),
  fingerprints: z.array(z.strictObject({ path: RelativePathSchema, sha256: Sha256Schema })).min(1).optional(),
  capabilities: z.array(z.string().min(1)).min(1),
});

export const LibraryEntrySchema = z.strictObject({
  id: LibraryIdSchema,
  name: z.string(),
  source: z.enum(['steam', 'manual']),
  engine: z.string(),
  evidence: z.array(z.string()),
  engineVersion: z.string().optional(),
  buildId: z.string().optional(),
  executable: z.strictObject({ path: z.string(), sha256: Sha256Schema, machine: z.enum(['x86', 'x64', 'arm64']) }).optional(),
  status: z.enum(['verified', 'experimental', 'needs-adaptation', 'unavailable']),
  installation: z.strictObject({
    id: z.string(), name: z.string(), version: z.string(), pin: Sha256Schema, source: z.string(), mode: z.string(),
    installation: z.literal('available'), coop: z.literal('testing'), save: z.literal('unverified'), summary: z.string(),
  }).optional(),
  reason: z.string(),
  profile: GameProfileSchema.pick({ level: true, runtime: true, knownIssues: true }).nullable(),
  compatibility: CatalogEvidenceSchema.nullable(),
});

export type LibraryEntry = z.infer<typeof LibraryEntrySchema>;
export type CatalogEvidence = z.infer<typeof CatalogEvidenceSchema>;
const discoveryStatus = z.enum(['observed', 'experimental', 'unavailable', 'unknown']);
export const DiscoveryGameSchema = z.strictObject({
  slug: z.string().regex(/^[a-z0-9-]+$/), name: z.string().min(1), engine: z.string().min(1),
  genre: z.string().min(1), steamId: z.string().regex(/^\d+$/).optional(), executable: z.string().min(1),
  status: z.enum(['experimental', 'needs-adaptation']),
  matrix: z.strictObject({
    presence: discoveryStatus, avatars: discoveryStatus, world: discoveryStatus,
    progress: discoveryStatus, 'host-save': discoveryStatus, reconnect: discoveryStatus.optional(),
  }),
  capabilities: z.array(z.string().min(1)), details: z.string().min(1),
});
export type DiscoveryGame = z.infer<typeof DiscoveryGameSchema>;
export const artworkSchema = z.string().regex(/^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/).nullable();
