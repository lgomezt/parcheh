// Optional per-Mac HTTPS for browsers that refuse mixed content. The public
// relay only learns the fixed bridge port. It never sees the local identity.
import {constants} from 'node:fs';
import {open,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {createPrivateKey,X509Certificate} from 'node:crypto';
import {createServer} from 'node:https';

import {securePort} from './room-link.mjs';
export const localOrigin=socket=>(socket.encrypted?'https':'http')+'://127.0.0.1:'+socket.localPort;
export function previewEmbed(embed,socket) {
  if (!embed || !socket.encrypted) return embed;
  const port=Number(new URL(embed.bridge).port);
  return {...embed,bridge:'https://127.0.0.1:'+securePort(port)};
}

export async function readIdentity(home,{allowExpired=false}={}) {
  if (!home) return;
  const owner=await lstat(home);
  if(!owner.isDirectory() || owner.uid!==process.getuid() || owner.mode & 0o077) return;
  const dir=join(home,'safari');
  const info=await lstat(dir);
  if(!info.isDirectory() || info.uid!==process.getuid() || info.mode & 0o077) return;
  async function read(name) {
    const f=await open(join(dir,name),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const st=await f.stat();
      if(!st.isFile() || st.uid!==process.getuid() || st.nlink!==1 || st.size>16384 || (name==='key.pem' && (st.mode&0o077))) throw Error('Invalid local identity.');
      return await f.readFile();
    } finally {await f.close();}
  }
  const cert=await read('cert.pem');
  if(!/^-----BEGIN CERTIFICATE-----[A-Za-z0-9/+=\r\n]+-----END CERTIFICATE-----\s*$/.test(cert.toString()))return;
  const leaf=new X509Certificate(cert);
  if(leaf.ca || leaf.subject!=='CN=parcheh local preview' ||
      leaf.subjectAltName!=='IP Address:127.0.0.1' || !leaf.verify(leaf.publicKey))return;
  if(!allowExpired && (leaf.validFromDate.getTime()>Date.now() || leaf.validToDate.getTime()<=Date.now()))return;
  const key=await read('key.pem');
  if(!leaf.checkPrivateKey(createPrivateKey(key)))return;
  return {cert,key};
}

// Use the same request handlers and authorization checks as the existing
// HTTP listeners. A broken optional identity must not prevent ordinary entry.
export async function secureListener(home,server,port=0) {
  let mirror;
  try {
    const identity=await readIdentity(home);
    if(!identity)return;
    mirror=createServer({...identity,headersTimeout:5000,requestTimeout:30000},(req,res)=>{
      if('https://'+req.headers.host!==localOrigin(req.socket))return res.writeHead(403).end();
      server.emit('request',req,res);
    });
    mirror.maxConnections=64;
    await new Promise((resolve,reject)=>{
      mirror.once('error',reject);
      mirror.listen(port,'127.0.0.1',resolve);
    });
    const close=()=>{
      server.off('close',close);
      if(!mirror.listening)return;
      mirror.close();
      mirror.closeAllConnections();
    };
    server.once('close',close);
    return {origin:'https://127.0.0.1:'+mirror.address().port,close};
  } catch {
    mirror?.close();
    return;
  }
}
