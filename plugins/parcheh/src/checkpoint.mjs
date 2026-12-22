import { execFile } from 'node:child_process';
import { chmodSync, existsSync, lstatSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const updated = fileURLToPath(new URL('./checkpoint-model.bin', import.meta.url));
const installed = fileURLToPath(new URL('../runtime/checkpoint-model', import.meta.url));
const source = fileURLToPath(new URL('./checkpoint-model.swift', import.meta.url));

async function describe(input) {
  if (process.platform !== 'darwin') return;
  let executable = installed;
  // The v1 launcher verifies the update contents and writes every file as 0600.
  if (existsSync(new URL('../release.json', import.meta.url))) {
    try {
      const file = lstatSync(updated);
      if (!file.isFile()) return;
      if (!(file.mode & 0o100)) chmodSync(updated, 0o700);
      executable = updated;
    } catch { return; }
  }
  const bundled = existsSync(executable);
  if (!bundled && !existsSync('/Library/Developer/CommandLineTools/usr/bin/swift')) return;
  return new Promise(resolve => {
    const task = execFile(bundled ? executable : '/usr/bin/swift', bundled ? [] : [source],
      {timeout:5000, maxBuffer:8192}, (error, stdout) => {
        if (!error) {
          try {
            const {summary, related} = JSON.parse(stdout);
            if (typeof related === 'boolean' && typeof summary === 'string' && summary.trim() &&
                summary.length <= 140 && !/[\x00-\x1f\x7f]/.test(summary)) {
              return resolve({summary:summary.trim(), related, model:'on-device'});
            }
          } catch {}
        }
        resolve();
      });
    task.stdin.on('error', () => {});
    task.stdin.end(JSON.stringify(input) + '\n');
  });
}

// Older tools may submit a file with no public label. Only fixed phrases
// leave this classifier, even if a file contains private or adversarial text.
export function changeTitle(baseline, changes) {
  const paths = Object.keys(changes);
  if (paths.every(path => !changes[path])) return paths.length === 1 ? 'Remove a file' : 'Remove files';
  if (paths.every(path => /\.(css|scss|less)$/i.test(path))) return 'Update page styling';
  if (paths.every(path => /\.(md|mdx|rst)$/i.test(path))) return 'Edit documentation';
  if (paths.every(path => /\.(png|jpg|jpeg|webp|svg|gif|avif)$/i.test(path))) return 'Update images';
  const page = paths.find(path => changes[path] && /\.html?$/i.test(path));
  if (page && !Object.hasOwn(baseline, page)) return 'Add a web page';
  const script = paths.find(path => changes[path] && /\.[cm]?[jt]sx?$/i.test(path));
  const path = page ?? script;
  if (!path) return paths.length === 1 ? 'Edit project file' : 'Edit project files';
  const sample = entry => Buffer.from(entry?.data?.slice(0, 256 * 1024) ?? '', 'base64').toString('utf8');
  const before = sample(baseline[path]);
  const after = sample(changes[path]);
  const changed = pattern => (before.match(pattern)?.length ?? 0) !== (after.match(pattern)?.length ?? 0);
  if (changed(/\b(keydown|keyup|onkeydown|onkeyup|event\.key)\b/gi)) return 'Change keyboard controls';
  if (changed(/<svg\b|createElementNS\s*\(/gi)) return 'Change page graphics';
  if (changed(/<(input|textarea|select)\b|createElement\(['"]input['"]\)/gi)) return 'Change input controls';
  if (changed(/<button\b|addEventListener\(['"]click['"]/gi)) return 'Change button controls';
  if (page && before.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi)?.join() !==
      after.match(/<style\b[^>]*>[\s\S]*?<\/style>/gi)?.join()) return 'Update page styling';
  return page ? 'Update web page' : 'Change project behavior';
}

// A file type alone gives no evidence that two edits address the same goal.
const generic = new Set(['Edit project file','Edit project files','Remove a file','Remove files',
  'Add a web page','Update web page','Change project behavior']);

// Never pass source, paths, participant information or chat content to the model.
export async function caption(title, changes, previous) {
  const files = Object.keys(changes).length;
  const count = files + (files === 1 ? ' file' : ' files');
  const fallback = {summary:'Updated ' + count + '.', model:'local-rules'};
  if (!title || generic.has(title)) return fallback;
  if (generic.has(previous?.title)) previous = undefined;
  const result = await describe({current:title, previous:previous?.title, files});
  if (!result) return fallback;
  if (!previous?.title) delete result.related;
  else result.previousId = previous.id;
  return result;
}
