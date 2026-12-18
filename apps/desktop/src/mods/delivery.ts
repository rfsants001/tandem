import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, posix } from 'node:path';
import { promisify } from 'node:util';
import { readScriptMember } from '../campaign/native-archive.js';
import { GameBuildMismatch, type Installer, type Package } from '../installer/transaction.js';
import { readRecommendations } from '../library/mod-recommendations.js';
import { configBytes, digest, fingerprint, normalize, type Archive, type Recipe, type Selection } from './recipe.js';
import { checkBytes, localArchive } from './sources.js';

export async function offers(catalog: string, target: string, installer: Installer) {
  const list = await readRecommendations(catalog);
  const result = [];
  for (const entry of list) {
    for (const recipe of entry.installs ?? []) {
      try { await installer.verifyBuild(target, recipe.checks); }
      catch (e) { if (e instanceof GameBuildMismatch) continue; throw e; }
      result.push({ id: entry.id, name: entry.name, source: entry.source, connection: entry.connection,
        pin: fingerprint(entry.id, recipe), recipe });
    }
  }
  return result;
}
export type Offer = Awaited<ReturnType<typeof offers>>[number];

export async function currentConfig(target: string, installer: Installer, recipe: Recipe) {
  const before = recipe.config ? await installer.readConfig(target, recipe.config.path) : null;
  const values = normalize(recipe, []);
  if (!before) return values;
  const text = before.toString('utf8').replace(/^\ufeff/, '');
  configBytes(recipe, before, values); // refuse ambiguous or non-boolean values
  let group = '';
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith('[')) group = line.trim().toLowerCase();
    const pair = line.match(/^\s*([\w-]+)\s*=\s*([01])/);
    if (!pair) continue;
    const index = recipe.config!.fields.findIndex(f => group === '[' + f.section.toLowerCase() + ']' &&
      f.key.toLowerCase() === pair[1]!.toLowerCase());
    if (index >= 0) values[index]!.enabled = pair[2] === '1';
  }
  return values;
}

export async function gameClosed(recipe: Recipe) {
  await ensureGameClosed(recipe.checks.map(item => item.path));
}

export async function ensureGameClosed(paths: string[]) {
  const windows = process.env.SystemRoot;
  if (process.platform !== 'win32' || !windows || !isAbsolute(windows)) throw new Error('O instalador exige Windows.');
  const programs = paths.map(file => posix.basename(file.replaceAll('\\', '/'))).filter(f => /\.exe$/i.test(f));
  if (!programs.length) throw new Error('Executável desconhecido. Confira o perfil do jogo.');
  for (const exe of new Set(programs)) {
    if (/[*?"\r\n]/.test(exe)) throw new Error('Nome de executável inválido.');
    const {stdout} = await promisify(execFile)(join(windows, 'System32', 'tasklist.exe'),
      ['/FI','IMAGENAME eq ' + exe, '/FO','CSV','/NH'], { windowsHide: true, timeout: 12000 })
      .catch(() => { throw new Error('Não foi possível confirmar se o jogo foi fechado.'); });
    if (!/^\s*(?:INFO|INFORMA[^:]*|AVISO|HINWEIS|NOTA)\s*:/i.test(stdout) || /^\s*"/m.test(stdout)) {
      throw new Error('Feche ' + exe + ' e confirme que o Windows consegue verificar os processos.');
    }
  }
}

type Install = {
  target: string; offer: Offer; settings: Selection[]; installer: Installer;
  acquire: (a: Archive) => Promise<Buffer | null>; scan: (path: string) => Promise<void>;
  recheck: () => Promise<void>; extract?: typeof readScriptMember;
};

export async function deliver({target,offer,settings,installer,acquire,scan,recheck,extract = readScriptMember}: Install) {
  const { id, recipe, pin } = offer;
  if (pin !== fingerprint(id, recipe)) throw new Error('O catálogo de arquivos mudou.');
  const status = await installer.status(target);
  if (status && status !== 'installed') throw new Error('Restaure a instalação pendente.');
  const previous = status ? await installer.installedPackage(target) : null;
  if (previous && previous.slug !== id) throw new Error('Restaure o outro pacote antes de continuar.');
  await installer.verifyBuild(target,recipe.checks);
  const values = normalize(recipe, settings);
  const folder = await mkdtemp(join(tmpdir(),'tandem-mod-'));
  const payload = join(folder,'payload');
  const pkg: Package = {schema:'tandem.external-package/1',slug:id,release:{version:recipe.version,sha256:pin},
    buildCandidate:{files:recipe.checks},files:[]};
  const put = async (path:string, bytes: Buffer, sha256: string) => {
    if (digest(bytes) !== sha256) throw new Error('Conteúdo extraído diferente do catálogo. Instalação interrompida.');
    const output = join(payload,path);
    await mkdir(dirname(output),{recursive:true});
    await writeFile(output,bytes,{flag:'wx',mode:0o600});
    pkg.files.push({path,sha256,bucket:'payload'});
  };
  try {
    for (const [i,a] of recipe.archives.entries()) {
      const raw = await acquire(a);
      if (!raw) return {waiting:a};
      const path = join(folder,i + '.zip');
      await writeFile(path,checkBytes(raw,a),{flag:'wx',mode:0o600});
      await scan(path);
      await localArchive(path,a);
      // No wholesale unpack, no execution. The catalog controls each input and output path.
      for (const f of a.members) await put(f.path, await extract(path,f.member), f.sha256);
    }
    const config = recipe.config?.path;
    const before = config ? await installer.readConfig(target,config) : null;
    if (config) {
      const bytes = configBytes(recipe,before,values);
      await put(config,bytes,digest(bytes));
    }
    await scan(payload);
    const plan = await installer.plan(target,payload,pkg);
    if (config && (await installer.readConfig(target,config))?.toString('hex') !== before?.toString('hex')) {
      throw new Error('Os ajustes locais mudaram. Revise novamente.');
    }
    if (!previous) {
      for (const f of recipe.archives.flatMap(a=>a.members)) {
        const change = plan.changes.find(c=>c.path === f.path);
        if (!change || change.before !== (f.original ?? null)) {
          throw new Error('Conflito em ' + f.path + '. Restaure a instalação original antes de aplicar o mod.');
        }
      }
    }
    await recheck();
    if (previous) await installer.upgrade(target,payload,pkg,plan,id,undefined,config);
    else await installer.apply(target,payload,pkg,plan,undefined,config);
    await installer.installedPackage(target);
    return {installed:true as const, changed:plan.changes.length, previous:previous?.version ?? null};
  } finally { await rm(folder,{recursive:true,force:true}); }
}

export async function history(folder: string, target: string, event?: { action:string; name:string; version:string }) {
  const file = join(folder,digest(target) + '.json');
  const old = await readFile(file,'utf8').then(t=>JSON.parse(t)).catch(()=>[]);
  const entries = Array.isArray(old) ? old.slice(0,12).filter(t=>typeof t === 'string' && t.length < 200) : [];
  if (!event) return entries;
  await mkdir(folder,{recursive:true});
  const line = [new Date().toISOString().slice(0,16).replace('T',' ') + ' UTC',event.action,event.name,event.version].join(' · ');
  await writeFile(file,JSON.stringify([line,...entries.slice(0,11)]),{mode:0o600});
  return [line,...entries];
}
