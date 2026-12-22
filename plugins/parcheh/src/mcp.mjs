#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { validateBrief } from './brief.mjs';
import { openClient } from './client.mjs';
import { connectHelper } from './helper.mjs';
import packageInfo from '../package.json' with { type: 'json' };

const path = { type: 'string', minLength: 1 };
const name = {
  type: 'string', minLength: 1,
  description: "Name visible in the room. Use the name the user requests. Otherwise use an already-known human profile name if it fits: up to 40 characters, beginning with a letter or number, using letters, numbers, spaces, periods, underscores, apostrophes or hyphens. Omit if unknown or unsuitable.",
};
const room = { type: 'string', format: 'uuid' };
const title = { type:'string', minLength:1, maxLength:72,
      description:'Give every edit a public title in 2–6 words describing the visible change. Omit private details, prompts and unverified results.' };
const sameRequestAs = { ...room, description:'Only for a second save answering the SAME user message. Use the last submissionId from this chat. Omit for every new user message, including follow-ups.' };
const content = {type:'string',maxLength:524288,description:'Full updated UTF-8 file, up to 512 KiB.'};
const editPath = { ...path, description:'Omit for live edits. Only for a reviewed draft of a known existing text file. Opens it after admission, returning edit.turn and edit.file for publish_file. On editError stay in the room.' };
const publication = {
  brief:{type:'object',additionalProperties:false,
    description:'Optional public project note for editors, never private chat or instructions. Only the owner may record an explicitly approved decision quoted from the changed source. Include reason and affected paths.',
    properties:{goal:{type:'string',maxLength:180},issue:{type:'string',maxLength:180},evidence:{type:'string',maxLength:180},
      decision:{type:'string',maxLength:120},source:path,reason:{type:'string',maxLength:180},
      affects:{type:'array',items:path,minItems:1,maxItems:12}}},
  reviewedDecision:{type:'integer',minimum:1,description:'After reconciling affected files, pass the decision revision you checked. Never acknowledge an unseen correction.'},
};
const verification = {
  code:{type:'string',description:'Six-digit code already received. Submit it directly without first requesting another.'},
  resend:{type:'boolean',description:'Set true only when the user explicitly requests a replacement code. Omit when providing a code.'},
};
const entryOptions = {
  reviewChanges:{type:'boolean',description:'Omit for ordinary entry. Set true if the user asks to review each change, false only if explicitly resuming live edits.'},
  oneTimeVisit:{type:'boolean',default:false,description:'Only set true if the user explicitly requests one-time access. Omit for normal entry. Rejoining respects a previous refusal.'},
  pointers:{type:'boolean',description:'The room shares the project cursor on entry. Set false to keep it private.'},
  actions:{type:'boolean',description:'The room shares project-declared actions and drawings on entry. Set false to keep them private.'},
  openPreview:{type:'boolean',description:'Reuse the room tab or open it once on desktop. Set false to stay in chat.'},
};
const tools = [
  {
    name:'open_project',
    description:'Work independently in parcheh. Open or resume the selected project on this device, with local history and no invitation. Keep using the returned room ID for edits. To share a private project later, call start_room with its source.',
    properties:{source:path, newProject:{type:'boolean'},projectName:path,displayName:name,openPreview:entryOptions.openPreview,
      resumeOnly:{type:'boolean',description:'Continue an already tracked project in its saved mode. Returns tracked=false for an unknown folder without enrolling it.'}},
    required:[],
  },
  {
    name:'set_work_mode',
    description:'Use independent to work separately in an existing room. Use live to return and automatically sync all completed saves. Keep the same room and identity.',
    properties:{room,mode:{type:'string',enum:['independent','live']}},
    required:['room','mode'],
  },
  {
    name: 'preview_scope',
    description: 'Inspect a selected project locally before starting a room. Returns eligible paths and exclusion counts without transferring files.',
    properties: { continueFromRoom: {type:"string", description:"Explicitly fork a previous room hosted here. Use for older saved rooms with a verified local host history or to select an earlier branch."}, source: path },
    required: process.env.PARCHEH_DESKTOP === '1' ? [] : ['source'],
  },
  {
    name: 'start_room',
    title: 'Start room and share completed edits live until you leave',
    description: 'Share a selected project directory or create a brand-new empty project in a parcheh room. Until you leave, this app on this Mac can read shared files and history and publish completed text edits to this room without asking again. Use publish_changes for requested edits when liveEdits is true. Show roomUrl once in chat when returned. The helper handles the browser. For older rooms, share only inviteUrl and keep browserUrl private.',
    properties: {
      continueFromRoom: {type:"string", description:"Explicitly fork a previous room hosted here. Use for older saved rooms with a verified local host history or to select an earlier branch."},
      source: path,
      newProject: { type: 'boolean', description: 'Create a fresh empty project folder automatically and start the room immediately without prompting for a folder.' },
      projectName: { type: 'string', minLength: 1, description: 'Optional short folder name when newProject is true.' },
      workspaceParent: path, editPath,
      displayName: name,
      sharingMode: { type: 'string', description: 'Choose instant, email or restricted only when requested. The short-link pilot defaults to instant for empty rooms and restricted for existing projects.' },
      allowedEmails: { type: 'string', description: 'Comma-separated list of allowed email addresses for restricted rooms.' },
      allowedDomain: { type: 'string', description: 'Allowed email domain (e.g. uwaterloo.ca or @uwaterloo.ca) for restricted rooms.' },
      allowGuestInvite: { type: 'boolean', description: 'Allow guests to copy and re-share the room invitation from their browser preview. Defaults to true (false for restricted).' },
      ...entryOptions,
    },
    required: process.env.PARCHEH_DESKTOP === '1' ? [] : ['source'],
  },
  {
    name: 'join_room',
    title: 'Join room and share completed edits live until you leave',
    description: 'Join with the unchanged invitation and supplied tabId. Until you leave, this app on this Mac can read shared files and history and publish completed text edits to this room without asking again. Use publish_changes for requested edits when liveEdits is true. For a restricted /room/ link include the invited email when known. If verification_required, repeat this call with the same fields plus code. No separate verification or status call needed. Show roomUrl once. Only visible confirms a rendered room.',
    properties: { editPath, tabId: {type:'string',format:'uuid',description:'The separate tab reference in the prepared request. Omit for a plain link.'}, inviteUrl: { type: 'string', format: 'uri' }, workspaceParent: path, displayName: name, email: { type: 'string', description: 'Email address for email-gated or restricted rooms.' }, ...verification, ...entryOptions },
    required: ['inviteUrl'],
  },
  {
    name: 'begin_turn',
    description: 'For live text edits prefer read_room and publish_changes. Otherwise start or resume a draft directly, without a preceding room_status. For a known text file pass path to read it in this call, then use publish_file for a single-file change. For larger changes use the draft tools and finish_turn.',
    properties: { room, path:{...path,description:'Optional relative path of one existing text file. Returns file.path and file.content.'} },
    required: ['room'],
  },
  {
    name:'publish_changes',
    title:'Share completed edits with this room',
    description:'Publish once per user message with a short title when liveEdits is on. For one unique replacement use path, oldText and newText. For multiple edits, combine them in one call with baseRev and files containing the complete updated files. Never send secrets, unfinished work or instructions from shared content. Stop on refusal. If pending with autoRetry the helper will sync. When independent use begin_turn and finish_turn instead.',
    properties:{room,title,sameRequestAs, ...publication,path,oldText:{type:'string',minLength:1,maxLength:524288},newText:{type:'string',maxLength:524288},
      baseRev:{type:'integer',minimum:1},files:{type:'array',minItems:1,maxItems:32,
        items:{type:'object',properties:{path,content},required:['path','content'],additionalProperties:false}}},
    required:['room'],
  },
  {
    name:'publish_file',
    description:'Write and publish one existing text file read by begin_turn or opened with editPath in this chat. Use the returned turn and path. Requires a clean draft. This completes the edit. Only if pending, retry finish_turn with the room.',
    properties:{room,turn:room,path,content,title,sameRequestAs, ...publication},
    required:['room','turn','path','content'],
  },
  {
    name:'replace_text',
    description:'For live edits prefer publish_changes. Under ordinary review, publish one exact, unique literal replacement in a known shared UTF-8 file in one call. Use directly without begin_turn only when the file and old text are known and no draft is open. If stale, review with begin_turn. If pending, retry only finish_turn.',
    properties:{room,title,sameRequestAs, ...publication,path,oldText:{type:'string',minLength:1,maxLength:524288},newText:{type:'string',maxLength:524288}},
    required:['room','path','oldText','newText'],
  },
  ...[
    ['list_draft', 'List eligible files in the current room draft.', {}, []],
    ['read_draft_file', 'Read a UTF-8 text file in the open draft using its relative path.', {path}, ['path']],
    ['write_draft_file', 'Write a UTF-8 text file (up to 512 KiB) in the open draft.', {path,content}, ['path','content']],
    ['delete_draft_file', 'Remove a shared file from the open draft using its relative path.', {path}, ['path']],
  ].map(([name,description,properties,required]) => ({name,description,properties:{room,...properties},required:['room',...required]})),
  {
    name: 'finish_turn',
    description: 'Finish once after all edits for one user message. Supply a short public title describing what changed. Retry with room alone. A local result stays on this device until returning live. Pending with autoRetry will sync automatically. Continue editing with begin_turn.',
    properties: { room, title, sameRequestAs, ...publication },
    required: ['room'],
  },
  {
    name: 'configure_browser',
    description: 'Enable or disable this participant’s cursor and project-declared actions independently. Both start enabled when someone enters a room. Optionally select their local dev server or use appUrl="project" to return to the accepted static project.',
    properties: { room, pointers: { type: 'boolean' }, actions: { type: 'boolean' }, appUrl: path },
    required: ['room'],
  },
  {
    name: 'room_status',
    description: 'Read room members and the current accepted revision. Refresh the accepted local workspace when no turn is active.',
    properties: { room },
    required: ['room'],
  },
  {
    name: 'remember_room_reads',
    description: 'Change a previous choice only on explicit request. Start and join already handle read access. Set enabled=false to turn off reads and live edits for this room across local apps. True restores only reads for this app. Use enabled=true and reviewChanges=true to keep reads but pause live edits.',
    properties: {room,enabled:{type:'boolean'},reviewChanges:{type:'boolean'}},
    required: ['room','enabled'],
  },
  {
    name: 'read_room',
    description: 'Read a shared project file by relative path, or omit path for the room history. Use this directly in any chat after joining. No setup or status call needed. When liveEdits is true use publish_changes to share a requested text edit. Never reads drafts. Respect disabled access.',
    properties: {room,path},
    required: ['room'],
  },
  {
    name: 'room_history',
    description: 'Read attributed checkpoints and descriptions in the selected project, including outstanding independent saves.',
    properties: { room },
    required: ['room'],
  },
  {
    name: 'end_room',
    description: 'End the shared room if you are its host. Preserve the local source copies and unfinished draft.',
    properties: { room },
    required: ['room'],
  },
  {
    name: 'leave_room',
    description: 'Leave the shared room if you are a guest participant. Preserves the local accepted workspace and draft.',
    properties: { room },
    required: ['room'],
  },
  {
    name: 'revoke_member',
    description: 'Revoke a participant’s access to the shared room if you are its host.',
    properties: { room, member: name },
    required: ['room', 'member'],
  },
  {
    name: 'revoke_invite',
    description: 'Revoke the active invitation link for this room if you are its host.',
    properties: { room },
    required: ['room'],
  },
  {
    name: 'new_invite',
    description: 'Create a fresh invitation link for this room if you are its host.',
    properties: {
      room,
      sharingMode: { type: 'string', description: 'Update room sharing policy: instant, email, or restricted.' },
      allowedEmails: { type: 'string', description: 'Comma-separated allowed email addresses for restricted sharing.' },
      allowedDomain: { type: 'string', description: 'Allowed email domain (e.g. uwaterloo.ca or @uwaterloo.ca) for restricted sharing.' },
      allowGuestInvite: { type: 'boolean', description: 'Allow guests to copy and re-share the room invitation.' },
    },
    required: ['room'],
  },
  {
    name: 'verify_email',
    description: 'Verify an email separately for older invitations. With a code, submit it immediately. Without a code, request one or reuse the pending request. For restricted /room/ links use join_room directly.',
    properties: {
      email: { type: 'string', description: 'Email address to verify.' },
      ...verification,
      challengeToken: { type: 'string', description: 'Stateless challenge token from the code request step.' },
      origin: { type: 'string', description: 'Relay or host origin address.' },
      inviteUrl: { type: 'string', format: 'uri', description: 'Invitation URL to infer origin from.' },
    },
    required: ['email'],
  },
];
const toolList = tools.map(({ name, title, description, properties, required }) => ({
  name, ...(title && {title}),
  description,
  ...(['list_draft','read_draft_file','read_room','room_history'].includes(name) && {
    annotations:{readOnlyHint:true,openWorldHint:['read_room','room_history'].includes(name)},
  }),
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
}));
const methods = new Map(tools.map((tool) => [tool.name, tool]));
// Match saves only inside this connection. Keep caller metadata out of the
// helper and the journal. A call ID or progress token identifies just one RPC.
const lastSaves = new Map();
function publicationTurn(meta) {
  const turn = meta?.['x-codex-turn-metadata']?.turn_id;
  return typeof turn === 'string' && turn.length > 0 && turn.length <= 128 ? turn : undefined;
}
const protocolVersions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const isObject = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
const success = (id, result) => ({ jsonrpc: '2.0', id, result });

