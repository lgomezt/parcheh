// A successful HTTP status alone could be a generic holding page.
import assert from 'node:assert/strict';
const base = 'https://lgomezt.github.io/parcheh/';
const prompt = 'Help me install parcheh from https://github.com/lgomezt/parcheh';
async function page(path) {
  const result = await fetch(base + path, {redirect:'error', signal:AbortSignal.timeout(12000)});
  assert.equal(result.status, 200, path);
  return result.text();
}
const home = await page('');
assert.ok(home.replace(/<[^>]+>/g, '').includes(prompt), 'Homepage prompt is missing');
const chooser = await page('install/');
for (const app of ['codex','claude-code','copilot','cursor','antigravity','grokbot','muse']) {
  const path = 'install/' + app + '/';
  assert.ok(chooser.includes('href="/parcheh/' + path + '"'), app);
  const html = await page(path);
  assert.ok(html.includes(prompt) && html.includes('id="launch"') && !html.includes('parcheh.augi.ca'), app);
}
assert.ok((await page('landing/install.js')).includes('copyRequest'));
console.log('Verified backup homepage, app chooser, seven installation pages and setup script.');
