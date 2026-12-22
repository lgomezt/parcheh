// This page runs only on the helper's loopback origin. The public page
// receives a title, current share address and display state, never a token.
const outer = document.querySelector('meta[name=parent]').content;
const notify = data => parent.postMessage(data, outer);
let request, key, frame, settings, timer, rendered = false;
let pending = false;
function announce() {
  notify({type:'parcheh:bridge'});
}
function send(data) {
  return fetch('/connect', {method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify(data), cache:'no-store', redirect:'error', keepalive:true});
}
async function poll() {
  if (!request || pending) return;
  pending = true;
  clearTimeout(timer);
  try {
    const res = await send({...request, key, rendered, visible:!document.hidden});
    if (res.status === 204) {
      if (settings) {
        frame.remove();
        settings = null;
        rendered = false;
        notify({type:'parcheh:waiting'});
      }
      return;
    }
    if (!res.ok) throw Error();
    const next = await res.json();
    if (next.origin === settings?.origin && next.token === settings.token && next.app === settings.app) return;
    settings = next;
    rendered = false;
    frame?.remove();
    frame = document.createElement('iframe');
    frame.title = 'Room preview';
    frame.referrerPolicy = 'no-referrer';
    frame.allow = 'clipboard-write';
    frame.src = settings.origin + '/embed/' + request.room;
    frame.onload = () => frame.contentWindow.postMessage({type:'parcheh:attach', token:settings.token, app:settings.app},settings.origin);
    document.body.append(frame);
  } catch { notify({type:'parcheh:offline'}); }
  finally {
    pending = false;
    timer = setTimeout(poll, settings ? 1000 : 400);
  }
}
window.addEventListener('message', event => {
  const data = event.data;
  if (event.source === parent && event.origin === outer && data?.type === 'parcheh:room' && !request) {
    request = {room:data.room, code:data.code, tab:data.tab};
    const storage = 'parcheh:tab:' + request.room;
    key = crypto.randomUUID();
    try {
      key = sessionStorage.getItem(storage) || key;
      sessionStorage.setItem(storage,key);
    } catch { /* Memory lasts for this tab. */ }
    void poll();
  }
  if (frame && event.source === parent && event.origin === outer && data?.type === 'parcheh:shown') {
    rendered = true;
    void poll();
  }
  if (!frame || event.source !== frame.contentWindow || event.origin !== settings?.origin) return;
  if (data?.type === 'parcheh:render' || data?.type === 'parcheh:loaded') {
    if (data.type === 'parcheh:loaded') rendered = false;
    notify({type:data.type, title:data.title, roomUrl:data.roomUrl});
  }
});
window.addEventListener('pagehide', () => {
  clearTimeout(timer);
  if (request) void send({...request, key, leave:true}).catch(() => {});
});
window.addEventListener('pageshow', e => { if (e.persisted) void poll(); });
document.addEventListener('visibilitychange',poll);
announce();
