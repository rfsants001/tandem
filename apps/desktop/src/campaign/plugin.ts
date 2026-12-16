import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { attach } from './module.js';
import { connectNative } from './native-session.js';
import { decodeTable, encodeRoutes } from './native-map.js';

// Entry point of an exported campaign module, called by a compatible game adapter.
export function start(game: Parameters<typeof attach>[1]) {
  const path = join(__dirname, 'campaign.tandemcampaign');
  const file = lstatSync(path);
  if (!file.isFile() || file.size > 16384) throw new Error('Arquivo de campanha inválido.');
  return attach(JSON.parse(readFileSync(path, 'utf8')), game);
}

export function startNative(game: Parameters<typeof connectNative>[1]) {
  const file = join(__dirname, 'campaign.tandemnative');
  const data = join(__dirname, 'routes.tnr');
  for (const path of [file, data]) {
    const item = lstatSync(path);
    if (!item.isFile() || item.size > 24576) throw new Error('Arquivo de integração inválido.');
  }
  const table = decodeTable(JSON.parse(readFileSync(file, 'utf8')));
  if (!encodeRoutes(table).equals(readFileSync(data))) throw new Error('O mapa de eventos foi alterado.');
  return connectNative(table, game);
}
