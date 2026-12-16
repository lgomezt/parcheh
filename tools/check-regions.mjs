// These measurements are public. Only send the fixed public hostname and paths.
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const api = 'https://api.globalping.io/v1/measurements';
const locations = [
  { country: 'CO', limit: 12 },
  ...['NA','SA','EU','AF','AS','OC'].map(continent => ({ continent, limit: 2 })),
];

async function call(url, options) {
  const res = await fetch(url, { ...options, signal: AbortSignal.timeout(15000),
    headers: { 'content-type': 'application/json', 'user-agent': 'parcheh-availability/1.0' } });
  if (!res.ok) throw Error('Globalping HTTP ' + res.status + ': ' + (await res.text()).slice(0,300));
  return res.json();
}

async function measure(path) {
  const { id } = await call(api, { method:'POST', body:JSON.stringify({
    type:'http', target:'parcheh.augi.ca', locations,
    measurementOptions:{ protocol:'HTTPS', request:{method:'GET',path} },
  }) });
  for (let i=0; i<12; i++) {
    await wait(2500);
    const data = await call(api + '/' + id);
    if (data.status === 'finished') return summarize(path, id, data.results);
  }
  throw Error('Measurement incomplete: ' + api + '/' + id);
}

export function summarize(path, id, results) {
  const rows = results.map(({probe:p, result:r}) => ({
    region:p.continent, country:p.country, city:p.city, network:p.network, asn:p.asn,
    address:r.resolvedAddress, status:r.statusCode ?? r.status,
    ok:r.status === 'finished' && r.statusCode === 200,
  }));
  // AS10620 is a candidate network. A city match alone does not test this ISP.
  const bogota = rows.filter(r => r.country === 'CO' && /^bogot[aá]$/i.test(r.city));
  const candidate = bogota.filter(r => r.asn === 10620);
  const missing = locations.map(l => l.country ?? l.continent)
    .filter(code => !rows.some(r => r.region === code || r.country === code));
  if (!bogota.length) missing.push('Bogota');
  return { path, url:api + '/' + id, count:rows.length, missing,
    bogotaAS10620: !candidate.length ? 'unobserved' : candidate.every(r => r.ok) ? 'responding' : 'failure',
    failures:rows.filter(r => !r.ok), rows };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const path of ['/healthz','/']) {
    const report = await measure(path);
    console.log(JSON.stringify(report));
    if (report.bogotaAS10620 === 'unobserved')
      console.warn('::warning::No Bogotá AS10620 sample for ' + path + '. Claro reachability is unknown.');
    if (report.failures.length || report.missing.length) process.exitCode = 1;
  }
}
