// Only accepted, deliberately shared notes belong here. Never read a chat or
// infer intent, approval or verification from file contents or pointer events.
import { fault, validatePath, inspectTreeRisks } from './project-tree.mjs';

const text = {goal:180, issue:180, evidence:180, decision:120, reason:180};
const invalid = () => fault('INVALID_BRIEF','Use a short public note. Decisions require a changed shared source, reason and affected files.');
export function validateBrief(note) {
  if (note === undefined) return;
  if (!note || typeof note !== 'object' || Array.isArray(note) || !Object.keys(note).length) throw invalid();
  for (const [key, value] of Object.entries(note)) {
    if (key === 'source' || key === 'affects') continue;
    if (!Object.hasOwn(text,key) || typeof value !== 'string' || !value.trim() || !value.isWellFormed() ||
        value.length > text[key] || /[\x00-\x1f\x7f]|:\/\/|@|\/room\//i.test(value)) throw invalid();
  }
  if (['source','decision','reason','affects'].some(key=>Object.hasOwn(note,key))) {
    const {source,decision,reason,affects} = note;
    if (!decision || !reason || typeof source!=='string' || !Array.isArray(affects) ||
        !affects.length || affects.length>12 || new Set([source,...affects]).size !== affects.length+1) throw invalid();
    for (const path of [source,...affects]) {
      if (typeof path!=='string' || path.length>256) throw invalid();
      validatePath(path);
    }
  }
  const data = Buffer.from(JSON.stringify(note)).toString('base64');
  if (inspectTreeRisks({'note.txt':{data,executable:false}},undefined,{includeExamples:true}).secretWarnings.length) throw invalid();
}

// Follow parents, never another editor's separate line or pre-scope history.
export function projectBrief(entries, rev, floor=1) {
  const tip = entries[rev-1];
  if (!tip || rev<floor) return;
  const result = {rev, latest:{actor:tip.actor, rev, title:rev>floor ? tip.title : undefined,
    fileCount:rev>floor ? tip.paths.length : undefined}};
  const changed = new Set();
  let sourceChanged = false;
  for (let i=rev; i>floor;) {
    const row=entries[i-1];
    if (!row) break;
    const {brief,actor,rev:at}=row;
    if (brief) {
      for (const key of ['goal','issue','evidence']) {
        if (brief[key] && !result[key]) result[key]={value:brief[key],actor,rev:at};
      }
      if (!sourceChanged && brief.decision) {
        const {decision:value,source,reason,affects}=brief;
        if (!changed.has(source)) {
          result.decision={value,source,reason,affects,actor,rev:at,
            // A file submitted alongside the decision may still contain the old value.
            needsReview:affects.filter(path=>!changed.has(path))};
        } else result.sourceChanged=true;
        sourceChanged=true;
      }
    }
    if (sourceChanged && result.issue && result.goal && result.evidence) break;
    if (!sourceChanged) for (const path of row.paths) changed.add(path);
    i=row.parentRev ?? i-1;
  }
  return result;
}

export function checkDecision(current, patch, note, baseRev, reviewedDecision, owner, tree) {
  validateBrief(note);
  const decision=current?.decision;
  const touched = new Set(patch.map(([path])=>path));
  const review = message => {throw fault('BRIEF_REVIEW',message);};
  if (decision) {
    if (touched.has(decision.source) && !note?.decision)
      review('The owner must confirm the current decision when changing its source.');
    if (note?.decision && note.source!==decision.source)
      review('Correct the existing shared source before replacing the decision.');
    if ((note?.decision || decision.affects.some(path=>touched.has(path))) &&
        (reviewedDecision!==decision.rev || (note?.decision && baseRev<decision.rev)))
      review('Review the current decision and affected files before sharing this change.');
  } else if (reviewedDecision!==undefined) review('The shared decision has changed.');
  if (note?.decision) {
    if (!owner) review('Only the room owner can publish the agreed decision.');
    const source=patch.find(([path])=>path===note.source)?.[1];
    if (!source || source.data.length>720000 || !Buffer.from(source.data,'base64').toString('utf8').includes(note.decision) ||
        note.affects.some(path=>!Object.hasOwn(tree,path))) throw invalid();
  }
}
