import { copyText } from '/invite.mjs';
import { prepareBrowserHandoff, restoreBrowser } from '/browser-handoff.mjs';

const element = id => document.getElementById(id);
const link = new URL(location.pathname + location.hash, location.origin);
const invitationKey = 'parcheh:invitation:' + link.pathname;
const invitePattern = /^#[a-zA-Z0-9_-]{16,256}$/;
const clients = {
  codex: { compose: 'codex://threads/new?prompt=', instruction: 'Send the draft in Codex. If ChatGPT opens, select Codex first.' },
  'claude-code': { compose: 'claude://code/new?q=', instruction: 'Send the draft in Claude Code.' },
  antigravity: { compose: 'antigravity://open?prompt=', instruction: 'Send the draft in Antigravity.' },
};

const roomMeta = document.querySelector('meta[name=parcheh-room]');
const tab = roomMeta && crypto.randomUUID();
if (!roomMeta && !link.hash) {
  try { link.hash = sessionStorage.getItem(invitationKey) || ''; } catch {}
  if (invitePattern.test(link.hash)) history.replaceState(null,'',link.href);
}
if (roomMeta) {
  if (location.search || location.hash) history.replaceState(null,'',location.pathname);
  mount();
} else if (location.pathname.startsWith('/room/')) {
  element('message').textContent = 'This link is no longer active. Ask the host for the current room link.';
} else if (invitePattern.test(link.hash)) {
  if (!restoreBrowser(link)) mount();
} else element('message').textContent = 'Ask your collaborator for the complete invitation.';

function launchApp(url) {
  const launch = document.createElement('a');
  launch.id = 'native-launch';
  launch.hidden = true;
  launch.href = url;
  document.body.append(launch);
  launch.click();
  launch.remove();
}

