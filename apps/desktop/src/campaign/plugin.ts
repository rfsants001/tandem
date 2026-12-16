import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { attach } from './module.js';

// Entry point of an exported campaign module, called by a compatible game adapter.
export function start(game: Parameters<typeof attach>[1]) {
  const path = join(__dirname, 'campaign.tandemcampaign');
  const file = lstatSync(path);
  if (!file.isFile() || file.size > 16384) throw new Error('Arquivo de campanha inválido.');
  return attach(JSON.parse(readFileSync(path, 'utf8')), game);
}
