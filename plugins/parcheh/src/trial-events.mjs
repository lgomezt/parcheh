// Local opt-in only. Project paths, addresses, tool arguments, messages and
// exception text never enter the record. A client request is not a human click.
import { createHash, randomUUID } from 'node:crypto';
import { constants as fs } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';

const operations = new Set(['start_room','join_room','begin_turn','read_room','room_history','room_status',
  'publish_file','publish_changes','replace_text','finish_turn','leave_room','end_room','verify_email']);
const displays = new Set(['waiting','ambiguous','connected','visible','opened','delivered']);
const outcomes = new Set(['accepted','stale','review','pending','local','closed','left','failed','ok','no_change']);
const clients = new Set(['codex','antigravity','other']);
const key = room=>createHash('sha256').update('parcheh-trial-v1:'+room).digest('hex').slice(0,24);
const safe = n=>Number.isSafeInteger(n) && n>=0;
const validKey = id=>typeof id==='string' && /^[a-f0-9]{24}$/.test(id);

function clean(event) {
  if (!event || !validKey(event.group) || !validKey(event.session) || !safe(event.at) ||
      !operations.has(event.tool) || !clients.has(event.app)) return;
  const {group,session,at,tool,app,kind,rev,display,outcome,connected} = event;
  const row={group,session,at,tool,app};
  if (kind==='approval') return {...row,kind};
  if (kind!=='result' || !outcomes.has(outcome)) return;
  return {...row,kind,outcome,...(safe(rev) && {rev}),...(displays.has(display) && {display}),
    ...(typeof connected==='boolean' && {connected})};
}

export function trialRecorder(home,client) {
  const session=key(randomUUID());
  const app = /codex/i.test(client) ? 'codex' : /antigravity/i.test(client) ? 'antigravity' : 'other';
  return async (room,tool,kind,result={})=>{
    if (typeof room!=='string' || !room) return;
    const event=clean({group:key(room),session,at:Date.now(),tool,app,kind,rev:result.rev,
      display:result.displayStatus,connected:result.connected,outcome:result.outcome ?? 'ok'});
    if (!event) return;
    // A diagnostic failure must never turn a successful publication into a retry.
    let file;
    try {
      file=await open(join(home,'trial-events.jsonl'),fs.O_CREAT|fs.O_APPEND|fs.O_WRONLY|fs.O_NOFOLLOW,0o600);
      const info=await file.stat();
      if (info.isFile() && info.nlink===1 && !(info.mode & 0o077) && info.size<1024*1024)
        await file.writeFile(JSON.stringify(event)+'\n');
    } catch { /* best effort, absence is reported as unknown */ }
    finally {await file?.close().catch(()=>{});}
  };
}

export function instrumentTrial(api,home,client) {
  const record=trialRecorder(home,client);
  for (const tool of operations) {
    const call=api[tool];
    if (!call) continue;
    api[tool]=async (args,...rest)=>{
      try {
        const result=await call(args,...rest);
        await record(result?.room ?? args.room,tool,'result',result);
        return result;
      } catch (error) {
        await record(args.room,tool,'result',{outcome:'failed'});
        throw error;
      }
    };
  }
}

export function jointReport(logs) {
  const records=logs.map(log=>log.split('\n').filter(Boolean).map(s=>{
    try {return clean(JSON.parse(s));} catch {return;}
  }));
  const groups=new Set(records.flat().filter(Boolean).map(e=>e.group));
  const rooms=[];
  for (const group of groups) {
    const participants=records.map((events,index)=>{
      const rows=events.filter(e=>e?.group===group);
      let visible=false;
      const prompts=new Set(), sessions=new Map();
      const timeline=rows.map(({group,session,at,...event})=>{
        if (!sessions.has(session)) sessions.set(session,sessions.size+1);
        const line={...event,session:sessions.get(session),elapsedMs:at-rows[0].at};
        if (event.kind==='approval') {
          const scope=[session,event.app,event.tool].join('/');
          line.classification=prompts.has(scope)?'repeated tool request':'first observed request';
          prompts.add(scope);
        }
        if (event.display==='visible') visible=true;
        if (event.display==='waiting' && visible) {
          line.finding='previously visible tab no longer reporting';
          visible=false;
        }
        if (event.connected===false) line.connection='host unreachable or room closed';
        return line;
      });
      return {participant:index+1,timeline,approvals:prompts.size?'adapter observations only':'unknown',
        preview:rows.some(r=>r.display==='visible')?'visibility confirmed':'unconfirmed'};
    });
    const revisions=participants.map(p=>new Set(p.timeline.map(r=>r.rev).filter(Boolean)));
    rooms.push({participants,matchedRevisions:[...revisions[0]].filter(r=>revisions.every(set=>set.has(r))).sort((a,b)=>a-b)});
  }
  return {rooms,discardedRows:records.flat().filter(e=>!e).length,
    limits:'Elapsed times use separate local clocks. Match revisions. Repeated tool requests may have different scopes. Native prompts are unknown.'};
}
