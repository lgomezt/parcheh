export function connectionError(message) {
  return Object.assign(new Error(message), { offline: true });
}

// Only probe the invitation's origin. Never forward an invite or follow redirects.
export async function checkRelay(origin, roomId) {
  const signal = AbortSignal.timeout(3500);
  const options = { signal, redirect: 'error', cache: 'no-store' };
  let health;
  try {
    health = await fetch(new URL('/healthz', origin), options);
  } catch (error) {
    const code = error.cause?.code;
    const reason = ['ENOTFOUND', 'EAI_AGAIN'].includes(code) ? 'The address lookup failed.'
      : signal.aborted || ['UND_ERR_CONNECT_TIMEOUT', 'ETIMEDOUT'].includes(code) ? 'The connection timed out.'
      : 'The connection failed.';
    throw connectionError(`Could not reach the parcheh relay at ${new URL(origin).hostname}. ${reason} Check your connection and retry the same link. We couldn’t check whether the host is online.`);
  }
  const data = await health.json().catch(() => null);
  if (!health.ok || data?.service !== 'parcheh-relay' || data.ok !== true) {
    throw connectionError(`The parcheh relay failed its health check (HTTP ${health.status}). Try again in a moment.`);
  }
  // A failed WebSocket upgrade hides its HTTP status. Verify a missing room
  // separately, using the relay's public policy endpoint.
  const policy = await fetch(new URL('/v1/rooms/' + roomId + '/policy', origin), options).catch(() => null);
  if (policy?.status === 404 && (await policy.json().catch(() => null))?.error === 'Room not found') {
    throw new Error('This room is no longer available. Ask the host for a fresh invitation.');
  }
  await policy?.body?.cancel().catch(() => {});
}

export async function registrationRequest(origin, path, init = {}) {
  try {
    return await fetch(new URL(path, origin), { ...init, redirect: 'error', signal: AbortSignal.timeout(12000) });
  } catch {
    throw new Error('Could not reach the parcheh relay to start the room. Check your connection and try again.');
  }
}
