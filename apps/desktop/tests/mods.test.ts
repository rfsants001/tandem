import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { availableInstallation, readRecommendations } from '../src/library/registry.js';
import { modRecommendations } from '../src/library/mod-recommendations.js';
import { Installer } from '../src/installer/transaction.js';
import { currentConfig, deliver, offers, type Offer } from '../src/mods/delivery.js';
import { configBytes, decodeSetup, digest, encodeSetup, fingerprint, invitedOptions, normalize, recipeSchema } from '../src/mods/recipe.js';
import { download, findLocal, sourcePage } from '../src/mods/sources.js';
import { nexusLogin } from '../src/mods/nexus-login.js';
import { research } from '../src/mods/research.js';

const roots: string[] = [];
afterEach(async () => {
  for (const dir of roots.splice(0)) await rm(dir, { recursive: true, force: true });
});
const archive = {
  title:'Co-op', sha256:digest('zip'), bytes:3,
  nexus:{ domain:'example', mod:16, file:42 },
  members:[{member:'dist/shared.dat',path:'data/shared.dat',sha256:digest('new'),original:digest('old')},
    {member:'dist/client.dll',path:'client.dll',sha256:digest('client')}],
};
const recipe = recipeSchema.parse({ version:'2.0.0',label:'Test edition',
  checks:[{path:'Demo.exe',sha256:digest('build')}],archives:[archive],
  config:{path:'prefs.ini',fields:[{key:'TeamDamage',section:'Rules',enabled:false,label:'Fogo amigo'}]} });
const entry = {id:'generic-test',name:'Generic Test',version:recipe.version,installs:[recipe],
  steamIds:[],executables:['Demo.exe'],supportedExecutable:'Demo.exe',dependencies:[],releases:[],
  connection:{mode:'steam-friends' as const,join:'Join'},source:'https://example.org/game'};