function mount() {
  const choices = [...document.querySelectorAll('[data-client]')];
  const other = choices.find(choice => choice.dataset.client === 'other');
  if (roomMeta) other.querySelector('span').textContent = 'Copy request';
  const prompt = element('prompt');
  const manual = element('manual');
  const status = element('status');
  const agentChosen = roomMeta && connectRoom();
  let selection;
  let preparedUrl;
  let interaction = 0;
  let activeClaimToken = null;
  let activeEmailParam = null;
  const handoffUnavailable = 'Choose an agent to join without connecting this tab.';

  const room = /^\/r\/([a-f0-9-]+)$/.exec(link.pathname)?.[1];
  let policy = { sharingMode: roomMeta?.dataset.mode || 'instant' };
  async function fetchPolicy() {
    try {
      let res = await fetch('/v1/rooms/' + room + '/policy').catch(() => null);
      if (!res || !res.ok) res = await fetch('/api/rooms/' + room + '/policy').catch(() => null);
      if (res && res.ok) policy = await res.json().catch(() => ({ sharingMode: 'instant' }));
    } catch {}
    if (policy.sharingMode === 'email') {
      const gate = element('email-gate');
      if (gate) gate.hidden = false;
    } else if (policy.sharingMode === 'restricted') {
      const gate = element('email-gate');
      if (gate) gate.hidden = false;
      const label = document.querySelector('label[for="guest-email"]');
      if (label) label.textContent = 'Enter your verified email';
      const hint = element('email-hint');
      if (hint) hint.textContent = policy.domainHint ? 'Requires verified ' + policy.domainHint + ' email' : 'Requires verified email';
    }
  }
  if (!roomMeta) fetchPolicy();
  else if (policy.sharingMode === 'restricted') {
    element('message').textContent = 'Only invited people can edit. Your agent will check your verified email.';
  }

  function buildJoinRequest(token, emailHint = activeEmailParam) {
    const lines = ['Use parcheh’s join_room tool directly. Do not open the link.'];
    if (roomMeta) {
      lines.push(location.origin + location.pathname, 'Use tabId ' + tab + '.');
    } else {
      let urlStr = preparedUrl || link.href;
      if (token) urlStr += '&claim=' + token;
      else if (emailHint) urlStr += '&email=' + encodeURIComponent(emailHint);
      lines.push(urlStr);
    }
    lines.push('If parcheh is missing, help me install it from https://github.com/lgomezt/parcheh before joining.');
    return lines.join('\n');
  }

  function showPrompt(request) {
    const client = clients[selection.dataset.client];
    element('instructions').textContent = (client
      ? client.instruction + ' If the draft is missing, copy the prompt below.'
      : 'Copy this prompt, paste it in your coding agent and send it.') +
      (roomMeta ? ' This tab will become the room.' : '');
    manual.value = request;
    manual.hidden = Boolean(client);
    prompt.hidden = false;
  }

  for (const choice of choices) choice.onclick = async () => {
    const attempt = ++interaction;
    selection = choice;
    for (const option of choices) option.setAttribute('aria-pressed', String(option === choice));
    status.textContent = '';
    prompt.hidden = true;
    manual.value = '';
    element('copy').hidden = false;

    if (roomMeta) {
      agentChosen();
    } else if (policy.sharingMode === 'email') {
      const emailInput = element('guest-email');
      const emailVal = emailInput?.value?.trim() || '';
      if (!emailVal || !emailVal.includes('@')) {
        const hint = element('email-hint');
        if (hint) hint.textContent = 'Enter your email to join right away.';
        emailInput?.focus();
        for (const opt of choices) opt.setAttribute('aria-pressed', 'false');
        return;
      }
      try {
        let res = await fetch('/v1/auth/provisional', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: emailVal }),
        }).catch(() => null);
        if (!res || !res.ok) {
          res = await fetch('/api/auth/provisional', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: emailVal }),
          }).catch(() => null);
        }
        if (res && res.ok) {
          const prov = await res.json().catch(() => null);
          if (attempt === interaction && prov?.claimToken) activeClaimToken = prov.claimToken;
        }
      } catch {}
    } else if (policy.sharingMode === 'restricted') {
      const emailVal = element('guest-email')?.value?.trim() || '';
      activeEmailParam = emailVal.includes('@') ? emailVal : null;
    } else if (policy.sharingMode === 'instant') {
      const claimSection = element('claim-section');
      if (claimSection) claimSection.hidden = false;
    }

    if (attempt !== interaction) return;
    const request = buildJoinRequest(activeClaimToken);
    showPrompt(request);
    const client = clients[choice.dataset.client];
    if (client) launchApp(client.compose + encodeURIComponent(request));
    else if (roomMeta) {
      element('copy').hidden = true;
      const copied = await copyText(request);
      if (interaction !== attempt) return;
      status.textContent = copied ? 'Request copied. Paste it in your coding chat.' : 'Select and copy the request below.';
      if (!copied) {manual.focus(); manual.select();}
    }
  };

  const claimInput = element('claim-email');
  if (claimInput) {
    claimInput.onchange = async () => {
      const emailVal = claimInput.value.trim();
      if (!emailVal || !emailVal.includes('@')) return;
      try {
        let res = await fetch('/v1/auth/claim-email', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: emailVal }),
        }).catch(() => null);
        if (!res || !res.ok) {
          res = await fetch('/api/rooms/' + room + '/claim-email', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ email: emailVal }),
          }).catch(() => null);
        }
        if (res && res.ok) {
          const claimed = await res.json().catch(() => null);
          if (claimed?.claimToken) {
            activeClaimToken = claimed.claimToken;
            if (!prompt.hidden) showPrompt(buildJoinRequest(activeClaimToken));
          }
        }
        const claimStatus = element('claim-status');
        if (claimStatus) claimStatus.textContent = 'Email saved.';
      } catch {}
    };
  }

  element('copy').onclick = async () => {
    const attempt = ++interaction;
    const copied = await copyText(manual.value);
    if (attempt !== interaction) return;
    status.textContent = copied ? 'Copied.' : 'Select and copy the prompt.';
    if (!copied) {
      manual.hidden = false;
      manual.focus();
      manual.select();
    }
  };

  if (roomMeta) {
    for (const choice of choices) choice.disabled = false;
    element('copy').disabled = false;
  } else prepareBrowserHandoff(link, (url, state) => {
    preparedUrl = url;
    if (state === 'expired') status.textContent = 'This invitation is no longer valid. Ask the host for a new link.';
    else if (state === 'retry') status.textContent = 'Reconnecting to the room…';
    else if (url && status.textContent === 'Reconnecting to the room…') status.textContent = '';
    const waiting = !url && state !== 'unavailable';
    for (const choice of choices) choice.disabled = waiting;
    element('copy').disabled = waiting;
    if (state === 'unavailable' && !selection) status.textContent = handoffUnavailable;
    else if (url && status.textContent === handoffUnavailable) status.textContent = '';
    if (!waiting && !prompt.hidden) showPrompt(buildJoinRequest(activeClaimToken));
  });
  element('flow').hidden = false;
  if (!roomMeta) showPreview();
}

