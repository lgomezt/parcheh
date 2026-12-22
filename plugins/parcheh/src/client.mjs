import { instrumentTrial } from './trial-events.mjs';
import { validateBrief } from './brief.mjs';
import { caption, changeTitle } from './checkpoint.mjs';
import { independentView } from './independent.mjs';
import { normalizeEmail } from './auth-tokens.mjs';
import { bridgePort, codeDigest, roomCode, roomPath } from './room-link.mjs';
import { startRoomBridge } from './room-bridge.mjs';
import { connectionError } from './relay-health.mjs';
import { execFile } from 'node:child_process';
import { isDeepStrictEqual, promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import { homedir, networkInterfaces, userInfo } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadOrCreateDeviceIdentity, saveDeviceCertificate, loadDeviceCertificates } from './device-identity.mjs';
import { checkSourceRoot } from './project-tree.mjs';
import { draftFiles, liveChanges, readSharedText, replaceOnce } from './desktop-draft.mjs';
import { invalidDisplayName, normalizeDisplayName } from './display-name.mjs';
import { encryptTabHandoff } from './relay-crypto.mjs';
import { startLocalPreviewServer } from './local-preview.mjs';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const token = /^[A-Za-z0-9_-]{16,256}$/;
const isTree = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function localDisplayName() {
  let username;
  try { username = userInfo().username; }
  catch { return 'Participant'; }
  if (/^(?:root|nobody|daemon|system|service|runner|administrator)$/i.test(username)) return 'Participant';
  return /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,39}$/u.test(username) ? username : 'Participant';
}

function entryDisplayName(value) {
  if (value === undefined) return localDisplayName();
  const name = normalizeDisplayName(value);
  if (!name) throw new Error(invalidDisplayName);
  return name;
}

function inside(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

async function existingDirectory(path, label) {
  if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(label + ' must be an absolute directory path.');
  const canonical = await realpath(path).catch(() => null);
  if (!canonical || !(await lstat(canonical)).isDirectory()) throw new Error(label + ' must be an existing directory.');
  return canonical;
}

async function authorizedDirectory(root, input, label) {
  const path = await existingDirectory(input, label);
  if (!inside(root, path)) throw new Error(label + ' must be inside the authorized workspace ' + root + '.');
  return path;
}

function reachableUrl(input, allowLanHttp) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new Error('Enter a complete parcheh URL.');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const ip = isIP(hostname);
  const loopback = hostname === 'localhost' || hostname === '::1' || (ip === 4 && hostname.startsWith('127.'));
  const lan = (ip === 4 && /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(hostname)) ||
    (ip === 6 && /^f[cd]/.test(hostname));
  if (url.username || url.password ||
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && (loopback || (allowLanHttp && lan))))) {
    throw new Error('parcheh requires HTTPS outside loopback unless private-LAN HTTP is explicitly enabled.');
  }
  return url;
}

function parseInvite(input, allowLanHttp) {
  const url = reachableUrl(input, allowLanHttp);
  const [, prefix, room] = url.pathname.split('/');
  const hashParts = url.hash.slice(1).split('&');
  const secret = hashParts[0];
  const params = hashParts.slice(1);
  let handoff;
  let claim;
  let email;
  const seenKeys = new Set();
  for (const part of params) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) throw new Error('Invalid invitation tab handoff.');
    const key = part.slice(0, eqIdx);
    const value = part.slice(eqIdx + 1);
    if (seenKeys.has(key)) throw new Error('Invalid invitation tab handoff.');
    seenKeys.add(key);
    if (key === 'handoff') {
      if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('Invalid invitation tab handoff.');
      handoff = value;
    } else if (key === 'claim') {
      if (!/^[A-Za-z0-9._-]{16,2048}$/.test(value)) throw new Error('Invalid invitation tab handoff.');
      claim = value;
    } else if (key === 'email') {
      try {
        email = decodeURIComponent(value);
      } catch {
        throw new Error('Invalid invitation tab handoff.');
      }
      if (!email || !email.includes('@')) throw new Error('Invalid invitation tab handoff.');
    } else {
      throw new Error('Invalid invitation tab handoff.');
    }
  }
  if (prefix !== 'r' || !uuid.test(room) || url.pathname !== '/r/' + room || url.search || !token.test(secret)) {
    throw new Error('The parcheh invitation must include its room ID and secret fragment.');
  }
  return { room, origin: url.origin, inviteSecret: secret, handoff, claim, email };
}

// The helper owns live connections. Each tool socket still owns its own
// workspace grants, editing timers and exclusive draft locks.
export function createRoomRuntime(onActivity = () => {}) {
  const guestRelaysByToken = new Map();
  const guestRelaysByRoom = new Map();
  const activePreviewServers = new Map();
  const reconnecting = new Map();
  const updates = new Map();
  const pendingDeliveries = new Map();
  const runtime = {
    localViews:new Map(), pendingDeliveries, guestRelaysByToken, guestRelaysByRoom, activePreviewServers, reconnecting, updates, onActivity,
    closed: false,
    close() {
      runtime.closed = true;
      for (const job of pendingDeliveries.values()) clearTimeout(job.timer);
      pendingDeliveries.clear();
      runtime.localViews.clear();
      runtime.bridge?.close();
      for (const preview of activePreviewServers.values()) preview.close();
      for (const relay of guestRelaysByRoom.values()) relay.close();
      guestRelaysByToken.clear();
      guestRelaysByRoom.clear();
      activePreviewServers.clear();
      // A revision already importing a pack can still write its local snapshot.
      // Let owners of this runtime wait for it before reusing or removing home.
      return Promise.allSettled([...updates.values()].map(update => update.done));
    },
  };
  return runtime;
}

async function isRelayOrigin(origin) {
  try {
    const res = await fetch(origin + '/healthz', { signal: AbortSignal.timeout(1500) });
    if (res.ok) {
      const json = await res.json().catch(() => null);
      if (json?.service === 'parcheh-relay') return true;
    }
  } catch {}
  return false;
}

function unavailable(error) {
  return error.offline || [408, 429, 502, 503, 504].includes(error.status);
}

async function rpc(origin, room, endpoint, memberToken, body) {
  const headers = { accept: 'application/json' };
  if (memberToken) headers.authorization = 'Bearer ' + memberToken;
  if (body) headers['content-type'] = 'application/json';
  let response;
  try {
    response = await fetch(new URL('/api/rooms/' + room + '/' + endpoint, origin), {
      method: body ? 'POST' : 'GET',
      headers,
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(endpoint === 'editing' ? 1500 : 15_000),
    });
  } catch {
    throw connectionError('Could not reach the room directly. Check your network connection and try again.');
  }
  if (!response.ok) {
    let errMessage = null;
    try {
      const errJson = await response.json();
      if (errJson?.error) errMessage = errJson.error;
    } catch {}
    await response.body?.cancel().catch(() => {});
    const baseMsg = errMessage ? `${errMessage} (HTTP ${response.status}).` : 'The parcheh host rejected ' + endpoint + ' (HTTP ' + response.status + ').';
    throw Object.assign(new Error(baseMsg), {status: response.status});
  }
  return response.json().catch(() => {
    throw new Error('The parcheh host returned an unreadable ' + endpoint + ' response.');
  });
}

async function readJson(path) {
  let data;
  try {
    data = await readFile(path, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    return JSON.parse(data);
  } catch {
    throw new Error('Could not read the private parcheh state.');
  }
}

async function writeJson(path, data) {
  const staged = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(staged, JSON.stringify(data), { flag: 'wx', mode: 0o600, flush: true });
    await rename(staged, path);
  } finally {
    await rm(staged, { force: true }).catch(() => {});
  }
}

// Wait only for a short operation that already owns the database. Sleeping
// asynchronously lets the other chat complete its work on this event loop.
async function waitForLock(db, timeout, message) {
  const deadline = Date.now() + timeout;
  for (;;) {
    try { db.exec('BEGIN EXCLUSIVE'); return; }
    catch (error) {
      if (error.errcode !== 5) throw error;
      if (Date.now() >= deadline) throw Object.assign(Error(message),{busy:true});
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }
}

function revision(result) {
  if (!result || !Number.isSafeInteger(result.rev) || result.rev < 1 || typeof result.oid !== 'string' || !result.oid) {
    throw new Error('The parcheh host returned an invalid revision.');
  }
  return { rev: result.rev, oid: result.oid };
}

function binding(room, origin, result, allowLanHttp, browserOrigin = origin, transport = 'direct') {
  if (result.roomId !== room || !token.test(result.memberToken) || typeof result.browserUrl !== 'string') {
    throw new Error('The parcheh host returned an invalid room membership.');
  }
  const browser = reachableUrl(result.browserUrl, allowLanHttp);
  const allowedOrigin = transport === 'relay'
    ? (['127.0.0.1', 'localhost'].includes(browser.hostname))
    : browser.origin === browserOrigin;
  if (!allowedOrigin || browser.pathname !== '/view/' + room || browser.search || !token.test(browser.hash.slice(1)) || browser.hash.slice(1) === result.memberToken) {
    throw new Error('The parcheh host returned an invalid browser link.');
  }
  return { room, origin, memberToken: result.memberToken, browserUrl: browser.href, name:result.name };
}

function workspaceInfo(state) {
  return { room: state.room, workspace: state.accepted.path, workspaceRev: state.accepted.rev, ...revision(state.accepted) };
}

function browserView(state, hasWebEntry = state.accepted?.hasWebEntry) {
  if (state.localOnly) return {independent:true,browserUrl:state.closed ? null : state.browserUrl, browserMode:hasWebEntry ? 'project' : 'source-only'};
  if (state.series && state.privatePreview && !state.roomLinks && !state.closed) return {browserUrl:state.privatePreview, browserMode:'project'};
  if (state.roomLinks && !state.closed) return {
    browserMode:state.localAppUrl ? 'development-server' : hasWebEntry ? 'project' : 'source-only',
    roomUrl:state.roomUrl, browserUrl:state.roomUrl,
  };
  if (state.closed) return { browserMode: 'closed', browserUrl: null };
  if (state.localAppUrl && state.browserUrl) {
    const url = new URL(state.browserUrl);
    url.hash += '&app=' + encodeURIComponent(state.localAppUrl);
    return { browserMode: 'development-server', browserUrl: url.href };
  }
  if (hasWebEntry) return { browserMode: 'project', browserUrl: state.browserUrl };
  return { browserMode: 'source-only', browserUrl: state.browserUrl };
}

function localAppAddress(value) {
  if (value === 'project') return null;
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost'].includes(url.hostname) ||
      url.username || url.password || url.hash) {
    throw new Error('Choose the local development server at localhost or 127.0.0.1.');
  }
  return url.href;
}

function desktopAddress() {
  const entries = Object.entries(networkInterfaces()).sort(([a],[b]) => Number(b === 'en0') - Number(a === 'en0'));
  for (const [, addresses] of entries) {
    const lan = addresses?.find(a => !a.internal && a.family === 'IPv4' && /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(a.address));
    if (lan) return lan.address;
  }
}

async function chooseMacProject() {
  if (process.platform !== 'darwin') throw Error('Select a project using a coding app that supplies workspace access.');
  try {
    const {stdout} = await promisify(execFile)('/usr/bin/osascript', [
      '-e', 'POSIX path of (choose folder with prompt "Choose the project to share in parcheh")'
    ], {timeout:120_000});
    return stdout.replace(/\r?\n$/, '');
  } catch { throw Error('Project selection was cancelled or unavailable.'); }
}