const options = [{key:'TeamDamage',enabled:true}];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(),'tandem-pc-'));
  roots.push(root);
  const target = join(root,'game');
  await mkdir(join(target,'data'),{recursive:true});
  await writeFile(join(root,'mod-recommendations.json'),JSON.stringify({entries:[entry]}));
  await writeFile(join(target,'Demo.exe'),'build');
  await writeFile(join(target,'data/shared.dat'),'old');
  await writeFile(join(target,'prefs.ini'),'[Local]\nHUD=red\n');
  const installer = new Installer(join(root,'journal'));
  const [offer] = await offers(root,target,installer);
  expect(offer).toBeDefined();
  return { root, target, offer:offer!, installer, settings:options,
    acquire:async()=>Buffer.from('zip'), extract:async (_:string,member:string)=>Buffer.from(member.endsWith('dll')?'client':'new'),
    recheck:async()=>{}, scan:vi.fn(async()=>{}) };
}
it('sets up independent PCs with the same approved build, preserves local controls and restores after an upgrade',async()=>{
  const host = await fixture(), guest = await fixture();
  const code = encodeSetup(entry.id,host.offer.pin,options);
  expect(Object.keys(decodeSetup(code))).toEqual(['id','pin','flags']);
  guest.settings = invitedOptions(entry.id,guest.offer.recipe,code);
  await writeFile(join(guest.target,'prefs.ini'),'[Local]\nHUD=green\n');
  for (const pc of [host,guest]) {
    expect(await deliver(pc)).toMatchObject({installed:true,changed:3});
    expect(pc.scan).toHaveBeenCalledTimes(2);
    expect(await currentConfig(pc.target,pc.installer,recipe)).toEqual(options);
    expect(await readFile(join(pc.target,'prefs.ini'),'utf8')).toContain(pc===host?'HUD=red':'HUD=green');
    expect((await deliver({...pc,settings:[]}))).toMatchObject({changed:1});
    expect(await pc.installer.restore(pc.target)).toEqual({conflicts:[]});
    expect(await readFile(join(pc.target,'data/shared.dat'),'utf8')).toBe('old');
    await expect(readFile(join(pc.target,'client.dll'))).rejects.toThrow();
    expect(await readFile(join(pc.target,'prefs.ini'),'utf8')).toBe('[Local]\nHUD='+(pc===host?'red':'green')+'\n');
  }
});
it('rejects a different game, modified versions, path traversal, untrusted URLs and instructions from invitations',async()=>{
  const pc = await fixture();
  const code = encodeSetup(entry.id,pc.offer.pin,options);
  expect(()=>invitedOptions('other-game',recipe,code)).toThrow();
  expect(()=>invitedOptions(entry.id,{...recipe,version:'2.0.1'},code)).toThrow();
  expect(()=>decodeSetup('TMOD1.'+Buffer.from(JSON.stringify({...decodeSetup(code),url:'https://example.org'})).toString('base64url'))).toThrow();
  for(const bad of ['../save','config/saves/slot','savegame.sav','COM1.ini','client.dll','C:\\test.ini']) {
    expect(recipeSchema.safeParse({...recipe,config:{...recipe.config,path:bad}}).success).toBe(false);
  }
  await writeFile(join(pc.target,'Demo.exe'),'new-build');
  expect(await offers(pc.root,pc.target,pc.installer)).toEqual([]);
  await expect(deliver(pc)).rejects.toThrow();
  expect(pc.scan).not.toHaveBeenCalled();
});
it('refuses commands, unknown keys, duplicate changes and duplicate INI sections',()=>{
  expect(()=>normalize(recipe,[...options,...options])).toThrow();
  expect(()=>normalize(recipe,[{key:'Executable',enabled:true}])).toThrow();
  expect(()=>configBytes(recipe,Buffer.from('[Rules]\n[Rules]'),options)).toThrow();
  expect(()=>configBytes(recipe,Buffer.from('[Rules]\nTeamDamage=run'),options)).toThrow();
});
it('does not stage arbitrary files, partial dependencies, antivirus failures or a changed target',async()=>{
  const pc = await fixture();
  const dep = {...archive,title:'Second',sha256:digest('dep'),members:[{member:'a.dll',path:'a.dll',sha256:digest('dep')}]};
  const updated = recipeSchema.parse({...recipe,archives:[archive,dep]});
  const offer:Offer = {...pc.offer,recipe:updated,pin:fingerprint(entry.id,updated)};
  expect(await deliver({...pc,offer,acquire:async a=>a.title==='Second'?null:Buffer.from('zip')})).toMatchObject({waiting:{title:'Second'}});
  await expect(deliver({...pc,acquire:async()=>Buffer.from('bad')})).rejects.toThrow('SHA-256');
  await expect(deliver({...pc,extract:async()=>Buffer.from('wrong')})).rejects.toThrow('catálogo');
  await expect(deliver({...pc,scan:async()=>{throw Error('quarantine');}})).rejects.toThrow('quarantine');
  await expect(deliver({...pc,recheck:async()=>{throw Error('busy');}})).rejects.toThrow('busy');
  await writeFile(join(pc.target,'client.dll'),'unrelated');
  await expect(deliver(pc)).rejects.toThrow('Conflito');
  expect(await readFile(join(pc.target,'client.dll'),'utf8')).toBe('unrelated');
  expect(await readFile(join(pc.target,'data/shared.dat'),'utf8')).toBe('old');
  expect(await pc.installer.status(pc.target)).toBeNull();
});
it('uses an explicit Nexus website confirmation for free accounts and recognizes only a completed matching download', async()=>{
  const {root}=await fixture();
  const request=vi.fn(async()=>Response.json({is_premium:false}));
  expect(await download(archive,undefined,request)).toBeNull();
  expect(request).not.toHaveBeenCalled();
  expect(await download(archive,'a-test-only-value',request)).toBeNull();
  expect(request).toHaveBeenCalledOnce();
  expect(sourcePage(archive)).toBe('https://www.nexusmods.com/example/mods/16?tab=files&file_id=42');
  await writeFile(join(root,'part.zip.crdownload'),'zip');
  await writeFile(join(root,'other.zip'),'bad');
  expect(await findLocal(root,archive)).toBeNull();
  await writeFile(join(root,'completed (2).zip'),'zip');
  expect((await findLocal(root,archive))?.toString()).toBe('zip');
});
it('keeps Nexus authorization on the API and never follows a CDN redirect to an unrelated origin',async()=>{
  const calls:string[]=[];
  const request:typeof fetch=async(input,init)=>{
    const url=String(input);
    calls.push(url);
    const key=new Headers(init?.headers).get('apikey');
    if (url.startsWith('https://api.nexusmods.com/')) {
      expect(key).toBe('a-test-only-value');
      if(url.endsWith('validate.json'))return Response.json({is_premium:true});
      expect(url.endsWith('/games/example/mods/16/files/42/download_link.json')).toBe(true);
      return Response.json([{URI:'https://cdn.nexusmods.com/asset'}]);
    }
    expect(key).toBeNull();
    expect(init?.redirect).toBe('manual');
    return new Response('zip');
  };
  expect((await download(archive,'a-test-only-value',request))?.toString()).toBe('zip');
  expect(calls).toHaveLength(3);
  const direct=recipeSchema.parse({...recipe,archives:[{...archive,nexus:undefined,url:'https://github.com/user/example/releases/download/2/mod.zip'}]}).archives[0]!;
  const redirect=vi.fn(async()=>Response.redirect('https://untrusted.example/asset'));
  await expect(download(direct,undefined,redirect)).rejects.toThrow('íntegro');
  expect(redirect).toHaveBeenCalledOnce();
  expect((await download(direct,undefined,request))?.toString()).toBe('zip');
});
it('keeps online results separate from install recipes even when a source goes offline',async()=>{
  const data=await research('Example',undefined,undefined,async url=>{
    if(String(url).includes('thunderstore'))throw Error('offline');
    if(String(url).includes('latest'))return Response.json({tag_name:'v1.2.3'});
    return Response.json({items:[{full_name:'someone/ExampleCoop',description:'mod',fork:false,archived:false,
      installs:[recipe],url:'https://untrusted.example/asset'}]});
  });
  expect(data.unavailable).toEqual(['Thunderstore']);
  expect(data.items).toEqual([{id:'gh-someone/ExampleCoop',name:'someone/ExampleCoop',version:'v1.2.3',origin:'GitHub',description:'mod',
    source:'https://github.com/someone/ExampleCoop/releases'}]);
});
it('does not treat an unrelated title containing online as a co-op mod',async()=>{
  const make = (name:string,description:string)=>({name,owner:'Creator',is_deprecated:false,
    versions:[{version_number:'2.0',is_active:true,description}]});
  const result = await research('Example',undefined,undefined,async url=>Response.json(String(url).includes('github.com')
    ? {items:[]} : [make('Spent_Too_Much_Time_Online','Song pack'),make('Room','Multiplayer campaign')]));
  expect(result.items.map(x=>x.name)).toEqual(['Creator/Room']);
});