async function showPreview() {
  const room = /^\/r\/([a-f0-9-]+)$/.exec(link.pathname)?.[1];
  if (!room) return;
  try {
    const response = await fetch('/api/rooms/' + room + '/invite-preview', {
      headers: { Authorization: 'Bearer ' + link.hash.slice(1) },
      credentials: 'omit', cache: 'no-store', redirect: 'error',
    });
    const limit = 512 * 1024;
    const declaredLength = Number(response.headers.get('content-length'));
    if (response.status === 200 && response.headers.get('content-type') === 'image/png' && declaredLength <= limit) {
      const image = await response.blob();
      if (image.size <= limit) {
        const preview = element('preview');
        const previewUrl = URL.createObjectURL(image);
        preview.onload = () => { preview.hidden = false; URL.revokeObjectURL(previewUrl); };
        preview.onerror = () => URL.revokeObjectURL(previewUrl);
        preview.src = previewUrl;
        return;
      }
    }
  } catch {}
  try {
    const response = await fetch('/v1/rooms/' + room + '/poster.enc', {
      credentials: 'omit', cache: 'no-store', redirect: 'error',
    });
    if (response.status !== 200) return;
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length < 28 || bytes.length > 512 * 1024 + 28) return;
    const iv = bytes.slice(0, 12);
    const ct = bytes.slice(12);
    const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(link.hash.slice(1)), 'HKDF', false, ['deriveKey']);
    const posterKey = await crypto.subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: new TextEncoder().encode(room),
        info: new TextEncoder().encode('parcheh-v1:poster'),
      },
      baseKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    );
    const decrypted = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: new TextEncoder().encode('parcheh-poster:' + room),
      },
      posterKey,
      ct
    );
    const decBytes = new Uint8Array(decrypted);
    const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (decBytes.length < 8 || decBytes.length > 512 * 1024 || !pngSignature.every((b, i) => decBytes[i] === b)) return;
    const image = new Blob([decBytes], { type: 'image/png' });
    const preview = element('preview');
    const previewUrl = URL.createObjectURL(image);
    preview.onload = () => { preview.hidden = false; URL.revokeObjectURL(previewUrl); };
    preview.onerror = () => URL.revokeObjectURL(previewUrl);
    preview.src = previewUrl;
  } catch {}
}


