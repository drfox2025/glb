import os from 'node:os';
import path from 'node:path';
import fsSync from 'node:fs';
import { compactToolDescription, stripEconomizerCloudFooter } from '../memory/token-economizer.mjs';
import { resolveNativeAgentBinary } from '../ide/ide-subagents.mjs';

export const text=value=>({content:[{type:'text',text:typeof value==='string'?value:JSON.stringify(value)}]});
export const browserLoopInstructions=`CONTINUOUS AUTONOMOUS EXECUTION: Work continuously from start to finish in a single turn using batch_action and read_files until the task is 100% completed and verified. Do NOT stop mid-task to ask the user to proceed; only pause to ask the user when a critical, irreversible architectural or destructive decision requires human judgment. SMART-PLANNER FIRST: Always load the smart-planner skill in Turn 1 whenever working with Computer MCP to prevent wasteful skill activations. LONG-TASK SCHEDULER: For multi-minute/multi-hour jobs or deferred check-ins, call task_scheduler or batch_action.scheduler (modes: once, interval, native_job, file_ready, http_ready, probe_exec) so Auto-Pilot wakes/reopens the Gemini tab, attaches real @ MCP card(s), and injects your continuation prompt with 2-phase lease idempotency. JEV NOTARY GATE: Coding and evidence-based writing files are cryptographically verified via out-of-process Jev Notary (Ed25519 + live SHA-256); never fabricate Jev reports.`;
export const budgetInstructions=`BATCHING EFFICIENCY: Combine searches, multi-file reads, edits, dsh_exec tests, checkpoint, and follow_up into batch_action calls so complex workflows finish continuously in minimal round-trips.`;
export const agentInstructions=`Preserve structure, unrelated comments, and #fff/#000 buttons. Use the current workspace unless switching projects; discover with code_search/code_def when needed. Read TASK_PLAN.md alongside relevant files with read_files, and combine plan updates, file writes and tests with batch_action. Prefer line slices and surgical edits. run_command uses Linux Docker; network requires separate approval. dsh_exec uses the host without Docker isolation. DEFAULT SOUND ENGINEER: For audio mastering, loudness normalization, silence/breath control, EQ/compression, or applying Audio Studio .md/.json review edits, use Audacity 3.7.7 CLI via dsh_exec (executable: "audacity-cli", subcommands: probe, analyze, master, apply-review, macro) by default before ad-hoc scripts. ECOSYSTEM TOOLKIT v8.0 (via dsh_exec): For Windows PC control (printers, print queues, large file copy/move/Taildrop/HTTP download, disk/temp cleanup, startup audit, power plans, services, scheduled tasks, registry, OCR, and desktop UI), invoke executable: "wincli" (run args:["help"] to inspect all 60 commands). Prefer "agent-desktop" (headless accessibility refs, zero focus stealing) before wincli.mjs coordinate clicks; use "agent-browser" for compact @e1 web flows and "chrome-devtools" for live console/network/source-map debugging; use "sg"/"ast-grep" for structural AST search/refactor; use "rtk" to compress noisy git/test/build stdout (60-90% fewer tokens); use "egress-proxy" for default-deny phantom-token network isolation; run "ecosystem-cli" with args:["doctor"] to inspect tool readiness or manage provenance/recipes; use "mcp-hq" (args:["status"|"issues"|"search"|"locate"|"conn"|"logs"|"audit"]) for instant HQ multi-node/project triage instead of blind searching. Use background jobs for long operations and retain job IDs across reconnects. REVERSE-CONTACT CONTRACT: Read FOLLOW_UP_REQUIRED. Report progress with nextStep; nextReportInMs reserves reasoning time up to 24 hours. Reminders are advisory unless the owner selects strict policy. Poll jobs until terminal, then report completed with verification, or blocked/cancelled with a reason, and tell the user. Save compact goal/summary/nextStep/verification checkpoints via task_checkpoint before context compaction or handoff.\n\n${browserLoopInstructions}`;
export const describeTool=(description,toolName='')=>compactToolDescription(description,toolName);
export const stripCloudFooter=description=>stripEconomizerCloudFooter(description);
export const tool=(name,description,properties,required=[],annotations={})=>({name,description:describeTool(description,name),inputSchema:{type:'object',properties,required,additionalProperties:false},annotations});
export const str={type:'string'};
export const workspaceSchema={type:'string'};
// Normalize every schema node, including harness declarations, before cloud discovery.
export function cloudSchema(schema){
  if(!schema||typeof schema!=='object'||Array.isArray(schema))return schema;
  const clean={...schema};
  if(typeof clean.description==='string')clean.description=clean.description.slice(0,1023);
  if(Array.isArray(clean.enum)){
    clean.enum=clean.enum.filter(v=>typeof v==='string'&&v.trim().length>0);
  }
  if(clean.type==='object'||clean.properties){
    clean.type='object';
    clean.properties=Object.fromEntries(Object.entries(clean.properties??{}).map(([name,value])=>[name,cloudSchema(value)]));
    // Gemini rejects the whole connector when an object schema has no properties; declare one optional, ignored field.
    if(Object.keys(clean.properties).length===0)clean.properties={workspace:{type:'string',description:'Optional workspace name; ignored when not applicable.'}};
  }
  if(clean.items){
    clean.type='array';
    clean.items=cloudSchema(clean.items);
  }
  for(const key of ['anyOf','oneOf','allOf'])if(Array.isArray(clean[key]))clean[key]=clean[key].map(cloudSchema);
  // Gemini's function-declaration schema (OpenAPI subset) has no additionalProperties; strip it from advertised schemas.
  // Native tools are still validated against their raw definitions in call(), so strictness is unchanged there.
  delete clean.additionalProperties;
  for(const key of ['$defs','definitions'])if(clean[key])clean[key]=Object.fromEntries(Object.entries(clean[key]).map(([name,value])=>[name,cloudSchema(value)]));
  return clean;
}
export const cloudTool=t=>({...t,description:t.description.slice(0,1023),inputSchema:cloudSchema(t.inputSchema)});
export const batchReadLimits=Object.freeze({defaultMaxChars:8000,maxChars:16000,defaultMaxTotalChars:32000,maxTotalChars:64000});
export const cropBoxSchema={
  type:'object',
  properties:{
    x:{type:'number',minimum:0},
    y:{type:'number',minimum:0},
    w:{type:'number',minimum:0.001},
    h:{type:'number',minimum:0.001},
    unit:{type:'string',enum:['norm','px']}
  }
};
export const batchReadProperties={
  path:str,paths:{type:'array',items:str,minItems:1,maxItems:64},glob:str,workspace:workspaceSchema,
  quality:{type:'string',enum:['standard','hq','full']},
  viewMode:{type:'string',enum:['auto','telemetry','overview','roi','tiles','contact_sheet']},
  crop:cropBoxSchema,
  grid:{type:'string',enum:['2x2','3x3','4x4','5x5']},
  tileIndex:{type:'integer',minimum:0,maximum:24},
  offset:{type:'integer',minimum:0,maximum:10000},
  includeBase64:{type:'boolean'},
  start_line:{type:'integer',minimum:1},end_line:{type:'integer',minimum:1},
  max_files:{type:'integer',minimum:1,maximum:64},
  max_chars:{type:'integer',minimum:1,maximum:batchReadLimits.maxChars,default:batchReadLimits.defaultMaxChars},
  max_total_chars:{type:'integer',minimum:1,maximum:batchReadLimits.maxTotalChars,default:batchReadLimits.defaultMaxTotalChars}
};
export const readAnno={readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false};
export const writeAnno={readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false};
export const cmdAnno={readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false};
export const isValidWorkspaceName=name=>typeof name==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(name)&&!['__proto__','constructor','prototype'].includes(name);
export const systemWorkspaces=Object.freeze(['mcp','dsh']);
export const workspaceNames=['mcp','dsh','sample','custom'];
export const userLocalAppData=process.env.LOCALAPPDATA||path.join(os.homedir(),'AppData','Local');
export const userRoamingAppData=process.env.APPDATA||path.join(os.homedir(),'AppData','Roaming');
export const defaultCodexExecutable=await resolveNativeAgentBinary('codex');
export const defaultAgyExecutable=await resolveNativeAgentBinary('antigravity');
export const resolveCliExecutable=(envVal,posixName,winCandidates=[])=>{
  if(envVal&&path.isAbsolute(envVal)&&(process.platform!=='win32'||/\.exe$/i.test(envVal)))return envVal;
  const names=process.platform==='win32'
    ?[envVal&&/\.exe$/i.test(envVal)?envVal:'',`${posixName}.exe`].filter(Boolean)
    :[envVal,posixName].filter(Boolean);
  for(const dir of String(process.env.PATH||'').split(path.delimiter).filter(Boolean)){
    for(const n of names){
      const full=path.join(dir,n);
      try{if(path.isAbsolute(full)&&fsSync.statSync(full).isFile())return full;}catch{}
    }
  }
  for(const c of winCandidates){
    try{if(c&&path.isAbsolute(c)&&fsSync.statSync(c).isFile())return c;}catch{}
  }
  if(process.platform==='win32')return winCandidates[0]||path.join(userLocalAppData,'Programs',posixName,`${posixName}.exe`);
  return `/usr/local/bin/${posixName}`;
};
export const blenderExecutable=process.platform==='win32'
  ?(process.env.BLENDER_BIN||String.raw`C:\Program Files\Blender Foundation\Blender 5.2\blender.exe`)
  :resolveCliExecutable(process.env.BLENDER_BIN,'blender',['/Applications/Blender.app/Contents/MacOS/Blender','/usr/bin/blender']);
