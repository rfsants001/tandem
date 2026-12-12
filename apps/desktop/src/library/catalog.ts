import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { GameProfileSchema, type GameProfile } from '@tandem/contracts';
import { parseDocument } from 'yaml';
import { CatalogEvidenceSchema, DiscoveryGameSchema, type CatalogEvidence } from '../shared/library.js';

export interface CatalogProfile {
  profile: GameProfile;
  evidence?: CatalogEvidence;
}

export async function readDiscovery(directory: string) {
  const file = await readFile(join(directory, 'discovery.json'), 'utf8');
  return DiscoveryGameSchema.array().parse(JSON.parse(file));
}

export async function readCatalog(directory: string): Promise<CatalogProfile[]> {
  const folders = await readdir(directory, { withFileTypes: true }).catch(() => []);
  const profiles: CatalogProfile[] = [];
  for (const folder of folders.sort((left, right) => left.name.localeCompare(right.name))) {
    if (!folder.isDirectory() || folder.name.startsWith('_')) continue;
    const root = join(directory, folder.name);
    try {
      const input = await readFile(join(root, 'profile.yaml'), 'utf8');
      const document = parseDocument(input);
      if (document.errors.length) continue;
      const profile = GameProfileSchema.parse(document.toJS());
      if (profile.slug !== folder.name) continue;
      const evidence = await readFile(join(root, 'compatibility.json'), 'utf8')
        .then((text) => CatalogEvidenceSchema.parse(JSON.parse(text))).catch(() => undefined);
      profiles.push(evidence ? { profile, evidence } : { profile });
    } catch {
      // A malformed catalog entry cannot confer compatibility.
    }
  }
  return profiles;
}
