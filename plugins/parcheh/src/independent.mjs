// A series is private to one editor until delivery. It contains metadata and
// references to immutable diffs. Files are never reconstructed from live inputs.
export function independentView(series, readBase, readChange, name, roomUrl) {
  let selected, cached, knownLength = series.steps.length;
  const tip = () => series.steps.length;
  const index = () => selected ?? tip();
  // Use distinct local IDs so an old visit cannot address a shared revision.
  const rev = i => series.root + i;
  function check(i) {
    if (!Number.isSafeInteger(i) || i < 0 || i > tip()) throw Object.assign(Error('Unknown checkpoint.'), {status:409});
    return i;
  }
  async function tree(i) {
    check(i);
    const path = [];
    while (i && i !== cached?.index) {
      const step = series.steps[i-1];
      path.push(step);
      i = step.parent;
    }
    const base = i === cached?.index ? cached.tree : await readBase(series.id);
    if (!base) throw Error('Missing the saved project base.');
    const files = new Map(Object.entries(base));
    for (const step of path.reverse()) {
      const body = await readChange(step.id);
      if (body?.id !== step.id) throw Error('Missing a saved checkpoint.');
      for (const [file, entry] of Object.entries(body.changes)) {
        if (entry === null) files.delete(file);
        else files.set(file,entry);
      }
    }
    return Object.fromEntries(files);
  }
  function entries() {
    const list = [{rev:rev(0), actor:series.actor, at:series.at, line:0, title:'Starting point', count:0}];
    for (const [i, step] of series.steps.entries()) {
      const parent = list[step.parent];
      const id = rev(i+1);
      list.push({rev:id, id:step.id, actor:name, at:step.at, title:step.title,
        line:step.pinned ? id : parent.line, parent:parent.rev, count:step.paths.length, paths:step.paths,
        summary:step.caption?.summary, caption:step.caption, local:true,
        ...(parent.id && step.caption?.previousId === parent.id &&
          {related:step.caption.related, sameRequest:step.caption.sameRequest})});
    }
    return list;
  }
  return {
    id:series.id,
    entries,
    update(next) {
      if (next.steps.length > knownLength) selected = undefined;
      knownLength = next.steps.length;
      series = next;
    },
    async snapshot() {
      const parent = index();
      if (cached?.index !== parent) cached = { index:parent, tree:await tree(parent) };
      return {tree:cached.tree, rev:rev(parent), parent, pinned:parent !== tip(), away:true};
    },
    async request(route, body) {
      const here = rev(index());
      const sharing = {actions:false,pointers:false};
      switch (route.split('?')[0]) {
        case 'menu': return {editor:true,local:true};
        case 'live': return {rev:here,roomUrl,self:{name,id:'self'},sharing,sharingEpoch:0,actionSeq:0,actions:[],pointers:[],editing:[],peers:[]};
        case 'config': return {rev:here,config:null,away:true,sharing};
        case 'versions': {
          const versions = entries();
          const heads = new Map(versions.map(v => [v.line,v.rev]));
          return {local:true,main:rev(tip()),here,versions,heads:[...heads.values()],people:[{name,rev:here,self:true}]};
        }
        case 'thumbnail': {
          const id = new URLSearchParams(route.split('?')[1]).get('rev');
          const page = (await tree(Number(id)-series.root))['index.html'];
          if (!page || page.data.length > 128 * 1024) return {};
          return {html:Buffer.from(page.data,'base64').toString('utf8')};
        }
        case 'visit': {
          const i = body?.rev === 0 ? tip() : check(body?.rev-series.root);
          selected = i === tip() ? undefined : i;
          return {rev:rev(i)};
        }
        default: throw Object.assign(Error('Unavailable while working independently.'), {status:409});
      }
    }
  };
}
