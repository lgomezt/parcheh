// This bootstrap stays with the installed plugin. Neither the project nor a room
// supplies an update location, trust key, executable, or launch arguments.
import { createHash, createPublicKey, verify } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const limit = 4 * 1024 * 1024;
const interval = 60 * 60 * 1000;
export const feed = 'https://github.com/lgomezt/parcheh/releases/latest/download/parcheh-runtime-v1.json';
export const domain = Buffer.from('parcheh desktop runtime v1\n');
const release = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;

export function compare(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

async function privateDirectory(path) {
  await mkdir(path, {recursive:true, mode:0o700});
  const st = await lstat(path);
  if (!st.isDirectory() || st.uid !== process.getuid() || st.mode & 0o077) throw Error('Unsafe update directory');
}

export async function channel(root, home = process.env.PARCHEH_HOME || join(homedir(), '.parcheh')) {
  const key = createPublicKey(await readFile(join(root, 'update-public.pem')));
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Invalid release key');
  const id = createHash('sha256').update(key.export({format:'der', type:'spki'})).digest('hex');
  const cache = join(home, 'updates-v1', id);
  for (const path of [home, dirname(cache), cache]) await privateDirectory(path);
  return {cache, key};
}

function check(condition) {
  if (!condition) throw Error('Invalid parcheh update');
}

// No archive extraction, links, install scripts or replacement of client policy.
export function unpack(bytes, key) {
  check(bytes.length <= limit);
  const {signature, payload} = JSON.parse(bytes);
  const compressed = Buffer.from(payload, 'base64');
  check(verify(null, Buffer.concat([domain,compressed]), key, Buffer.from(signature,'base64')));
  const {version,files} = JSON.parse(gunzipSync(compressed, {maxOutputLength:limit * 3}));
  check(typeof version === 'string' && release.test(version));
  const paths = Object.keys(files);
  check(paths.length <= 256);
  for (const required of ['src/mcp.mjs','src/helper.mjs','src/client.mjs','src/host.mjs',
    'web/v2/project.html','web/v2/project.js','web/v2/history.mjs','web/v2/history.css']) {
    check(paths.includes(required));
  }
  const entries = new Map();
  for (const path of paths) {
    check(path === 'package.json' || /^(src|web\/v2(?:\/invite-brand)?)\/[a-zA-Z0-9_-]+\.[a-zA-Z0-9]+$/.test(path));
    check(!['src/launcher.mjs','src/runtime-update.mjs','src/relay-route.mjs','src/origin-ca.pem'].includes(path));
    check(typeof files[path] === 'string');
    entries.set(path, Buffer.from(files[path], 'base64'));
  }
  const pkg = JSON.parse(entries.get('package.json'));
  check(pkg.name === 'parcheh' && pkg.version === version && pkg.type === 'module');
  return {version,entries};
}

async function staged(path, key) {
  const artifact = join(path, 'release.json');
  const meta = await lstat(artifact);
  check(meta.isFile() && meta.size <= limit);
  const {version,entries} = unpack(await readFile(artifact),key);
  check((await lstat(path)).isDirectory());
  const actual = await readdir(path,{recursive:true,withFileTypes:true});
  for (const item of actual) {
    const name = join(item.parentPath,item.name).slice(path.length+1);
    if (item.isDirectory() || name === 'release.json') continue;
    check(item.isFile() && entries.has(name));
    const file = join(path,name);
    check((await lstat(file)).size === entries.get(name).length);
    check(entries.get(name).equals(await readFile(file)));
    entries.delete(name);
  }
  check(!entries.size);
  return version;
}

export async function selectRuntime({cache,key}, installed, maximum) {
  const versions = (await readdir(cache)).filter(v => release.test(v) && compare(v,installed)>0 &&
    (!maximum || compare(v,maximum)<=0)).sort((a,b)=>compare(b,a));
  for (const version of versions) {
    const path = join(cache,version);
    try {
      if (await staged(path,key) === version) return {path,version};
    } catch { /* A damaged cache must never prevent opening the project. */ }
  }
}

// Probe the candidate in a new process, before making it visible to any chat.
function probe(path,version) {
  const requests = [
    {id:1,method:'initialize',params:{protocolVersion:'2025-11-25',capabilities:{}}},
    {id:2,method:'tools/list',params:{}},
  ];
  const result = spawnSync(process.execPath,[join(path,'src/mcp.mjs')], {
    cwd:path, env:{HOME:path,PATH:'/usr/bin:/bin'}, encoding:'utf8', timeout:6000, killSignal:'SIGKILL',
    input:requests.map(v=>JSON.stringify({jsonrpc:'2.0',...v})+'\n').join(''),
  });
  check(result.status === 0);
  const [hello,list] = result.stdout.trim().split('\n').map(line=>JSON.parse(line).result);
  check(hello.serverInfo.name === 'parcheh' && hello.serverInfo.version === version);
  for (const name of ['start_room','join_room','open_project','set_work_mode','publish_changes','room_history']) {
    check(list.tools.some(tool => tool.name === name));
  }
}

export async function stageUpdate({cache,key}, installed, bytes) {
  const {version,entries} = unpack(bytes,key);
  if (compare(version,installed)<=0) return false;
  const current = await selectRuntime({cache,key},installed);
  if (current && compare(version,current.version)<=0) return false;
  const temp = await mkdtemp(join(cache,'.stage-'));
  try {
    for (const [name,data] of entries) {
      const target = join(temp,name);
      await mkdir(dirname(target),{recursive:true,mode:0o700});
      await writeFile(target,data,{flag:'wx',mode:0o600});
    }
    await writeFile(join(temp,'release.json'),bytes,{flag:'wx',mode:0o600});
    probe(temp,version);
    check(await staged(temp,key) === version);
    // Concurrent launchers can race. An existing release is immutable.
    await rename(temp, join(cache,version));
    return true;
  } finally {
    await rm(temp,{recursive:true,force:true});
  }
}

export async function checkForUpdate(state, installed) {
  const stamp = join(state.cache,'.checked');
  const previous = await lstat(stamp).catch(()=>null);
  if (previous && Date.now() >= previous.mtimeMs && Date.now()-previous.mtimeMs < interval) return;
  const response = await fetch(feed,{signal:AbortSignal.timeout(12000),credentials:'omit'});
  check(response.ok && Number(response.headers.get('content-length')) <= limit);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    check(size<=limit);
    chunks.push(chunk);
  }
  await stageUpdate(state,installed,Buffer.concat(chunks));
  const temp = await mkdtemp(join(state.cache,'.time-'));
  try {
    await writeFile(join(temp,'stamp'),'',{mode:0o600});
    await rename(join(temp,'stamp'),stamp);
  } finally { await rm(temp,{recursive:true,force:true}); }
}
