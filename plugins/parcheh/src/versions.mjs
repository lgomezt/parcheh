import { projectBrief } from './brief.mjs';
import { randomBytes } from 'node:crypto';

const conflict = () => Object.assign(Error('Versions changed. Reopen Changes history.'), { status: 409 });

// Only accepted project trees are persisted. Locations belong to this session.
// A pinned checkpoint never moves. Everyone on a line follows its newest save.
export async function roomVersions(history, floor, main) {
  let entries = await history.log();
  const locations = new Map();
  // Most callers read Main repeatedly. Keep only the last derived summary.
  let lastBrief;
  let queue = Promise.resolve();
  const selected = (id) => locations.get(id) ?? main();
  const known = (rev) => Number.isSafeInteger(rev) && rev >= floor && entries[rev - 1];
  const tip = (line) => entries.findLast((e) => (e.line || 0) === line).rev;
  const view = (snapshot, line) => ({
    ...snapshot,
    line,
    key: randomBytes(32).toString('base64url'),
    pinned: line === null,
  });
  const clear = (id) => locations.delete(id);
  function describe(id) {
    const current = selected(id);
    return { rev: current.rev, ...(current !== main() && { away: true, pinned: current.pinned }) };
  }
  return {
    selected,
    clear,
    describe,
    working(rev) {
      const entry = known(rev);
      const checkpoint = rev > floor && entry?.id ? { id:entry.id, title:entry.title } : {};
      return { actor:entry?.actor, checkpoint, brief:this.brief(rev) };
    },
    brief(rev) {
      if (lastBrief?.rev!==rev) lastBrief=projectBrief(entries,rev,floor);
      return lastBrief;
    },
    ordered(fn) {
      const result = queue.then(fn);
      queue = result.catch(() => {});
      return result;
    },
    asset(key, rev) {
      for (const item of locations.values()) if (item.key === key && item.rev === rev) return item;
    },
    list(id, members) {
      const heads = new Map();
      const versions = entries.slice(floor - 1).map((entry) => {
        const { rev, actor, at, title } = entry;
        const line = rev === floor ? 0 : entry.line || 0;
        const parent = entry.parentRev ?? rev - 1;
        const linked = parent > floor && entry.caption?.previousId && entry.caption.previousId === known(parent)?.id;
        heads.set(line, rev);
        return {
          rev,
          actor,
          at: entry.savedAt ?? at,
          line,
          ...(rev > floor && {
            title,
            count: entry.paths.length,
            parent,
            source: entry.sourceRev,
            recovered: entry.recovered,
            summary: entry.caption?.summary,
            related: linked ? entry.caption.related : undefined,
            ...(linked && entry.caption.sameRequest && {sameRequest:true}),
          }),
        };
      });
      return {
        main: main().rev,
        here: selected(id).rev,
        heads: [...heads.values()],
        versions,
        people: members.map(({ id: member, name, colorIndex }) => ({
          name,
          colorIndex,
          self: member === id,
          rev: selected(member).rev,
        })),
      };
    },
    async thumbnail(rev) {
      const entry = known(rev);
      if (!entry) throw conflict();
      return { html: await history.entryPage(entry.oid) };
    },
    async visit(id, rev) {
      if (rev === 0 || rev === main().rev) clear(id);
      else {
        const entry = known(rev);
        if (!entry) throw conflict();
        const line = entry.line && tip(entry.line) === rev ? entry.line : null;
        const active = [...locations.values()].find((item) => item.rev === rev && item.line === line);
        locations.set(id, active ?? view(await history.head(rev), line));
      }
      return describe(id);
    },
    async promote(member, sourceRev, mainRev) {
      if (
        !known(sourceRev) ||
        selected(member.id).rev !== sourceRev ||
        main().rev !== mainRev ||
        sourceRev === mainRev
      )
        throw conflict();
      const result = await history.promote({ sourceRev, mainRev, author: member.name, minimumRev: floor }).catch(error=>{
        if (error.code==='BRIEF_REVIEW') error.status=409;
        throw error;
      });
      clear(member.id);
      return result;
    },
    async accepted(id, receipt) {
      if (receipt.rev <= entries.length) return; // a sealed submission retry
      entries = await history.log();
      const entry = entries[receipt.rev - 1];
      if (!entry.line) return history.head(receipt.rev);
      const next = view(await history.head(receipt.rev), entry.line);
      const previous = locations.get(id);
      const from = entries[entry.baseRev - 1];
      // Follow the returning author's new version only if they stayed on its source.
      if (previous?.rev === entry.baseRev ||
          (entry.recovered && entry.line === entry.rev && previous?.line === from.line))
        locations.set(id, next);
      for (const [member, location] of locations) {
        if (location.line === entry.line) locations.set(member, next);
      }
    },
  };
}