function connectRoom() {
  const webkit = /AppleWebKit/.test(navigator.userAgent) && !/Chrome|Chromium|CriOS|Edg\//.test(navigator.userAgent);
  const port = Number(roomMeta.dataset.port);
  const local = webkit ? 'https://127.0.0.1:' + (port===65535 ? 65534 : port+1) : 'http://127.0.0.1:' + port;
  const frame = document.createElement('iframe');
  frame.title = 'parcheh room';
  frame.referrerPolicy = 'no-referrer';
  frame.allow = 'clipboard-write';
  frame.style.cssText = 'position:fixed;inset:0;border:0;width:100%;height:100%;opacity:0;pointer-events:none';
  const main = document.querySelector('main');
  // Probe immediately for returning members. Keep connection feedback
  // separate from the policy and draft, and quiet until a handoff starts.
  const connection = document.createElement('p');
  connection.className = 'quiet';
  connection.setAttribute('aria-live', 'polite');
  let permission, started = false;
  navigator.permissions?.query({name:'local-network-access'}).then(result => {
    permission = result;
    result.onchange = () => {
      if (result.state === 'granted' && attempts) retryConnection();
    };
  }).catch(() => {});
  let retry, attempts = 0;
  const reconnect = document.createElement('button');
  reconnect.type = 'button';
  reconnect.className = 'action';
  const copyRoom = document.createElement('button');
  copyRoom.type = 'button';
  copyRoom.className = 'action';
  copyRoom.textContent = 'Copy room address';
  copyRoom.hidden = true;
  copyRoom.onclick = async () => {
    const copied = await copyText(location.origin + location.pathname);
    copyRoom.textContent = copied ? 'Address copied' : 'Copy the address from your browser';
  };
  reconnect.textContent = 'Try again';
  reconnect.hidden = true;
  element('flow').append(connection, reconnect, copyRoom);
  reconnect.onclick = retryConnection;
  function retryConnection() {
    attempts = 0;
    copyRoom.hidden = true;
    reconnect.hidden = true;
    connection.textContent = started ? 'Connecting to this computer…' : '';
    connect();
  }
  function connect() {
    clearTimeout(retry);
    const denied = permission?.state === 'denied';
    attempts++;
    if (started && (attempts === 5 || denied)) {
      connection.textContent = 'Waiting for parcheh on this computer. If your browser asks, allow local access to see the project.';
      reconnect.hidden = false;
    }
    // The helper may start after the prepared message is sent. Keep retrying
    // in the same tab even while showing the alternative.
    if (started && attempts >= 5 && !denied && webkit) {
      connection.textContent = 'Safari needs a trusted local connection. Finish joining in your agent, or open this same address in Chrome on your Mac.';
      copyRoom.hidden = false;
    }
    if (denied) return;
    frame.src = local + '/bridge';
    retry = setTimeout(connect, attempts < 6 ? 750 : 2000);
  }
  window.addEventListener('message', event => {
    if (event.source !== frame.contentWindow || event.origin !== local) return;
    const data = event.data;
    if (data?.type === 'parcheh:bridge') {
      clearTimeout(retry);
      connection.textContent = '';
      copyRoom.hidden = true;
      reconnect.hidden = true;
      attempts = 0;
      frame.contentWindow.postMessage({type:'parcheh:room',room:roomMeta.content,code:location.pathname.slice(6),tab},local);
    } else if (data?.type === 'parcheh:render' || data?.type === 'parcheh:loaded') {
      const url = data.roomUrl && new URL(data.roomUrl);
      if (url && url.origin === location.origin && /^\/room\/[a-zA-Z0-9_-]{16}$/.test(url.pathname)) {
        history.replaceState(null,'',url.pathname);
      }
      document.title = data.title || 'Your room · parcheh';
      started = true;
      main.hidden = true;
      frame.style.opacity = '1';
      frame.style.pointerEvents = 'auto';
      document.body.style.overflow = 'hidden';
      requestAnimationFrame(() => {
        if (data.type === 'parcheh:render' && main.hidden && !document.hidden) frame.contentWindow.postMessage({type:'parcheh:shown'},local);
      });
    } else if (data?.type === 'parcheh:waiting' || data?.type === 'parcheh:offline') {
      frame.style.opacity = '0';
      frame.style.pointerEvents = 'none';
      main.hidden = false;
      document.body.style.overflow = '';
      if (started) connection.textContent = 'Reconnecting. You can keep this tab open.';
      if (data.type === 'parcheh:offline') connect();
    }
  });
  document.body.append(frame);
  connect();
  return () => {
    started = true;
    if (attempts) retryConnection();
  };
}
