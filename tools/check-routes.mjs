import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { pathToFileURL } from 'node:url';

const site = 'parcheh.augi.ca';

// Pin only the destination address. Keep the original Host, SNI and certificate checks.
export function probe({ hostname = site, port = 443, address, path, timeout = 10000, ca }) {
  return new Promise(resolve => {
    const started = performance.now();
    const elapsed = () => Math.round(performance.now() - started);
    const result = { path, address: address ?? 'automatic' };
    let stage = address ? 'tcp' : 'dns';
    let done = false;
    function finish(error) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ ...result, ms: elapsed(), ok: !error, ...(error && { stage, error }) });
    }
    const req = request({
      hostname, port, path, ca, agent: false, rejectUnauthorized: true,
      // Complete lookup after TLS has initialized, even for an unavailable address family.
      ...(address && { family: isIP(address), lookup: (_, opts, cb) =>
        queueMicrotask(() => cb(null, address, isIP(address))) }),
    }, res => {
      result.status = res.statusCode;
      const edge = res.headers['x-parcheh-route'];
      if (/^[ab]$/.test(edge)) result.edge = edge;
      const pop = res.headers['cf-ray']?.match(/-([A-Z]{3})$/);
      if (pop) result.edge = 'cloudflare-' + pop[1];
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { if (body.length < 65536) body += chunk; });
      res.on('error', () => finish('interrupted'));
      res.on('end', () => {
        if (res.statusCode !== 200) return finish('http-status');
        if (path === '/') return finish(/<title[^>]*>[^<]*parcheh/i.test(body) ? null : 'unexpected-page');
        let data;
        try { data = JSON.parse(body); } catch {}
        finish(data?.ok === true && data.service === 'parcheh-relay' ? null : 'unexpected-relay');
      });
    });
    const timer = setTimeout(() => { finish('timeout'); req.destroy(); }, timeout);
    req.on('socket', socket => {
      socket.on('lookup', err => { if (!err) stage = 'tcp'; });
      socket.on('connect', () => {
        result.tcpMs = elapsed();
        result.address = socket.remoteAddress;
        stage = 'tls';
      });
      socket.on('secureConnect', () => { result.tlsMs = elapsed(); stage = 'http'; });
    });
    req.on('error', err => finish(err.code ?? 'connection-failed'));
    req.end();
  });
}

export async function checkRoutes(candidates = []) {
  const timestamp = new Date().toISOString();
  const addresses = await lookup(site, { all: true }).catch(() => []);
  const published = [...new Set(addresses.map(a => a.address))];
  const check = address => Promise.all(['/', '/healthz'].map(path => probe({ address, path })));
  const [automatic, ...routes] = await Promise.all([
    check(undefined),
    ...[...new Set([...published, ...candidates])].map(async address => ({
      address, published: published.includes(address), checks: await check(address),
    })),
  ]);
  const healthy = automatic.every(c => c.ok);
  const ipv6 = Object.values(networkInterfaces()).flat().some(n =>
    n.family === 'IPv6' && !n.internal && n.scopeid === 0);
  for (const route of routes) {
    if (!ipv6 && isIP(route.address) === 6 && route.checks.every(c =>
      ['ENETUNREACH', 'EHOSTUNREACH', 'EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(c.error))) {
      route.unavailable = 'No usable local IPv6 interface';
      console.warn('::warning::IPv6 is untested on this machine.');
    }
  }
  const degraded = routes.some(route => !route.unavailable && route.checks.some(c => !c.ok));
  return { timestamp, site, status: !healthy ? 'unreachable' : degraded ? 'degraded' : 'healthy', automatic, routes };
}

// Installation checks must work independently of the homepage and never take an invite.
export async function checkSetup(run = probe) {
  const check = () => run({ path: '/healthz', timeout: 6000 });
  let result = await check();
  if (!result.ok && ['timeout', 'ETIMEDOUT', 'EAI_AGAIN', 'ECONNRESET'].includes(result.error)) {
    result = await check();
  }
  return { timestamp: new Date().toISOString(), relay: result.ok ? 'reachable' : 'unreachable',
    ...(result.ok ? {} : { stage: result.stage, error: result.error, status: result.status }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const candidates = process.argv.slice(2);
  if (candidates.length === 1 && candidates[0] === '--setup') {
    const report = await checkSetup();
    console.log(JSON.stringify(report));
    process.exitCode = report.relay === 'reachable' ? 0 : 1;
  } else if (candidates.length > 4 || candidates.some(ip => !isIP(ip))) {
    console.error('Usage: node tools/check-routes.mjs [candidate-IP ...] (up to four). Never enter an invitation.');
    process.exitCode = 64;
  } else {
    const report = await checkRoutes(candidates);
    console.log(JSON.stringify(report, null, 2));
    process.exitCode = { healthy: 0, degraded: 2, unreachable: 1 }[report.status];
  }
}