export async function openClient(env = process.env, { roomRuntime, labelCheckpoint = caption, getRoots = async () => [], pickProject = chooseMacProject, openPreviewUrl = process.platform === 'darwin' ? url => promisify(execFile)('/usr/bin/open',[url],{timeout:5000}) : null } = {}) {
  const runtime = roomRuntime ?? createRoomRuntime();
  const { guestRelaysByToken, guestRelaysByRoom, activePreviewServers, reconnecting } = runtime;
  const desktop = env.PARCHEH_DESKTOP === '1';
  const { PARCHEH_WORKSPACE_ROOT: workspaceRoot } = env;
  const root = workspaceRoot || !desktop ? await existingDirectory(workspaceRoot, 'PARCHEH_WORKSPACE_ROOT') : null;
  const privatePath = resolve(env.PARCHEH_HOME || join(homedir(), '.parcheh'));
  if (root && inside(privatePath, root)) throw new Error('The authorized workspace must be outside PARCHEH_HOME.');
  await mkdir(privatePath, { recursive: true, mode: 0o700 });
  const stat = await lstat(privatePath);
  if (!stat.isDirectory() || stat.mode & 0o077 || stat.uid !== process.getuid()) {
    throw new Error('PARCHEH_HOME must be a directory private to your user account.');
  }
  const home = await realpath(privatePath);
  if (root && inside(home, root)) throw new Error('The authorized workspace must be outside PARCHEH_HOME.');
  const deviceIdentity = await loadOrCreateDeviceIdentity(home, { useKeychain: env.PARCHEH_KEYCHAIN === '1' });
  const lock = desktop ? null : new DatabaseSync(join(home, 'client-lock.sqlite'));
  let managed;
  if (desktop) {
    const dir = env.PARCHEH_DESKTOP_WORKSPACES || join(home, 'workspaces');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const info = await lstat(dir);
    if (!info.isDirectory() || info.mode & 0o077 || info.uid !== process.getuid()) throw Error('The managed room workspace must be private to your account.');
    managed = await realpath(dir);
  }
  async function sourceRoots() {
    if (root) return [root];
    const paths = [...await getRoots(), env.CLAUDE_PROJECT_DIR, env.PARCHEH_PROJECT_DIR].filter(Boolean);
    const roots = [];
    for (const path of paths) {
      try {
        const candidate = await existingDirectory(path, 'Project');
        checkSourceRoot(candidate);
        if (!inside(candidate, home) && !inside(home, candidate)) roots.push(candidate);
      } catch { /* A personal home or system folder cannot authorize hosting. */ }
    }
    return [...new Set(roots)];
  }
  async function createStarterProject(projectName) {
    const base = env.PARCHEH_NEW_PROJECTS_DIR
      ? resolve(env.PARCHEH_NEW_PROJECTS_DIR)
      : (env.PARCHEH_HOME ? join(dirname(home), 'parcheh-projects') : join(homedir(), 'Documents', 'parcheh'));
    if (inside(base, home) || inside(home, base)) {
      throw new Error('New project storage must be outside PARCHEH_HOME.');
    }
    await mkdir(base, { recursive: true, mode: 0o700 });
    const slug = (projectName || 'parcheh')
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'parcheh';
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const folder = join(base, `${slug}-${stamp}-${randomUUID().slice(0, 6)}`);
    await mkdir(folder, { mode: 0o700 });
    const canonical = await realpath(folder);
    checkSourceRoot(canonical);
    return canonical;
  }
  let pickedProject;
  async function chooseSource(input) {
    const roots = await sourceRoots();
    if (desktop && !roots.length && input && env.PARCHEH_TRUST_SOURCE_ARG === '1') {
      const candidate = await existingDirectory(input, 'Source');
      checkSourceRoot(candidate);
      if (inside(candidate, home) || inside(home, candidate)) {
        throw new Error('Choose a project outside private room storage.');
      }
      return candidate;
    }
    if (desktop && !roots.length && env.PARCHEH_DESKTOP_PICKER !== '0') {
      if (!pickedProject || (input && !inside(pickedProject, resolve(input)))) {
        const selected = await existingDirectory(await pickProject(), 'Selected project');
        checkSourceRoot(selected);
        if (inside(selected,home) || inside(home,selected)) throw Error('Choose a project outside private room storage.');
        pickedProject = selected;
      }
      roots.push(pickedProject);
    }
    const chosen = input ?? (roots.length === 1 ? roots[0] : null);
    if (!chosen) throw Error('Select the project folder in your coding app to host it. A guest can join from any chat.');
    const selected = await existingDirectory(chosen, 'Source');
    if (!roots.some(base => inside(base, selected))) throw Error('Source must be inside the authorized workspace. Select the project folder in your coding app.');
    return selected;
  }
  try {
    lock?.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    lock?.close();
    if (error.errcode !== 5) throw error;
    throw new Error('Another parcheh process is using the same PARCHEH_HOME.');
  }
  const allowLanHttp = env.PARCHEH_ALLOW_LAN_HTTP === '1';
  // Existing launchers have no flag. New HTTPS rooms must also work after a runtime update.
  const useRoomLinks = desktop && Boolean(env.PARCHEH_RELAY_ORIGIN) &&
    (env.PARCHEH_ROOM_LINKS ?? (/^https:\/\//i.test(env.PARCHEH_RELAY_ORIGIN) ? '1' : '0')) === '1';
  const relayAddress = useRoomLinks && reachableUrl(env.PARCHEH_RELAY_ORIGIN, false).origin;
  const localPort = Number(env.PARCHEH_BRIDGE_PORT || bridgePort);
  const bridgeOrigin = 'http://127.0.0.1:' + localPort;
  async function ensureRoomBridge({preload = false} = {}) {
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) throw Error('Invalid bridge port.');
    if (runtime.origin && runtime.origin !== relayAddress) throw Error('Use the same relay for this helper.');
    runtime.origin = relayAddress;
    runtime.opening ??= startRoomBridge({origin:relayAddress, port:localPort, home, onActivity:runtime.onActivity});
    try { runtime.bridge = await runtime.opening; }
    catch (error) {
      runtime.opening = null;
      // An occupied port must not prevent the MCP client from starting.
      // Retry before creating a room, joining it or loading its private view.
      if (preload && error.code === 'EADDRINUSE') return;
      if (error.code === 'EADDRINUSE') throw Error('Another local helper is using the room connection. Retry in the chat already connected to this room.');
      throw Error('The local parcheh connection is unavailable. Reconnect the helper and retry in this chat.');
    }
  }
  if (useRoomLinks) await ensureRoomBridge({preload:true});

  async function resolveInvitation(input) {
    const url = reachableUrl(input,allowLanHttp);
    if (!roomPath.test(url.pathname)) return parseInvite(input,allowLanHttp);
    if (!useRoomLinks) throw Error('Short room links are disabled in this helper. Use the desktop parcheh integration with room links enabled.');
    if (url.origin !== relayAddress) throw Error('This link belongs to a different server. Ask the host to check the room address.');
    const inviteSecret = roomCode(input,relayAddress);
    const response = await fetch(relayAddress + '/v1/links/' + codeDigest(inviteSecret), {
      redirect:'error', signal:AbortSignal.timeout(5000),
    }).catch(() => null);
    if (response?.status === 404) throw Error('This room link is no longer active. Ask the host for the current link.');
    if (!response?.ok) throw Error('Could not reach the room. Retry the same link in this chat.');
    const {roomId,sharingMode} = await response.json();
    if (!uuid.test(roomId)) throw Error('Invalid room address.');
    await ensureRoomBridge();
    return {room:roomId, origin:url.origin, inviteSecret, roomUrl:url.href, sharingMode};
  }

  const statePath = (room) => join(home, 'room-' + room + '.json');
  const checkpointPath = (id, kind) => join(home, 'turn-' + id + '-' + kind + '.json');
  const turnPath = (state, kind) => checkpointPath(state.turn.id,kind);
  const readChange = id => readJson(checkpointPath(id,'submission'));
  function localView(state) {
    const key = state.room;
    let view = runtime.localViews.get(key);
    if (!state.series || state.closed) {
      runtime.localViews.delete(key);
      return;
    }
    if (view?.id !== state.series.id) {
      view = independentView(state.series,id=>readJson(checkpointPath(id,'base')),readChange,state.name || 'You',state.roomUrl);
      runtime.localViews.set(key, view);
    } else view.update(state.series);
    return view;
  }
  const liveTreePath = (state) => join(home, 'room-' + state.room + '-live.json');
  const save = (state) => writeJson(statePath(state.room), state);

  // Never serve a persisted port if this helper has rebound the preview.
  async function showIndependent(state) {
    localView(state);
    if (state.transport === 'relay') {
      await bindPreview(state);
    } else {
      const key = `${home}:${state.room}`;
      let preview = activePreviewServers.get(key);
      if (!preview) {
        preview = await startLocalPreviewServer({home,
          roomId:state.room, independent:()=>runtime.localViews.get(state.room), onActivity:runtime.onActivity,
          embed:state.roomLinks && {outer:relayAddress,bridge:bridgeOrigin},
          guestRelay:{rpc:async()=>{throw Object.assign(Error('Local session ended.'),{status:410});}},
        });
        activePreviewServers.set(key,preview);
      }
      Object.defineProperty(state,'privateSecurePreview',{value:preview.securePreview,configurable:true});
      Object.defineProperty(state,'privatePreview',{value:preview.browserUrl,configurable:true});
    }
    if (state.roomLinks) runtime.bridge.update({...state,browserUrl:state.privatePreview ?? state.browserUrl,securePreview:state.privatePreview ? state.privateSecurePreview : state.securePreview});
  }

  async function bindPreview(state) {
    const key = `${home}:${state.room}`;
    let preview = activePreviewServers.get(key);
    if (!preview) {
      let retryAfter = 0, failures = 0;
      preview = await startLocalPreviewServer({home,
        roomId: state.room,
        hostBrowserToken: state.hostBrowserToken,
        getTree: () => readJson(liveTreePath(state)),
        getVersion: async () => snapshot(await readJson(statePath(state.room)), true),
        independent: () => runtime.localViews.get(state.room),
        initialRev: state.accepted?.rev ?? 0,
        embed: state.roomLinks && {outer:relayAddress, bridge:bridgeOrigin},
        onActivity: runtime.onActivity,
        synchronize: rev => queueRevision(key,state.room,{rev}),
        guestRelay: { async rpc(...args) {
          if (activePreviewServers.get(key) !== preview) throw Error('Preview closed.');
          if (Date.now() < retryAfter && !guestRelaysByRoom.has(key)) throw Error('Reconnecting to the room.');
          const relay = await getGuestRelay(state).catch(error => {
            retryAfter = Date.now() + Math.min(15000, 500 * 2 ** Math.min(5, failures++));
            throw error;
          });
          failures = 0;
          return relay.rpc(...args);
        } },
      });
      if (runtime.closed) { preview.close(); throw Error('Helper closed.'); }
      activePreviewServers.set(key, preview);
    }
    state.browserUrl = preview.browserUrl;
    state.securePreview = preview.securePreview;
  }

  function queueRevision(key, room, message) {
    const pending = runtime.updates.get(key);
    if (pending && pending.rev >= message.rev) return pending.done;
    const done = (pending?.done ?? Promise.resolve()).catch(() => {})
      .then(() => receiveRevision(key,room,message))
      .finally(() => { if (runtime.updates.get(key)?.done === done) runtime.updates.delete(key); });
    runtime.updates.set(key,{rev:message.rev,done});
    return done;
  }

  async function receiveRevision(key, room, message) {
    // A broadcast can arrive during any chat's tool call. Read the current
    // binding under the same lock so an old callback cannot overwrite a draft.
    if (runtime.closed) return;
    const busy = desktop && new DatabaseSync(join(home, 'access-' + room + '.sqlite'));
    try {
      if (busy) {
        while (!runtime.closed) {
          try { busy.exec('BEGIN EXCLUSIVE'); break; }
          catch (e) {
            if (e.errcode !== 5) throw e;
            await new Promise(done => setTimeout(done, 50));
          }
        }
      }
      if (!guestRelaysByRoom.has(key) || runtime.closed) return;
      const current = await readJson(statePath(room));
      if (!current?.folder || current.closed || current.accepted?.rev >= message.rev) return;
      await checkSavedDirectory(current.folder, 'Room folder');
      // A sleeping machine may have missed one or more delta broadcasts.
      if (!message.packB64 || current.accepted?.rev + 1 !== message.rev) {
        await refresh(current, await snapshot(current));
        return;
      }
      const { importQuarantinedPack } = await import('./git-pack.mjs');
      const tree = await importQuarantinedPack(join(current.folder,'git'), Buffer.from(message.packB64,'base64'), message.oid);
      await refresh(current, { rev: message.rev, oid: message.oid, tree });
    } finally { if (busy) busy.close(); }
  }

  async function getGuestRelay(state) {
    const key = `${home}:${state.room}`;
    if (runtime.closed) throw Error('Helper closed.');
    if (guestRelaysByRoom.has(key)) return guestRelaysByRoom.get(key);
    if (reconnecting.has(key)) return reconnecting.get(key);
    const connection = reconnect();
    reconnecting.set(key, connection);
    try { return await connection; }
    finally { reconnecting.delete(key); }

    async function reconnect() {
      const previousPreview = activePreviewServers.get(key);
      const { connectGuestRelay } = await import('./relay-transport.mjs');
      const identity = await loadOrCreateDeviceIdentity(home);
      const gr = await connectGuestRelay({
        relayOrigin: state.origin,
        roomId: state.room,
        inviteSecret: state.inviteSecret,
        rejoinMemberId: state.memberId,
        reconnectSecret: state.reconnectSecret,
        deviceIdentity: identity,
        onPointers: sample => activePreviewServers.get(key)?.pushPointers(sample),
        onRevisionBroadcast: msg => queueRevision(key, state.room, msg).catch(() => {}),
      });
      if (runtime.closed || state.closed || (previousPreview && previousPreview !== activePreviewServers.get(key))) {
        gr.close();
        throw Error('Preview closed.');
      }
      const currentGr = gr;
      gr.onClose(() => {
        if (guestRelaysByRoom.get(key) === currentGr) guestRelaysByRoom.delete(key);
        if (state.memberToken && guestRelaysByToken.get(state.memberToken) === currentGr) {
          guestRelaysByToken.delete(state.memberToken);
        }
      });
      guestRelaysByRoom.set(key, gr);
      if (state.memberToken) {
        guestRelaysByToken.set(state.memberToken, gr);
      }
      return gr;
    }
  }

  // Keep local drafts usable offline without sending relay credentials over direct HTTP.
  const relayFailures = new WeakMap();
  async function memberRpc(state, endpoint, body) {
    if (state.transport !== 'relay') return rpc(state.origin, state.room, endpoint, state.memberToken, body);
    const relay = guestRelaysByToken.get(state.memberToken);
    if (!relay) throw relayFailures.get(state) ?? connectionError('The live connection closed. Reopen the room to reconnect.');
    return relay.rpc(endpoint, state.memberToken, body);
  }

  async function load(room, localOnly = false) {
    if (!uuid.test(room)) throw new Error('Enter a parcheh room ID.');
    const state = await readJson(statePath(room));
    if (!state) throw new Error('This parcheh process has no local binding for that room.');
    if (state.roomLinks) {
      if (!useRoomLinks || state.relayAddress !== relayAddress) throw Error('Reopen this room with its original parcheh helper.');
      await ensureRoomBridge();
    }
    await checkSavedDirectory(state.folder, 'Room folder');
    reachableUrl(state.origin, allowLanHttp);
    if (localOnly) return state;
    // Upgrade a 0.4.1 sealed retry without rescanning its editable directory.
    if (!state.closed && state.turn?.autoRetry && !state.series) {
      const body = await readChange(state.turn.id);
      if (body?.id === state.turn.id) await queueStep(state,body);
    }
    localView(state);
    if (!state.closed && state.series?.autoRetry) scheduleDelivery(room, state.series.id);
    if (state.series && !state.closed) {
      await showIndependent(state);
      if (state.series.paused) return state;
    }
    if (state.transport === 'relay' && !state.closed) {
      const gr = await getGuestRelay(state).catch(error => {
        relayFailures.set(state, error);
        return null;
      });
      if (state.hostBrowserToken && (gr || state.series || activePreviewServers.has(`${home}:${state.room}`))) {
        await bindPreview(state);
      } else state.browserUrl = null;
    }
    if (state.roomLinks && !state.series) runtime.bridge.update(state);
    return state;
  }

  async function checkSavedDirectory(path, label) {
    if (path !== await existingDirectory(path, label) || ![managed,root].some(base => base && inside(base,path))) {
      throw new Error(label + ' has moved. Restore the original folder to continue.');
    }
  }

  async function chooseWorkspace(input) {
    if (desktop) return managed;
    const path = await authorizedDirectory(root, input ?? root, 'Workspace parent');
    if (inside(home, path)) throw new Error('The workspace parent must be outside PARCHEH_HOME.');
    return path;
  }

  async function createCopy(folder, prefix, tree) {
    await checkSavedDirectory(folder, 'Workspace folder');
    const stage = await mkdtemp(join(folder, prefix));
    const path = join(stage, 'source');
    const { materialize } = await import('./project.mjs');
    await materialize(path, tree);
    return path;
  }

  async function updateAddress(state, remote) {
    if (!state.roomLinks || !remote || !Object.hasOwn(remote,'roomUrl') || remote.roomUrl === state.roomUrl) return;
    if (remote.roomUrl !== null) roomCode(remote.roomUrl,relayAddress);
    state.roomUrl = remote.roomUrl;
    if (state.folder) await save(state);
    runtime.bridge.update(state);
  }

  async function snapshot(state, working = false) {
    if (!process.env.PARCHEH_LEGACY_SNAPSHOT) {
      try {
        const haveOids = state.accepted?.oid ? [state.accepted.oid] : [];
        const packRes = await memberRpc(state, 'pack', { haveOids, ...(working && {working}) });
        if (packRes?.oid && packRes?.packBase64) {
          revision(packRes);
          await updateAddress(state,packRes);
          const packBuf = Buffer.from(packRes.packBase64, 'base64');
          const gitDir = join(state.folder, 'git');
          const { importQuarantinedPack } = await import('./git-pack.mjs');
          const tree = await importQuarantinedPack(gitDir, packBuf, packRes.oid);
          return { rev: packRes.rev, oid: packRes.oid, tree, actor:packRes.actor, checkpoint:packRes.checkpoint, brief:packRes.brief,
            ...(packRes.away && {away:true, pinned:packRes.pinned}) };
        }
      } catch (err) {}
    }
    let remote;
    try {
      remote = await memberRpc(state, working ? 'working' : 'snapshot');
    } catch (error) {
      // Older hosts have only Main. Never silently redirect an edit away
      // from a selected version if the host supports that selection.
      if (!working || unavailable(error) || (await memberRpc(state,'status')).view) throw error;
      return {...await snapshot(state), legacy:true};
    }
    revision(remote);
    await updateAddress(state,remote);
    if (!isTree(remote.tree)) {
      throw new Error('The parcheh host returned an invalid project tree.');
    }
    return remote;
  }

  async function syncLiveDirectory(state, remoteTree) {
    const livePath = join(state.folder, 'live');
    const treePath = liveTreePath(state);
    const liveStat = await lstat(livePath).catch(() => null);
    const hasLegacyPath = state.accepted?.path && state.accepted.path !== livePath;

    if (!liveStat?.isDirectory() || hasLegacyPath) {
      await rm(livePath, { recursive: true, force: true }).catch(() => {});
      const { materialize } = await import('./project.mjs');
      await materialize(livePath, remoteTree);
      await writeJson(treePath, remoteTree);
      return livePath;
    }

    const previousTree = await readJson(treePath);
    if (!previousTree) {
      await rm(livePath, { recursive: true, force: true }).catch(() => {});
      const { materialize } = await import('./project.mjs');
      await materialize(livePath, remoteTree);
      await writeJson(treePath, remoteTree);
      return livePath;
    }

    const { entriesEqual } = await import('./project-tree.mjs');

    for (const [name, prevEntry] of Object.entries(previousTree)) {
      if (!Object.hasOwn(remoteTree, name) || !entriesEqual(prevEntry, remoteTree[name])) {
        const filePath = join(livePath, name);
        const stat = await lstat(filePath).catch(() => null);
        if (stat?.isFile()) {
          const diskBytes = await readFile(filePath);
          const diskExec = Boolean(stat.mode & 0o111);
          const prevBytes = Buffer.from(prevEntry.data, 'base64');
          if (!diskBytes.equals(prevBytes) || diskExec !== prevEntry.executable) {
            const preserved = join(state.folder, 'preserved-local', name);
            await mkdir(dirname(preserved), { recursive: true, mode: 0o700 });
            await writeFile(preserved, diskBytes, { mode: diskExec ? 0o700 : 0o600 });
          }
        }
      }
    }

    const remoteKeys = Object.keys(remoteTree);
    for (const name of Object.keys(previousTree)) {
      const isDeleted = !Object.hasOwn(remoteTree, name);
      const isDisplacedByDir = remoteKeys.some((k) => k.startsWith(name + '/'));
      const isDisplacedByFile = remoteKeys.some((k) => name.startsWith(k + '/'));
      if (isDeleted || isDisplacedByDir || isDisplacedByFile) {
        await rm(join(livePath, name), { force: true });
        let dir = dirname(join(livePath, name));
        while (dir !== livePath && inside(livePath, dir)) {
          try {
            await rmdir(dir);
            dir = dirname(dir);
          } catch {
            break;
          }
        }
      }
    }

    for (const [name, entry] of Object.entries(remoteTree)) {
      if (Object.hasOwn(previousTree, name) && entriesEqual(previousTree[name], entry)) {
        continue;
      }
      const target = join(livePath, name);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      const tempPath = join(dirname(target), '.parcheh-sync-' + randomUUID() + '.tmp');
      const mode = entry.executable ? 0o700 : 0o600;
      try {
        await writeFile(tempPath, Buffer.from(entry.data, 'base64'), { mode });
        await chmod(tempPath, mode);
        await rename(tempPath, target);
      } finally {
        await rm(tempPath, { force: true }).catch(() => {});
      }
    }

    await writeJson(treePath, remoteTree);
    return livePath;
  }

  async function refresh(state, remote) {
    const current = revision(remote);
    const livePath = join(state.folder, 'live');
    if (state.accepted?.rev === current.rev && state.accepted.oid === current.oid && state.accepted.path === livePath && typeof state.accepted.hasWebEntry === 'boolean') {
      if (await realpath(state.accepted.path).catch(() => null) === state.accepted.path &&
          (await lstat(state.accepted.path)).isDirectory()) return;
    }
    if (state.accepted && current.rev < state.accepted.rev) throw new Error('The parcheh host returned an older revision.');
    const path = await syncLiveDirectory(state, remote.tree);
    state.accepted = { ...current, path, hasWebEntry: Object.hasOwn(remote.tree, 'index.html') };
    await save(state);
    activePreviewServers.get(`${home}:${state.room}`)?.setRevision(current.rev);
  }

  async function install(state) {
    if (!state.scope) {
      const { tree, messageCheckpoints } = await memberRpc(state, 'scope');
      if (!isTree(tree)) throw new Error('The parcheh host returned invalid project scope rules.');
      state.scope = tree;
      // A disconnected client may need to seal several saves before its first working read.
      state.messageCheckpoints = messageCheckpoints === true;
    }
    await refresh(state, await snapshot(state));
    return { ...workspaceInfo(state), ...browserView(state) };
  }

  async function preview_scope({ source, continueFromRoom }) {
    const selected = await chooseSource(source);
    if (inside(selected, home) || inside(home, selected)) throw new Error('The source must exclude PARCHEH_HOME.');
    const {prepareProject} = await import('./project-continuity.mjs');
    const excluded = {};
    const {tree: files} = await prepareProject(home, selected, continueFromRoom, (_path, reason) => {
      excluded[reason] = (excluded[reason] || 0) + 1;
    });
    const names = Object.keys(files).sort();
    const { inspectTreeRisks } = await import('./project.mjs');
    const { secretWarnings, buildConfigPaths } = inspectTreeRisks(files);
    return {
      fileCount: names.length,
      bytes: Object.values(files).reduce((n, f) => n + Buffer.byteLength(f.data, 'base64'), 0),
      paths: names,
      excluded,
      ...(secretWarnings.length && { secretWarnings }),
      ...(buildConfigPaths.length && { buildConfigPaths }),
    };
  }

  async function browserSettings(state, { pointers, actions }, fresh = false) {
    const status = await memberRpc(state, 'status');
    await updateAddress(state,status);
    const { sharing } = status;
    if (!sharing || typeof sharing.pointers !== 'boolean' || typeof sharing.actions !== 'boolean') {
      // The earliest hosts support code collaboration without configurable browser sharing.
      if (pointers === undefined && actions === undefined) return status;
      throw new Error('This host does not support browser sharing settings.');
    }
    const desired = {
      pointers: pointers ?? (fresh || sharing.pointers),
      actions: actions ?? (fresh || sharing.actions),
    };
    if (desired.pointers !== sharing.pointers || desired.actions !== sharing.actions) {
      status.sharing = (await memberRpc(state, 'sharing', desired)).sharing;
    }
    return status;
  }

  async function readyView(state, local, openPreview, progress, tabId) {
    if (state.roomLinks) {
      const canOpen = openPreviewUrl && env.PARCHEH_OPEN_BROWSER !== '0' && openPreview !== false;
      const displayStatus = await runtime.bridge.present(state, tabId, canOpen ? openPreviewUrl : null);
      progress(100, displayStatus === 'visible' ? 'Room visible' : 'Joined. Waiting for the room tab.');
      return {...local, ...browserView(state), displayStatus};
    }
    if (desktop && process.platform === 'darwin' && env.PARCHEH_OPEN_BROWSER !== '0' && openPreview !== false &&
        local.browserUrl && (!state.openedPreview || openPreview === true)) {
      try {
        await openPreviewUrl(local.browserUrl);
        state.openedPreview = true;
        await save(state);
      } catch { /* The personal link remains available if the desktop denies opening it. */ }
    }
    progress(100,'Ready');
    return local;
  }

  async function open_project(args, progress) {
    if (args.resumeOnly) {
      if (args.newProject) throw Error('Choose a project to resume.');
      const source = await chooseSource(args.source);
      const {latestRoom} = await import('./project-continuity.mjs');
      const id = await latestRoom(home,source);
      if (!id) return {tracked:false};
      const state = await readJson(statePath(id));
      if (state?.host && !state.closed) {
        const status = await api.room_status({room:id});
        if (status.connected || state.series || state.turn) return {...status,source,tracked:true};
      }
      return {...await start_room({...args,source}, progress, true),tracked:true};
    }
    return start_room(args, progress, true);
  }

  async function start_room({ source, newProject, projectName, continueFromRoom, workspaceParent, displayName, pointers, actions, openPreview, allowGuestInvite, sharingMode, allowedEmails, allowedDomain }, progress = () => {}, localOnly = false) {
    const roomLinks = !localOnly && useRoomLinks;
    if (roomLinks) {
      await ensureRoomBridge();
      sharingMode ??= newProject ? 'instant' : 'restricted';
    }
    if (sharingMode !== undefined && !['instant', 'email', 'restricted'].includes(sharingMode)) {
      throw new Error("sharingMode must be 'instant', 'email', or 'restricted'.");
    }
    if (!roomLinks && sharingMode === 'restricted' && !allowedEmails && !allowedDomain) {
      throw new Error('Restricted rooms require allowedEmails or allowedDomain.');
    }
    if (newProject && (source || continueFromRoom)) {
      throw new Error('Use either newProject or an existing source folder, not both.');
    }
    const name = entryDisplayName(displayName);
    const selected = newProject ? await createStarterProject(projectName) : await chooseSource(source);
    if (inside(selected, home) || inside(home, selected)) throw new Error('The source must exclude PARCHEH_HOME.');
    const parent = await chooseWorkspace(workspaceParent);
    const relayOrigin = localOnly || env.PARCHEH_PUBLIC_ORIGIN === '' ? undefined : (env.PARCHEH_RELAY_ORIGIN || undefined);
    const lan = !localOnly && !relayOrigin && desktop && allowLanHttp && !env.PARCHEH_BIND ? desktopAddress() : null;
    const bind = localOnly ? '127.0.0.1' : env.PARCHEH_BIND || lan || '127.0.0.1';
    progress(15, 'Project selected');
    const port = localOnly ? 0 : Number(env.PARCHEH_PORT || 0);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PARCHEH_PORT must be a port number.');
    let publicOrigin = lan ? 'http://' + lan + ':0' : undefined;
    if (!localOnly && env.PARCHEH_PUBLIC_ORIGIN) {
      const url = reachableUrl(env.PARCHEH_PUBLIC_ORIGIN, allowLanHttp);
      if (url.pathname !== '/' || url.search || url.hash) throw new Error('PARCHEH_PUBLIC_ORIGIN must contain only the origin.');
      publicOrigin = url.origin;
    }
    if (!relayOrigin && !publicOrigin && !['127.0.0.1', '::1', 'localhost'].includes(bind)) {
      throw new Error('Set PARCHEH_PUBLIC_ORIGIN to the address that guests can reach.');
    }
    const { launchHost: startHost } = await import('./room-process.mjs');
    const launch = () => startHost({
      localOnly, source: selected, continuityHome:home, continueFromRoom, deferPublish:true, displayName: name, storage: join(home, 'host-' + randomUUID()), bind, port, publicOrigin,
      relayOrigin: roomLinks ? relayAddress : relayOrigin, roomLinks, bridgeOrigin,
      allowGuestInvite,
      sharingMode: sharingMode || 'instant',
      allowedEmails: allowedEmails || null,
      allowedDomain: allowedDomain || null,
      trustedAuthPublicKeys: env.PARCHEH_TRUSTED_AUTH_PUBKEY
        ? env.PARCHEH_TRUSTED_AUTH_PUBKEY.split(',').map(s => s.trim()).filter(Boolean)
        : undefined,
    });
    let host;
    try { host = await launch(); } catch (error) {
      if (error.code !== 'PROJECT_ACTIVE') throw error;
      const {latestRoom} = await import('./project-continuity.mjs');
      // A simultaneous first start may still be installing the owner's workspace.
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const id = await latestRoom(home,selected);
        const state = id && await readJson(statePath(id));
        if (state?.host && state.closed) {
          // A close receipt may arrive just before the previous process releases the folder.
          try { host = await launch(); break; }
          catch (retry) { if (retry.code !== 'PROJECT_ACTIVE') throw retry; }
        }
        if (state?.host && !state.closed && state.accepted) {
          if (continueFromRoom && continueFromRoom !== id) throw error;
          if (state.localOnly && !localOnly) {
            if (state.turn) throw Error('Finish the current private edit before sharing this project.');
            await api.end_room({room:id,requireIdle:true});
            continue;
          }
          if (!localOnly && state.series?.paused) await api.set_work_mode({room:id,mode:'live'});
          const result = await api.room_status({room:id});
          if (localOnly) {
            if (!state.localOnly) return api.set_work_mode({room:id,mode:'independent'});
            return readyView(state,{...result,source:selected},openPreview,progress);
          }
          if (!result.connected) throw Error('The project host still owns this room but could not be reached. Retry when the host responds.');
          const invite = await rpc(state.origin,id,'host-invite',state.memberToken,{});
          const parsed = await resolveInvitation(invite.inviteUrl);
          if (parsed.room !== id || parsed.origin !== new URL(relayOrigin || state.browserUrl).origin) throw Error('The running room returned an invalid invitation.');
          if (pointers !== undefined || actions !== undefined) {
            result.sharing = (await api.configure_browser({room:id,pointers,actions})).sharing;
          }
          if (state.roomLinks) {
            state.roomUrl = invite.inviteUrl;
            await save(state);
          }
          return readyView(await load(id), {...result, inviteUrl:invite.inviteUrl}, openPreview ?? true, progress);
        }
        await new Promise(done=>setTimeout(done,100));
      }
      if (!host) throw error;
    }
    try {
      if (roomLinks) roomCode(host.inviteUrl, relayAddress);
      else parseInvite(host.inviteUrl, allowLanHttp);
      const origin = reachableUrl(host.localBaseUrl ?? host.baseUrl, allowLanHttp).origin;
      const state = { ...binding(host.roomId, origin, host, allowLanHttp, host.baseUrl), host: true,
        name:host.name || name, ...(localOnly && {localOnly:true}), ...(roomLinks && {roomLinks, relayAddress, roomUrl:host.inviteUrl, securePreview:host.securePreview}) };
      const { sharing } = await browserSettings(state, { pointers, actions }, true);
      state.folder = await mkdtemp(join(parent, '.parcheh-room-' + state.room + '-'));
      progress(60, 'Room created');
      const local = await install(state);
      // The owner receipt and workspace now exist. A lost acknowledgment can
      // be resolved from the same local transaction that selected the room.
      try { await rpc(origin,state.room,'host-ready',state.memberToken,{}); }
      catch (error) {
        const {latestRoom}=await import('./project-continuity.mjs');
        if (await latestRoom(home,selected)!==state.room) throw error;
      }
      const initialTree = await readJson(liveTreePath(state));
      const { inspectTreeRisks } = await import('./project.mjs');
      const { secretWarnings, buildConfigPaths } = inspectTreeRisks(initialTree || {});
      return {
        ...await readyView(state,local,openPreview,progress),
        sharing,
        ...(localOnly ? {source:selected} : {inviteUrl:host.inviteUrl}),
        ...(roomLinks && {sharingMode}),
        ...(secretWarnings.length && { secretWarnings }),
        ...(buildConfigPaths.length && { buildConfigPaths }),
      };
    } catch (error) {
      await host.close().catch(() => {});
      throw error;
    }
  }

  async function join_room({ inviteUrl, tabId, workspaceParent, displayName, pointers, actions, openPreview, email, code, resend }, progress = () => {}, invitation) {
    const name = entryDisplayName(displayName);
    const { room, origin, inviteSecret, handoff, claim, email: urlEmail, roomUrl, sharingMode } = invitation ?? await resolveInvitation(inviteUrl);
    if (tabId && !uuid.test(tabId)) throw Error('Use the tab reference from the prepared message.');
    // A relay invitation and the host's private loopback view have different origins.
    // Never send the owner's browser credential to a supplied tab handoff.
    const saved = await readJson(statePath(room));
    if (saved?.host && (saved.origin !== origin || !handoff)) {
      const state = await load(room);
      if (state.closed) throw new Error('This room has ended. Start a new room to continue.');
      const current = await rpc(state.origin, room, 'invite', new URL(state.browserUrl).hash.slice(1));
      const expected = await resolveInvitation(current.inviteUrl);
      if (origin !== expected.origin || inviteSecret !== expected.inviteSecret) {
        throw new Error('This invitation does not match your active room. Copy a fresh link from the room.');
      }
      if (workspaceParent && await realpath(join(state.folder, '..')) !== await chooseWorkspace(workspaceParent)) {
        throw new Error('This room already has a host workspace. Omit workspaceParent to reopen it.');
      }
      if (state.series?.paused) await set_work_mode({room,mode:'live'});
      const result = await room_status({room});
      return readyView(await load(room), {...result, role:'host'}, openPreview ?? true, progress, tabId);
    }
    let claimToken = claim;
    let guestEmail = email?.trim().toLowerCase() || urlEmail;
    const restricted = roomUrl && sharingMode === 'restricted' && !saved;
    if (!saved && (code !== undefined || resend) && (!restricted || !guestEmail)) {
      throw Error('Use the restricted room link and the same email address to verify.');
    }
    let deviceCert = null;

    const certs = await loadDeviceCertificates(home, { useKeychain: env.PARCHEH_KEYCHAIN === '1' }).catch(() => []);
    if (guestEmail) {
      const match = certs.find(c => c.origin === origin && c.email.toLowerCase() === guestEmail.toLowerCase());
      if (match) deviceCert = match.certificate;
    }
    if (!deviceCert && !guestEmail && (!roomUrl || sharingMode !== 'instant')) {
      const match = certs.find(c => c.origin === origin);
      if (match) {
        deviceCert = match.certificate;
        if (!guestEmail) guestEmail = match.email;
      }
    }

    if (restricted && !deviceCert) {
      if (!guestEmail) throw Error('Verified email required. Retry join_room with the invited email and original tabId.');
      const check = await verify_email({email:guestEmail,code,resend,origin});
      if (check.status !== 'verified') {
        return {status:'verification_required',roomUrl,delivery:check.status,expiresAt:check.expiresAt,
          message:'Use the code from your inbox. Repeat join_room with the same inviteUrl, tabId, email and the six-digit code. No project access yet.'};
      }
      const verified = await loadDeviceCertificates(home,{useKeychain:env.PARCHEH_KEYCHAIN === '1'});
      deviceCert = verified.find(c => c.origin === origin && c.email === guestEmail)?.certificate;
      if (!deviceCert) throw Error('Could not load the verified address. Retry in this chat.');
    }
    if (!claimToken && !deviceCert && guestEmail && !saved) {
      try {
        const provRes = await fetch(origin + '/v1/auth/provisional', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: guestEmail }),
          signal: AbortSignal.timeout(3000),
        }).catch(() => null);
        if (provRes && provRes.ok) {
          const json = await provRes.json().catch(() => null);
          if (json?.claimToken) claimToken = json.claimToken;
        } else {
          const hRes = await fetch(origin + '/api/auth/provisional', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: guestEmail }),
            signal: AbortSignal.timeout(3000),
          }).catch(() => null);
          if (hRes && hRes.ok) {
            const json = await hRes.json().catch(() => null);
            if (json?.claimToken) claimToken = json.claimToken;
          }
        }
      } catch {}
    }
    async function finishJoin(state, result) {
      if (state.roomLinks || !handoff) return readyView(state,result,openPreview,progress,tabId);
      const app = state.localAppUrl ? localAppAddress(state.localAppUrl) : null;
      const browserToken = new URL(state.browserUrl).hash.slice(1);
      const payload = {
        redirectUrl: state.browserUrl,
        browserToken,
        ...(app && { app }),
      };
      const enc = encryptTabHandoff(handoff, room, payload);
      if (state.transport === 'relay') {
        const res = await fetch(`${origin}/v1/rooms/${room}/handoffs/${handoff}`, {
          method: 'PUT',
          headers: { 'content-type': 'application/octet-stream' },
          body: enc,
          redirect: 'error',
          signal: AbortSignal.timeout(5000),
        }).catch(() => null);
        if (!res?.ok) {
          // Membership succeeded even if the invitation tab is unreachable.
          return readyView(state, {
            ...result, browserHandoff:'local-preview',
            message:'You joined the room. Open your private preview because the invitation tab could not connect.',
          }, openPreview ?? true, progress);
        }
      } else {
        const res = await fetch(`${origin}/api/rooms/${room}/handoffs/${handoff}`, {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${state.memberToken}`,
            'content-type': 'application/octet-stream',
          },
          body: enc,
        });
        if (!res.ok) throw new Error(`Failed to deliver tab handoff to host (HTTP ${res.status}).`);
      }
      progress(100,'Joined. Waiting for the invitation tab.');
      return {...result, browserUrl:null, browserHandoff:'invitation-tab', displayStatus:'delivered'};
    }
    const parent = await chooseWorkspace(workspaceParent);
    progress(15, 'Invite checked');
    if (saved) {
      let state = await load(room);
      if (state.origin !== origin || await realpath(join(state.folder, '..')) !== parent) {
        throw new Error('That room is already bound to a different host or workspace on this device.');
      }
      if (state.roomLinks && roomUrl) {
        state.roomUrl = roomUrl;
        await save(state);
      }
      if (state.series?.paused) {
        await set_work_mode({room,mode:'live'});
        state = await load(room);
      }
      const result = !state.turn ? await install(state) : { ...workspaceInfo(state), ...browserView(state) };
      // Reopening an existing draft without changing its settings also works offline.
      if (!state.turn || pointers !== undefined || actions !== undefined) {
        result.sharing = (await browserSettings(state, { pointers, actions })).sharing;
      }
      return finishJoin(state,result);
    }
    const pendingPath = join(home, 'join-' + room + '.json');
    const fingerprint = createHash('sha256').update(origin + '/r/' + room + '#' + inviteSecret).digest('hex');
    let pending = await readJson(pendingPath);
    if (!pending || pending.fingerprint !== fingerprint) {
      pending = { fingerprint, displayName: name, requestId:randomUUID() };
    }
    pending.sharing ??= {};
    if (pointers !== undefined) pending.sharing.pointers = pointers;
    if (actions !== undefined) pending.sharing.actions = actions;
    await writeJson(pendingPath, pending);

    let guestRelay = null;
    const configuredRelay = env.PARCHEH_RELAY_ORIGIN && new URL(env.PARCHEH_RELAY_ORIGIN).origin;
    if (origin === 'https://parcheh.augi.ca' || origin === configuredRelay || await isRelayOrigin(origin)) {
      const { connectGuestRelay } = await import('./relay-transport.mjs');
      const identity = await loadOrCreateDeviceIdentity(home);
      guestRelay = await connectGuestRelay({
        relayOrigin: origin,
        onRetry: () => progress(20, 'Relay reached. Reconnecting to the room…'),
        roomId: room,
        inviteSecret,
        deviceIdentity: identity,
        onPointers: sample => activePreviewServers.get(`${home}:${room}`)?.pushPointers(sample),
        onRevisionBroadcast: msg => queueRevision(`${home}:${room}`, room, msg).catch(() => {}),
      });
      guestRelaysByRoom.set(`${home}:${room}`, guestRelay);
    }

    async function admit() {
      const identity = await loadOrCreateDeviceIdentity(home, { useKeychain: env.PARCHEH_KEYCHAIN === '1' });
      const { signDevicePayload } = await import('./device-identity.mjs');
      const joinProofNonce = randomUUID();
      const signBuf = Buffer.from(`${room}:${pending.requestId || ''}:${joinProofNonce}`, 'utf8');
      const joinProofSigHex = signDevicePayload(identity, signBuf).toString('hex');

      const request = {
        inviteSecret,
        displayName: pending.displayName,
        requestId: pending.requestId,
        ...(handoff && { handoff }),
        ...(claimToken && { claimToken }),
        ...(deviceCert && { deviceCertificate: deviceCert }),
        guestEdPubHex: identity.publicKeyHex,
        joinProofNonce,
        joinProofSigHex,
      };
      if (guestRelay) {
        return guestRelay.rpc('join', undefined, request);
      }
      try { return await rpc(origin, room, 'join', undefined, request); }
      catch (error) {
        if (!handoff && error.message.includes('(HTTP 400)')) return rpc(origin, room, 'join', undefined, { inviteSecret, displayName: pending.displayName });
        if (error.message.startsWith('Could not reach')) return rpc(origin, room, 'join', undefined, request);
        throw error;
      }
    }
    const member = await admit().catch(async (error) => {
      if (guestRelay) {
        guestRelay.close();
        guestRelaysByRoom.delete(`${home}:${room}`);
      }
      if (error.message.includes('(HTTP 4')) await rm(pendingPath,{force:true});
      throw error;
    });
    if (guestRelay && member.memberToken) {
      const key = `${home}:${room}`;
      const currentGr = guestRelay;
      guestRelay.onClose(() => {
        if (guestRelaysByRoom.get(key) === currentGr) guestRelaysByRoom.delete(key);
        if (guestRelaysByToken.get(member.memberToken) === currentGr) {
          guestRelaysByToken.delete(member.memberToken);
        }
      });
      guestRelaysByToken.set(member.memberToken, guestRelay);
    }
    const state = binding(room, origin, member, allowLanHttp, origin, guestRelay ? 'relay' : 'direct');
    if (guestRelay) {
      if (roomUrl) Object.assign(state,{roomLinks:true,relayAddress,roomUrl});
      state.transport = 'relay';
      state.memberId = member.memberId;
      state.reconnectSecret = member.reconnectSecret;
      state.hostBrowserToken = new URL(member.browserUrl).hash.slice(1);
      await bindPreview(state);
    }
    // Set fresh enrollment defaults before saving or exposing the browser URL. The
    // outstanding join receipt lets a retry recover this member on a 0.2.x host.
    const { sharing } = await browserSettings(state, pending.sharing, true);
    state.folder = await mkdtemp(join(parent, '.parcheh-room-' + room + '-'));
    await save(state);
    await rm(pendingPath, {force:true});
    progress(55, 'Joined');
    const result = await install(state);
    return finishJoin(state,{ ...result, sharing });
  }

  const editingTimers = new Map();
  async function signalEditing(state, active) {
    const { room, turn } = state;
    if (!turn) return;
    clearInterval(editingTimers.get(room)?.timer);
    editingTimers.delete(room);
    const send = (active) => memberRpc(state, 'editing', { active, turn: turn.id }).catch(() => {});
    if (active) {
      const timer = setInterval(() => send(true), 60_000);
      timer.unref();
      editingTimers.set(room, { timer, stop: () => send(false) });
    }
    await send(active);
  }

  const singleFiles = new Map();
  function checkTitle(title) {
    if (title !== undefined && (typeof title !== 'string' || !title.trim() || title.length>72 ||
        !title.isWellFormed() || /[\x00-\x1f\x7f]/.test(title) || Buffer.byteLength(title)>256))
      throw Error('Use a short, single-line change title.');
  }

  async function checkpointBody(state, baseline, changes, title, conditional, {sameRequestAs,brief,reviewedDecision}={}) {
    validateBrief(brief);
    if ((brief || reviewedDecision) && state.turn.legacy) throw Error('Update the host before sharing a project brief.');
    const {id,baseRev,pinned,parent,checkpoint} = state.turn;
    const prior = state.series ? (parent ? state.series.steps[parent - 1] : state.series.checkpoint) :
      checkpoint ?? (state.lastReceipt?.rev === baseRev ? state.previous : undefined);
    const body = {id,baseRev,changes,...(conditional && {ifUnchanged:true}),...(pinned && {pinned:true})};
    if (state.turn.legacy) return body;
    if (brief) body.brief = brief;
    if (reviewedDecision!==undefined) body.reviewedDecision = reviewedDecision;
    body.title = title?.trim() || changeTitle(baseline, changes);
    body.savedAt = Date.now();
    const previous = !pinned && uuid.test(prior?.id) ? prior : undefined;
    body.caption = await labelCheckpoint(body.title, changes, previous);
    if (previous && sameRequestAs === previous.id && (state.messageCheckpoints || checkpoint || state.series?.checkpoint)) {
      body.caption.previousId = previous.id;
      body.caption.sameRequest = true;
    }
    return body;
  }

  async function createTurn(state, latest, {path, replacement, changes, title, publication, offline = false,
    connectionId = guestRelaysByToken.get(state.memberToken)?.connectionId} = {}) {
    if (!latest.away && !offline) await refresh(state, latest);
    const id = randomUUID();
    const draft = await createCopy(state.folder, 'turn-' + id + '-', changes ? {...latest.tree,...changes} : latest.tree);
    let file;
    try {
      if (path !== undefined || replacement) {
        file = await draftFiles(draft, state.scope, 'read', {path});
        if (replacement) file.content = replaceOnce(file.content, replacement.oldText, replacement.newText);
      }
    } catch (error) {
      // No turn has been offered to the user or saved yet.
      await rm(dirname(draft), {recursive:true, force:true});
      throw error;
    }
    state.turn = {id,path:draft,baseRev:latest.rev,baseOid:latest.oid,parent:latest.parent,connectionId,offline,
      checkpoint:latest.checkpoint,
      ...(latest.legacy && {legacy:true}),
      ...(latest.away && {away:true,pinned:latest.pinned})};
    // Seal the reviewed list before exposing any recoverable turn. The retry
    // path uses this exact body and submission ID, never a fresh disk scan.
    await writeJson(turnPath(state, 'base'), latest.tree);
    if (changes) await writeJson(turnPath(state,'submission'),
      await checkpointBody(state,latest.tree,changes,title,true,publication));
    await save(state);
    return file;
  }

  async function begin_turn({ room, path, freshOnly }) {
    const state = await load(room);
    if (state.closed) throw new Error('This parcheh room is closed.');
    if (freshOnly && state.turn) throw Error('An unfinished draft exists. Review it with begin_turn.');
    if (!state.accepted) await install(state);
    const series=state.series;
    // Only a definitive rejection can reopen an offline checkpoint. A lost
    // receipt must always retry the identical body. Never collapse a series.
    if (series?.needsReview && series.steps.length===1 && !state.turn && !freshOnly) {
      const [step]=series.steps;
      await memberRpc(state,'status'); // reauthorize before returning a shared brief
      await checkSavedDirectory(step.path,'Draft workspace');
      const sealed=await readChange(step.id);
      if (step.receipt || sealed?.id!==step.id) throw Error('Check the saved checkpoint before reviewing it.');
      state.turn={id:step.id,path:step.path,baseRev:series.baseRev,baseOid:series.baseOid,
        pinned:step.pinned,offline:false};
      delete state.series;
      await save(state);
      await rm(checkpointPath(step.id,'submission'),{force:true});
      if (step.id!==series.id) await rm(checkpointPath(series.id,'base'),{force:true});
      restoreLiveView(state);
    }
    if (state.series?.error) throw Error(state.series.error);
    let opened, brief;
    if (!state.turn) {
      let latest, offline = false;
      const connectionId = guestRelaysByToken.get(state.memberToken)?.connectionId;
      try {
        if (state.series) {
          const local = await localView(state).snapshot();
          latest = {...local,rev:state.series.baseRev,oid:state.series.baseOid,
            pinned:local.pinned || (!local.parent && state.series.pinned)};
          offline = !state.series.paused;
        } else latest = await snapshot(state, true);
      } catch (error) {
        if (!unavailable(error)) throw error;
        // Use the last accepted snapshot, never files someone edited in the live folder.
        const selected = activePreviewServers.get(`${home}:${room}`)?.selectedSnapshot();
        latest = selected ?? { ...revision(state.accepted), tree: await readJson(liveTreePath(state)) };
        if (!isTree(latest.tree)) throw error;
        offline = true;
      }
      opened = await createTurn(state, latest, {path,offline,connectionId});
      brief = latest.brief;
    } else if (!state.series) {
      brief = await memberRpc(state,'status').then(s=>s.brief).catch(error=>{
        if (!unavailable(error)) throw error;
      });
    }
    await checkSavedDirectory(state.turn.path, 'Draft workspace');
    const { id: turn, path: workspace, baseRev, baseOid } = state.turn;
    const submission = await readJson(turnPath(state, 'submission'));
    if (submission) throw new Error('Finish the saved change before editing its files.');
    if (!state.turn.offline && !state.series) await signalEditing(state, true);
    const result = { room, turn, workspace, baseRev, baseOid, ...(brief && {brief}), ...(state.turn.offline && {offline:true}),
      ...((state.localOnly || state.series?.paused) && {independent:true}), ...(state.turn.away && {separate:true}) };
    if (path !== undefined) {
      result.file = opened ?? await draftFiles(workspace,state.scope,'read',{path});
      singleFiles.set(room,{turn,path});
    }
    return result;
  }

  async function startSeries(state, base, id, paused) {
    if (paused) await writeJson(checkpointPath(id,'base'),base.tree);
    const at = Date.now();
    state.series = {id, root:-at, at, actor:base.actor || 'Shared project', baseRev:base.rev, baseOid:base.oid,
      pinned:base.pinned, checkpoint:base.checkpoint, paused, autoRetry:!paused, steps:[]};
    localView(state);
  }

  function pendingInfo(state) {
    const s = state.series;
    const pending = s.steps.filter(step => !step.receipt);
    return {room:state.room, outcome:s.paused ? 'local' : 'pending',
      pendingCount:pending.length, submissionId:pending.at(-1)?.id,
      autoRetry:!state.closed && s.autoRetry, independent:s.paused,
      ...(s.error && {deliveryError:s.error}), ...(s.needsReview && {needsReview:true}),
      message:s.error || (s.paused ? 'Saved on this computer.' : 'Saved here. Finished edits will sync when the room reconnects.')};
  }

  async function queueStep(state, body, error) {
    const {turn, room} = state;
    if (!state.series) await startSeries(state,{rev:turn.baseRev,oid:turn.baseOid,pinned:turn.pinned,checkpoint:turn.checkpoint},turn.id,false);
    const s = state.series;
    s.steps.push({id:body.id, ...(turn.legacy && {legacy:true}), parent:turn.parent ?? 0, pinned:body.pinned, path:turn.path,
      title:body.title, caption:body.caption, at:body.savedAt ?? Date.now(), paths:Object.keys(body.changes)});
    if (error && !unavailable(error)) {
      s.error = error.message;
      s.autoRetry = false;
    }
    singleFiles.delete(room);
    delete state.turn;
    await save(state);
    await showIndependent(state);
    if (s.autoRetry) scheduleDelivery(room,s.id);
    return {...pendingInfo(state), workspace:turn.path, ...browserView(state), caption:body.caption};
  }

  function acceptedReceipt(result, body) {
    return {outcome:'accepted', submissionId:body.id, ...revision(result), supersededPaths:result.supersededPaths,
      ...(result.separate && {separate:true}), ...(result.recovered && {recovered:true}), caption:body.caption};
  }

  async function releaseCheckpoint(state, step) {
    // A native tool can still write to a sealed folder. Remove our working
    // copy only if all its eligible contents still match the sealed change.
    try {
      const stage = dirname(step.path);
      if (dirname(stage) !== state.folder || !stage.startsWith(join(state.folder,'turn-' + step.id + '-'))) return;
      await checkSavedDirectory(step.path,'Draft workspace');
      const {scanTree,diffTrees} = await import('./project.mjs');
      const base = await readJson(checkpointPath(step.id,'base'));
      let skipped = false;
      const current = await scanTree(step.path,{baseline:state.scope,respectDraftIgnores:true,onExclude(){skipped=true;}});
      if (!skipped && isDeepStrictEqual(await diffTrees(base,current),(await readChange(step.id)).changes))
        await rm(stage,{recursive:true,force:true});
    } catch { /* Preserve unrecognized or changed copies. */ }
  }

  function restoreLiveView(state) {
    localView(state);
    if (state.transport !== 'relay') {
      const key = `${home}:${state.room}`;
      activePreviewServers.get(key)?.close();
      activePreviewServers.delete(key);
      if (state.roomLinks) runtime.bridge.update(state);
    }
  }

  async function deliver(state) {
    const {series:s,room} = state;
    if (!s || s.paused || state.closed) return;
    for (const [i, step] of s.steps.entries()) {
      if (step.receipt) continue;
      const body = await readChange(step.id);
      if (body?.id !== step.id) throw Error('Missing a saved checkpoint.');
      const baseRev = step.parent ? s.steps[step.parent-1].receipt.rev : s.baseRev;
      const request = {...body, baseRev, ...(!step.legacy && {recovered:true})};
      if (!step.legacy && i === 0 && s.steps.length > 1) {
        // The host can protect the entire sequence if only a later save collides.
        request.followingPaths = [...new Set(s.steps.slice(1).filter(v=>!v.pinned).flatMap(v=>v.paths))];
      }
      try {
        const result = await memberRpc(state,'submit',request);
        if (result.outcome === 'review') {
          s.needsReview = true;
          throw Error(result.message);
        }
        if (result.outcome === 'stale') throw Error('The file changed. Your saved work is still on this computer.');
        step.receipt = acceptedReceipt(result,body);
        state.lastReceipt = step.receipt;
        state.previous = {id:step.id,title:step.title};
        delete s.error;
      } catch (error) {
        s.autoRetry = unavailable(error);
        if (!s.autoRetry) s.error = error.message;
        await save(state);
        if (s.autoRetry) scheduleDelivery(room,s.id);
        else cancelDelivery(room);
        return pendingInfo(state);
      }
      // Record each receipt before sending its children. The immutable ID also
      // covers an interruption between host acceptance and this local write.
      await save(state);
    }
    cancelDelivery(room);
    if (state.turn) {
      s.autoRetry = false;
      await save(state);
    } else {
      delete state.series;
      await save(state);
      restoreLiveView(state);
      for (const step of s.steps) {
        await releaseCheckpoint(state,step);
        await rm(checkpointPath(step.id,'submission'),{force:true}).catch(()=>{});
        await rm(checkpointPath(step.id,'base'),{force:true}).catch(()=>{});
      }
      await rm(checkpointPath(s.id,'base'),{force:true}).catch(()=>{});
    }
    try { await refresh(state,await snapshot(state)); } catch { /* A later status can catch up. */ }
    return {...workspaceInfo(state),...state.lastReceipt,...browserView(state)};
  }

  async function set_work_mode({room,mode}) {
    if (!['independent','live'].includes(mode)) throw Error('Choose independent or live.');
    let state = await load(room);
    if (state.closed || state.localOnly) throw Error('Choose an active shared project.');
    if (state.turn && mode === 'independent') throw Error('Finish your current edit before switching modes.');
    if (mode === 'independent') {
      if (!state.series) {
        const latest = await snapshot(state,true);
        if (latest.legacy) throw Error('This host needs to update parcheh and start a fresh room before you can work independently.');
        await startSeries(state,latest,randomUUID(),true);
      }
      state.series.paused = true;
      state.series.autoRetry = false;
      cancelDelivery(room);
      await save(state);
      await showIndependent(state);
      return {...pendingInfo(state),...browserView(state)};
    }
    if (!state.series) return room_status({room});
    state.series.paused = false;
    state.series.autoRetry = true;
    await save(state);
    state = await load(room);
    const outcome = await deliver(state);
    return {...outcome,independent:false, ...(!state.series && {pendingCount:0})};
  }

  // Background delivery never seals a draft or calls its file tools.
  const deliveryId = Symbol('sealed delivery');
  function cancelDelivery(room) {
    const key = `${home}:${room}`;
    clearTimeout(runtime.pendingDeliveries.get(key)?.timer);
    runtime.pendingDeliveries.delete(key);
  }

  function scheduleDelivery(room, id) {
    const key = `${home}:${room}`;
    const jobs = runtime.pendingDeliveries;
    if (runtime.closed || jobs.get(key)?.id === id) return;
    cancelDelivery(room);
    const job = { id };
    jobs.set(key, job);
    function schedule(delay) {
      job.timer = setTimeout(async () => {
        if (jobs.get(key) !== job) return;
        let retry;
        try {
          retry = (await api.finish_turn({ room, [deliveryId]:id }))?.autoRetry;
        } catch (error) {
          retry = error.busy || unavailable(error);
        }
        if (jobs.get(key) !== job) return;
        if (retry) schedule(Math.min(15000, delay * 2));
        else cancelDelivery(room);
      }, delay);
      job.timer.unref();
    }
    schedule(1000);
  }

  async function publish_file({ room, turn, path, content, title, sameRequestAs, brief, reviewedDecision }) {
    const selected = singleFiles.get(room);
    if (!selected || selected.turn !== turn) throw Error('Open this file with begin_turn in the current chat and use its turn.');
    if (selected.path !== path) throw Error('Only the file read by begin_turn can be published here.');
    if (typeof content !== 'string') throw Error('Provide the full updated file as text.');
    return sealTurn({room,title,sameRequestAs,brief,reviewedDecision},{turn,path,content});
  }

  async function replace_text({ room, path, oldText, newText, title, sameRequestAs, brief, reviewedDecision }) {
    const state = await load(room);
    if (state.closed) throw Error('This parcheh room is closed.');
    if (state.turn) throw Error('An unfinished draft exists. Review it with begin_turn.');
    if (!state.accepted) await install(state);
    if (state.series) throw Error('Work independently with begin_turn and finish_turn.');
    const status = await memberRpc(state, 'status');
    if (!status.conditionalSubmit) {
      throw Error('This host requires begin_turn and publish_file.');
    }
    checkTitle(title);
    const latest = status.view ? await snapshot(state,true) : {...await snapshot(state),legacy:true};
    const file = await createTurn(state, latest, {path,replacement:{oldText,newText}});
    return sealTurn({room,title,sameRequestAs,brief,reviewedDecision}, {...file, turn:state.turn.id, ifUnchanged:true});
  }

  async function publish_changes(args) {
    const {room} = args;
    const state = await load(room);
    if (!await remembered(state,true)) throw Error('Live edits are off for this app and room. Do not change permissions or retry with another tool.');
    if (state.turn) throw Error('An unfinished draft exists. Review it with begin_turn.');
    if (state.series) throw Error('Work independently with begin_turn and finish_turn.');
    const status = await memberRpc(state,'status');
    if (!status.conditionalSubmit) throw Error('This host cannot check for conflicting live edits.');
    checkTitle(args.title);
    const latest = status.view ? await snapshot(state,true) : {...await snapshot(state),legacy:true};
    const changes = await liveChanges(latest,state.scope,args);
    validateBrief(args.brief);
    if ((args.brief || args.reviewedDecision) && !status.brief) throw Error('Update the host before sharing a project brief.');
    await createTurn(state, latest, {changes,title:args.title,publication:args});
    return sealTurn({room});
  }

  async function sealTurn({room, title, sameRequestAs, brief, reviewedDecision, [deliveryId]:expected}, file) {
    checkTitle(title);
    const state = await load(room);
    if (state.closed) throw new Error('This parcheh room is closed.');
    if (file && state.turn?.id !== file.turn) throw Error('This turn is no longer open. Use finish_turn to check the last receipt.');
    if (expected) {
      if (!state.series?.autoRetry || state.series.id !== expected) return;
      return deliver(state);
    }
    if (!state.turn && state.series) {
      if (state.series.paused) return pendingInfo(state);
      return deliver(state);
    }
    if (!state.turn && !state.lastReceipt) throw new Error('Start a turn before finishing it.');
    let submittedChanges;
    if (state.turn) {
      const submissionPath = turnPath(state, 'submission');
      const basePath = turnPath(state, 'base');
      const { id, baseRev } = state.turn;
      let body = await readJson(submissionPath);
      if (file && body) throw Error('This turn is sealed. Retry finish_turn with just the room.');
      if (!body) {
        await checkSavedDirectory(state.turn.path, 'Draft workspace');
        const baseline = await readJson(basePath);
        if (!baseline) throw new Error('This turn is missing its saved baseline.');
        const { scanTree, diffTrees } = await import('./project.mjs');
        // Only the one-call edit owns a fresh, never handed-out draft. Regular
        // publish_file must also protect any work already in the open draft.
        if (file) await draftFiles(state.turn.path,state.scope,'write',file,file.ifUnchanged ? undefined : baseline);
        const excluded = new Set();
        const edited = await scanTree(state.turn.path, {
          baseline: state.scope, respectDraftIgnores: true,
          onExclude(path, reason) { if (reason === 'draft gitignore') excluded.add(path); },
        });
        const changes = await diffTrees(baseline, edited);
        // Marking an existing file private protects its draft contents and preserves its public revision.
        for (const path of Object.keys(changes)) {
          const parts = path.split('/');
          while (parts.length) {
            if (excluded.has(parts.join('/'))) { delete changes[path]; break; }
            parts.pop();
          }
        }
        if (file && (Object.keys(changes).some(path => path !== file.path) ||
            edited[file.path]?.data !== Buffer.from(file.content).toString('base64'))) {
          throw Error('The draft changed during publication. Review the unfinished edits before finishing.');
        }
        if (Object.keys(changes).length) {
          body = await checkpointBody(state, baseline, changes, title, file?.ifUnchanged, {sameRequestAs,brief,reviewedDecision});
          await writeJson(submissionPath, body);
        }
      }
      if (body?.changes) submittedChanges = body.changes;
      let receipt = { outcome: 'no_change', rev: baseRev, oid: state.turn.baseOid };
      if (!state.series) await signalEditing(state, false);
      if (state.series && body) {
        const pending = await queueStep(state,body);
        if (!state.series.paused && !state.series.error && !state.series.autoRetry) {
          state.series.autoRetry = true;
          return deliver(state);
        }
        return pending;
      }
      if (body) {
        try {
          const currentId = guestRelaysByToken.get(state.memberToken)?.connectionId;
          const recovered = !state.turn.legacy && (state.turn.offline || (state.turn.connectionId && state.turn.connectionId !== currentId));
          const result = await memberRpc(state, 'submit', recovered ? {...body, recovered:true} : body);
          if (result.outcome === 'review') {
            // The host explicitly rejected this exact change. A reviewed draft
            // can be edited again. Never unseal on an ambiguous network error.
            if (!body.ifUnchanged) {
              await rm(submissionPath,{force:true});
              singleFiles.delete(room);
              return {room,...result,draftPreserved:true};
            }
            submittedChanges = undefined;
            receipt = result;
          } else if (body.ifUnchanged && result.outcome === 'stale') {
            submittedChanges = undefined;
            receipt = {outcome:'stale',message:'The file changed. Nothing published. Review it with begin_turn.'};
          } else {
            receipt = acceptedReceipt(result,body);
            state.previous = {id:body.id,title:body.title};
          }
        } catch (error) {
          return queueStep(state,body,error);
        }
      }
      const finished = state.turn;
      if (!state.series) state.lastReceipt = receipt;
      singleFiles.delete(room);
      delete state.turn;
      await save(state);
      if (!state.series) cancelDelivery(room);
      if (body) await releaseCheckpoint(state,finished);
      else await rm(dirname(finished.path),{recursive:true,force:true}).catch(()=>{});
      await Promise.allSettled([
        rm(basePath, { force: true }),
        rm(submissionPath, { force: true }),
      ]);
      if (state.series) {
        if (!state.series.paused && state.series.steps.every(step=>step.receipt)) await deliver(state);
        return {room,...receipt};
      }
    }
    let refreshError;
    try {
      await refresh(state, await snapshot(state));
    } catch (error) {
      refreshError = error.message;
    }
    let secretWarnings;
    let buildConfigPaths;
    if (submittedChanges) {
      const { inspectTreeRisks } = await import('./project.mjs');
      const changedEntries = Object.fromEntries(Object.entries(submittedChanges).filter(([, e]) => e !== null));
      const risks = inspectTreeRisks(changedEntries);
      secretWarnings = risks.secretWarnings;
      buildConfigPaths = risks.buildConfigPaths;
    }
    return {
      ...workspaceInfo(state),
      ...state.lastReceipt,
      ...browserView(state),
      ...(refreshError && { refreshError }),
      ...(secretWarnings?.length && { secretWarnings }),
      ...(buildConfigPaths?.length && { buildConfigPaths }),
    };
  }

  async function room_status({ room }) {
    const state = await load(room);
    if (!state.accepted) await install(state);
    const remote = state.closed || state.series?.paused ? null : await memberRpc(state, 'status').catch(async error => {
      if (unavailable(error) && state.turn && !state.turn.offline) {
        state.turn.offline = true;
        await save(state);
      }
      return null;
    });
    await updateAddress(state,remote);
    if (remote && !state.turn) {
      const pathMissing = await realpath(state.accepted.path).catch(() => null) !== state.accepted.path;
      if (remote.rev !== state.accepted.rev || remote.oid !== state.accepted.oid || typeof state.accepted.hasWebEntry !== 'boolean' || pathMissing) {
        await refresh(state, await snapshot(state));
      }
    }
    const result = {
      ...workspaceInfo(state),
      ...browserView(state, remote?.previewAvailable),
      connected: Boolean(remote),
      ...(remote?.brief && {brief:remote.brief}),
      rememberedReads: Boolean(remote) && await remembered(state),
      liveEdits: !state.series && Boolean(remote?.conditionalSubmit) && await remembered(state,true),
      ...(state.roomLinks && {displayStatus:runtime.bridge.status(room), sharingMode:remote?.sharingMode}),
      ...(!remote && relayFailures.has(state) && { connectionError: relayFailures.get(state).message }),
      ...(state.closed && { closed: true }),
    };
    if (remote) {
      const { members, sharing } = remote;
      Object.assign(result, {
        ...(state.turn && revision(remote)),
        ...(remote.view?.away && {view:remote.view}),
        sharing,
        members: members.map(({ id, name, email, emailVerified, emailStatus }) => ({
          id,
          name,
          ...(email && {
            email,
            emailVerified: Boolean(emailVerified),
            emailStatus: emailVerified ? 'verified' : (emailStatus || 'unverified'),
          }),
        })),
      });
    }
    if (state.series) {
      const info = pendingInfo(state);
      Object.assign(result,info);
      if (info.pendingCount) {
        result.turnState = 'sealed';
        result.draftWorkspace = state.series.steps.at(-1).path;
      }
    }
    if (state.turn) {
      result.draftWorkspace = state.turn.path;
      const submission = await readJson(turnPath(state, 'submission'));
      result.turnState = submission ? 'sealed' : 'editing';
      if (submission) result.autoRetry = !state.closed && Boolean(state.turn.autoRetry);
      if (state.turn.deliveryError) result.deliveryError = state.turn.deliveryError;
    } else if (state.lastReceipt?.recovered) result.lastReceipt = state.lastReceipt;
    return result;
  }

  async function configure_browser({ room, pointers, actions, appUrl }) {
    const state = await load(room);
    if (state.closed) throw new Error('This room is closed.');
    if (pointers === undefined && actions === undefined && appUrl === undefined) {
      throw new Error('Choose a pointer, action or local preview setting.');
    }
    const local = appUrl === undefined ? state.localAppUrl : localAppAddress(appUrl);
    if (local && new URL(local).origin === new URL(state.browserUrl).origin) {
      throw new Error('Use a development server on a different origin from the room.');
    }
    const { sharing, previewAvailable } = await browserSettings(state, { pointers, actions });
    if (!sharing) throw new Error('This host does not support browser sharing settings.');
    if (appUrl !== undefined) {
      state.localAppUrl = local;
      if (state.roomLinks) runtime.bridge.update(state);
      await save(state);
    }
    return { room, sharing, ...browserView(state, previewAvailable) };
  }

  // Store grants separately so a background workspace refresh cannot undo a
  // revocation. The MCP name separates clients, never authenticates membership.
  const readGrants = room => join(home, 'room-' + room + '-reads.json');
  const readClient = env.PARCHEH_MCP_CLIENT;
  function readGrantKey(state) {
    if (!readClient || !state.memberToken) return null;
    return createHash('sha256').update(JSON.stringify([state.room,state.memberToken,readClient])).digest('hex');
  }
  // Only successful entry may grant publication. An old read preference or
  // a call to the preference tool cannot authorize writing.
  const entryAccess = Symbol('approved entry');
  async function remembered(state, live=false) {
    const key = readGrantKey(state);
    if (!key || state.closed) return false;
    const grants = await readJson(readGrants(state.room));
    return grants?.[key] === true && (!live || grants['live-' + key] === true);
  }

  async function remember_room_reads({room,enabled,reviewChanges}, origin) {
    const entry = origin === entryAccess;
    if (!uuid.test(room) || typeof enabled !== 'boolean') throw Error('Specify a room and whether to remember reads.');
    // Keep an explicit refusal across reconnects, even if this Mac is offline.
    if (!enabled && !entry) {
      await writeJson(readGrants(room), {disabled:true});
      return {room,rememberedReads:false,liveEdits:false,scope:'all local coding apps for this room'};
    }
    const state = await load(room);
    const key = readGrantKey(state);
    if (!key || state.closed) throw Error('Join this room using a named MCP client first.');
    const grants = await readJson(readGrants(room)) ?? {};
    if (entry && enabled && (grants[key] === false || (grants.disabled && grants[key] !== true))) {
      return {room,rememberedReads:false,liveEdits:false};
    }
    // A saved draft can reopen offline. That alone cannot establish read access.
    const status = enabled && await memberRpc(state,'status');
    const liveKey = 'live-' + key;
    if (!enabled || reviewChanges === true) grants[liveKey] = false;
    else if (entry && (grants[liveKey] !== false || reviewChanges === false)) {
      grants[liveKey] = status.conditionalSubmit === true;
    }
    await writeJson(readGrants(room), {...grants,[key]:enabled});
    return {room,rememberedReads:enabled,...(status?.brief && {brief:status.brief}),liveEdits:grants[liveKey] === true && Boolean(status.conditionalSubmit),
      scope:'accepted files and history for this app and membership'};
  }

  async function read_room({room,path}) {
    const state = await load(room);
    if (!await remembered(state)) throw Error('Remembered reads are off for this app and room. Do not enable them without an explicit request.');
    // Always authorize against the current host. Never read the mutable working
    // directory, an unfinished draft or a stale copy after remote revocation.
    if (state.series && !state.series.needsReview) throw Error('Working independently. Use room_history or begin_turn for local work.');
    const liveEdits = !state.series && await remembered(state,true);
    if (path === undefined) return {...await historyFor(state),liveEdits};
    const {tree,rev,brief} = await snapshot(state,true);
    const file = readSharedText(tree,path);
    const {checkIgnoredPaths} = await import('./project.mjs');
    await checkIgnoredPaths(tree,[[path]]);
    return {room,rev,file,liveEdits,...(brief && {brief})};
  }

  async function room_history({ room }) {
    const state = await load(room);
    if (state.series && !state.closed) return {room,local:true,entries:localView(state).entries()};
    return historyFor(state);
  }

  async function historyFor(state) {
    const {room} = state;
    const { entries, brief } = await memberRpc(state, 'history');
    return {
      room,...(brief && {brief}),
      entries: entries.map(({ rev, oid, actor, id, baseRev, paths, supersededPaths, title, at, line, parentRev, sourceRev, recovered, caption, savedAt }) =>
        ({ rev, oid, actor, id, baseRev, paths, supersededPaths, title, at, line, parentRev, sourceRev, recovered, caption, savedAt })),
    };
  }

  async function leave_room({ room }) {
    const state = await load(room);
    if (state.host) throw new Error('Only guests can leave a parcheh room. Use end_room if you are the host.');
    if (!state.closed) {
      try {
        await memberRpc(state, 'leave', {});
      } catch {}
      const activeTimer = editingTimers.get(room);
      if (activeTimer) {
        clearInterval(activeTimer.timer);
        activeTimer.stop().catch(() => {});
        editingTimers.delete(room);
      }
      state.closed = true;
      state.left = true;
      await save(state);
    }
    const key = `${home}:${room}`;
    cancelDelivery(room);
    await rm(readGrants(room), {force:true});
    runtime.bridge?.forget(room);
    runtime.localViews.delete(room);
    const ps = activePreviewServers.get(key);
    if (ps) {
      ps.close();
      activePreviewServers.delete(key);
    }
    const gr = guestRelaysByRoom.get(key);
    if (gr) {
      gr.close();
      guestRelaysByRoom.delete(key);
      if (state.memberToken) guestRelaysByToken.delete(state.memberToken);
    }
    return { ...workspaceInfo(state), outcome: 'left', ...(state.turn && { draftWorkspace: state.turn.path }) };
  }

  async function revoke_member({ room, member }) {
    const state = await load(room);
    if (!state.host) throw new Error('Only the host can revoke a participant.');
    const res = await memberRpc(state, 'revoke-member', { member });
    return { room, ...res };
  }

  async function revoke_invite({ room }) {
    const state = await load(room);
    if (!state.host) throw new Error('Only the host can revoke an invitation.');
    await memberRpc(state, 'revoke-invite', {});
    if (state.roomLinks) {
      state.roomUrl = null;
      await save(state);
      runtime.bridge.update(state);
    }
    return { room, inviteRevoked: true };
  }

  async function new_invite({ room, sharingMode, allowedEmails, allowedDomain, allowGuestInvite }) {
    const state = await load(room);
    if (!state.host) throw new Error('Only the host can create a new invitation.');
    const res = await memberRpc(state, 'new-invite', {
      ...(sharingMode && { sharingMode }),
      ...(allowedEmails !== undefined && { allowedEmails }),
      ...(allowedDomain !== undefined && { allowedDomain }),
      ...(allowGuestInvite !== undefined && { allowGuestInvite }),
    });
    if (state.roomLinks) {
      roomCode(res.inviteUrl,relayAddress);
      state.roomUrl = res.inviteUrl;
      await save(state);
      runtime.bridge.update(state);
      return {room, roomUrl:state.roomUrl, inviteUrl:state.roomUrl};
    }
    parseInvite(res.inviteUrl, allowLanHttp);
    return { room, inviteUrl: res.inviteUrl };
  }

  async function verify_email(args) {
    // One helper serves several chats. Serialize the read, delivery and atomic
    // replacement so two simultaneous requests cannot send competing codes.
    const guard = new DatabaseSync(join(home,'verification-lock.sqlite'));
    try {
      await waitForLock(guard,22000,'Verification is still in progress. Retry in this chat.');
      return await verifyLocked(args);
    } finally { guard.close(); }
  }

  async function verifyLocked({email, code, resend = false, challengeToken, origin, inviteUrl}) {
    email = normalizeEmail(email);
    if (!email) throw Error('Enter a valid email address.');
    if (code !== undefined && resend) throw Error('Enter a code or request a resend separately.');
    if (code !== undefined && (typeof code !== 'string' || !/^\d{6}$/.test(code.trim()))) {
      throw Error('Enter the six-digit code from your email.');
    }
    if (typeof resend !== 'boolean') throw Error('resend must be true or false.');
    const explicit = origin && reachableUrl(origin,allowLanHttp).origin;
    const invited = inviteUrl && reachableUrl(inviteUrl,allowLanHttp).origin;
    if (explicit && invited && explicit !== invited) throw Error('Verification must use the invitation origin.');
    const path = join(home,'pending-verify.json');
    const saved = await readJson(path);
    const devicePublicKeyHex = deviceIdentity.publicKeyHex;
    // Older installations kept a single record in this private file.
    const records = saved?.challenges ?? (saved ? [saved] : []);
    const live = records.filter(r => r.expiresAt > Date.now() && r.challengeToken &&
      (!r.devicePublicKeyHex || r.devicePublicKeyHex === devicePublicKeyHex));
    const matches = live.filter(r => r.email === email);
    if (code && !explicit && !invited && matches.length > 1) {
      throw Error('Use the original room link to select the pending verification.');
    }
    const target = explicit || invited || (code && matches[0]?.origin) ||
      reachableUrl(env.PARCHEH_RELAY_ORIGIN || 'https://parcheh.augi.ca',allowLanHttp).origin;
    const current = matches.find(r => r.origin === target);
    const others = live.filter(r => r !== current);
    const store = async challenges => {
      if (challenges.length) await writeJson(path,{challenges});
      else await rm(path,{force:true});
    };
    async function post(action, data) {
      const request = {method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify(data),redirect:'error'};
      let res;
      try {
        res = await fetch(target + '/v1/auth/' + action, {...request,signal:AbortSignal.timeout(10000)});
        if (res.status === 404) {
          res = await fetch(target + '/api/auth/' + action, {...request,signal:AbortSignal.timeout(10000)});
        }
      } catch { throw Error('Could not reach the verification service. Retry in this chat.'); }
      const result = await res.json().catch(() => null);
      if (!res.ok) throw Error(result?.error || 'Verification failed with HTTP ' + res.status + '.');
      return result;
    }
    if (!code) {
      if (current && !resend) {
        return {status:'code_pending',email,origin:target,expiresAt:current.expiresAt,
          message:'Use the code already sent. Request a new one only if the user asks.'};
      }
      const data = await post('request-verify',{email,devicePublicKeyHex});
      if (!data?.challengeToken || !Number.isSafeInteger(data.expiresAt) || data.expiresAt <= Date.now()) {
        throw Error('Verification did not return a usable challenge. Retry in this chat.');
      }
      const {expiresAt,challengeToken:token} = data;
      await store([...others,{email,origin:target,devicePublicKeyHex,challengeToken:token,expiresAt}]);
      return {status:'code_sent',email,origin:target,expiresAt};
    }

    if (!current && !challengeToken) {
      throw Error('No pending code for this email and service. Request a code using the original room link.');
    }
    if (current && challengeToken && current.challengeToken !== challengeToken) {
      throw Error('Use the latest pending code for this email and service.');
    }
    const token = current?.challengeToken ?? challengeToken;
    const { signDevicePayload } = await import('./device-identity.mjs');
    const proof = Buffer.from('parcheh-verify:' + email + ':' + code.trim() + ':' + token, 'utf8');
    const data = await post('complete-verify',{email,code:code.trim(),challengeToken:token,
      devicePublicKeyHex,proofSigHex:signDevicePayload(deviceIdentity,proof).toString('hex')});
    await saveDeviceCertificate(home,{origin:target,email,certificate:data.deviceCertificate},
      {useKeychain:env.PARCHEH_KEYCHAIN === '1'});
    await store(others);
    return {status:'verified',email,devicePublicKeyHex};
  }

  async function end_room({ room, requireIdle }) {
    const state = await load(room);
    if (requireIdle && (state.turn || state.series)) throw Error('Finish the current edit before sharing this project.');
    if (!state.host) throw new Error('Only the host can end this parcheh room.');
    if (!state.closed) {
      await memberRpc(state, 'close', {});
      state.closed = true;
      await save(state);
    }
    const key = `${home}:${room}`;
    cancelDelivery(room);
    await rm(readGrants(room), {force:true});
    runtime.bridge?.forget(room);
    runtime.localViews.delete(room);
    const ps = activePreviewServers.get(key);
    if (ps) {
      ps.close();
      activePreviewServers.delete(key);
    }
    const gr = guestRelaysByRoom.get(key);
    if (gr) {
      gr.close();
      guestRelaysByRoom.delete(key);
      if (state.memberToken) guestRelaysByToken.delete(state.memberToken);
    }
    return { ...workspaceInfo(state), outcome: 'closed', ...(state.turn && { draftWorkspace: state.turn.path }) };
  }

  async function accessDraft(operation, args) {
    const state = await load(args.room, true);
    if (state.closed || !state.turn || await readJson(turnPath(state, 'submission'))) throw Error('Open a draft with begin_turn before editing.');
    await checkSavedDirectory(state.turn.path, 'Draft workspace');
    return draftFiles(state.turn.path, state.scope, operation, args);
  }

  const draftLocks = new Map();
  function releaseDraft(room) {
    const edit = draftLocks.get(room);
    if (edit?.isOpen) edit.close();
    draftLocks.delete(room);
  }
  async function close() {
    if (lock?.isOpen) lock.close();
    for (const room of draftLocks.keys()) releaseDraft(room);
    const pending = [];
    for (const {timer, stop} of editingTimers.values()) { clearInterval(timer); pending.push(stop()); }
    editingTimers.clear();
    await Promise.allSettled(pending);
    if (!roomRuntime) await runtime.close();
  }

  const api = { open_project, set_work_mode, preview_scope, start_room, join_room, leave_room, revoke_member, revoke_invite, new_invite, verify_email,
    read_room, remember_room_reads, begin_turn, publish_changes, publish_file, replace_text, finish_turn: args => sealTurn(args), room_status, configure_browser, room_history, end_room,
    list_draft: a => accessDraft('list',a), read_draft_file: a => accessDraft('read',a),
    write_draft_file: a => accessDraft('write',a), delete_draft_file: a => accessDraft('delete',a) };
  if (desktop) {
    for (const [name, method] of Object.entries(api)) {
      api[name] = async (args, ...rest) => {
        const invitation = name === 'join_room' ? await resolveInvitation(args.inviteUrl) : null;
        const room = invitation?.room ?? args.room;
        if (!room || !uuid.test(room)) return method(args, ...rest);
        await runtime.updates.get(`${home}:${room}`)?.done.catch(() => {});
        const busy = new DatabaseSync(join(home, 'access-' + room + '.sqlite'));
        const background = Boolean(args[deliveryId]);
        const drafting = !background && ['begin_turn','publish_changes','publish_file','replace_text','finish_turn','list_draft','read_draft_file','write_draft_file','delete_draft_file'].includes(name);
        let acquired = false;
        try {
          await waitForLock(busy,1500,'Another chat is updating this room. Retry this step.');
          if (drafting && !draftLocks.has(room)) {
            const edit = new DatabaseSync(join(home,'edit-' + room + '.sqlite'));
            try { edit.exec('BEGIN EXCLUSIVE'); }
            catch (error) {
              edit.close();
              if (error.errcode === 5) throw Object.assign(Error('Another chat on this Mac has the open draft. Finish the edit in that chat.'), {busy:true});
              throw error;
            }
            draftLocks.set(room,edit); acquired = true;
          }
          const result = invitation ? await method(args, rest[0], invitation) : await method(args, ...rest);
          if ((!background && name === 'finish_turn') || name === 'publish_file' || name === 'end_room' || name === 'leave_room' || (acquired && name !== 'begin_turn')) releaseDraft(room);
          return result;
        } catch (error) {
          if (acquired) releaseDraft(room);
          throw error;
        } finally { busy.close(); }
      };
    }
  }
  // Run the local entry defaults under the room lock after admission. No extra MCP call.
  for (const name of ['start_room', 'join_room']) {
    const enter = api[name];
    api[name] = async (args, ...rest) => {
      const result = await enter(args, ...rest);
      if (!result.room || result.status === 'verification_required') return result;
      if (readClient) {
        try {
          const preference = await api.remember_room_reads({
            room:result.room, enabled:args.oneTimeVisit !== true, reviewChanges:args.reviewChanges,
          }, entryAccess);
          result.liveEdits = preference.liveEdits;
          if (preference.brief) result.brief=preference.brief;
          result.rememberedReads = preference.rememberedReads;
        } catch {
          // Preserve successful admission. Do not claim that a failed save took effect.
          result.readPreferenceError = 'Could not confirm read access for later chats. Check room_status when connected.';
          delete result.rememberedReads;
        }
      }
      if (!result.brief && !result.independent) {
        try { result.brief = (await memberRpc(await load(result.room),'status')).brief; }
        catch { result.briefUnavailable = true; }
      }
      if (args.editPath === undefined) return result;
      try {
        const edit = await api.begin_turn({room:result.room, path:args.editPath, freshOnly:true});
        return { ...result, edit };
      } catch (error) {
        return { ...result, editError:error.message };
      }
    };
  }
  if (env.PARCHEH_TRIAL_EVENTS==='1') instrumentTrial(api,home,readClient);
  return { ...api, close, deviceIdentity, home };
}