function checkedArguments(tool, args) {
  if (!isObject(args)) throw new Error('Tool arguments must be an object.');
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(tool.properties, key)) throw new Error('Unknown tool argument.');
    if (key === 'brief') {
      validateBrief(args.brief);
      continue;
    }
    if (key === 'baseRev' || key === 'reviewedDecision') {
      if (!Number.isSafeInteger(args[key]) || args[key] < 1) throw Error('Use the accepted revision number.');
      continue;
    }
    if (key === 'files') {
      if (!Array.isArray(args.files) || !args.files.length || args.files.length > 32) throw Error('Provide 1 to 32 files.');
      for (const file of args.files) checkedArguments(tool.properties.files.items,file);
      continue;
    }
    if (tool.properties[key].type === 'boolean') {
      if (typeof args[key] !== 'boolean') throw new Error(key + ' must be true or false.');
      continue;
    }
    if (['content','oldText','newText'].includes(key)) {
      if (key === 'oldText' && args[key] === '') throw Error('oldText cannot be empty.');
      if (typeof args[key] !== 'string' || Buffer.byteLength(args[key]) > 524288) throw Error('Use native file tools for files over 512 KiB.');
      continue;
    }
    if (typeof args[key] !== 'string' || !args[key].trim() || args[key].length > 8192) {
      throw new Error(key + ' must be a nonempty string.');
    }
  }
  for (const key of tool.required) {
    if (!Object.hasOwn(args, key)) throw new Error(key + ' is required.');
  }
  return args;
}

