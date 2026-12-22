import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { checkedEntries, diffTrees, inspectTreeRisks, scanTree, validatePath } from './project-tree.mjs';
import { checkIgnoredPaths } from './project.mjs';

const maxTextBytes = 512 * 1024;

export function readSharedText(tree, path) {
  validatePath(path);
  if (!Object.hasOwn(tree, path)) throw Error('Choose a file listed in this draft.');
  const bytes = Buffer.from(tree[path].data, 'base64');
  if (bytes.length > maxTextBytes) throw Error('Use native file tools for files over 512 KiB.');
  if (bytes.includes(0)) throw Error('Choose a UTF-8 text file.');
  return { path, content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
}

export function replaceOnce(content, oldText, newText) {
  if (!oldText || typeof oldText !== 'string' || typeof newText !== 'string' ||
      !oldText.isWellFormed() || !newText.isWellFormed() || newText.includes('\0') || oldText === newText) {
    throw Error('Provide nonempty oldText and different replacement text.');
  }
  const start = content.indexOf(oldText);
  if (start < 0 || start !== content.lastIndexOf(oldText) ||
      (newText.includes(oldText) && content.includes(newText))) {
    throw Error('Expected one unambiguous match. Review the file with begin_turn before editing.');
  }
  const updated = content.slice(0, start) + newText + content.slice(start + oldText.length);
  if (Buffer.byteLength(updated) > maxTextBytes) throw Error('Use native file tools for files over 512 KiB.');
  return updated;
}

// Build a single submission entirely from accepted text and explicit edits.
// Never enumerate or upload the contents of a working directory here.
export async function liveChanges({tree,rev}, scope, {baseRev,files,path,oldText,newText}) {
  if (files === undefined) {
    if (typeof path !== 'string') throw Error('Specify a path and a unique replacement or a list of files.');
    files = [{path,content:replaceOnce(readSharedText(tree,path).content,oldText,newText)}];
  } else if (path !== undefined || oldText !== undefined || newText !== undefined ||
      !Number.isSafeInteger(baseRev) || !Array.isArray(files) || !files.length || files.length > 32) {
    throw Error('Supply baseRev and 1 to 32 complete text files together.');
  }
  if (baseRev !== undefined && rev !== baseRev) throw Error('The room changed. Read the latest files before editing.');
  const changes = Object.create(null);
  const seen = new Set();
  let bytes = 0;
  for (const file of files) {
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string' ||
        Object.keys(file).some(key => !['path','content'].includes(key))) throw Error('Provide only path and content for each file.');
    const {path,content} = file;
    validatePath(path);
    if (seen.has(path)) throw Error('Only supply each file once.');
    seen.add(path);
    const length = Buffer.byteLength(content);
    bytes += length;
    if (!content.isWellFormed() || content.includes('\0') || length > maxTextBytes || bytes > 1024 * 1024) {
      throw Error('Use UTF-8 text up to 512 KiB per file and 1 MiB per change.');
    }
    if (/(^|\/)\.(?:gitignore|gitattributes|env(?:\..*)?)$/i.test(path) || /(^|\/)parcheh\.share\.json$/i.test(path)) {
      throw Error('Review changes to project sharing or configuration separately.');
    }
    const existing = Object.hasOwn(tree,path);
    if (existing && readSharedText(tree,path).content === content) continue;
    changes[path] = {data:Buffer.from(content).toString('base64'),executable:existing && tree[path].executable};
  }
  checkedEntries({...tree,...changes});
  const patch = Object.entries(changes);
  if (!patch.length) throw Error('No changed files to publish.');
  await checkIgnoredPaths(scope,patch);
  await checkIgnoredPaths(tree,patch);
  const risks = inspectTreeRisks(changes,undefined,{includeExamples:true});
  if (risks.secretWarnings.length || risks.buildConfigPaths.length) {
    throw Error('Possible credentials or build configuration detected. Review the change separately.');
  }
  return changes;
}

export async function draftFiles(root, scope, operation, { path, content }, cleanBase) {
  const scan = () => scanTree(root, { baseline: scope, respectDraftIgnores: true });
  if (operation === 'list') return { paths: Object.keys(await scan()).sort() };
  validatePath(path);
  const target = join(root, path);
  const exists = async name => lstat(name).catch(e => { if (e.code !== 'ENOENT') throw e; });
  const included = await scan();
  const visible = Object.hasOwn(included, path);
  // A one-file publication cannot include or overwrite existing work.
  if (cleanBase && Object.keys(await diffTrees(cleanBase,included)).length) {
    throw Error('This draft has unfinished edits. Review them before using the regular draft tools and finish_turn.');
  }
  if (operation === 'read') return readSharedText(included, path);
  if (!visible && await exists(target)) throw Error('Choose a shared file inside the draft.');
  if (operation === 'delete' && !visible) throw Error('Choose a file listed in this draft.');
  if (operation === 'write' && Buffer.byteLength(content) > maxTextBytes) throw Error('Use native file tools for files over 512 KiB.');
  let directory = root;
  for (const segment of path.split('/').slice(0,-1)) {
    directory = join(directory, segment);
    if (!(await exists(directory))) await mkdir(directory, { mode: 0o700 });
    if (await realpath(directory) !== directory || !(await lstat(directory)).isDirectory()) throw Error('Choose a directory inside the draft.');
  }
  if (await realpath(dirname(target)) !== dirname(target)) throw Error('The draft folder moved.');
  if (operation === 'delete') {
    await rm(target);
  } else {
    const stage = join(directory, '.parcheh-write-' + randomUUID());
    try {
      const file = await open(stage, constants.O_WRONLY | constants.O_EXCL | constants.O_CREAT, visible && included[path].executable ? 0o700 : 0o600);
      try { await file.writeFile(content); } finally { await file.close(); }
      await rename(stage, target);
    } finally { await rm(stage, { force: true }).catch(() => {}); }
  }
  return { path };
}
