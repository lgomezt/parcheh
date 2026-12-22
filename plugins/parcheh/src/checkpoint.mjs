import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Updated JavaScript runs from the device cache. Keep using the native
// caption helper that was installed beside the kit's Node executable.
const native = dirname(process.execPath);
const executable = basename(native)==='runtime' ? join(native,'checkpoint-model')
  : fileURLToPath(new URL('../runtime/checkpoint-model', import.meta.url));
const source = fileURLToPath(new URL('./checkpoint-model.swift', import.meta.url));

async function describe(input) {
  if (process.platform !== 'darwin') return;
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

// Never pass source, paths, participant information or chat content to the model.
export async function caption(title, changes, previous) {
  const files = Object.keys(changes).length;
  const count = files + (files === 1 ? ' file' : ' files');
  const fallback = {summary:'Updated ' + count + '.', model:'local-rules'};
  if (!title) return fallback;
  const result = await describe({current:title, previous:previous?.title, files});
  if (!result) return fallback;
  if (!previous?.title) delete result.related;
  else result.previousId = previous.id;
  return result;
}