it.each([5,100])('checks all %i completed archives and caches mismatches for one job', async n => {
  const {root} = await fixture();
  const rejected = new Map<string,string>();
  await writeFile(join(root,'partial.zip.part'),'zip');
  for(let i=0;i<n;i++) await writeFile(join(root,i+'.zip'),'bad');
  expect(await findLocal(root,archive,rejected)).toBeNull();
  expect(rejected.size).toBe(n);
  await writeFile(join(root,'0.zip'),'zip');
  expect(await findLocal(root,archive,rejected)).toEqual(Buffer.from('zip'));
});
it('round trips commented sections, local keys, BOM and CRLF and rejects ambiguous input',async()=>{
  const pc = await fixture();
  const fields = Array.from({ length:6 }, (_,i) => ({ ...recipe.config!.fields[0]!, key:'Bool'+i }));
  const r = { ...recipe, config:{ ...recipe.config!, fields } };
  const input = fields.map(({ key },i)=>({ key, enabled:i%2 === 0 }));
  const before = Buffer.from('\ufeff[Rules] ; local\r\nBool1 = 1 ; keep\r\n[Other] # old\r\nHUD=cyan\r\n');
  const bytes = configBytes(r,before,input);
  expect(bytes.toString()).toContain('\ufeff[Rules] ; local\r\nBool1 = 0 ; keep\r\n');
  expect(bytes.toString()).toContain('HUD=cyan\r\n');
  await writeFile(join(pc.target,'prefs.ini'),bytes);
  expect(await currentConfig(pc.target, pc.installer,r)).toEqual(input);
  expect(configBytes(r,bytes,input)).toEqual(bytes);
  for(const extra of ['[Rules] # repeated','[Rules] garbage','[Other']) {
    expect(()=>configBytes(r, Buffer.from(before.toString()+extra),input)).toThrow();
  }
});

it('uses one pin for library, recommendations and setup without certifying multiplayer',async()=>{
  const pc = await fixture();
  const list = await readRecommendations(pc.root);
  for (const id of ['manual-demo', 'steam-42']) {
    const [item] = await modRecommendations(pc.root,pc.target,id);
    const match = await availableInstallation(pc.target,list);
    expect(match).toEqual(item?.installation);
    expect(match).toMatchObject({ pin:pc.offer.pin, coop:'testing', save:'unverified' });
  }
  await writeFile(join(pc.target,'Demo.exe'),'different');
  expect(await availableInstallation(pc.target,list)).toBeNull();
  expect((await modRecommendations(pc.root,pc.target,'manual-demo'))[0]?.installation).toBeNull();
});

it('requires a registered app and a Nexus acknowledgement before completing browser login', async () => {
  const open = vi.fn(async (_url:string)=>{});
  expect(()=>nexusLogin(open,'')).toThrow('registrado');
  const socket = {send:vi.fn(),close:vi.fn()} as unknown as WebSocket;
  const login = nexusLogin(open,'fixture',url=>{ expect(url).toBe('wss://sso.nexusmods.com'); return socket; });
  socket.onopen!(new Event('open'));
  const send = (data:unknown) => socket.onmessage!(new MessageEvent('message',{data:JSON.stringify(data)}));
  send({success:true,data:{connection_token:'fixture'}});
  expect(open.mock.calls[0]![0]).toMatch(/^https:\/\/www\.nexusmods\.com\/sso\?id=[a-f0-9-]+&application=fixture$/);
  send({success:true,data:{api_key:'test-only-credential'}});
  await expect(login).resolves.toBe('test-only-credential');
  expect(socket.close).toHaveBeenCalledOnce();
  const refused = nexusLogin(open,'fixture',()=>socket);
  send({success:false,error:'denied'});
  await expect(refused).rejects.toThrow('cancelada');
  expect(open).toHaveBeenCalledOnce();
});
it('refuses revoked keys and outages without asking a CDN for files', async () => {
  for (const status of [401,403,503]) {
    const fetcher = vi.fn(async()=>new Response('denied',{status}));
    await expect(download(archive,'test-only-credential',fetcher)).rejects.toThrow('Nexus');
    expect(fetcher).toHaveBeenCalledOnce();
  }
});
