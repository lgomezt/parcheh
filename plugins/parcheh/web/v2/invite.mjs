// This module runs in the outer document. Project code never receives the invitation.
export async function copyText(value) {
  try { await navigator.clipboard.writeText(value); return true; } catch { /* Same-Wi-Fi HTTP may have no clipboard API. */ }
  const field = document.createElement('textarea');
  field.value = value;
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  document.body.append(field);
  const focused = document.activeElement;
  field.select();
  let copied = false;
  try { copied = document.execCommand('copy'); } catch {}
  field.remove();
  focused?.focus({ preventScroll:true });
  return copied;
}

export async function mountInvite(room,token,outer) {
  if (!token) return;
  async function request(route, body) {
    const response = await fetch('/api/rooms/' + room + '/' + route, {
      headers:{Authorization:'Bearer ' + token, ...(body && {'content-type':'application/json'})},
      redirect:'error', credentials:'omit', cache:'no-store',
      ...(body && {method:'POST', body:JSON.stringify(body)}),
    });
    if (!response.ok) throw Object.assign(Error('Room request failed.'), {status:response.status});
    return response.json();
  }
  const {editor} = await request('menu');
  if (!editor) return;
  const validRoom = value => value?.origin === outer && /^\/room\/[a-zA-Z0-9_-]{16}$/.test(value.pathname) &&
    !value.hash && !value.search && !value.username && !value.password;
  let invite;
  try {
    const url = new URL((await request('invite')).inviteUrl);
    if (outer ? validRoom(url) : url.pathname === '/r/' + room && /^#[a-zA-Z0-9_-]+$/.test(url.hash) &&
        ['http:','https:'].includes(url.protocol)) invite = url;
  } catch { /* Restricted invitations do not remove editor history. */ }
  if (invite?.origin === location.origin) {
    try { sessionStorage.setItem('parcheh:invitation:' + invite.pathname,invite.hash); } catch {}
    history.replaceState(null,'',invite.href);
  }
  const {mountHistory} = await import('./history.mjs');
  const reset = mountHistory(request, () => invite?.href, copyText);
  if (outer) return value => {
    if (invite?.href === value) return;
    const next = value && new URL(value);
    invite = validRoom(next) ? next : undefined;
    reset();
  };
}