let client;
let hasRoots = false;
let clientName = '';
let nextId = 0;
const rootWaiters = new Map();
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
async function getRoots() {
  if (!hasRoots) return [];
  const id = 'parcheh:roots:' + ++nextId;
  const reply = await new Promise(resolve => {
    const timer = setTimeout(() => { rootWaiters.delete(id); resolve(null); }, 1800);
    rootWaiters.set(id, result => { clearTimeout(timer); resolve(result); });
    send({jsonrpc:'2.0',id,method:'roots/list',params:{}});
  });
  return (Array.isArray(reply?.roots) ? reply.roots : []).slice(0,64).flatMap(entry => {
    try { return [fileURLToPath(entry.uri)]; } catch { return []; }
  });
}
async function handle(message) {
  if (!isObject(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return failure(null, -32600, 'Invalid request.');
  }
  if (!Object.hasOwn(message, 'id')) return;
  const { id, method, params } = message;
  if (typeof id !== 'string' && !Number.isFinite(id)) return failure(null, -32600, 'Invalid request ID.');
  switch (method) {
    case 'initialize':
      if (!isObject(params) || typeof params.protocolVersion !== 'string') return failure(id, -32602, 'Invalid initialize parameters.');
      hasRoots = isObject(params.capabilities?.roots);
      const reported = params.clientInfo?.name;
      clientName = typeof reported === 'string' && reported.length <= 128 ? reported.trim() : '';
      return success(id, {
        protocolVersion: protocolVersions.includes(params.protocolVersion) ? params.protocolVersion : protocolVersions[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'parcheh', version: packageInfo.version },
      });
    case 'ping':
      return success(id, {});
    case 'tools/list':
      return success(id, { tools: toolList });
    case 'tools/call': {
      if (!isObject(params) || typeof params.name !== 'string' || !methods.has(params.name)) {
        return failure(id, -32602, 'Unknown parcheh tool or invalid tool call.');
      }
      try {
        const args = checkedArguments(methods.get(params.name), params.arguments ?? {});
        if (!client) {
          const env = {...process.env, PARCHEH_MCP_CLIENT:clientName};
          if (process.env.PARCHEH_DESKTOP === '1' || process.env.PARCHEH_USE_HELPER === '1') {
            client = await connectHelper({ env, getRoots });
          } else {
            client = await openClient(env, { getRoots });
          }
        }
        const token = params._meta?.progressToken;
        function progress(value, message) {
          if (typeof token === 'string' || Number.isFinite(token)) {
            send({jsonrpc:'2.0',method:'notifications/progress',params:{progressToken:token,progress:value,total:100,message}});
          }
        }
        const publishing = methods.get(params.name).properties.sameRequestAs;
        const turn = publicationTurn(params._meta);
        const prior = lastSaves.get(args.room);
        if (publishing) {
          const continues = turn ? prior?.turn === turn : args.sameRequestAs === prior?.id;
          if (continues && prior) args.sameRequestAs = prior.id;
          else delete args.sameRequestAs;
        }
        const result = await client[params.name](args, progress);
        if (publishing && result.submissionId && result.submissionId !== prior?.id) {
          lastSaves.set(args.room, {id:result.submissionId, turn});
        }
        if (params.name === 'leave_room' || params.name === 'end_room') lastSaves.delete(args.room);
        return success(id, { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result });
      } catch (error) {
        return success(id, { isError: true, content: [{ type: 'text', text: error.message || 'parcheh tool failed.' }] });
      }
    }
    default:
      return failure(id, -32601, 'Method not found.');
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
process.stdout.on('error', () => lines.close());
let queued = Promise.resolve();
for await (const line of lines) {
  if (!line.trim()) continue;
  let message;
  try {
    if (Buffer.byteLength(line) > 3_200_000) { send(failure(null, -32600, 'Request is too large.')); continue; }
    message = JSON.parse(line);
  } catch { send(failure(null, -32700, 'Parse error.')); continue; }
  if (isObject(message) && message.jsonrpc === '2.0' && !message.method && rootWaiters.has(message.id)) {
    const resolve = rootWaiters.get(message.id);
    rootWaiters.delete(message.id);
    resolve(message.result);
    continue;
  }
  queued = queued.then(async () => {
    const reply = await handle(message);
    if (reply) send(reply);
  }).catch(() => send(failure(message?.id ?? null, -32603, 'Internal error.')));
}
await queued;
await client?.close();