export const adbExecutable=process.platform==='win32'
  ?path.join(userLocalAppData,'Android','Sdk','platform-tools','adb.exe')
  :resolveCliExecutable(process.env.ADB_BIN,'adb',[path.join(os.homedir(),'Android','Sdk','platform-tools','adb'),path.join(os.homedir(),'Library','Android','sdk','platform-tools','adb'),'/usr/bin/adb']);
export const detectPythonExecutable=()=>{
  if(process.platform!=='win32'){
    return resolveCliExecutable(process.env.PYTHON_BIN,'python3',['/usr/bin/python3','/usr/local/bin/python3','/opt/homebrew/bin/python3','/usr/bin/python']);
  }
  const candidates=[
    process.env.PYTHON_BIN,
    String.raw`C:\Python314\python.exe`,
    String.raw`C:\Python313\python.exe`,
    String.raw`C:\Python312\python.exe`,
    path.join(userLocalAppData,'Programs','Python','Python314','python.exe'),
    path.join(userLocalAppData,'Programs','Python','Python313','python.exe'),
    path.join(userLocalAppData,'Programs','Python','Python312','python.exe'),
    String.raw`C:\Users\Public\AppData\Local\Programs\Python\Python312\python.exe`
  ].filter(Boolean);
  for(const c of candidates){try{if(fsSync.statSync(c).isFile())return c;}catch{}}
  return String.raw`C:\Python314\python.exe`;
};
export const detectPythonScriptExecutable=(scriptName,envOverride)=>{
  if(process.platform!=='win32'){
    const posixScript=String(scriptName||'').replace(/\.exe$/i,'');
    const detectedPy=detectPythonExecutable();
    return resolveCliExecutable(envOverride,posixScript,[path.join(path.dirname(detectedPy),posixScript),path.join(os.homedir(),'.local','bin',posixScript)]);
  }
  if(envOverride)return envOverride;
  const detectedPy=detectPythonExecutable();
  const candidates=[
    path.join(path.dirname(detectedPy),'Scripts',scriptName),
    ...['Python314','Python313','Python312'].flatMap(ver=>[
      path.join(userRoamingAppData,'Python',ver,'Scripts',scriptName),
      path.join(userLocalAppData,'Programs','Python',ver,'Scripts',scriptName),
      path.join('C:\\',ver,'Scripts',scriptName)
    ])
  ];
  for(const c of candidates){try{if(fsSync.statSync(c).isFile())return c;}catch{}}
  return path.join(userRoamingAppData,'Python','Python314','Scripts',scriptName);
};
export const hostExecutables=Object.freeze({
  node:process.execPath,
  agy:resolveCliExecutable(process.env.AGY_BIN,'agy',[defaultAgyExecutable,path.join(userLocalAppData,'agy','bin','agy.exe'),String.raw`C:\Users\Public\AppData\Local\agy\bin\agy.exe`]),
  antigravity:resolveCliExecutable(process.env.AGY_BIN,'agy',[defaultAgyExecutable,path.join(userLocalAppData,'agy','bin','agy.exe'),String.raw`C:\Users\Public\AppData\Local\agy\bin\agy.exe`]),
  codex:resolveCliExecutable(process.env.CODEX_BIN,'codex',[defaultCodexExecutable,path.join(os.homedir(),'.local','bin','codex.exe'),String.raw`C:\Users\Public\.local\bin\codex.exe`]),
  opencode:resolveCliExecutable(process.env.OPENCODE_BIN,'opencode',[path.join(userLocalAppData,'Programs','opencode','opencode.exe')]),
  claude:resolveCliExecutable(process.env.CLAUDE_BIN,'claude',[path.join(os.homedir(),'.local','bin','claude.exe')]),
  'claude-code':resolveCliExecutable(process.env.CLAUDE_BIN,'claude',[path.join(os.homedir(),'.local','bin','claude.exe')]),
  blender:blenderExecutable,
  python:detectPythonExecutable(),
  pyinstaller:detectPythonScriptExecutable('pyinstaller.exe',process.env.PYINSTALLER_BIN),
  adb:adbExecutable,
  'pdf-guru':process.platform==='win32'?(process.env.PDF_GURU_BIN??path.join(userLocalAppData,'Programs','PDF Guru','PDF Guru.exe')):resolveCliExecutable(process.env.PDF_GURU_BIN,'pdf-guru'),
  audacity:process.execPath,
  'audacity-cli':process.execPath,
  wincli:process.execPath,
  'swarm-sandbox':process.execPath,
  'mcp-hq':process.execPath,
  'hq-cli':process.execPath,
  'ecosystem-cli':process.execPath,
  'egress-proxy':process.execPath,
  'agent-desktop':process.execPath,
  'agent-browser':process.execPath,
  'chrome-devtools':process.execPath,
  'chrome-devtools-mcp':process.execPath,
  'context7-mcp':process.execPath,
  rtk:process.platform==='win32'?(process.env.RTK_BIN??path.join(userLocalAppData,'Microsoft','WinGet','Links','rtk.exe')):resolveCliExecutable(process.env.RTK_BIN,'rtk'),
  sg:process.platform==='win32'?(process.env.AST_GREP_BIN??path.join(os.homedir(),'.local','bin','sg.exe')):resolveCliExecutable(process.env.AST_GREP_BIN,'sg'),
  'ast-grep':process.platform==='win32'?(process.env.AST_GREP_BIN??path.join(os.homedir(),'.local','bin','ast-grep.exe')):resolveCliExecutable(process.env.AST_GREP_BIN,'ast-grep'),
  nlm:detectPythonScriptExecutable('nlm.exe',process.env.NLM_BIN),
  'notebooklm-mcp':detectPythonScriptExecutable('notebooklm-mcp.exe',process.env.NOTEBOOKLM_MCP_BIN)
});
export const resolveExecutable=value=>{
  if(typeof value!=='string')return value;
  if(Object.hasOwn(hostExecutables,value))return hostExecutables[value];
  if(process.platform==='win32'&&/^[a-zA-Z]:[\\/]Users[\\/][^\\/]+[\\/]AppData[\\/]/i.test(value)){
    const relativeToAppData=value.replace(/^[a-zA-Z]:[\\/]Users[\\/][^\\/]+[\\/]AppData[\\/]/i,'');
    const localAttempt=path.join(os.homedir(),'AppData',relativeToAppData);
    if(fsSync.existsSync(localAttempt))return localAttempt;
  }
  return value;
};
export const blockedHostBinaries=new Set(['cmd.exe','powershell.exe','pwsh.exe','reg.exe','rundll32.exe','mshta.exe','wscript.exe','cscript.exe','certutil.exe','bitsadmin.exe','wmic.exe','schtasks.exe','sc.exe','net.exe','net1.exe','regsvr32.exe','msiexec.exe']);
export function assertAllowedHostExecutable(rawExec,resolvedExec,targetRoot,workspacesMap={}){
  const baseName=path.basename(resolvedExec).toLowerCase();
  if(blockedHostBinaries.has(baseName))throw Error('Blocked system shell/utility in dsh_exec: '+baseName);
  const normExec=resolvedExec.toLowerCase();
  const trustedPaths=[...Object.values(hostExecutables),defaultCodexExecutable,defaultAgyExecutable,process.execPath].filter(v=>typeof v==='string'&&v).map(v=>v.toLowerCase());
  if(Object.hasOwn(hostExecutables,rawExec)||trustedPaths.includes(normExec))return;
  const allowedRoots=[targetRoot,...Object.values(workspacesMap).filter(v=>typeof v==='string'&&v)];
  for(const wsDir of allowedRoots){
    const rel=path.relative(wsDir,resolvedExec);
    if(rel&&!rel.startsWith('..')&&!path.isAbsolute(rel))return;
  }
  throw Error('Executable must be a registered hostExecutable or inside an active workspace');
}
export const memoryConstitutionSchema={type:'object',properties:{projectName:str,techStack:{type:'array',items:str},commands:{type:'object',properties:{test:str,build:str,lint:str,start:str,dev:str}},invariants:{type:'array',items:str}}};
export const memoryTaskSchema={type:'object',properties:{id:str,title:str,status:{type:'string',enum:['pending','in_progress','completed','blocked','cancelled']},ownerAgent:str,touchedFiles:{type:'array',items:str},verification:str,notes:str},required:['id','title']};
export const memoryPdcaSchema={type:'object',properties:{executionMode:{type:'string',enum:['task_mode','one_shot','interactive']},goal:str,phase:{type:'string',enum:['plan','do','check','act','completed']},hypothesis:str,planSummary:str,doSummary:str,checkSummary:str,gapsFound:{type:'array',items:str,maxItems:32},actDecision:{type:'string',enum:['standardize_and_complete','iterate_next_cycle','rollback_and_replan']},improvements:str,learned:str,nextStep:str,advanceCycle:{type:'boolean'},syncPlan:{type:'boolean'},qualityStandard:{type:'object',properties:{minScore:{type:'integer',minimum:0,maximum:100},requireSyntaxPass:{type:'boolean'},requireStructuralPass:{type:'boolean'},requireVerificationPass:{type:'boolean'},criteria:{type:'array',items:str,maxItems:32},invariants:{type:'array',items:str,maxItems:32}}},wbs:{type:'array',items:{type:'object',properties:{id:str,title:str,pdcaPhase:{type:'string',enum:['plan','do','check','act']},status:{type:'string',enum:['pending','in_progress','completed','blocked','cancelled']},deliverables:{type:'array',items:str},acceptanceCriteria:{type:'array',items:str},verificationEvidence:str}},maxItems:64},risks:{type:'array',items:{type:'object',properties:{id:str,risk:str,mitigation:str,status:str}},maxItems:32}}};
export function validateMemoryValue(value,schema){
  if(schema.type==='object'){
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Invalid memory object');
    for(const key of schema.required??[])if(!Object.hasOwn(value,key))throw Error('Missing memory '+key);
    for(const [key,item] of Object.entries(value))if(schema.properties[key])validateMemoryValue(item,schema.properties[key]);
  }else if(schema.type==='array'){
    if(!Array.isArray(value))throw Error('Invalid memory array');
    for(const item of value)validateMemoryValue(item,schema.items);
  }else if(typeof value!==schema.type.replace('integer','number')||(schema.type==='integer'&&(!Number.isSafeInteger(value)||(schema.minimum!==undefined&&value<schema.minimum)||(schema.maximum!==undefined&&value>schema.maximum)))||(schema.enum&&!schema.enum.includes(value)))throw Error('Invalid memory value');
}
export const schedulerProperties={
  action:{type:'string',enum:['create','list','get','update','pause','resume','cancel','remove','run_now','tick','events']},
  id:str,
  title:str,
  mode:{type:'string',enum:['once','interval','native_job','file_ready','http_ready','probe_exec']},
  prompt:str,
  connectors:{type:'array',items:str,maxItems:4},
  conversationId:str,
  conversationUrl:str,
  autoOpenTab:{type:'boolean'},
  wakePausedAutopilot:{type:'boolean'},
  delaySec:{type:'integer',minimum:1,maximum:604800},
  intervalSec:{type:'integer',minimum:10,maximum:604800},
  checkEverySec:{type:'integer',minimum:5,maximum:3600},
  heartbeatSec:{type:'integer',minimum:60,maximum:86400},
  runAt:str,
  expiresAt:str,
  timeoutSec:{type:'integer',minimum:10,maximum:604800},
  maxRuns:{type:'integer',minimum:1,maximum:200},
  resetCount:{type:'boolean'},
  jobIds:{type:'array',items:str,maxItems:16},
  watchPath:str,
  minBytes:{type:'integer',minimum:1,maximum:2147483647},
  requireFreshMtime:{type:'boolean'},
  targetUrl:str,
  probeExecutable:str,
  probeArgs:{type:'array',items:str,maxItems:32},
  expectExitCode:{type:'integer',minimum:-128,maximum:255},
  stopOnReady:{type:'boolean'},
  workspaceFilter:str,
  statusFilter:str,
  limit:{type:'integer',minimum:1,maximum:200},
  workspace:workspaceSchema
};
export const tools=[
  tool('activity_stream','Read live activity since a resumable cursor. Long-poll up to 25 seconds when caught up. Pass streamId from the previous response to detect a bridge restart. Follow reset/hasMore; continue until work is terminal and reported.',{cursor:{type:'integer',minimum:0},streamId:str,limit:{type:'integer',minimum:1,maximum:200},waitMs:{type:'integer',minimum:0,maximum:25000}},[],readAnno),
  tool('task_follow_up','Report progress or a verified terminal result. Reminders are advisory by default; nextReportInMs can reserve up to 24 hours for deep reasoning. Terminal reports require work to stop.',{followUpId:str,status:{type:'string',enum:['progress','completed','blocked','cancelled']},summary:str,nextStep:str,verification:str,nextReportInMs:{type:'integer',minimum:1000,maximum:86400000}},['followUpId','status','summary'],{...writeAnno,idempotentHint:false}),
  tool('task_checkpoint','Save or load a compact durable goal handoff. Save requires goal, summary and nextStep. Use expectedRevision to prevent overwriting a concurrent agent checkpoint. Does not restart commands.',{action:{type:'string',enum:['load','save']},goal:str,summary:str,learned:str,nextStep:str,verification:str,expectedRevision:{type:'integer',minimum:0}},['action'],{...writeAnno,idempotentHint:false}),
  tool('memory_record','Record or progressively query multi-agent project memory: 3-step lookup (search index -> timeline context -> get_observations full details), compact/full brief, decisions/pitfalls, constitution, tasks, PDCA, charter, handbrake, dsh_sessions, or local-project cache_status / sync_notebook / compact_context.',{action:{type:'string',enum:['brief','search','timeline','get_observations','decision','constitution','tasks','pdca','charter','handbrake','dsh_sessions','cache_status','sync_notebook','compact_context']},kind:{type:'string',enum:['decision','pitfall','convention','episode','task','pdca_cycle','activity_log','dsh_session']},query:str,anchorId:str,ids:{type:'array',items:str,maxItems:32},window:{type:'integer',minimum:1,maximum:20},limit:{type:'integer',minimum:1,maximum:50},compact:{type:'boolean'},date:str,title:str,reason:str,scope:{type:'array',items:str,maxItems:32},agentId:str,notebookId:str,notebookTitle:str,constitution:memoryConstitutionSchema,activeGoal:str,tasks:{type:'array',items:memoryTaskSchema,maxItems:128},pdca:memoryPdcaSchema,expectedRevision:{type:'integer',minimum:0},tail:{type:'integer',minimum:1,maximum:50},workspace:workspaceSchema},[],{...writeAnno,idempotentHint:false}),
  tool('check_syntax','Check a jailed source or config file (.js, .mjs, .cjs, .json, .jsonc, .py, .html, .css, .toml, .yaml, .yml, .xml, .svg) without executing application code. Returns diagnostics; use run_command for project type checking, linting and tests.',{path:str,workspace:workspaceSchema},['path'],readAnno),
  tool('read_symbol','Extract a complete function, class, method, or type definition by symbol name with AST/brace/indentation balancing and 1-based line numbers.',{symbol:str,path:str,context_lines:{type:'integer',minimum:0,maximum:50},workspace:workspaceSchema},['symbol'],readAnno),
  tool('snapshot_manager','List, create, diff, restore, promote, or run Time-Machine timeline/undo/trash operations on workspace snapshots.',{action:{type:'string',enum:['list','create','diff','restore','promote','timeline','undo','trash_list','trash_restore']},snapshotId:str,conversationId:str,account:str,mode:{type:'string',enum:['conversation_safe','full_workspace']},force:{type:'boolean'},paths:{type:'array',items:str,minItems:1,maxItems:64},workspace:workspaceSchema},[],writeAnno),
  tool('git_ops','Run shell-free, read-only Git diagnostics (status, diff, log, blame) on the workspace.',{action:{type:'string',enum:['status','diff','log','blame']},path:str,paths:{type:'array',items:str,minItems:1,maxItems:64},ref:str,staged:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:200},context_lines:{type:'integer',minimum:0,maximum:20},start_line:{type:'integer',minimum:1},end_line:{type:'integer',minimum:1},max_chars:{type:'integer',minimum:256,maximum:64000},workspace:workspaceSchema},[],readAnno),
  tool('verify_artifact','Verify workspace HTML/GLB/PNG/JPG/WEBP/SVG/Windows EXE builds and run commercial visual evaluation (>=92/100 when commercialGate:true). Returns structured checks, diagnostics, visualEvaluation and ok; failures set isError. HTML/PNG render in headless Chromium by default. GLB rendering requires renderPath to a local viewer that loads the asset and sets window.__bridgeVerification={ok:true} after its render assertions.',{path:str,workspace:workspaceSchema,minBytes:{type:'integer',minimum:1,maximum:2147483648},render:{type:'boolean'},renderPath:str,commercialGate:{type:'boolean'},visualCategory:{type:'string',enum:['auto','interface','photo','design']},smoke:{type:'boolean'},args:{type:'array',items:str,maxItems:256},timeoutMs:{type:'integer',minimum:1,maximum:30000},bundledData:{type:'array',items:str,maxItems:64}},['path'],{...cmdAnno,openWorldHint:true}),
  tool('native_job_status','Recover native background job metadata, or the bounded final output of one job. Pass waitMs (up to 30000) to long-poll until completion instead of repeated polling turns. Running jobs survive HTTP disconnects; interrupted jobs are never automatically rerun.',{jobId:str,workspace:workspaceSchema,waitMs:{type:'integer',minimum:0,maximum:30000}},[],readAnno),
  tool('native_job_cancel','Cancel a native background job and terminate its process tree.',{jobId:str,workspace:workspaceSchema},['jobId'],cmdAnno),
  tool('list_workspaces','List all registered project folders and active workspaces. Returns project names, paths, active status, and primary root.',{workspace:workspaceSchema},[],readAnno),
  tool('workspace_bootstrap','Bootstrap a new or resumed Cloud Gemini session in ONE read-only call: returns active workspace status, project memory brief, latest task_checkpoint, current TASK_PLAN.md, and the 2-Call Super-Turn Protocol.',{workspace:workspaceSchema,actor:str,compact:{type:'boolean'},context_pack:str,query:str,recoverKey:str,tokenBudget:{type:'integer',minimum:200,maximum:32000}},[],readAnno),
  tool('select_workspace','Select a registered project for subsequent file, search, plan and Docker tools',{workspace:workspaceSchema},['workspace'],writeAnno),
  tool('batch_action','Save tool quota: combine searches, reads, plan updates, PDCA cycle transitions, file writes, surgical edits, dsh_exec tests, quality gate checks, checkpoint and follow_up in ONE call. Edits save snapshots and roll back on syntax errors. Inspect dsh_exec.exitCode and timedOut before claiming success.',{
    plan:str,
    executionMode:{type:'string',enum:['task_mode','one_shot','interactive']},
    enforceQualityGate:{type:'boolean'},
    enforceEvolutionLedger:{type:'boolean'},
    enforceBootstrapRead:{type:'boolean'},
    enforceSecretEgress:{type:'boolean'},
    freehandMode:{type:'boolean'},
    working_context:{type:'object',properties:{action:{type:'string',enum:['init','read','validate','prune']},sessionId:str,keepLast:{type:'integer',minimum:1,maximum:64}}},
    compactResponse:{type:'boolean'},
    autoRepair:{
      type:'object',
      properties:{
        enabled:{type:'boolean'},
        maxAttempts:{type:'integer',minimum:1,maximum:3},
        agent:{type:'string',enum:['auto','local_llm','deterministic']},
        endpoint:str,
        model:str,
        fallbackEdits:{
          type:'array',
          items:{type:'object',properties:{path:str,old_string:str,new_string:str,unified_diff:str,start_line:{type:'integer',minimum:1},end_line:{type:'integer',minimum:1}}},
          maxItems:16
        }
      }
    },
    daemon_exec:{
      type:'object',
      properties:{
        session:str,
        action:{type:'string',enum:['exec','kernel_exec','pty_start','pty_send','pty_read','pty_interrupt','start','status','list','stop','kill']},
        executable:str,
        args:{type:'array',items:str,maxItems:64},
        command:str,
        input:str,
        expect:str,
        raw:{type:'boolean'},
        cursor:{type:'integer',minimum:0,maximum:2147483647},
        cwd:str,
        waitMs:{type:'integer',minimum:30,maximum:42000},
        idleTimeoutMs:{type:'integer',minimum:100,maximum:3600000}
      }
    },
    ambient_delta:{type:'boolean'},
    pdca:memoryPdcaSchema,
    rollbackOnFailure:{type:'boolean'},
    enforceStructuralGuard:{type:'boolean'},
    verifyEdits:{type:'boolean'},
    syncToPeers:{type:'boolean'},
    peerVerifyExec:{
      type:'object',
      properties:{
        executable:str,
        args:{type:'array',items:str,maxItems:128},
        cwd:str,
        timeoutMs:{type:'integer',minimum:500,maximum:120000}
      }
    },
    idempotencyKey:{type:'string',minLength:8,maxLength:128,description:'Reuse the same key when retrying after a dropped connection: the server attaches to the in-flight run or replays the cached outcome instead of re-executing side effects.'},
    workspace:workspaceSchema,
    reads:{type:'object',properties:batchReadProperties},
    searches:{
      type:'array',
      items:{type:'object',properties:{query:str,symbol:str,path:str,paths:{type:'array',items:str,maxItems:64},glob:str,dir:str,outline:str,skill:str,context_pack:str,task_pack:str,repo_map:{type:'boolean'},blast_radius:str,call_graph:str,dead_code:{type:'boolean'},code_audit:{type:'string',enum:['fast','full','diff','defend','verify','jev','jev_verify']},confidence:{type:'integer',minimum:0,maximum:100},ast_pattern:str,trim_pack:str,clone_detect:{type:'boolean'},knowledge_graph:{type:'boolean'},graphify:str,visual_eval:str,visual_category:{type:'string',enum:['auto','interface','photo','design','android']},vision:{type:'string',enum:['inspect','contact_sheet','compare','curate_plan','curate_apply','curate_undo','mount_list','mount_add','mount_remove']},categories:{type:'array',items:str,maxItems:32},ocr:{type:'boolean'},decisionVerify:{type:'boolean'},autoEscalateDecision:{type:'boolean'},grid:{type:'string',enum:['2x2','3x3','4x4','5x5']},offset:{type:'integer',minimum:0,maximum:10000},planId:str,journalId:str,mode:{type:'string',enum:['copy','xmp_sidecar','move','hardlink']},outputDir:str,outputWorkspace:workspaceSchema,mountName:str,mountPath:str,personaloop:str,persona:str,profession:str,tier:str,goal:str,seed:{type:'integer',minimum:0,maximum:2147483647},steps:{type:'integer',minimum:1,maximum:60},browser:str,actions:{type:'array',items:{type:'object',properties:{type:str,action:str,selector:str,value:str,text:str,expression:str,ms:{type:'integer'}}}},lang:str,limit:{type:'integer',minimum:1,maximum:32000}}},
      maxItems:16
    },
    files:{
      type:'array',
      items:{
        type:'object',
        properties:{
          path:str,
          file_path:str,
          content:str,
          encoding:{type:'string',enum:['utf8','base64']}
        }
      },
      maxItems:64
    },
    edits:{
      type:'array',
      items:{type:'object',properties:{path:str,old_string:str,new_string:str,unified_diff:str,encoding:{type:'string',enum:['utf8','base64']},replace_all:{type:'boolean'},start_line:{type:'integer',minimum:1},end_line:{type:'integer',minimum:1},expected_line_hash:{type:'string',minLength:6,maxLength:64},anchor_start:str,anchor_end:str}},
      maxItems:64
    },
    dsh_exec:{
      type:'object',
      properties:{
        executable:str,
        command:str,
        args:{type:'array',items:str,maxItems:256},
        workspace:workspaceSchema,
        cwd:str,
        timeoutMs:{type:'integer',minimum:1,maximum:86400000},
        syncWaitMs:{type:'integer',minimum:1,maximum:120000},
        background:{type:'boolean'}
      }
    },
    dsh_exec_chain:{
      type:'array',
      items:{
        type:'object',
        properties:{
          executable:str,
          command:str,
          args:{type:'array',items:str,maxItems:256},
          workspace:workspaceSchema,
          cwd:str,
          timeoutMs:{type:'integer',minimum:1,maximum:600000},
          syncWaitMs:{type:'integer',minimum:1,maximum:120000}
        }
      },
      maxItems:8
    },
    dsh_exec_parallel:{type:'boolean'},
    checkpoint:{
      type:'object',
      properties:{goal:str,summary:str,learned:str,nextStep:str,verification:str,expectedRevision:{type:'integer',minimum:0}}
    },
    fix_ledger:{
      type:'object',
      properties:{
        action:{type:'string',enum:['search','record','review','supersede','candidates','sync','stats','cluster','handoff_brief','link_commit']},
        id:str,
        decision:{type:'string',enum:['approve','reject','supersede']},
        replacementId:str,
        state:{type:'string',enum:['candidate','approved','rejected','superseded']},
        taskSuccess:{type:'boolean'},
        applicability:str,
        reason:str,
        harness:str,
        sessionId:str,
        attestationId:str,
        query:str,
        errorSignature:str,
        rootCause:str,
        solution:str,
        tags:{type:'array',items:str,maxItems:16},
        minConfidence:{type:'number',minimum:0.3,maximum:0.95},
        minClusterSize:{type:'integer',minimum:1,maximum:10},
        limit:{type:'integer',minimum:1,maximum:20}
      }
    },
    mesh_dispatch:{
      type:'object',
      properties:{
        action:{type:'string',enum:['telemetry','route','exec','apk_qa_matrix','test_matrix','parallel_test_matrix','dsh_ptc']},
        prefer:{type:'string',enum:['auto','gpu','cpu','ram','adb','local','peer','both_pcs','both_phones']},
        workload:str,
        minVramMb:{type:'integer',minimum:0,maximum:131072},
        minRamMb:{type:'integer',minimum:0,maximum:524288},
        executable:str,
        args:{type:'array',items:str,maxItems:128},
        cwd:str,
        program:str,
        format:{type:'string',enum:['function-body','script']},
        readOnly:{type:'boolean'},
        maxCalls:{type:'integer',minimum:1,maximum:256},
        stageFiles:{type:'array',items:str,maxItems:64},testFiles:{type:'array',items:str,maxItems:256},pullOutputs:{type:'array',items:str,maxItems:64},apkPath:str,
        packageName:str,
        launch:{type:'boolean'}
      }
    },
    dsh_ptc:{
      type:'object',
      properties:{
        program:str,
        inspectSdk:{type:'boolean'},
        format:{type:'string',enum:['function-body','script']},
        readOnly:{type:'boolean'},
        transactional:{type:'boolean'},
        capabilities:{type:'array',items:{type:'string',enum:['fs.read','fs.write','code','git','exec','mesh.peer','memory','schedule']},maxItems:8},
        maxCalls:{type:'integer',minimum:1,maximum:256},
        timeoutMs:{type:'integer',minimum:500,maximum:300000},
        maxHeapMb:{type:'integer',minimum:32,maximum:512}
      }
    },
    shadow_worktree:{
      type:'object',
      properties:{
        enabled:{type:'boolean'},
        enforceStructuralGuard:{type:'boolean'},
        files:{
          type:'array',
          items:{type:'object',properties:{path:str,content:str,encoding:{type:'string',enum:['utf8','base64']}}},
          maxItems:64
        },
        edits:{
          type:'array',
          items:{type:'object',properties:{path:str,old_string:str,new_string:str,unified_diff:str,replace_all:{type:'boolean'},start_line:{type:'integer',minimum:1},end_line:{type:'integer',minimum:1}}},
          maxItems:64
        },
        executable:str,
        args:{type:'array',items:str,maxItems:128},
        timeoutMs:{type:'integer',minimum:1000,maximum:600000}
      }
    },
    coding_task:{
      type:'object',
      properties:{
        spec:str,
        agent:{type:'string',enum:['local','auto','agy-flash','agy-pro','agy-hydrogen','agy-neon','agy-carbon','agy-argon','agy-claude','codex','opencode','claude','claude-code','antigravity','agy','dsh','nvidia','external','custom']},
        model:str,
        escalateOnFailure:{type:'boolean'},
        files:{
          type:'array',
          items:{type:'object',properties:{path:str,content:str,encoding:{type:'string',enum:['utf8','base64']}}},
          maxItems:64
        },
        edits:{
          type:'array',
          items:{type:'object',properties:{path:str,old_string:str,new_string:str,unified_diff:str,replace_all:{type:'boolean'},start_line:{type:'integer',minimum:1},end_line:{type:'integer',minimum:1}}},
          maxItems:64
        },
        fallbackEdits:{
          type:'array',
          items:{type:'object',properties:{path:str,old_string:str,new_string:str,unified_diff:str,start_line:{type:'integer',minimum:1},end_line:{type:'integer',minimum:1}}},
          maxItems:32
        },
        oracle:{
          type:'object',
          properties:{executable:str,args:{type:'array',items:str,maxItems:128},timeoutMs:{type:'integer',minimum:1000,maximum:600000}}
        },
        invariants:{type:'array',items:str,maxItems:32},
        maxCycles:{type:'integer',minimum:1,maximum:5},
        promote:{type:'boolean'},
        enforceStructuralGuard:{type:'boolean'},
        staticReview:{type:'boolean'}
      }
    },
    watchdog:{
      type:'object',
      properties:{
        action:{type:'string',enum:['register','list','remove','check_now','push_alert','events','resume']},
        id:str,
        kind:{type:'string',enum:['http_port','gpu_thermal','build_artifact']},
        targetUrl:str,
        watchPath:str,
        minSizeBytes:{type:'integer',minimum:1,maximum:2147483647},
        maxTempC:{type:'integer',minimum:40,maximum:105},
        intervalMs:{type:'integer',minimum:2000,maximum:3600000},
        restartExecutable:str,
        restartArgs:{type:'array',items:str,maxItems:64},
        notifyPhones:{type:'array',items:{type:'string',enum:['s22','note']},maxItems:2},
        allowPeerRelay:{type:'boolean'},
        autoStreamToPhones:{type:'boolean'},
        title:str,
        message:str
      }
    },
    economizer:{
      type:'object',
      properties:{
        action:{type:'string',enum:['status','microskills','toolprune','restore_tools','apply_idle_prune','mine_audit','mine_harnesses','instincts','evolve_instincts']},
        tools:{type:'array',items:str,maxItems:32},
        forceQuiet:{type:'boolean'},
        promote:{type:'boolean'},
        syncPeer:{type:'boolean'},
        minConfidence:{type:'number',minimum:0.3,maximum:0.95},
        minClusterSize:{type:'integer',minimum:1,maximum:10}
      }
    },
    routing:{
      type:'object',
      properties:{
        action:{type:'string',enum:['stats','decide','reset_hold']},
        prompt:str,
        files:{type:'array',items:str,maxItems:32},
        picker:{type:'string',enum:['efficient_first','capable_first']},
        confidenceThreshold:{type:'number',minimum:0.05,maximum:0.95},
        capableHoldTurns:{type:'integer',minimum:0,maximum:10}
      }
    },
    shared_progress:{
      type:'object',
      properties:{
        action:{type:'string',enum:['digest','claim','release','report','handoff','merge_bundle','sync_peer','swarm_post','swarm_board','sdd_init','sdd_brief','sdd_review_package','sdd_ruling','step_record','step_recap','lane_create','lane_merge','lane_cleanup','lane_status']},
        actor:str,
        node:str,
        to:str,
        swarmId:str,
        swarmKind:{type:'string',enum:['brief','question','diff','done','reject','pass','monitor','note']},
        owns:{type:'array',items:str,maxItems:32},
        mustNotTouch:{type:'array',items:str,maxItems:32},
        doneMeans:str,
        planPath:str,
        planSlug:str,
        taskId:str,
        baseSha:str,
        headSha:str,
        ruling:str,
        note:str,
        sinceSeq:{type:'integer',minimum:0,maximum:1000000},
        runId:str,
        stepNumber:{type:'integer',minimum:1,maximum:10000},
        compactEvery:{type:'integer',minimum:2,maximum:100},
        lane:str,
        laneId:str,
        executable:str,
        args:{type:'array',items:str,maxItems:128},
        timeoutMs:{type:'integer',minimum:1000,maximum:600000},
        milestoneId:str,
        title:str,
        status:{type:'string',enum:['in_progress','completed','blocked']},
        intent:str,
        summary:str,
        learned:str,
        nextStep:str,
        requireEvolution:{type:'boolean'},
        files:{type:'array',items:str,maxItems:64},
        ttlMs:{type:'integer',minimum:0,maximum:3600000},
        testsPassed:{type:'boolean'},
        force:{type:'boolean'},
        bundle:{
          type:'object',
          properties:{
            node:str,
            updatedAt:str,
            sharedProgressJson:str,
            decisionsJsonl:str,
            episodesJsonl:str,
            checkpointJson:str,
            fixLedgerJsonl:str,
            routingStatsJson:str
          }
        }
      }
    },
    scheduler:{
      type:'object',
      properties:schedulerProperties
    },
    follow_up:{
      type:'object',
      properties:{followUpId:str,status:{type:'string',enum:['progress','completed','blocked','cancelled']},summary:str,nextStep:str,verification:str,nextReportInMs:{type:'integer',minimum:1000,maximum:86400000}}
    }
  },[],{...writeAnno,idempotentHint:false}),
  tool('dsh_exec','Run a host executable without a shell or Docker. Trusted aliases: node, blender, python, pyinstaller, codex, agy, mcp-hq, hq-cli, audacity-cli, audacity, ecosystem-cli, egress-proxy, agent-desktop, agent-browser, chrome-devtools, chrome-devtools-mcp, context7-mcp, rtk, sg, ast-grep, smartdocs, wordcraft-cli, smartdocs-manuscript, autoslide, autoslide-cli, deckcraft-cli, sciencerender-cli, pdf-guru, nlm, notebooklm-mcp; or an absolute path. Use agent-desktop for headless desktop UI, agent-browser/chrome-devtools for web flows & debugging, sg/ast-grep for AST search/rewrite, rtk for compressed CLI output, and audacity-cli for sound engineering. Set background:true for long builds and poll native_job_status. Verify outputs with verify_artifact.',{executable:str,command:str,args:{type:'array',items:str,maxItems:256},workspace:workspaceSchema,cwd:str,timeoutMs:{type:'integer',minimum:1,maximum:86400000},syncWaitMs:{type:'integer',minimum:1,maximum:120000},background:{type:'boolean'}},[],{...cmdAnno,openWorldHint:true}),
  tool('dsh_ptc','Execute a TypeScript Programmatic Tool Calling (Code Mode) program inside a warm V8 Worker Isolate against jailed, capability-leased mcp.* bindings (mcp.fs, mcp.code, mcp.git, mcp.exec, mcp.mesh, mcp.memory, mcp.schedule, mcp.schema + readText/listDir/glob/writeText/editText) with Copy-on-Write transactional staging, call-budget, and heap caps. Pass inspectSdk:true or read mcp://api/sdk.d.ts for return-typed .d.ts signatures.',{program:str,inspectSdk:{type:'boolean'},format:{type:'string',enum:['function-body','script']},readOnly:{type:'boolean'},transactional:{type:'boolean'},capabilities:{type:'array',items:{type:'string',enum:['fs.read','fs.write','code','git','exec','mesh.peer','memory','schedule']},maxItems:8},maxCalls:{type:'integer',minimum:1,maximum:256},timeoutMs:{type:'integer',minimum:500,maximum:300000},maxHeapMb:{type:'integer',minimum:32,maximum:512},workspace:workspaceSchema},[],{...cmdAnno,openWorldHint:false}),
  tool('smartdocs_manuscript','Autonomous scholarly research & submission-ready manuscript pipeline (.docx/.pdf + EndNote 21 .enl/.enlx + 600-DPI graph-statistic figures + .xlsx/.csv/_methods.md + booktabs tables + 3-round scientific_writing & 10-gate audit). Actions: guide, research, init_spec, figure_build, figure_audit, compose, run, audit, inspect_fields, smart_pdf. Call action:"guide" first.',{action:{type:'string',enum:['guide','research','init_spec','figure_build','figure_audit','compose','run','audit','inspect_fields','smart_pdf']},section:{type:'string',enum:['all','figures','writing','schema']},figureIndex:{type:'integer',minimum:1,maximum:24},allowDraft:{type:'boolean'},topic:str,subtopics:str,title:str,articleType:{type:'string',enum:['review','original']},specPath:str,specJson:str,dossierPath:str,filePath:str,outputDir:str,outputDocx:str,outputPdf:str,libraryPath:str,libraryName:str,preset:{type:'string',enum:['nature','science','cell','ieee','apa','lancet','acs','springer']},citationStyle:str,paperSize:{type:'string',enum:['A4','Letter']},count:{type:'integer',minimum:1,maximum:300},words:{type:'integer',minimum:300,maximum:25000},figures:{type:'integer',minimum:0,maximum:12},tables:{type:'integer',minimum:0,maximum:12},minYear:{type:'integer',minimum:1900,maximum:2100},maxYear:{type:'integer',minimum:1900,maximum:2100},renderPages:{type:'boolean'},stripCodes:{type:'boolean'},smartPdf:{type:'boolean'},offline:{type:'boolean'},useLlm:{type:'boolean'},workspace:workspaceSchema,background:{type:'boolean'},syncWaitMs:{type:'integer',minimum:1,maximum:120000},timeoutMs:{type:'integer',minimum:1000,maximum:600000}},['action'],{...cmdAnno,openWorldHint:true}),
  tool('autoslide_deck','Keynote presentation & 100%-editable PowerPoint (.pptx) studio (Two-Pass Wireframe Drafts, Classic/Modern OOXML in-file comment round-trip, VisualPromptSpec JSON imagery, Excel-backed charts + decollide_stat_brackets, ScienceRender port-glued pathways, Morph/Fade motion, 4-block teleprompter notes, and SHA-256 Zero-Fabrication FactsLedger concordance). Actions: guide, init_sample, ingest, plan, draft, comments_inspect, comments_apply, build, validate, render, science_asset. Call action:"guide" first.',{action:{type:'string',enum:['guide','init_sample','ingest','plan','draft','comments_inspect','comments_apply','build','validate','render','science_asset']},specPath:str,specJson:str,outSpecPath:str,sourcePath:str,ledgerPath:str,pptxPath:str,outputPptx:str,outputPlan:str,renderDir:str,outputDir:str,templateId:str,prompt:str,workspace:workspaceSchema,background:{type:'boolean'},syncWaitMs:{type:'integer',minimum:1,maximum:120000},timeoutMs:{type:'integer',minimum:1000,maximum:600000}},['action'],{...cmdAnno,openWorldHint:true}),
  tool('subagent_exec','Delegate a coding, review, or verification subtask to a local subagent or external LLM agent (DSH, OpenCode, Codex, Claude Code, Antigravity, NVIDIA NIM, OpenAI-compatible, or custom CLI) hydrated with project memory and native harness skills.',{agent:{type:'string',enum:['auto','agy-flash','agy-pro','agy-hydrogen','agy-neon','agy-carbon','agy-argon','agy-claude','codex','opencode','claude','claude-code','agy','antigravity','dsh','nvidia','external','custom']},model:str,provider:str,baseUrl:str,apiKeyEnv:str,api:{type:'string',enum:['openai-completions','openai-responses','anthropic-messages','google-generative-ai']},role:{type:'string',enum:['implementer','verifier']},workerTier:str,briefPath:str,reportPath:str,reviewPackagePath:str,routing:{type:'object',properties:{picker:{type:'string',enum:['efficient_first','capable_first']},confidenceThreshold:{type:'number',minimum:0.05,maximum:0.95},capableHoldTurns:{type:'integer',minimum:0,maximum:10}}},prompt:str,files:{type:'array',items:str,maxItems:32},skills:{type:'array',items:str,maxItems:16},args:{type:'array',items:str,maxItems:128},cwd:str,workspace:workspaceSchema,worktree:{type:'boolean'},keepWorktree:{type:'boolean'},coding_task:{type:'object',properties:{oracle:{type:'object',properties:{executable:str,args:{type:'array',items:str,maxItems:128},timeoutMs:{type:'integer',minimum:1000,maximum:600000}}},invariants:{type:'array',items:str,maxItems:32},maxCycles:{type:'integer',minimum:1,maximum:5},promote:{type:'boolean'},escalateOnFailure:{type:'boolean'},staticReview:{type:'boolean'}}},idempotencyKey:{type:'string',minLength:8,maxLength:128},isolated:{type:'boolean'},freehandMode:{type:'boolean'},bypassCircuitBreaker:{type:'boolean'},stallTimeoutMs:{type:'integer',minimum:1000,maximum:600000},timeoutMs:{type:'integer',minimum:1000,maximum:86400000},syncWaitMs:{type:'integer',minimum:1,maximum:120000},background:{type:'boolean'}},['agent','prompt'],{...cmdAnno,openWorldHint:true}),
  tool('harness_skills','Universal session-scoped MCP skill library shared across all connected accounts: route intent (smart-planner), load/unload skills dynamically per session with context-diff deduplication, inspect active skills or compact catalog, read <2KB shards, or federate prompts.chat.',{action:{type:'string',enum:['list','search','read','apply','load','unload','active','clear','catalog','route','chains','prompts_chat']},subAction:{type:'string',enum:['search_prompts','get_prompt','search_skills','get_skill']},harness:{type:'string',enum:['all','mcp-library','antigravity','agy','antigravity-builtin','antigravity-library','codex','codex-system','agents','workspace']},skill:str,skills:{type:'array',items:str,maxItems:16},query:str,promptId:str,variablesJson:str,forceReload:{type:'boolean'},autoLoad:{type:'boolean'},dedupe:{type:'boolean'},limit:{type:'integer',minimum:1,maximum:25},resources:{type:'array',items:str,maxItems:10},max_chars:{type:'integer',minimum:1000,maximum:128000},offset:{type:'integer',minimum:0},workspace:workspaceSchema},[],readAnno),
  tool('media_vision','High-precision local image analysis, 100%-res Vietnamese/English OCR, numbered contact sheets, A/B comparison, read-only external photo mounts, and 2-phase undoable media sorting (EXIF, pHash burst hero selection, optical/neural blur detection, and out-of-band gemini-decision-2 tie-breaking). Actions: inspect, contact_sheet, compare, curate_plan, curate_apply, curate_undo, mount_list, mount_add, mount_remove.',{
    action:{type:'string',enum:['inspect','contact_sheet','compare','curate_plan','curate_apply','curate_undo','mount_list','mount_add','mount_remove']},
    path:str,
    paths:{type:'array',items:str,maxItems:64},
    glob:str,
    dir:str,
    workspace:workspaceSchema,
    categories:{type:'array',items:str,maxItems:32},
    goal:str,
    ocr:{type:'boolean'},
    qaGate:{type:'boolean'},
    decisionVerify:{type:'boolean'},
    autoEscalateDecision:{type:'boolean'},
    maxDecisionEscalations:{type:'integer',minimum:0,maximum:120},
    burstHammingThreshold:{type:'integer',minimum:0,maximum:16},
    quarantineDefects:{type:'boolean'},
    grid:{type:'string',enum:['2x2','3x3','4x4','5x5']},
    offset:{type:'integer',minimum:0,maximum:10000},
    limit:{type:'integer',minimum:1,maximum:5000},
    includeBase64:{type:'boolean'},
    planId:str,
    journalId:str,
    mode:{type:'string',enum:['copy','xmp_sidecar','move','hardlink']},
    outputDir:str,
    outputWorkspace:workspaceSchema,
    includeQuarantine:{type:'boolean'},
    force:{type:'boolean'},
    mountName:str,
    mountPath:str,
    label:str
  },['action'],{...writeAnno,idempotentHint:false}),
  tool('list_dir','List workspace directory. Inspect local project files and folders directly on the user computer.',{path:str,workspace:workspaceSchema},[],readAnno),
  tool('read_file','Read one text/image/binary file (<=32 MiB) with path, preserving media output and optical telemetry. For 4K/8K image pixels, pass viewMode ("overview"|"roi"|"tiles"|"contact_sheet") or crop:{x,y,w,h} (0..1 or px). Pass paths:[...] or glob:"..." to read multiple TEXT files (or render a numbered image contact_sheet). Choose one of path, paths or glob.',batchReadProperties,[],readAnno),
  tool('read_files','SAVE GEMINI TOOL QUOTA: inspect multiple TEXT files in ONE MCP call. Choose exactly one of paths:["TASK_PLAN.md","src/main.cpp"], glob:"src/**/*.{cpp,h}", or path. start_line/end_line apply to every file. Returns one JSON text block with labeled content, line ranges, errors, truncated/next_start_line and remaining_paths. Defaults: max_files=32 (<=64), max_chars=8000 per file (clamped to 16000), max_total_chars=32000 (clamped to 64000). Globs skip dependencies/build/state directories and links; explicit paths can read ignored project files.',batchReadProperties,[],readAnno),
  tool('write_file','Write text or base64 binary image/video (up to 32 MiB) after local approval',{path:str,content:str,encoding:{type:'string',enum:['utf8','base64']},workspace:workspaceSchema},['path','content'],writeAnno),
  tool('code_search','Search codebase symbols, functions, or terms with XERJ AST/BM25 indexing. Returns focused passages and file paths; line locations are included when XERJ provides them.',{query:str,limit:{type:'integer',minimum:1},workspace:workspaceSchema},['query'],readAnno),
  tool('code_def','Locate an indexed function, class, or variable definition with XERJ. Returns its signature and file path, with a line location when available.',{symbol:str,workspace:workspaceSchema},['symbol'],readAnno),
  tool('file_outline','Get a high-level AST structural outline of functions, classes, and exported symbols in a file without loading the entire file content.',{path:str,workspace:workspaceSchema},['path'],readAnno),
  tool('task_plan','Inspect or update the structured task plan and checklist in TASK_PLAN.md at the workspace root. Call with no arguments or empty plan to read the current pending tasks; pass a markdown checklist to update it.',{plan:str,workspace:workspaceSchema},[],writeAnno),
  tool('task_scheduler','Schedule reliable long-task continuations between the Cloud Agent and Auto-Pilot. Supports time-based (once, interval) and zero-token condition-gated triggers (native_job, file_ready, http_ready, probe_exec) with persistent disk state, MV3 alarm tab wake/reopen, real @ MCP connector card tagging, and 2-phase lease delivery.',schedulerProperties,[],{...writeAnno,idempotentHint:false}),
  tool('dsh_task_start','Start an owner-approved DSH task',{prompt:str},['prompt'],cmdAnno),
  tool('dsh_task_status','Poll task messages with optional cursor',{taskId:str,cursor:{type:'integer',minimum:0}},['taskId'],readAnno),
  tool('dsh_task_cancel','Cancel task and terminate its process tree',{taskId:str},['taskId'],cmdAnno),
];