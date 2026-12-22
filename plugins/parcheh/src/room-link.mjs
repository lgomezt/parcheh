import { createHash, randomBytes } from 'node:crypto';

export const bridgePort = 46371;
export const securePort=port=>port===65535 ? 65534 : port+1;
export const roomPath = /^\/room\/([A-Za-z0-9_-]{16})$/;
export const newRoomCode = () => randomBytes(12).toString('base64url');
export const codeDigest = code => createHash('sha256').update('parcheh:room:' + code).digest('hex');

export function roomCode(value, origin) {
  const url = new URL(value);
  const code = roomPath.exec(url.pathname)?.[1];
  if (!code || url.href !== origin + '/room/' + code) throw Error('Use the current parcheh room address.');
  return code;
}
