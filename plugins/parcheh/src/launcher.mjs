// Run the bundled MCP immediately on first use. Check for signed updates in a
// separate process so a slow network can never delay a room or corrupt stdio.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pkg from '../package.json' with {type:'json'};
import { channel, checkForUpdate, compare, selectRuntime } from './runtime-update.mjs';

const file = fileURLToPath(import.meta.url);
const root = dirname(dirname(file));
const bundled = {version:pkg.version, path:root};
const worker = process.argv[2] === '--check-runtime';

function schedule() {
  const child = spawn(process.execPath,[file,'--check-runtime'],{
    cwd:root, detached:true, stdio:'ignore', windowsHide:true,
    env:{HOME:process.env.HOME,PATH:'/usr/bin:/bin',PARCHEH_HOME:process.env.PARCHEH_HOME},
  });
  child.on('error',()=>{});
  child.unref();
}

async function choose(state) {
  const desired = await selectRuntime(state,pkg.version) ?? bundled;
  const {connectHelper} = await import('./helper.mjs');
  const live = await connectHelper({onlyExisting:true});
  if (!live) return desired;
  let timeout;
  try {
    const deadline = new Promise((_,reject)=>{
      timeout = setTimeout(()=>reject(Error('Helper busy')),1000);
    });
    const active = await Promise.race([live.ping(desired.version),deadline]);
    if (!active.version) return bundled;
    if (active.retiring || active.version === desired.version) return desired;
    if (compare(active.version,pkg.version)<=0) return bundled;
    return await selectRuntime(state,pkg.version,active.version) ?? bundled;
  } finally {
    clearTimeout(timeout);
    await live.close();
  }
}

const state = existsSync(join(root,'update-public.pem')) ?
  await channel(root).catch(()=>null) : null;
if (worker) {
  if (state) await checkForUpdate(state,pkg.version).catch(()=>{});
} else {
  const chosen = state ? await choose(state).catch(()=>bundled) : bundled;
  if (state && process.env.PARCHEH_AUTO_UPDATE !== '0') {
    schedule();
    setInterval(schedule, 60 * 60 * 1000).unref();
  }
  await import(pathToFileURL(join(chosen.path,'src/mcp.mjs')));
}
