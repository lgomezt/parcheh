import http from 'node:http';
import {localOrigin,secureListener} from './loopback-https.mjs';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { roomCode, securePort } from './room-link.mjs';

// This listener lives on the participant's Mac. The relay page may embed it,
// but cannot read the response, the preview credential, or the local files.
export async function startRoomBridge({origin, port, home, onActivity}) {
  const started = Date.now();
  const rooms = new Map();
  const waiting = new Map();
  const departed = new Map();
  const recent = tab => Date.now() - tab.seen < 3500;
  const script = await readFile(new URL('../web/v2/room-bridge.js',import.meta.url));
  const server = http.createServer({requestTimeout:5000, headersTimeout:5000}, async (req,res) => {
    const fail = status => res.writeHead(status).end();
    res.setHeader('cache-control','no-store');
    res.setHeader('referrer-policy','no-referrer');
    res.setHeader('x-content-type-options','nosniff');
    const local=localOrigin(req.socket);
    if (req.headers.host !== new URL(local).host) return fail(403);
    if (req.method === 'GET' && req.url === '/bridge') {
      res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; frame-src " + (req.socket.encrypted ? 'https' : 'http') + "://127.0.0.1:*; base-uri 'none'; frame-ancestors " + origin);
      res.writeHead(200, {'content-type':'text/html; charset=utf-8'});
      return res.end(`<!doctype html><meta name="parent" content="${origin}"><style>body{margin:0}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}</style><script type="module" src="/bridge.js"></script>`);
    }
    if (req.method === 'GET' && req.url === '/bridge.js') {
      res.writeHead(200,{'content-type':'text/javascript'});
      return res.end(script);
    }
    if (req.method !== 'POST' || req.url !== '/connect' || req.headers.origin !== local ||
        req.headers['content-type'] !== 'application/json') return fail(403);
    try {
      let body = '';
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024) return fail(413);
      }
      const {room, code, tab, key, visible, rendered, leave} = JSON.parse(body);
      if (!/^[a-f0-9-]{36}$/.test(room) || !/^[a-zA-Z0-9_-]{16}$/.test(code) ||
          !/^[a-f0-9-]{36}$/.test(tab) || !/^[a-f0-9-]{36}$/.test(key)) return fail(400);
      for (const [id, item] of waiting) if (!recent(item)) waiting.delete(id);
      if (waiting.size >= 128 && !waiting.has(key)) return fail(429);
      if (leave) {
        if (waiting.get(key)?.tab === tab) {
          waiting.delete(key);
          if (departed.size >= 128) departed.delete(departed.keys().next().value);
          departed.set(tab, {room,code,at:Date.now()});
        }
        return fail(204);
      }
      const view = rooms.get(room);
      const prior = waiting.get(key);
      departed.delete(tab);
      const identified = view && view.key === key;
      if (prior && prior.tab !== tab && prior.visible) return fail(204);
      const item = {room, code, tab, seen:Date.now(), visible, rendered:identified && rendered === true};
      waiting.set(key,item);
      if (view && view.code === code && !identified && view.deadline > Date.now() &&
          (view.target === tab || (!view.target && !prior && view.opened))) {
        view.key = key;
        view.target = null;
        view.deadline = 0;
      }
      if (view?.key !== key) return fail(204);
      if(req.socket.encrypted && !view.secureOrigin)return fail(503);
      onActivity();
      res.writeHead(200,{'content-type':'application/json'});
      res.end(JSON.stringify(req.socket.encrypted ? {...view.settings,origin:view.secureOrigin} : view.settings));
    } catch { return fail(400); }
  });
  await new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(port,'127.0.0.1',resolve);
  });

  await secureListener(home,server,securePort(port));

  function status(room) {
    const view = rooms.get(room);
    const tab = waiting.get(view?.key);
    if (!tab || !recent(tab)) return view?.opened && view.deadline > Date.now() ? 'opened' : 'waiting';
    return tab.rendered && tab.visible ? 'visible' : 'connected';
  }
  function update(state) {
    const {room,browserUrl,roomUrl,localAppUrl} = state;
    if (!browserUrl || state.closed) return;
    const view = rooms.get(room) || {};
    const preview = new URL(browserUrl);
    if (preview.hostname !== '127.0.0.1' || preview.protocol !== 'http:') throw Error('Local preview required.');
    view.code = roomUrl && roomCode(roomUrl,origin);
    view.secureOrigin = /^https:\/\/127\.0\.0\.1:\d{1,5}$/.test(state.securePreview) ? state.securePreview : null;
    view.settings = {origin:preview.origin, token:preview.hash.slice(1), app:localAppUrl || null};
    rooms.set(room,view);
  }
  return {
    status, update,
    forget(room) { rooms.delete(room); },
    async present(state, target, open) {
      update(state);
      const {room,roomUrl} = state;
      const view = rooms.get(room);
      if (!view || !roomUrl) return 'waiting';
      if (!target && ['connected','visible','opened'].includes(status(room))) return status(room);
      const matches = () => [...waiting].filter(([,item]) =>
        recent(item) && item.room === room && item.code === view.code && (!target || target === item.tab));
      // A newly started helper may still be waiting for the existing tab's retry.
      const until = Math.max(started + 2300, Date.now() + (target ? 2300 : 450));
      while (!matches().length && Date.now() < until) await delay(50);
      const candidates = matches();
      if (candidates.length > 1) return 'ambiguous';
      if (candidates.length === 1) {
        view.key = candidates[0][0];
        view.deadline = 0;
        view.opened = false;
      } else if (status(room) === 'waiting') {
        view.target = target;
        view.deadline = Date.now() + (target ? 5 * 60000 : 30000);
        view.opened = false;
        // A prepared request already has a tab. A denied local-network
        // permission is indistinguishable from a closed tab on first use.
        // Never open a duplicate behind that permission prompt.
        const gone = departed.get(target);
        const closed = gone?.room === room && gone.code === view.code && Date.now() - gone.at < 300000;
        if (open && (!target || closed)) {
          try {
            view.opened = true;
            await open(roomUrl);
            view.target = null;
          } catch { view.opened = false; return 'waiting'; }
        }
      }
      return status(room);
    },
    close() {
      waiting.clear();
      departed.clear();
      rooms.clear();
      server.close();
      server.closeAllConnections();
    },
  };
}
