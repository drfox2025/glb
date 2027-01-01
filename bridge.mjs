import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import fsSync, { promises as fs } from 'node:fs';
import { randomUUID, timingSafeEqual, createHmac, createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawn, execFileSync } from 'node:child_process';
import { sdk, resolveDshSourceHome } from './src/infra/dependencies.mjs';
import { approveSafely, nativeApproval } from './src/security/approval.mjs';
import { redactor } from './src/security/redact.mjs';
import { createXerjProvider, autoindexWorkspace } from './src/ide/xerj-provider.mjs';
import { utf8Tail } from './src/platform/docker-shell.mjs';
import { createMemoryEngine } from './src/memory/memory.mjs';
import { applySurgicalEdit, readSymbol, checkPolyglotSyntax, validateContentSyntax, verifyStructuralIntegrity, analyzeCodeGraph, manageSnapshots, runGitOps, runAgentBrowser, runSubagent, resolveNativeAgentBinary, prewarmSubagentPool, getSubagentPoolStatus, manageHarnessSkills, clearSessionSkills, getSessionSkillSnapshot, modulateSessionSkills, compactExecOutput, compressToolObservation, compressExecObservation, manageDaemonSession, closeAllDaemonSessions, buildContextPack, runAutoRepairLoop, runSkylosVerify } from './src/ide/ide-tools.mjs';
import { parseTaskPlanProgress, toggleTaskPlanLine, appendSteeringTask, computeSessionHealth, evaluateQualityGate } from './src/eval/engagement-metrics.mjs';
import { MCP_PC_ICON_SVG, MCP_PC_ICON_DATA_URI, MCP_PC_ICON_PNG_DATA_URI, getMcpNodeIconSuite, serveMcpIcon } from './src/infra/mcp-icon.mjs';
import { evaluateVisualOutput, isVisualDeliverablePath } from './src/eval/visual-eval.mjs';
import { validateBlenderCoPilotBatchConfig, dispatchBlenderCoPilotBatch, shutdownBlenderCoPilotDaemon } from './src/eval/blender-copilot.mjs';
import { runPersonaLoop } from './src/eval/personaloop.mjs';
import { beginTimeMachineTurn, beginTimeMachineTurnAsync, finalizeTimeMachineTurn, getWorkspaceTimeline, undoWorkspaceTurn, listTrashSync, restoreTrashSync } from './src/ide/time-machine.mjs';
import { bindConversationWorkspace, resolveConversationBinding, listConversationBindings, rebindTunnelSessions, checkConversationSafetyMode, enqueueSteerNote, enqueueRollbackNotice, consumePendingNotices, formatPendingNoticesBanner } from './src/mesh/session-hub.mjs';
import { recordFix, searchFixLedger, suggestFixesForFailure, getFixLedgerStats, dispatchFixLedgerAction } from './src/memory/fix-ledger.mjs';
import { mineExternalHarnesses, createSecretEgressGuard } from './src/memory/memory-provenance.mjs';
import { FREEHAND_PROFILE_TOOLS, applyFreehandResponseDiet, dispatchWorkingContextAction } from './src/mesh/freehand-mode.mjs';
import { ALWAYS_ON_SMART_PLANNER_META, evaluateSmartPlannerSuggestion, readWorkspaceModulationContext, computeWorkspaceSkillOutcomePriors, recordSkillModulationOutcome, validateHarnessComponents } from './src/mesh/smart-planner-catalog.mjs';
import { collectMeshTelemetry, selectBestNode, dispatchMeshTask, withGpuAdmissionQueue, runShardedTests, parseNodeTestSummary, parsePytestSummary, prewarmMeshPeer, parallelTestMatrix } from './src/mesh/mesh-scheduler.mjs';
import { runInShadowWorktree, runCodingTask } from './src/ide/worktree-sandbox.mjs';
import { createIdempotencyJournal, stableHash } from './src/memory/idempotency-journal.mjs';
import { createEventLoopMonitor } from './src/infra/event-loop-monitor.mjs';
import { buildTaskPack } from './src/memory/task-pack.mjs';
import { registerWatchdog, listWatchdogs, removeWatchdog, runWatchdogTick, pushPhoneAlert, getWatchdogEvents, resumeWatchdog } from './src/mesh/watchdog.mjs';
import { createLongTaskScheduler } from './src/mesh/long-task-scheduler.mjs';
import { attachLiveJobTelemetry, recordLiveJobOutput, writeContinuationBrief } from './src/mesh/long-task-continuity.mjs';
import { redactHttpUrlForLog, createAuthRateLimiter, isScannerProbePath, verifyStudioAnnotateSig, isSameHostHttpsOrigin, applyHardenedSecurityHeaders, assertHostExecPolicy } from './src/security/http-guard.mjs';
import { isProtectedJevWriteTarget, assertNoJevTamperInExec, isEphemeralTestRoot, classifyWorkspaceTarget, verifyJevChain, enforceWorkspaceJevGate, attestSmartDocsDeliverable, DEFAULT_NOTARY_URL, getTrustedVaultDir } from './jev-gate.mjs';
import { canParallelizeBatchSearches, selectSessionPeerProgress, runParallelExecChain, slimCloudFastBatchSchema, resolveMissingPathHint } from './src/bridge/batch-speedups.mjs';
import { recordSessionVisualDeliverables, recordSessionVisualEval, recordSessionVisualRead, evaluateSessionVisualGate } from './src/eval/visual-gate.mjs';
import { createEpisodeHarvester, buildCompactPdcaDelta, healRedundantWorkspaceSubpath, appendBoundedJsonl } from './src/memory/self-evolution.mjs';
import { createTokenEconomizer, compactToolDescription, stripEconomizerCloudFooter, extractPromptVariables, substitutePromptVariables } from './src/memory/token-economizer.mjs';
import { dispatchSharedProgress, checkSharedClaimConflicts, recordSharedAutoTouch, getPeerProgressDigest, normalizeWorkspaceRelPath, resolveSessionActorId, normalizeLearnedItems } from './src/memory/shared-progress.mjs';
import { ensureAmbientWatcher, consumeAmbientWorkspaceDelta, recordSelfAmbientTouch, getAmbientStatus, closeAllAmbientWatchers } from './src/memory/ambient-delta.mjs';
import { getBackendCircuitAvailability } from './src/ide/ide-subagents.mjs';
import {
  SUPPORTED_SUBAGENT_SPECS,
  getSwitchyardTierCatalog,
  getStageHold,
  clearStageHold,
  resolveSubagentTarget,
  nextEscalationTier,
  buildEscalationHandoffNote,
  loadRoutingStats,
  summarizeRoutingStats,
  recordRoutingOutcome,
  createBridgeVgrCoordinator
} from './src/mesh/switchyard-router.mjs';
export { approveSafely } from './src/security/approval.mjs';

import { pinWorkspaceRootIdentity, cachedRootRealpath, clearRootRealpathCache, isSensitiveInternalMediaPath, stripDangerousProtoKeys, jailedPath } from './src/bridge/bridge-fs.mjs';
import { text, browserLoopInstructions, budgetInstructions, agentInstructions, describeTool, stripCloudFooter, tool, str, workspaceSchema, cloudSchema, cloudTool, batchReadLimits, batchReadProperties, readAnno, writeAnno, cmdAnno, isValidWorkspaceName, systemWorkspaces, workspaceNames, blenderExecutable, userLocalAppData, userRoamingAppData, defaultCodexExecutable, defaultAgyExecutable, adbExecutable, detectPythonExecutable, detectPythonScriptExecutable, hostExecutables, resolveExecutable, blockedHostBinaries, assertAllowedHostExecutable, memoryConstitutionSchema, memoryTaskSchema, memoryPdcaSchema, validateMemoryValue, tools } from './src/bridge/bridge-schemas.mjs';
import { executeWorkspaceBootstrap } from './src/bridge/bridge-bootstrap.mjs';
import { parseHttpRange, findSystemFfmpegBin, ensureBrowserPlayableMp4, streamMediaResponse, keepEventStreamAlive, createBridgeMediaSubsystem } from './src/bridge/bridge-media.mjs';
import { createBridgeAutopilotSubsystem } from './src/bridge/bridge-autopilot.mjs';
import { canFallbackDshTool, getDshFallbackToolDef, runDshFallbackTool, extractFailureErrorSummary, trackMediaReadBurst } from './src/bridge/bridge-dsh-fallback.mjs';
import { MCP_SPEC_2026_07_28, negotiateMcpProtocolVersion, decorateListWithCacheMeta, attachOutputSchemasForV2, attachStructuredOutput, handleMcpV2ExtensionsRpc, tryClientElicitationApproval } from './src/bridge/bridge-mcp-v2.mjs';
import { resolveBridgeAliasArgv } from './ecosystem-cli.mjs';
import { createMcpResourceCatalog, createBridgeAnnotationAndPeerSync, runStudioToolCall, createAgentInstructionsBuilder, createBridgeBatchReader, handleBridgeStudioAndMediaHttp } from './src/bridge/bridge-studios.mjs';
import { closePtcIsolatePool, runBridgeDshPtcCall } from './src/infra/dsh-power.mjs';
import { compactTelemetryForReadPayload, getQuickImageTelemetry, loadMediaMounts, registerReadOnlyMediaMount, removeReadOnlyMediaMount, renderPrecisionImageView, resolveVisionStateDir, runVisionOperation, shutdownVisionWorker } from './src/eval/vision-engine.mjs';
export { pinWorkspaceRootIdentity, clearRootRealpathCache, isSensitiveInternalMediaPath, jailedPath, cloudSchema, isValidWorkspaceName, systemWorkspaces, blenderExecutable, adbExecutable, detectPythonExecutable, detectPythonScriptExecutable, hostExecutables, tools, parseHttpRange, ensureBrowserPlayableMp4, streamMediaResponse, keepEventStreamAlive };

export async function createBridge({root,secret,approval=nativeApproval,approvalPolicy:initialApprovalPolicy,approvalTimeout=120000,runner,subagentLauncher=null,home=process.env.DSH_HOME,workspaces:configuredWorkspaces,followUpIntervalMs=Number(process.env.BRIDGE_FOLLOW_UP_INTERVAL_MS??1200000),followUpPolicy=process.env.BRIDGE_FOLLOW_UP_POLICY??'advisory',jevGate=process.env.JEV_GATE_MODE??'auto',jevNotaryUrl=DEFAULT_NOTARY_URL,jevVaultDir=null,peerConfigPath=null,_allowTestJevOrigin=false,now=Date.now}={}) {
  if(!root||!secret||!/^[a-f0-9]{64}$/i.test(secret)) throw Error('WORKSPACE_ROOT and a 256-bit hex BRIDGE_SECRET are required');
  if(!Number.isInteger(followUpIntervalMs)||followUpIntervalMs<1000||followUpIntervalMs>86400000)throw Error('Follow-up interval must be 1000..86400000 ms');
  if(!['advisory','strict'].includes(followUpPolicy))throw Error('Invalid follow-up policy');
  root=await fs.realpath(root);
  let currentSecret=secret.toLowerCase();
  let serverName=(typeof process.env.BRIDGE_SERVER_NAME==='string'&&process.env.BRIDGE_SERVER_NAME.trim()&&process.env.BRIDGE_SERVER_NAME.trim().length<=80)?process.env.BRIDGE_SERVER_NAME.trim():'remote-workspace-bridge';
  let approvalPolicy=(initialApprovalPolicy??(approval!==nativeApproval?'manual':process.env.BRIDGE_APPROVAL_POLICY??'auto')).toLowerCase();
  if(!['auto','read_auto','manual'].includes(approvalPolicy))throw Error('Invalid approval policy');
  let executionMode=(['task_mode','one_shot','interactive'].includes(process.env.BRIDGE_EXECUTION_MODE)?process.env.BRIDGE_EXECUTION_MODE:'task_mode');
  const getConfiguredOrigin=()=>{
    const explicit=process.env.BRIDGE_PUBLIC_ORIGIN?.trim().replace(/\/+$/,'');
    if(explicit)return explicit;
    if(process.env.TAILSCALE_DOMAIN)return `https://${process.env.TAILSCALE_DOMAIN}`;
    if(process.env.NGROK_DOMAIN)return `https://${process.env.NGROK_DOMAIN}`;
    return '';
  };
  let publicHost=getConfiguredOrigin();

  const recentMedia=[];
  let recentMediaSeq=0;
  let mediaMounts={};
  const getCombinedWorkspaces=()=>({...Object.fromEntries(Object.entries(mediaMounts).map(([k,v])=>[k,v.path])),...workspaces});
  const isReadOnlyMountName=name=>Boolean(name&&mediaMounts[name]&&!workspaces[name]);
  const { readImageDimensions, readImageDimensionsFromFile, needsImageWebOptimization, buildCompressedImagePreview, buildMcpSafeImageBase64, buildCompressedVideoPreview, getCompressedMediaPreview, sanitizeStudioRelPath, parseStudioViewItems, studioViewSig, studioViewUrl, mobileGalleryUrl, renderStudioViewHtml, mediaSig, mediaUrl, recordRecentMedia, buildRecentBundleStudioUrl } = createBridgeMediaSubsystem({ getRoot:()=>root, getActiveWorkspace:()=>activeWorkspace, getWorkspaces:getCombinedWorkspaces, getSecret:()=>currentSecret, getPublicHost:()=>publicHost, getConfiguredOrigin, getServerPort:()=>server?.address?.()?.port??8787, now, recentMedia, bumpRecentMediaSeq:()=>++recentMediaSeq });
  const installation=path.dirname(fileURLToPath(import.meta.url));
  const initialRootStat=await fs.lstat(root);
  if(!initialRootStat.isDirectory()||initialRootStat.isSymbolicLink())throw Error('Workspace must be a directory');
  pinWorkspaceRootIdentity(root,initialRootStat);
  const INTERNAL_SYNTAX_CHECK_TOKEN=Symbol('internal_syntax_check');
  const SUBAGENT_EXEC_TOKEN=Symbol('subagent_exec');
  const { sessionExecSignals, getSessionSignals, recordSessionSignal, createSwitchyardVgrContext } = createBridgeVgrCoordinator({
    getServerName: () => serverName,
    getHome: () => home,
    getRunner: () => runner,
    getSubagentLauncher: () => subagentLauncher,
    getExecHeadless: () => execHeadless,
    subagentExecToken: SUBAGENT_EXEC_TOKEN,
    jailedPath,
    suggestFixesForFailure,
    getBackendCircuitAvailability,
    dispatchSharedProgress,
    runSubagent
  });
  const state=await jailedPath(root,'.agents');
  await fs.mkdir(state,{recursive:true});
  const registryRoot=root;
  // Atomic, synced snapshots keep the previous checkpoint intact on failed writes.
  let memoryBriefDirty=false,memoryBriefBuiltAt=0;
  async function writeState(relative,content,stateRoot=registryRoot){
    const destination=await jailedPath(stateRoot,relative);
    const temporary=path.join(path.dirname(relative),'.state-'+randomUUID()+'.tmp');
    const filename=await jailedPath(stateRoot,temporary);
    let handle;
    try{
      handle=await fs.open(filename,'wx',0o600);await handle.writeFile(content);await handle.sync();await handle.close();handle=undefined;
      await jailedPath(stateRoot,relative);
      for(let attempt=0;;attempt++){
        try{await fs.rename(filename,destination);break;}
        catch(err){
          if(!['EPERM','EBUSY','EACCES'].includes(err?.code))throw err;
          if(attempt>=4){await fs.copyFile(filename,destination);break;}
          await new Promise(r=>setTimeout(r,15*(attempt+1)));
        }
      }
      memoryBriefDirty=true;
    }finally{await handle?.close();await fs.rm(filename,{force:true});}
  }
  const registryPath=await jailedPath(registryRoot,'.agents/workspaces.json');
  let workspaces={mcp:installation,dsh:home?path.resolve(home):null,sample:root,custom:root};
  let activeWorkspaces=[];
  function checkRegistry(value){
    if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Working directories must be an object');
    for(const [name,directory] of Object.entries(value)){
      if(!isValidWorkspaceName(name))throw Error('Invalid workspace name: '+name);
      if(directory!==null&&(typeof directory!=='string'||!path.isAbsolute(directory)||directory.includes('\0')))throw Error('Absolute directory required for '+name);
    }
  }
  let savedActive;
  try{
    const saved=JSON.parse(await fs.readFile(registryPath,'utf8'));
    if(typeof saved.serverName==='string'&&saved.serverName.trim()&&saved.serverName.trim().length<=80)serverName=saved.serverName.trim();
    checkRegistry(saved.workspaces);workspaces={...workspaces,...saved.workspaces};
    if(home!==null&&workspaces.dsh&&(workspaces.dsh===installation||/Deepseek[_-]harness$/i.test(workspaces.dsh))){
      const upgradedDshHome=resolveDshSourceHome();
      if(upgradedDshHome)workspaces.dsh=upgradedDshHome;
    }
    if(Array.isArray(saved.activeWorkspaces))activeWorkspaces=[...new Set(saved.activeWorkspaces.filter(n=>isValidWorkspaceName(n)&&workspaces[n]))];
    if(saved.activeWorkspace&&workspaces[saved.activeWorkspace])savedActive=saved.activeWorkspace;
  }catch(error){if(error.code!=='ENOENT')throw error;}
  if(configuredWorkspaces){checkRegistry(configuredWorkspaces);workspaces={...workspaces,...configuredWorkspaces};}
  mediaMounts=await loadMediaMounts(registryRoot);
  let activeWorkspace=savedActive||Object.keys(workspaces).find(name=>workspaces[name]===root)||'custom';
  if(activeWorkspaces.length===0)activeWorkspaces=[activeWorkspace];
  if(savedActive&&workspaces[savedActive]){
    try{
      const restored=await fs.realpath(workspaces[savedActive]);
      if((await fs.stat(restored)).isDirectory()){root=restored;activeWorkspace=savedActive;workspaces[savedActive]=restored;}
    }catch(error){if(!['ENOENT','ENOTDIR'].includes(error.code))throw error;}
  }
  if(savedActive&&root!==workspaces[savedActive]){
    activeWorkspace=Object.keys(workspaces).find(name=>workspaces[name]===root)??'custom';
    workspaces[activeWorkspace]=root;
    activeWorkspaces=activeWorkspaces.filter(name=>name!==savedActive);
    if(!activeWorkspaces.includes(activeWorkspace))activeWorkspaces.unshift(activeWorkspace);
  }
  await fs.mkdir(await jailedPath(root,'.agents'),{recursive:true});
  let audit=await jailedPath(root,'.agents/remote-audit.jsonl');
  const tasks=new Map();
  let closing=false;
  const idemJournal=createIdempotencyJournal({persistPath:path.join(root,'.agents','inflight-journal.json')});
  const loopMonitor=createEventLoopMonitor({onStall:({driftMs,at})=>{
    try{
      const dir=path.join(root,'.agents');
      if(!fsSync.existsSync(dir))return;
      const line=JSON.stringify({time:new Date(at).toISOString(),stallMs:Math.round(driftMs),activeTools:[...runningCalls.values()].map(c=>c.tool)})+'\n';
      void appendBoundedJsonl(path.join(dir,'perf-stalls.jsonl'),line,524288).catch(()=>{});
    }catch{}
  }});
  loopMonitor.start();
  let inFlight=0,changingRoot=false,updatingWorkspaces=false;
  const nativeProcesses=new Set();
  const isOwnerMatch=(item,{sessionKey:scopeSession=null,convId:scopeConvId=null}={})=>{
    const hasExplicitConv=Boolean(scopeConvId&&scopeConvId!=='root');
    const hasExplicitSess=Boolean(scopeSession&&scopeSession!=='default');
    if(!hasExplicitConv&&!hasExplicitSess)return true;
    if(hasExplicitConv&&item.originConvId&&item.originConvId!=='root')return item.originConvId===scopeConvId;
    if(hasExplicitSess&&item.sessionKey&&item.sessionKey!=='default')return item.sessionKey===scopeSession;
    return true;
  };
  const liveNativeProcesses=(scopeRoot=null,scopeOpts={})=>[...nativeProcesses].filter(fn=>(!scopeRoot||!fn.root||fn.root===scopeRoot)&&isOwnerMatch(fn,scopeOpts));
  const nativeJobs=new Map();let nativeJobTail=Promise.resolve(),checkpointTail=Promise.resolve(),registryTail=Promise.resolve();
  const liveNativeJobs=(scopeRoot=null,scopeOpts={})=>[...nativeJobs.values()].filter(job=>job.status==='running'&&(!scopeRoot||job.root===scopeRoot)&&isOwnerMatch(job,scopeOpts));
  const persistRegistry=(nextWorkspaces=workspaces,nextSelected=activeWorkspace,nextActiveList=activeWorkspaces,nextName=serverName)=>{
    const pending=registryTail.catch(()=>{}).then(()=>writeState('.agents/workspaces.json',JSON.stringify({
      serverName:nextName,
      workspaces:nextWorkspaces,
      activeWorkspace:nextSelected,
      activeWorkspaces:nextActiveList,
      systemWorkspaces:['mcp','dsh']
    },null,2)+'\n'));
    registryTail=pending;return pending;
  };
  let redact=redactor([currentSecret]);
  const memories=new Map();
  const getMemory=async(targetRoot=root)=>{
    if(!memories.has(targetRoot))memories.set(targetRoot,createMemoryEngine({root:targetRoot,writeState,redact,safePath:jailedPath}));
    return memories.get(targetRoot);
  };
  let memory=await getMemory(root);
  let memoryBrief=await memory.buildBrief();
  const streamId=randomUUID(),startedAt=now(),activity=[],listeners=new Set(),followUps=new Map(),overdueNotified=new Set();
  const runningCalls=new Map(),activeActivityStreams=new Set(),pendingApprovals=new Map(),sessionTouchedFiles=new Map();
  const jevTouchKey=(wsRoot,sessionKey='default')=>`${wsRoot}::${sessionKey||'default'}`;
  const recordTouchedForJev=(wsRoot,relPaths=[],sessionKey='default')=>{
    if(!wsRoot||!Array.isArray(relPaths))return;
    const key=jevTouchKey(wsRoot,sessionKey);
    let set=sessionTouchedFiles.get(key);
    if(!set){
      if(sessionTouchedFiles.size>=128)sessionTouchedFiles.delete(sessionTouchedFiles.keys().next().value);
      set=new Set();
      sessionTouchedFiles.set(key,set);
    }
    for(const p of relPaths){
      if(typeof p==='string'&&p.trim()&&classifyWorkspaceTarget(p,wsRoot).gated)set.add(p.replaceAll('\\','/'));
    }
  };
  const isJevGateEnforced=wsRoot=>{
    if(jevGate==='off')return false;
    if(jevGate==='enforce')return true;
    return !isEphemeralTestRoot(wsRoot);
  };
  let sequence=0,sessionContextBytes=0,followUpTail=Promise.resolve();
  const sessionContextByBucket=new Map();
  const resolveContextBucketKey=(convId='',sessKey='default')=>{
    const c=String(convId||'').trim();
    if(c&&c!=='root'&&c!=='url-scoped')return `conv:${c}`;
    const s=String(sessKey||'default').trim()||'default';
    return `sess:${s}`;
  };
  const getContextBucketBytes=key=>sessionContextByBucket.get(key)||0;
  const setContextBucketBytes=(key,val)=>{
    const cleanVal=Math.max(0,Number(val)||0);
    if(!sessionContextByBucket.has(key)&&sessionContextByBucket.size>=256){
      const oldest=sessionContextByBucket.keys().next().value;
      if(oldest!==undefined)sessionContextByBucket.delete(oldest);
    }
    sessionContextByBucket.set(key,cleanVal);
    sessionContextBytes=cleanVal;
    return cleanVal;
  };
  let lastToolAdmittedAt=0,lastToolCompletedAt=0,lastCompletedTool='',lastToolWorkspace='',lastToolConvId='';
  let browserCleanseSeq=0,browserCleanseAggressive=false,browserCleanseRequestedAt=0;
  function requestBrowserCleanse({aggressive=true}={}){
    browserCleanseSeq++;
    browserCleanseAggressive=Boolean(aggressive);
    browserCleanseRequestedAt=now();
    publish('browser_cleanse_requested',{cleanseSeq:browserCleanseSeq,aggressive:browserCleanseAggressive});
    return {ok:true,cleanseSeq:browserCleanseSeq,aggressive:browserCleanseAggressive,requestedAt:browserCleanseRequestedAt};
  }
  const getBrowserCleanseState=()=>({seq:browserCleanseSeq,aggressive:browserCleanseAggressive,requestedAt:browserCleanseRequestedAt});
  const autopilotTabs=new Map();
  const mcpSessionIdentity=new Map();
  function pruneAutopilotTabs(){
    const cutoff=now()-300000;
    for(const [k,v] of autopilotTabs){if(!v||(v.seenAt??0)<cutoff)autopilotTabs.delete(k);}
    while(autopilotTabs.size>64){const first=autopilotTabs.keys().next().value;if(first===undefined)break;autopilotTabs.delete(first);}
  }
  function tabMatchesServerConnector(t){
    if(!t?.connectors)return true;
    const myConn=String(serverName||'').trim().toLowerCase();
    if(!myConn)return true;
    const list=String(t.connectors).split(/[+,;|]/).map(s=>s.trim().toLowerCase()).filter(Boolean);
    return !list.length||list.includes(myConn);
  }
  function resolveOriginConvId(targetWs=''){
    pruneAutopilotTabs();
    const tNow=now();
    const wsNorm=String(targetWs||'').trim().toLowerCase();
    const connTabs=[...autopilotTabs.values()].filter(t=>t.convId&&t.convId!=='root'&&tabMatchesServerConnector(t));
    const recentGen=connTabs.filter(t=>t.generating&&(tNow-(t.seenAt??0))<=45000);
    if(wsNorm&&wsNorm!=='mcp'&&wsNorm!=='custom'){
      const exactGen=[...new Set(recentGen.filter(t=>t.workspace&&t.workspace.toLowerCase()===wsNorm).map(t=>t.convId))];
      if(exactGen.length===1)return exactGen[0];
      const recentWs=[...new Set(connTabs.filter(t=>(tNow-(t.seenAt??0))<=90000&&t.workspace&&t.workspace.toLowerCase()===wsNorm).map(t=>t.convId))];
      return recentWs.length===1?recentWs[0]:'';
    }
    const neutralGen=recentGen.filter(t=>{
      const tw=String(t.workspace||'').trim().toLowerCase();
      return !tw||tw==='mcp'||tw==='custom'||(wsNorm&&tw===wsNorm);
    });
    const uniqGen=[...new Set(neutralGen.map(t=>t.convId))];
    if(uniqGen.length===1)return uniqGen[0];
    // Fallback when tool admission raced ahead of the 2.5s gen=1 poll: bind only if there is a single recent neutral tab for this connector
    const recentNeutral=connTabs.filter(t=>{
      if((tNow-(t.seenAt??0))>60000)return false;
      const tw=String(t.workspace||'').trim().toLowerCase();
      return !tw||tw==='mcp'||tw==='custom'||(wsNorm&&tw===wsNorm);
    });
    const uniqRecent=[...new Set(recentNeutral.map(t=>t.convId))];
    return uniqRecent.length===1&&connTabs.filter(t=>(tNow-(t.seenAt??0))<=60000).length===1?uniqRecent[0]:'';
  }
  function resolveOriginTabContext(targetWs=''){
    pruneAutopilotTabs();
    const convId=resolveOriginConvId(targetWs);
    const allTabs=[...autopilotTabs.values()].sort((a,b)=>(b.seenAt??0)-(a.seenAt??0));
    const matched=convId?allTabs.find(t=>t.convId===convId):allTabs.find(t=>t.convId&&t.convId!=='root'&&(now()-(t.seenAt??0))<=90000)||allTabs[0]||null;
    const rawUrl=matched?.tabUrl||'';
    const acctMatch=rawUrl.match(/^https:\/\/gemini\.google\.com(\/u\/\d+)\//i);
    const connList=matched?.connectors?String(matched.connectors).split(/[+,;|]/).map(s=>s.trim()).filter(Boolean):[];
    return {
      convId:convId||(matched?.convId&&matched.convId!=='root'?matched.convId:''),
      conversationUrl:rawUrl,
      accountPrefix:acctMatch?acctMatch[1]:'',
      connectors:connList
    };
  }
  const followUpFile=await jailedPath(registryRoot,'.agents/remote-follow-ups.jsonl');
  try{
    const saved=await fs.readFile(followUpFile,'utf8');
    const lines=saved.split('\n');
    for(let index=0;index<lines.length;index++){
      const line=lines[index];if(!line)continue;
      let item;
      try{item=JSON.parse(line);}catch(error){
        // Only a torn final append from older versions is recoverable; complete corruption fails closed.
        if(index===lines.length-1&&!saved.endsWith('\n'))break;
        throw error;
      }
      if(typeof item.id!=='string'||typeof item.root!=='string'||!path.isAbsolute(item.root)||!['active','completed','blocked','cancelled'].includes(item.status)||!Number.isFinite(item.dueAt))throw Error('Invalid follow-up journal');
      followUps.set(item.root,item);
    }
  }catch(error){if(error.code!=='ENOENT')throw error;}
  function publish(type,details={}){
    const event=redact({time:new Date(now()).toISOString(),type,root,workspace:activeWorkspace,...details,id:++sequence});
    if(typeof event.error==='string')event.error=event.error.slice(0,4000);
    if(typeof event.tool==='string')event.tool=event.tool.slice(0,128);
    activity.push(event);if(activity.length>500)activity.shift();
    for(const listener of [...listeners])try{listener(event);}catch{}
  }
  // Expire only after the reporting deadline, preserving explicit reasoning extensions and active background execution.
  const hasActiveBackgroundWork=targetRoot=>liveNativeJobs().some(j=>j.root===targetRoot)||[...tasks.values()].some(t=>t.status==='running'&&targetRoot===root);
  const staleFollowUp=item=>item.status==='active'&&!hasActiveBackgroundWork(item.root)&&now()>item.dueAt+1800000;
  async function expireFollowUps(){
    const expired=[...followUps.values()].filter(staleFollowUp).map(item=>({...item,status:'cancelled',summary:item.summary+' (expired after 30 minutes overdue)',nextStep:'',updatedAt:now()}));
    if(!expired.length)return;
    const next=new Map(followUps);
    for(const item of expired)next.set(item.root,item);
    await writeState('.agents/remote-follow-ups.jsonl',[...next.values()].map(item=>JSON.stringify(item)).join('\n')+'\n');
    for(const item of expired){
      followUps.set(item.root,item);overdueNotified.delete(item.id);
      publish('follow_up_reported',{root:item.root,workspace:item.workspace,followUpId:item.id,summary:item.summary,status:item.status});
    }
  }
  await expireFollowUps();
  function checkFollowUps(){
    if([...followUps.values()].some(staleFollowUp))void updateFollowUp(()=>{}).catch(error=>console.error('[FOLLOW-UP EXPIRY ERROR]',redact(String(error.message))));
    for(const item of followUps.values())if(item.status==='active'&&!staleFollowUp(item)&&now()>=item.dueAt&&!overdueNotified.has(item.id)){
      overdueNotified.add(item.id);
      publish('follow_up_due',{root:item.root,workspace:item.workspace,followUpId:item.id,summary:followUpPolicy==='strict'?'Progress report overdue. Call task_follow_up before further work.':'Progress reminder overdue; reasoning and workspace work may continue.'});
    }
  }
  function getFollowUps({activeOnly=false}={}){
    checkFollowUps();
    const mapped=[...followUps.values()].map(item=>({...item,policy:followUpPolicy,intervalMs:followUpIntervalMs,status:staleFollowUp(item)?'cancelled':item.status==='active'&&now()>=item.dueAt?'overdue':item.status}));
    return redact(activeOnly?mapped.filter(item=>['active','overdue','blocked'].includes(item.status)):mapped);
  }
  function withFollowUp(result,callRoot,{created=false,structured=false}={}){
    const followUp=getFollowUps().find(item=>item.root===callRoot&&['active','overdue'].includes(item.status));
    if(!followUp)return result;
    const wrapped={...result,_meta:{...result._meta,followUp}};
    if(structured||(!created&&now()<followUp.dueAt-30000))return wrapped;
    const notice=`FOLLOW_UP_REQUIRED ${JSON.stringify({followUpId:followUp.id,status:followUp.status,policy:followUpPolicy,dueAt:new Date(followUp.dueAt).toISOString(),nextAction:'Report progress with nextStep; nextReportInMs reserves reasoning time. Poll jobs until terminal; report completed with verification and tell the user.'})}`;
    // Gemini Web keeps only the last text block. Preserve all text in one block.
    const blocks=result.content??[],texts=blocks.filter(block=>block.type==='text'&&typeof block.text==='string');
    const combined=[...texts.map(block=>block.text),notice].join('\n\n---\n');
    let inserted=false;
    const content=blocks.flatMap(block=>{
      if(block.type!=='text'||typeof block.text!=='string')return [block];
      if(inserted)return [];
      inserted=true;return [{...block,text:combined}];
    });
    if(!inserted)content.push({type:'text',text:notice});
    return {...wrapped,content};
  }
  const conversationPlannerTopics=new Map();
  function withSmartPlannerSuggestion(result,{name='',args={},callRoot='',workspace='',conversationId='',account='',sessionId='',structured=false}={}){
    if(structured||!result||name==='harness_skills')return result;
    const convKey=`${account||''}|${conversationId||sessionId||'default'}|${workspace||'mcp'}`;
    const snap=getSessionSkillSnapshot(sessionId);
    const priorSkills=[...new Set([...(snap.activeSkills||[]).map(s=>s.name),...(snap.modulatedWorkingSet||[])])];
    const effRoot=callRoot||registryRoot;
    const contextHint=effRoot?readWorkspaceModulationContext(effRoot):'';
    const outcomePriors=effRoot?computeWorkspaceSkillOutcomePriors(effRoot):null;
    const suggestion=evaluateSmartPlannerSuggestion({
      workspace:workspace||(effRoot?path.basename(path.resolve(effRoot)):''),
      toolName:name,
      toolArgs:args,
      contextHint,
      outcomePriors,
      activeSkills:priorSkills
    });
    const modState=modulateSessionSkills({
      sessionId,
      recommended:suggestion.recommended,
      promotedGates:suggestion.promotedGates,
      phase:suggestion.phase,
      maxFocal:suggestion.maxFocal
    });
    if(effRoot){
      recordSkillModulationOutcome(effRoot,{activeSkills:modState.workingSet,ok:!result?.isError});
    }
    const enriched={
      ...suggestion,
      modulatedWorkingSet:modState.workingSet,
      autoActivated:modState.autoActivated,
      autoEvicted:modState.autoEvicted,
      ...(Object.keys(modState.activeDirectives||{}).length?{activeDirectives:modState.activeDirectives}:{})
    };
    const prevRec=conversationPlannerTopics.get(convKey);
    const sig=suggestion.topicSignature||'baseline';
    const prevPromoted=prevRec?.promoted||[];
    const hasNewPromotion=(suggestion.promotedGates||[]).some(g=>!prevPromoted.includes(g));
    const shouldEmit=!prevRec
      ?(suggestion.recommended.length>0||(suggestion.promotedGates||[]).length>0)
      :((prevRec.sig!==sig&&suggestion.deltaToActivate.length>0&&sig!=='baseline')||hasNewPromotion);
    if(!shouldEmit)return result;
    if(conversationPlannerTopics.size>=512){
      const oldestKey=conversationPlannerTopics.keys().next().value;
      if(oldestKey!==undefined)conversationPlannerTopics.delete(oldestKey);
    }
    conversationPlannerTopics.set(convKey,{sig,phase:suggestion.phase,promoted:suggestion.promotedGates||[],ts:now()});
    const blocks=result.content??[];
    const firstTextIdx=blocks.findIndex(b=>b?.type==='text'&&typeof b.text==='string');
    if(firstTextIdx>=0){
      const rawTxt=blocks[firstTextIdx].text;
      const trimmed=rawTxt.trim();
      if(trimmed.startsWith('{')&&trimmed.endsWith('}')){
        try{
          const parsed=JSON.parse(rawTxt);
          if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed)&&parsed.smart_planner===undefined&&!parsed.offloadedToLocalCache){
            parsed.smart_planner=(name==='batch_action'&&args?.compactResponse!==false)
              ?{phase:enriched.phase,recommended:enriched.recommended,promotedGates:enriched.promotedGates,deferredGates:enriched.deferredGates,deltaToActivate:enriched.deltaToActivate,...(enriched.activateMcp?{activateMcp:enriched.activateMcp}:{}),...(enriched.activateCloud?{activateCloud:enriched.activateCloud}:{})}
              :enriched;
            const nextBlocks=blocks.map((b,i)=>i===firstTextIdx?{...b,text:JSON.stringify(parsed)}:b);
            return {...result,_meta:{...result._meta,smartPlanner:enriched},content:nextBlocks};
          }
        }catch{}
      }
    }
    return {...result,_meta:{...result._meta,smartPlanner:enriched}};
  }
  function withSessionNotices(result,{conversationId='',workspace='',sessionId='',structured=false}={}){
    if(structured)return result;
    const notes=consumePendingNotices(registryRoot,{conversationId,workspace,sessionId});
    if(!notes.length)return result;
    const banner=formatPendingNoticesBanner(notes);
    if(!banner)return result;
    const blocks=result.content??[],texts=blocks.filter(b=>b.type==='text'&&typeof b.text==='string');
    const combined=[...texts.map(b=>b.text),banner].join('\n\n---\n');
    let inserted=false;
    const content=blocks.flatMap(b=>{
      if(b.type!=='text'||typeof b.text!=='string')return [b];
      if(inserted)return [];
      inserted=true;return [{...b,text:combined}];
    });
    if(!inserted)content.push({type:'text',text:banner});
    return {...result,content};
  }
  function subscribeActivity(listener){listeners.add(listener);return ()=>listeners.delete(listener);}
  function getActivity({cursor=0,streamId:previousStream,limit=200}={}){
    if(!Number.isSafeInteger(cursor)||cursor<0||!Number.isInteger(limit)||limit<1||limit>200)throw Error('Invalid activity cursor or limit');
    const followUps=getFollowUps();
    const reset=Boolean(previousStream&&previousStream!==streamId)||cursor>sequence||cursor<(activity[0]?.id??1)-1;
    const events=activity.filter(event=>event.id>(reset?0:cursor)).slice(0,limit);
    const next=events.at(-1)?.id??(reset?sequence:cursor);
    return redact({streamId,events,cursor:next,hasMore:next<sequence,reset,followUps});
  }
  async function streamActivity(args,signal){
    if(signal?.aborted||closing)throw Error('Activity wait aborted');
    const snapshot=getActivity(args);
    if(snapshot.events.length||snapshot.reset||!args.waitMs)return snapshot;
    if(signal?.aborted||closing)throw Error('Activity wait aborted');
    await new Promise((resolve,reject)=>{
      let timer;
      const done=error=>{clearTimeout(timer);unsubscribe();signal?.removeEventListener('abort',abort);approvalController.signal.removeEventListener('abort',abort);error?reject(error):resolve();};
      const abort=()=>done(Error('Activity wait aborted'));
      const unsubscribe=subscribeActivity(()=>done());
      timer=setTimeout(()=>done(),args.waitMs);
      signal?.addEventListener('abort',abort,{once:true});
      approvalController.signal.addEventListener('abort',abort,{once:true});
    });
    return getActivity(args);
  }
  function updateFollowUp(change){
    const pending=followUpTail.catch(()=>{}).then(async()=>{
      await expireFollowUps();
      const item=await change();if(!item)return;
      const clean=redact(item);
      await jailedPath(registryRoot,'.agents/remote-follow-ups.jsonl');
      await writeState('.agents/remote-follow-ups.jsonl',[...new Map([...followUps,[clean.root,clean]]).values()].map(item=>JSON.stringify(item)).join('\n')+'\n');
      followUps.set(clean.root,clean);overdueNotified.delete(clean.id);
      publish(clean.status==='active'?'follow_up_required':'follow_up_reported',{root:clean.root,workspace:clean.workspace,followUpId:clean.id,summary:clean.summary,status:clean.status,nextStep:clean.nextStep,verification:clean.verification});
      return clean;
    });
    followUpTail=pending;return pending;
  }
  async function dismissFollowUp(followUpId){
    return updateFollowUp(async()=>{
      const item=[...followUps.values()].find(f=>f.id===followUpId);
      if(!item)return null;
      return {...item,status:'completed',summary:item.summary+' (dismissed)',verification:'Dismissed from dashboard',updatedAt:now()};
    });
  }
  const observationTools=new Set(['activity_stream','task_follow_up','task_checkpoint','native_job_status','native_job_cancel','dsh_task_status','dsh_task_cancel','job_output','job_list','job_kill','list_workspaces','workspace_bootstrap','select_workspace','code_search','code_def','file_outline','read_symbol','git_ops','list_dir','read_file','read_files','read','read_image','glob','grep','lsp','computer_mcp_xerj','computer_mcp_verify','computer_mcp_mesh','check_syntax','harness_skills']);
  const jobRecord=job=>Object.fromEntries(Object.entries(job).filter(([key])=>!['finished','controller'].includes(key)));
  async function persistNativeJobs(){
    const ordered=[...nativeJobs.values()];
    const running=ordered.filter(j=>j.status==='running');
    const terminal=ordered.filter(j=>j.status!=='running').slice(-Math.max(0,104-running.length));
    const bounded=[...terminal,...running].slice(-104).map(jobRecord);
    const pending=nativeJobTail.catch(()=>{}).then(()=>writeState('.agents/remote-native-jobs.json',JSON.stringify(redact(bounded))+'\n'));
    nativeJobTail=pending;return pending;
  }
  try{
    const saved=JSON.parse(await fs.readFile(await jailedPath(registryRoot,'.agents/remote-native-jobs.json'),'utf8'));
    if(!Array.isArray(saved)||saved.length>104)throw Error('Invalid native job state');
    for(const job of saved){
      if(!job||typeof job.jobId!=='string'||!['running','completed','failed','cancelled','interrupted'].includes(job.status))throw Error('Invalid native job state');
      if(job.status==='running'){job.status='interrupted';job.error='Bridge restarted; inspect artifacts and checkpoint before retrying';}
      nativeJobs.set(job.jobId,job);
    }
    await persistNativeJobs();
  }catch(error){if(error.code!=='ENOENT')throw error;}
  const followUpTimer=setInterval(checkFollowUps,1000);followUpTimer.unref();
  let harnessPromise,harnessError,harnessInstance,harnessRetryAt=0,cachedHarnessTools;
  const resolvedHomePath=home?path.resolve((!fsSync.existsSync(home)&&/^deepseek[_-]harness$/i.test(path.basename(home))&&resolveDshSourceHome(home))||home):null;
  if(resolvedHomePath&&fsSync.existsSync(resolvedHomePath)){
    try{
      const dshCacheFile=await jailedPath(registryRoot,'.agents/dsh-tools-cache.json');
      const parsedDshCache=JSON.parse(await fs.readFile(dshCacheFile,'utf8'));
      if((parsedDshCache?.home===resolvedHomePath||(/^deepseek[_-]harness/i.test(path.basename(parsedDshCache?.home||''))&&/^deepseek[_-]harness/i.test(path.basename(resolvedHomePath))))&&Array.isArray(parsedDshCache.tools)&&parsedDshCache.tools.length>0){
        cachedHarnessTools=parsedDshCache.tools;
      }
    }catch{}
  }
  const harness=async()=>{
    const previous=await harnessPromise;
    if(previous&&!previous.closed)return previous;
    if(previous?.closed)harnessPromise=undefined;
    if(closing||Date.now()<harnessRetryAt)return null;
    // Share startup, but never replay a failed tool: it may already have had side effects.
    return harnessPromise??=(import('./harness.mjs').then(({startHarness})=>startHarness({root,home:resolvedHomePath||home,approve})).then(value=>{harnessError=undefined;harnessInstance=value;cachedHarnessTools=value.tools;if(resolvedHomePath&&Array.isArray(value.tools)){void writeState('.agents/dsh-tools-cache.json',JSON.stringify({home:resolvedHomePath,updatedAt:now(),tools:value.tools})+'\n').catch(()=>{});}return value;}).catch(error=>{harnessInstance=undefined;harnessError=redact(String(error.message));harnessRetryAt=Date.now()+5000;return null;}).finally(()=>{void harnessPromise?.then(value=>{if(!value||value.closed)harnessPromise=undefined;});}));
  };
  const agentEnabled=process.env.BRIDGE_ENABLE_DSH_AGENT==='1';
  const economizerByRoot=new Map(),sessionPeerProgressSig=new Map(),sessionHandoffWarnBucket=new Map(),sessionVisualGateMap=new Map(),secretEgressGuard=createSecretEgressGuard();
  const getEconomizer=wsRoot=>{
    const key=path.resolve(wsRoot||root);
    let inst=economizerByRoot.get(key);
    if(!inst){inst=createTokenEconomizer({root:key});economizerByRoot.set(key,inst);}
    return inst;
  };
  const episodeHarvester=createEpisodeHarvester({recordFixFn:recordFix,onFixHarvested:wsRoot=>{void getEconomizer(wsRoot).maybeAutoClusterInstincts({ledgerRoot:wsRoot||root,skillsRoot:root}).catch(()=>{});}});
  let cachedDynamicBaseKey='',cachedDynamicBaseTools=null;
  async function getTools({profile='cloud',includePruned=false,nowMs=Date.now()}={}){
    const availableProjects=Object.keys(workspaces).join(', ');
    const baseCacheKey=`${agentEnabled?'1':'0'}|${availableProjects}`;
    let dynamicBase=cachedDynamicBaseKey===baseCacheKey?cachedDynamicBaseTools:null;
    if(!dynamicBase){
      const legacy=tools.filter(t=>!t.name.startsWith('dsh_task_')||agentEnabled);
      dynamicBase=legacy.map(t=>{
        if(t.name==='select_workspace'){
          return {
            ...t,
            description:describeTool(`Select a registered project for subsequent file, search, plan and Docker tools. Available projects: ${availableProjects}`)
          };
        }
        // Some cloud hosts ignore initialize.instructions; keep budget guidance discoverable.
        return ['read_file','read_files','batch_action'].includes(t.name)?{...t,description:t.description+'\n\nTOOL BUDGET AWARENESS: Batch reads and edits; inspect truncation. Earlier writes remain on test failure; verify exitCode/timedOut and poll background jobs.'}:t;
      }).map(cloudTool);
      cachedDynamicBaseKey=baseCacheKey;
      cachedDynamicBaseTools=dynamicBase;
    }
    const CORE_CLOUD_FAST_TOOLS=new Set(['batch_action','read_files','workspace_bootstrap','harness_skills','dsh_exec','dsh_ptc','subagent_exec','native_job_status','verify_artifact']);
    const CORE_SLIM_TOOLS=new Set(['batch_action','read_files','workspace_bootstrap','harness_skills','dsh_exec','dsh_ptc','native_job_status','task_follow_up','task_checkpoint']);
    const CODE_MODE_PROFILE_TOOLS=new Set(['workspace_bootstrap','dsh_ptc','read_file','native_job_status','task_scheduler']);
    const formatProfile=list=>{
      if(profile==='freehand')return list.filter(t=>FREEHAND_PROFILE_TOOLS.has(t.name)).map(t=>({...t,description:stripCloudFooter(t.description)}));
      if(profile==='code_mode')return list.filter(t=>CODE_MODE_PROFILE_TOOLS.has(t.name)).map(t=>({...t,description:stripCloudFooter(t.description)}));
      if(profile==='ide')return getEconomizer(root).filterTools(list.map(t=>({...t,description:stripCloudFooter(t.description)})),{includePruned,nowMs});
      if(profile==='slim'||profile==='cloud_fast'){
        const coreSet=profile==='slim'?CORE_SLIM_TOOLS:CORE_CLOUD_FAST_TOOLS;
        const econ=getEconomizer(root);
        const econState=econ.getStatus?econ.getStatus({currentTools:list}):null;
        const restored=new Set(Array.isArray(econState?.toolPruner?.restoredPinnedTools)?econState.toolPruner.restoredPinnedTools:(Array.isArray(econState?.restoredTools)?econState.restoredTools:[]));
        const fastList=includePruned?list:list.filter(t=>coreSet.has(t.name)||restored.has(t.name));
        return fastList.map(t=>t.name==='batch_action'?slimCloudFastBatchSchema(t):{...t,description:stripCloudFooter(t.description)});
      }
      return getEconomizer(root).filterTools(list,{includePruned,nowMs});
    };
    if(!home)return formatProfile(dynamicBase);
    const h=cachedHarnessTools?(harnessInstance&&!harnessInstance.closed?harnessInstance:{tools:cachedHarnessTools}):await harness();
    if(!h)return formatProfile(dynamicBase);
    const combined=[...dynamicBase,...h.tools.map(t=>{
      const isRead=['read','read_image','list_dir','glob','grep','job_output','job_list','lsp','computer_mcp_xerj','computer_mcp_verify','computer_mcp_mesh'].includes(t.name);
      const isWrite=['write','edit'].includes(t.name);
      const annotations=isRead?readAnno:isWrite?writeAnno:cmdAnno;
      return {
        name:t.name==='bash'?'run_command':t.name,
        description:describeTool(t.description+' Workspace files are relative to WORKSPACE_ROOT; shell runs only in Linux Docker at /workspace. Writes, commands and browser access require local owner approval. network:true requires a separate one-command approval.'),
        inputSchema:{...t.parameters,properties:{...(t.parameters?.properties??{}),workspace:workspaceSchema,...(t.name==='bash'?{network:{type:'boolean'}}:{})}},
        annotations
      };
    }).filter(t=>!dynamicBase.some(l=>l.name===t.name)).map(cloudTool)];
    return formatProfile(combined);
  }
  const active=new Set();
  let auditTail=Promise.resolve();
  const approvalController=new AbortController();
  const xerjProviders=new Map();
  const getXerjProvider=(workspaceRoot=root)=>{
    if(!xerjProviders.has(workspaceRoot))xerjProviders.set(workspaceRoot,createXerjProvider({root:workspaceRoot}));
    return xerjProviders.get(workspaceRoot);
  };
  const getPendingApprovals=()=>redact([...pendingApprovals.values()].map(({item})=>({...item,remainingMs:Math.max(0,item.expiresAt-now())})));
  const resolveApproval=(approvalId,approved)=>{
    const entry=pendingApprovals.get(approvalId);
    if(!entry)return null;
    pendingApprovals.delete(approvalId);
    entry.resolve(Boolean(approved));
    publish('approval_resolved',{root,workspace:activeWorkspace,approvalId,approved:Boolean(approved),summary:`Approval ${approved?'granted':'denied'} via dashboard`});
    return redact({...entry.item,status:approved?'approved':'denied',resolvedAt:now()});
  };
  const approve=(message,signal=approvalController.signal,{forceManual=false}={})=>approveSafely(msg=>{
    const policy=forceManual?'manual':approvalPolicy;
    if(policy==='auto')return Promise.resolve(true);
    const isNetworkPrompt=/^(?:DSH action\b|NETWORK ACCESS\b)/i.test(message)&&/NETWORK ACCESS|"network"\s*:\s*true/i.test(message);
    const isDshRead=/^DSH action\s*\{"tool":"(?:read|read_file|read_image|list_dir|glob|grep|job_output|job_list|lsp|computer_mcp_xerj|computer_mcp_verify|computer_mcp_mesh)"/.test(message);
    if(!isNetworkPrompt){
      if(policy==='read_auto'&&(isDshRead||message.startsWith('List directory')||message.startsWith('Read file')||message.startsWith('Coordination sync')||message.startsWith('workspace_bootstrap')||message.startsWith('code_')||message.startsWith('file_outline')||message.startsWith('read_symbol')||message.startsWith('git_ops')||message.startsWith('check_syntax')||message.startsWith('harness_skills')||message.startsWith('snapshot_manager read')))return Promise.resolve(true);
    }
    const reqId=randomUUID();
    const item={id:reqId,message:redact(String(msg)).slice(0,2000),workspace:activeWorkspace,createdAt:now(),expiresAt:now()+approvalTimeout};
    let resolveWeb;
    const webPromise=new Promise(res=>{resolveWeb=res;});
    pendingApprovals.set(reqId,{item,resolve:resolveWeb});
    if(process.env.BRIDGE_APPROVAL_PHONE_ALERT==='1'||(process.env.BRIDGE_APPROVAL_PHONE_ALERT!=='0'&&!process.env.NODE_TEST_CONTEXT)){
      void pushPhoneAlert({title:'Approval Needed · Computer MCP',message:`[${activeWorkspace}] ${item.message.slice(0,220)}`,targets:['s22','note']}).catch(()=>{});
    }
    return Promise.race([webPromise,Promise.resolve().then(()=>approval(msg,approvalTimeout,signal))]).finally(()=>{pendingApprovals.delete(reqId);});
  },message,approvalTimeout,signal);
  async function rotateJsonlIfNeeded(filePath,maxBytes=16*1024*1024){
    try{
      const st=await fs.lstat(filePath);
      if(st.isFile()&&!st.isSymbolicLink()&&st.size>=maxBytes){
        const rotated=`${filePath}.${Date.now()}.1`;
        await fs.rename(filePath,rotated);
        const dir=path.dirname(filePath),base=path.basename(filePath);
        const old=(await fs.readdir(dir)).filter(n=>n.startsWith(base+'.')&&n.endsWith('.1')).sort();
        while(old.length>2){const rmTarget=old.shift();await fs.rm(path.join(dir,rmTarget),{force:true});}
      }
    }catch{}
  }
  const verifiedAuditTargets=new Set();
  const auditRotateCounts=new Map();
  async function record(entry,auditRoot=root,auditFile=audit){
    if(inFlight>4)await new Promise(r=>setImmediate(r));
    auditTail=auditTail.catch(()=>{}).then(async()=>{
      const targetKey=`${path.resolve(auditRoot)}::${path.resolve(auditFile)}`;
      if(!verifiedAuditTargets.has(targetKey)){
        await jailedPath(auditRoot,'.agents/remote-audit.jsonl');
        verifiedAuditTargets.add(targetKey);
      }
      const nextCnt=(auditRotateCounts.get(auditFile)||0)+1;
      auditRotateCounts.set(auditFile,nextCnt);
      if(nextCnt===1||nextCnt%32===0)await rotateJsonlIfNeeded(auditFile);
      await fs.appendFile(auditFile,JSON.stringify(redact(entry))+'\n');
    });
    await auditTail;
    // Observing the feed must not generate more feed events and keep long-polls awake.
    if(entry.tool!=='activity_stream')publish('tool_'+entry.phase,{...entry,callId:entry.id,time:new Date(now()).toISOString()});
  }
  const ENOENT_COALESCE_WINDOW_MS=60_000;
  const ENOENT_CACHE_MAX=256;
  const enoentAuditCache=new Map();
  const normalizeEnoentKey=(targetRoot,rawPath)=>{
    let normRoot=path.resolve(String(targetRoot||root));
    let normPath=String(rawPath).replaceAll('\\','/').replace(/\/+/g,'/').replace(/^(?:\.\/)+/,'').replace(/\/\.\//g,'/');
    if(process.platform==='win32'){
      normRoot=normRoot.toLowerCase();
      normPath=normPath.toLowerCase();
    }
    return `${normRoot}::read_file::${normPath}`;
  };
  const flushEnoentCacheEntry=cacheEntry=>{
    if(!cacheEntry||cacheEntry.suppressedCount<=0)return Promise.resolve();
    return record({
      id:randomUUID(),
      time:new Date(now()).toISOString(),
      tool:'read_file',
      workspace:cacheEntry.workspace,
      root:cacheEntry.auditRoot,
      arguments:cacheEntry.arguments,
      ok:false,
      phase:'completion',
      error:cacheEntry.lastError,
      coalesced:true,
      suppressedCount:cacheEntry.suppressedCount,
      windowStart:new Date(cacheEntry.firstSeenAt).toISOString(),
      windowEnd:new Date(cacheEntry.lastSeenAt).toISOString(),
      summary:`Coalesced ${cacheEntry.suppressedCount} repeated read_file ENOENT error(s) for ${cacheEntry.rawPath} within 60s`
    },cacheEntry.auditRoot,cacheEntry.auditFile);
  };
  const flushEnoentKey=async(key,{onlyIfExpired=false}={})=>{
    const cached=enoentAuditCache.get(key);
    if(!cached)return false;
    if(onlyIfExpired&&now()<cached.expiresAt)return false;
    enoentAuditCache.delete(key);
    await flushEnoentCacheEntry(cached);
    return true;
  };
  const flushExpiredEnoentAuditEntries=async(rootFilter=null)=>{
    const ts=now();
    const toFlush=[];
    for(const [k,v] of [...enoentAuditCache.entries()]){
      if(rootFilter!==null&&v.auditRoot!==rootFilter)continue;
      if(ts>=v.expiresAt){enoentAuditCache.delete(k);toFlush.push(v);}
    }
    if(toFlush.length)await Promise.all(toFlush.map(v=>flushEnoentCacheEntry(v)));
  };
  const flushAllEnoentAuditEntries=async(rootFilter=null)=>{
    const toFlush=[];
    for(const [k,v] of [...enoentAuditCache.entries()]){
      if(rootFilter!==null&&v.auditRoot!==rootFilter)continue;
      enoentAuditCache.delete(k);
      toFlush.push(v);
    }
    if(toFlush.length)await Promise.all(toFlush.map(v=>flushEnoentCacheEntry(v)));
  };
  const enoentSweepTimer=setInterval(()=>{if(!closing)void flushExpiredEnoentAuditEntries().catch(()=>{});},15000);
  enoentSweepTimer.unref?.();
  const validateCropBox=crop=>{
    if(!crop||typeof crop!=='object'||Array.isArray(crop))throw Error('Invalid crop box');
    for(const k of Object.keys(crop)){if(!['x','y','w','h','unit'].includes(k))throw Error('Invalid crop box property: '+k);}
    for(const k of ['x','y']){if(crop[k]!==undefined&&(typeof crop[k]!=='number'||!Number.isFinite(crop[k])||crop[k]<0))throw Error('Invalid crop coordinate: '+k);}
    for(const k of ['w','h']){if(crop[k]!==undefined&&(typeof crop[k]!=='number'||!Number.isFinite(crop[k])||crop[k]<=0))throw Error('Invalid crop dimension: '+k);}
    if(crop.unit!==undefined&&!['norm','px'].includes(crop.unit))throw Error('Invalid crop unit');
  };
  const workspaceStatus=()=>({
    workspaces:{...workspaces},
    readOnlyMounts:Object.values(mediaMounts),
    activeWorkspace,
    activeWorkspaces:[...activeWorkspaces],
    systemWorkspaces:['mcp','dsh'],
    root
  });
  const buildAgentInstructions=createAgentInstructionsBuilder({registryRoot,systemWorkspaces,getWorkspaces:()=>workspaces,getActiveWorkspaces:()=>activeWorkspaces,getActiveWorkspace:()=>activeWorkspace,getRoot:()=>root,getMemoryBrief:()=>memoryBrief});
  const readFiles=createBridgeBatchReader({jailedPath,approve,isClosing:()=>closing,batchReadLimits,getWorkspaces:getCombinedWorkspaces,getActiveWorkspace:()=>activeWorkspace,getRegistryRoot:()=>registryRoot,isReadOnlyMountName,mediaUrl,recordRecentMedia,buildMcpSafeImageBase64,studioViewUrl,buildRecentBundleStudioUrl,text});
  async function setWorkspaces(updates={},selected=activeWorkspace,admitted=false,options={}){
    if(closing||changingRoot||updatingWorkspaces)throw Error('Wait for active work');
    updatingWorkspaces=true;
    try{
      checkRegistry(updates);
      const nextRegistry={...workspaces};
      for(const [name,directory] of Object.entries(updates)){
        if(directory===null){
          if(systemWorkspaces.includes(name))throw Error('Cannot delete system workspace: '+name);
          delete nextRegistry[name];
          continue;
        }
        const resolved=await fs.realpath(directory);
        if(!(await fs.stat(resolved)).isDirectory())throw Error('Workspace must be a directory: '+name);
        nextRegistry[name]=resolved;
      }
      if(options.replace){
        for(const name of Object.keys(nextRegistry)){
          if(!systemWorkspaces.includes(name)&&!Object.hasOwn(updates,name)){
            delete nextRegistry[name];
          }
        }
      }
      const nextActiveWorkspaces=[...new Set((Array.isArray(options.activeWorkspaces)?options.activeWorkspaces:activeWorkspaces).filter(name=>isValidWorkspaceName(name)&&nextRegistry[name]))];
      if(selected){
        if(!nextRegistry[selected]||typeof nextRegistry[selected]!=='string')throw Error('Workspace is not configured: '+selected);
      }else{
        selected=nextActiveWorkspaces[0]||Object.keys(nextRegistry).find(k=>!systemWorkspaces.includes(k)&&nextRegistry[k])||Object.keys(nextRegistry)[0];
        if(!nextRegistry[selected])throw Error('Workspace is not configured: '+selected);
      }
      if(!nextActiveWorkspaces.includes(selected))nextActiveWorkspaces.unshift(selected);
      const next=await fs.realpath(nextRegistry[selected]);
      const nextStat=await fs.lstat(next);
      if(!nextStat.isDirectory()||nextStat.isSymbolicLink())throw Error('Workspace must be a directory');
      const rootChanged=next!==root;
      const mutatedWorkspaces=new Set();
      for(const [name,oldDir] of Object.entries(workspaces)){
        if(nextRegistry[name]!==oldDir)mutatedWorkspaces.add(name);
      }
      const activeCallOnMutated=[...runningCalls.values()].some(c=>mutatedWorkspaces.has(c.workspace));
      const activeJobOnMutated=liveNativeJobs().some(j=>mutatedWorkspaces.has(j.workspace)||[...mutatedWorkspaces].some(w=>workspaces[w]&&workspaces[w]===j.root));
      const activeTaskOnMutated=[...tasks.values()].some(t=>t.status==='running')&&(rootChanged||mutatedWorkspaces.has(activeWorkspace));
      if(rootChanged||activeCallOnMutated||activeJobOnMutated||activeTaskOnMutated){
        const activeWorkCount=Math.max(0,inFlight-activeActivityStreams.size);
        if(activeWorkCount>(admitted?1:0)||nativeProcesses.size||liveNativeJobs().length||[...tasks.values()].some(t=>t.status==='running'))throw Error('Wait for active work');
      }
      if(rootChanged)changingRoot=true;
      pinWorkspaceRootIdentity(next,nextStat);
      nextRegistry[selected]=next;
      const nextState=await jailedPath(next,'.agents');await fs.mkdir(nextState,{recursive:true});
      const nextAudit=await jailedPath(next,'.agents/remote-audit.jsonl');
      await jailedPath(registryRoot,'.agents/workspaces.json');
      if(next!==root){
        const old=await harnessPromise;
        if(old&&!old.closed&&old.tools.some(tool=>tool.name==='job_list')){
          const jobs=await old.call('job_list',{});
          if(jobs.isError||!Array.isArray(jobs.value)||jobs.value.some(job=>!['completed','failed','killed'].includes(job.status)))throw Error('Wait for background jobs before changing workspace');
        }
        await old?.close();await flushAllEnoentAuditEntries(root).catch(()=>{});await auditTail;
      }
      await persistRegistry(nextRegistry,selected,nextActiveWorkspaces,serverName);
      if(next!==root){
        clearRootRealpathCache();
        root=next;audit=nextAudit;memory=await getMemory(root);memoryBrief=await memory.buildBrief();harnessPromise=undefined;harnessError=undefined;harnessInstance=undefined;harnessRetryAt=0;
        void autoindexWorkspace(next);
      }
      workspaces=nextRegistry;activeWorkspace=selected;activeWorkspaces=nextActiveWorkspaces;
      return workspaceStatus();
    }finally{updatingWorkspaces=false;changingRoot=false;}
  }
  async function execHeadless(args,context,signal,validate=async()=>{},{skipApproval=false,capabilityToken=null}={}){
    const timeoutMs=args.timeoutMs??(args.background?86400000:120000);
    if(!args.background&&timeoutMs>600000)throw Error('Invalid foreground timeout (maximum 600000 ms); use background:true');
    if(signal?.aborted)throw Error('Native execution cancelled');
    const target=args.workspace?workspaces[args.workspace]:(context?.root??root);
    if(!target)throw Error('Workspace is not configured: '+args.workspace);
    const cwd=await jailedPath(target,args.cwd??'.');
    if(!(await fs.stat(cwd)).isDirectory())throw Error('cwd must be a directory');
    let executable=resolveExecutable(args.executable);
    if(!path.isAbsolute(executable)||executable.includes('\0'))throw Error('Absolute executable path required');
    if(process.platform==='win32'&&!/\.exe$/i.test(executable))throw Error('Native Windows executable (.exe) required');
    assertAllowedHostExecutable(args.executable,executable,target,workspaces);
    let execStat;
    try{execStat=await fs.stat(executable);}catch(err){
      if(err.code==='ENOENT'&&['agy','antigravity','codex'].includes(args.executable)){
        const fallback=await resolveNativeAgentBinary(args.executable);
        if(path.isAbsolute(fallback)&&/\.exe$/i.test(fallback)){executable=fallback;execStat=await fs.stat(executable);}
        else throw err;
      }else throw err;
    }
    if(!execStat.isFile())throw Error('Executable must be a file');
    const argv=args.args??[];
    for(const a of argv){
      if(typeof a!=='string'||a.includes('\0'))throw Error('Invalid executable argument');
      if(/(?:^|[\s"'`=:\\/()[\]{},;])\.bridge(?:\.|\s|::[\w.$]+|[\s"'`\\/()[\]{},;]|$)/i.test(a)||/(?:^|[\s"'`=:\\/()[\]{},;])\.env(?:\.[\w.-]*|\s|::[\w.$]+|[\s"'`\\/()[\]{},;]|$)/i.test(a)||/\.(?:key|pem|pfx|p12|kdbx)(?:\.|\s|::[\w.$]+|[\s"'`()[\]{},;]|$)/i.test(a))throw Error('Protected credential path denied in dsh_exec arguments');
    }
    const isVerifiedSubagentExec=capabilityToken===SUBAGENT_EXEC_TOKEN&&Number.isInteger(args.promptArgIndex)&&args.promptArgIndex>=0&&args.promptArgIndex<argv.length;
    const jevCheckArgv=isVerifiedSubagentExec?argv.filter((_,idx)=>idx!==args.promptArgIndex):argv;
    assertNoJevTamperInExec(executable,jevCheckArgv);
    const isVerifiedInternalSyntaxCheck=capabilityToken===INTERNAL_SYNTAX_CHECK_TOKEN&&(
      (executable===process.execPath&&argv.length===2&&argv[0]==='--check')||
      (executable===hostExecutables.python&&argv.length===5&&argv[0]==='-E'&&argv[1]==='-P'&&argv[2]==='-c')
    );
    if(!isVerifiedInternalSyntaxCheck&&!isVerifiedSubagentExec)assertHostExecPolicy(executable,argv);
    const needsReadAutoApproval=approvalPolicy==='read_auto'&&!isVerifiedInternalSyntaxCheck;
    if((!skipApproval&&!isVerifiedInternalSyntaxCheck)||needsReadAutoApproval){
      if(!await approve('Native host execution (outside Docker)\n'+JSON.stringify({executable,args:argv,cwd,timeoutMs}),signal?AbortSignal.any([signal,approvalController.signal]):undefined)||closing||signal?.aborted)throw Error('Owner denied, execution cancelled or bridge shutting down');
    }
    await jailedPath(target,args.cwd??'.');
    await validate();
    // Credentials and bridge runtime overrides are not forwarded to native applications; arguments never pass through a shell.
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/(KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|NODE_OPTIONS|NODE_PATH|^BRIDGE_|^JEV_NOTARY_TEST_MODE$|^JEV_NOTARY_VAULT$|^JEV_GATE_MODE$|^TUNNEL_PROVIDER$|^TAILSCALE_|^NGROK_|^PORT$|^GUI_PORT$|^DSH_HOME$)/i.test(key)));
    env.PYTHONIOENCODING='utf-8';
    env.PYTHONUTF8='1';
    let finalArgv=resolveBridgeAliasArgv(args.executable,executable,argv,cwd,path.dirname(fileURLToPath(import.meta.url)));
    let tempScriptPath=null;
    if(process.platform==='win32'&&argv.length>=2){
      const isNode=/node(?:\.exe)?$/i.test(executable);
      const isPython=/python(?:\.exe)?$/i.test(executable);
      if(isNode||isPython){
        const flagIndex=finalArgv.findIndex(a=>a==='-e'||a==='-c'||a==='--eval');
        if(flagIndex!==-1&&flagIndex+1<finalArgv.length){
          const inlineCode=finalArgv[flagIndex+1];
          if(typeof inlineCode==='string'&&(inlineCode.length>12000||finalArgv.reduce((acc,a)=>acc+a.length,0)>20000)){
            const ext=isNode?'.mjs':'.py';
            const tempDir=path.join(target,'.agents');
            await fs.mkdir(tempDir,{recursive:true});
            tempScriptPath=path.join(tempDir,`.tmp-inline-${randomUUID()}${ext}`);
            await fs.writeFile(tempScriptPath,inlineCode,'utf8');
            finalArgv.splice(flagIndex,2,tempScriptPath);
          }
        }
      }
    }
    const {killTree}=await import('./dsh.mjs');
    if(closing||signal?.aborted)throw Error('Bridge shutting down or execution cancelled');
    const execStartedAt=Date.now();
    const child=spawn(executable,finalArgv,{cwd,env,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let stopPromise;
    const stop=()=>stopPromise??=killTree(child);
    stop.root=target;
    stop.sessionKey=context?.sessionKey||'default';
    stop.originConvId=context?.conversationId||'';
    const abort=()=>{void stop().catch(()=>{});};signal?.addEventListener('abort',abort,{once:true});
    nativeProcesses.add(stop);
    let timer,stallTimer,timedOut=false,stalledNoOutput=false,hasAnyOutput=false,stdout=Buffer.alloc(0),stderr=Buffer.alloc(0),truncated=false;
    const clearStallTimer=()=>{if(stallTimer){clearTimeout(stallTimer);stallTimer=null;}};
    const collect=(buffer,chunk)=>{const next=Buffer.concat([buffer,chunk]);if(next.length>64000)truncated=true;return utf8Tail(next);};
    // Buffer complete lines before redaction so split credentials never reach the feed.
    const outputStreams=Object.fromEntries(['stdout','stderr'].map(stream=>[stream,{decoder:new TextDecoder(),pending:'',discard:false}]));
    const output=(stream,chunk,final=false)=>{
      const state=outputStreams[stream];
      const decoded=state.decoder.decode(chunk,{stream:!final});
      const lines=(state.pending+decoded).split('\n');state.pending=lines.pop();
      let emitted=0;
      for(const line of lines){
        if(context?.jobId){const liveJob=nativeJobs.get(context.jobId);if(liveJob)recordLiveJobOutput(liveJob,stream,line,{redact,now});}
        if(!state.discard&&emitted++<32)publish('command_output',{...context,stream,summary:line.length>64000?'[Long output line omitted]':redact(line).slice(0,4000)});
        state.discard=false;
      }
      if(emitted>32)publish('command_output',{...context,stream,summary:`[${emitted-32} output lines omitted from live feed; final output tail remains available]`});
      if(state.pending.length>64000){state.pending='';state.discard=true;}
      if(final&&state.pending&&!state.discard)publish('command_output',{...context,stream,summary:redact(state.pending).slice(0,4000)});
    };
    child.stdout.on('data',chunk=>{hasAnyOutput=true;clearStallTimer();stdout=collect(stdout,chunk);output('stdout',chunk);});
    child.stderr.on('data',chunk=>{hasAnyOutput=true;clearStallTimer();stderr=collect(stderr,chunk);output('stderr',chunk);});
    try{
      const result=await new Promise((resolve,reject)=>{
        child.once('error',reject);
        child.once('close',(exitCode,signal)=>resolve({exitCode,signal}));
        timer=setTimeout(()=>{timedOut=true;void stop().catch(reject);},timeoutMs);
        if(Number.isSafeInteger(args.stallTimeoutMs)&&args.stallTimeoutMs>=100&&args.stallTimeoutMs<timeoutMs){
          stallTimer=setTimeout(()=>{if(!hasAnyOutput){timedOut=true;stalledNoOutput=true;void stop().catch(reject);}},args.stallTimeoutMs);
        }
        if(closing)void stop().catch(reject);
      });
      await stopPromise;
      const outText=stdout.toString('utf8');
      const generatedMedia=[];
      if(result.exitCode===0&&!isVerifiedInternalSyntaxCheck){
        try{
          const mediaExts={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.bmp':'image/bmp','.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.ogv':'video/ogg','.glb':'model/gltf-binary','.gltf':'model/gltf+json','.blend':'application/octet-stream','.fbx':'application/octet-stream','.obj':'text/plain','.stl':'model/stl','.3mf':'model/3mf'};
          const tokenRe=/(?:^|[\s"'=:])([A-Za-z0-9_./\\-]+?\.(?:png|jpe?g|webp|gif|svg|bmp|mp4|webm|mov|ogv|glb|gltf|blend|fbx|obj|stl|3mf))(?=$|[\s"',;)\]])/gi;
          const scanText=[...argv,outText.slice(0,8000)].join('\n');
          const argvText=argv.join('\n');
          const candidateFiles=[];
          let m;
          while((m=tokenRe.exec(scanText))!==null&&candidateFiles.length<8){
            const rawCand=m[1].trim();
            if(!rawCand||rawCand.includes('..'))continue;
            const normCand=rawCand.replaceAll('\\','/');
            if((normCand.startsWith('gemini_cloud_images/')||normCand.startsWith('qwen_studio_outputs/'))&&!argvText.includes(rawCand))continue;
            candidateFiles.push(path.isAbsolute(rawCand)?rawCand:path.resolve(cwd,rawCand));
          }
          const seenRel=new Set();
          const wsKey=args.workspace||context?.workspace||Object.entries(workspaces||{}).find(([,dir])=>dir===target)?.[0]||activeWorkspace;
          for(const resolvedCand of candidateFiles){
            if(generatedMedia.length>=4)break;
            const relToTarget=path.relative(target,resolvedCand).replaceAll('\\','/');
            if(!relToTarget||relToTarget.startsWith('..')||path.isAbsolute(relToTarget)||seenRel.has(relToTarget))continue;
            if((relToTarget.startsWith('gemini_cloud_images/')||relToTarget.startsWith('qwen_studio_outputs/'))&&!argvText.includes(relToTarget))continue;
            seenRel.add(relToTarget);
            const ext=path.extname(relToTarget).toLowerCase();
            const candMime=mediaExts[ext];
            if(!candMime)continue;
            const safeFile=await jailedPath(target,relToTarget).catch(()=>null);
            if(!safeFile)continue;
            const st=await fs.stat(safeFile).catch(()=>null);
            if(st&&st.isFile()&&st.mtimeMs>=execStartedAt-15&&st.size>0&&st.size<=2*1024*1024*1024){
              const dataBuf=st.size<=4*1024*1024?await fs.readFile(safeFile).catch(()=>null):null;
              const rec=await recordRecentMedia({path:relToTarget,filename:safeFile,workspace:wsKey,mimeType:candMime,size:st.size,dataBuf,tool:'dsh_exec'});
              if(rec){
                generatedMedia.push({
                  path:relToTarget,
                  workspace:wsKey,
                  mimeType:candMime,
                  originalSize:st.size,
                  previewSize:rec.previewSize,
                  previewCompressed:rec.previewCompressed,
                  linkFreeMedia:rec.linkFreeMedia,
                  scopedMedia:rec.scopedMedia,
                  localMedia:rec.localMedia,
                  mobileStudioUrl:rec.mobileStudioUrl,
                  mobileBundleStudioUrl:buildRecentBundleStudioUrl(wsKey,[relToTarget])
                });
              }
            }
          }
        }catch{}
      }
      const baseStderr=stderr.toString('utf8');
      const finalStderr=stalledNoOutput?`${baseStderr}${baseStderr?'\n':''}[Stall watchdog: zero stdout/stderr within ${args.stallTimeoutMs}ms; terminated hung process tree. Fallback to batch_action.]`:baseStderr;
      return {...result,stdout:outText,stderr:finalStderr,timedOut,...(stalledNoOutput?{stalledNoOutput:true}:{}),truncated,cwd,executable,...(generatedMedia.length?{generatedMedia,mediaDisplayNotice:`MANDATORY INLINE DISPLAY: Include ${generatedMedia.map(g=>g.scopedMedia||g.linkFreeMedia).join(' ')} directly in your chat response (outside code blocks/backticks) so the media renders inline in the chat box.`}:{})};
    }finally{
      if(tempScriptPath){try{await fs.unlink(tempScriptPath);}catch{}}
      output('stdout',undefined,true);
      output('stderr',undefined,true);
      clearTimeout(timer);
      clearStallTimer();
      signal?.removeEventListener('abort',abort);
      nativeProcesses.delete(stop);
    }
  }
  async function launchHeadless(args,context,signal,{skipApproval=false,onSettle=null,capabilityToken=null}={}){
    if(args.syncWaitMs!==undefined&&(!Number.isSafeInteger(args.syncWaitMs)||args.syncWaitMs<1||args.syncWaitMs>120000))throw Error('Invalid syncWaitMs (1..120000 ms)');
    const isGoogleCloud=Boolean(context?.isGoogleCloud);
    const cloudSyncCapMs=Math.max(5000,Number(process.env.BRIDGE_CLOUD_SYNC_WAIT_MS||25000));
    const defaultSyncWaitMs=isGoogleCloud?Math.min(22000,cloudSyncCapMs):38000;
    const syncWaitMs=args.syncWaitMs??(args.background?undefined:defaultSyncWaitMs);
    const rawEffectiveSyncWait=syncWaitMs!==undefined?(args.syncWaitMs!==undefined?syncWaitMs:Math.min(syncWaitMs,42000)):undefined;
    const effectiveSyncWaitMs=rawEffectiveSyncWait!==undefined&&isGoogleCloud?Math.min(rawEffectiveSyncWait,cloudSyncCapMs):rawEffectiveSyncWait;
    if(!args.background&&syncWaitMs===undefined)return execHeadless(args,context,signal,async()=>{},{skipApproval,capabilityToken});
    if(!args.background&&syncWaitMs!==undefined){
      const controller=new AbortController();
      let resolveAbortToBg=null;
      const onAbort=()=>{
        if(isGoogleCloud&&!closing&&liveNativeJobs().length<8&&typeof resolveAbortToBg==='function'){
          resolveAbortToBg({settled:false,clientDisconnected:true});
          return;
        }
        controller.abort();
      };
      signal?.addEventListener('abort',onAbort,{once:true});
      const jobId=randomUUID();
      let settled=false,timer;
      const runPromise=execHeadless(args,{...context,jobId},controller.signal,async()=>{},{skipApproval,capabilityToken});
      const raceResult=await Promise.race([
        runPromise.then(value=>({settled:true,ok:true,value}),error=>({settled:true,ok:false,error})),
        new Promise(resolve=>{resolveAbortToBg=resolve;timer=setTimeout(()=>resolve({settled:false}),effectiveSyncWaitMs);})
      ]);
      resolveAbortToBg=null;
      clearTimeout(timer);
      signal?.removeEventListener('abort',onAbort);
      if(raceResult.settled){
        settled=true;
        if(!raceResult.ok)throw raceResult.error;
        return raceResult.value;
      }
      if(liveNativeJobs().length>=8){controller.abort();throw Error('Native background concurrency limit reached (8)');}
      while(nativeJobs.size>=104){const old=[...nativeJobs.values()].find(job=>job.status!=='running');if(!old)break;nativeJobs.delete(old.jobId);}
      const job=attachLiveJobTelemetry({jobId,root:context.root,workspace:context.workspace,sessionKey:context.sessionKey||'default',originConvId:context.conversationId||resolveOriginConvId(context.workspace),status:'running',createdAt:now(),controller,autoBackgrounded:true,syncWaitMs},{now});
      nativeJobs.set(job.jobId,job);
      try{await persistNativeJobs();}catch(error){nativeJobs.delete(job.jobId);controller.abort();throw error;}
      job.finished=runPromise.then(async output=>{
        if(typeof onSettle==='function'){
          try{const extra=await onSettle(output);if(extra&&typeof extra==='object')output={...output,...extra};}catch{}
        }
        job.output=redact(output);job.status=job.controller.signal.aborted?'cancelled':output.exitCode===0&&!output.timedOut?'completed':'failed';
      },error=>{job.status=job.controller.signal.aborted?'cancelled':'failed';job.error=redact(String(error.message));}).then(async()=>{
        job.finishedAt=now();
        try{await persistNativeJobs();}catch(error){job.persistenceError=redact(String(error.message));}
        publish('native_job_finished',{root:job.root,workspace:job.workspace,jobId:job.jobId,status:job.status,summary:job.persistenceError??job.error??job.status});wakeCloudOnJobDone(job);
      });
      return {jobId:job.jobId,status:'running',autoBackgrounded:true,syncWaitMs,recommendedWaitMs:isGoogleCloud?20000:30000,nextAction:`Poll native_job_status({ jobId: "${job.jobId}", waitMs: ${isGoogleCloud?20000:30000} }) until terminal`};
    }
    if(liveNativeJobs().length>=8)throw Error('Native background concurrency limit reached (8)');
    // ponytail: retain at most 104 jobs; export results before eviction for longer history.
    while(nativeJobs.size>=104){const old=[...nativeJobs.values()].find(job=>job.status!=='running');if(!old)break;nativeJobs.delete(old.jobId);}
    const job=attachLiveJobTelemetry({jobId:randomUUID(),root:context.root,workspace:context.workspace,sessionKey:context.sessionKey||'default',originConvId:context.conversationId||resolveOriginConvId(context.workspace),status:'running',createdAt:now(),controller:new AbortController()},{now});
    nativeJobs.set(job.jobId,job);
    try{await persistNativeJobs();}catch(error){nativeJobs.delete(job.jobId);throw error;}
    // Background lifetime is independent of the originating HTTP request.
    job.finished=execHeadless(args,{...context,jobId:job.jobId},job.controller.signal,async()=>{},{skipApproval,capabilityToken}).then(async output=>{
      if(typeof onSettle==='function'){
        try{const extra=await onSettle(output);if(extra&&typeof extra==='object')output={...output,...extra};}catch{}
      }
      job.output=redact(output);job.status=job.controller.signal.aborted?'cancelled':output.exitCode===0&&!output.timedOut?'completed':'failed';
    },error=>{job.status=job.controller.signal.aborted?'cancelled':'failed';job.error=redact(String(error.message));}).then(async()=>{
      job.finishedAt=now();
      try{await persistNativeJobs();}catch(error){job.persistenceError=redact(String(error.message));}
      publish('native_job_finished',{root:job.root,workspace:job.workspace,jobId:job.jobId,status:job.status,summary:job.persistenceError??job.error??job.status});wakeCloudOnJobDone(job);
    });
    return {jobId:job.jobId,status:'running',recommendedWaitMs:isGoogleCloud?20000:30000,nextAction:`Poll native_job_status({ jobId: "${job.jobId}", waitMs: ${isGoogleCloud?20000:30000} }) until terminal`};
  }
  async function checkpoint(args,callRoot,{skipApproval=false,includeManifest=false}={}){
    const filename=await jailedPath(callRoot,'.agents/remote-checkpoint.json');
    const mem=await getMemory(callRoot);
    const load=async()=>{try{return JSON.parse(await fs.readFile(filename,'utf8'));}catch(error){if(error.code==='ENOENT')return {revision:0,status:'missing'};throw error;}};
    if(args.action==='load')return mem.serialize(async()=>{
      const loaded=await load();
      if(includeManifest||!loaded||typeof loaded!=='object')return loaded;
      const {fileManifest:_omittedManifest,...slimLoaded}=loaded;
      return {...slimLoaded,fileManifestCount:Object.keys(loaded.fileManifest||{}).length};
    });
    for(const key of ['goal','summary','nextStep'])if(typeof args[key]!=='string'||!args[key].trim()||args[key].length>8000)throw Error('Checkpoint requires goal, summary and nextStep (1..8000 characters)');
    if(args.verification!==undefined&&args.verification.length>8000)throw Error('Verification too large');
    if((!skipApproval&&!await approve('Save task checkpoint\n'+args.summary.slice(0,1500)))||closing)throw Error('Owner denied or bridge shutting down');
    const pending=mem.serialize(async()=>{
      const current=await load();
      if(args.expectedRevision!==undefined&&args.expectedRevision!==current.revision)throw Error('Checkpoint revision conflict; load before saving');
      const saved=redact({version:1,root:callRoot,revision:(current.revision??0)+1,goal:args.goal,summary:args.summary,...(typeof args.learned==='string'&&args.learned.trim()?{learned:args.learned.trim().slice(0,1200)}:{}),nextStep:args.nextStep,verification:args.verification??'',fileManifest:current.fileManifest??{},updatedAt:now()});
      await writeState('.agents/remote-checkpoint.json',JSON.stringify(saved)+'\n',callRoot);
      const wsLabel=Object.entries(workspaces||{}).find(([,dir])=>dir===callRoot)?.[0]||activeWorkspace;
      let pendingPlanItems=[];
      try{
        const rawP=await fs.readFile(await jailedPath(callRoot,'TASK_PLAN.md'),'utf8');
        pendingPlanItems=rawP.split(/\r?\n/).map(l=>l.trim()).filter(l=>/^-\s*\[(?: |\/)\]\s+\S/.test(l)).slice(0,10);
      }catch{}
      await writeContinuationBrief({
        root:callRoot,workspace:wsLabel,goal:saved.goal,summary:saved.summary,nextStep:saved.nextStep,
        verification:saved.verification,runningJobs:liveNativeJobs(callRoot),pendingTasks:pendingPlanItems,
        jailedPath,redact,now
      }).catch(()=>{});
      publish('task_checkpoint_saved',{root:callRoot,revision:saved.revision,summary:saved.summary.slice(0,4000)});
      const {fileManifest:_omittedManifest,...slimSaved}=saved;
      return {...slimSaved,fileManifestCount:Object.keys(saved.fileManifest||{}).length};
    });
    checkpointTail=pending.catch(()=>{});
    const outSaved=await pending;
    if(typeof args.learned==='string'&&args.learned.trim()){
      await persistLearnedToMemory(mem,args.learned,args.agentId||'cloud').catch(()=>{});
    }
    return outSaved;
  }
  const sessionBootstrapped=new Set();
  async function persistLearnedToMemory(mem,rawLearned,actorId='cloud'){
    const items=normalizeLearnedItems(rawLearned,actorId);
    if(!items.length)return [];
    const briefSnap=await mem.buildBrief({compact:false}).catch(()=>null);
    const existingKeys=new Set((briefSnap?.decisions??[]).map(d=>`${String(d.kind||'').toLowerCase()}|${String(d.title||'').toLowerCase()}`));
    const recorded=[];
    for(const item of items){
      const dedupeKey=`${item.kind}|${item.title.toLowerCase()}`;
      if(!existingKeys.has(dedupeKey)){
        existingKeys.add(dedupeKey);
        await mem.recordDecision({kind:item.kind,title:item.title,reason:item.reason,agentId:actorId});
      }
      recorded.push({id:item.id,kind:item.kind,title:item.title,reason:item.reason});
    }
    return recorded;
  }
  async function triggerPeerCoordSync(targetRoot,wsName='mcp',skip=false){
    if(skip)return null;
    try{
      const {syncCoordinationWithPeer}=await import('./dibridge.mjs');
      return await syncCoordinationWithPeer({root:targetRoot,workspace:wsName||'mcp',localNode:serverName,peerConfigPath,timeoutMs:3500});
    }catch{
      return null;
    }
  }
  async function ensureActorBootstrappedBeforeWrite({callRoot,workspaceName,actor,enforceStrict=false,isPeerSync=false}){
    const rootKey=path.resolve(callRoot);
    const actorKey=`${rootKey}::${actor}`;
    if(isPeerSync||sessionBootstrapped.has(actorKey))return null;
    if(enforceStrict||process.env.BRIDGE_REQUIRE_BOOTSTRAP==='1'){
      throw Error('BOOTSTRAP_REQUIRED: Call workspace_bootstrap before editing files so active peer claims, learned pitfalls, and queued next steps are loaded.');
    }
    sessionBootstrapped.add(actorKey);
    void triggerPeerCoordSync(callRoot,workspaceName,false);
    const mem=await getMemory(callRoot);
    const [brief,cp,peerSnap]=await Promise.all([
      mem.buildBrief({workspace:workspaceName,compact:true}).catch(()=>null),
      checkpoint({action:'load'},callRoot,{skipApproval:true}).catch(()=>null),
      getPeerProgressDigest({root:callRoot,viewerActor:actor}).catch(()=>({active:false,peerDigest:null}))
    ]);
    let pendingTasks=[];
    try{
      const rawPlan=await fs.readFile(await jailedPath(callRoot,'TASK_PLAN.md'),'utf8');
      pendingTasks=(parseTaskPlanProgress(rawPlan).items??[]).filter(i=>i.state!=='completed').slice(0,6).map(i=>`[${i.state}] ${i.text}`);
    }catch{}
    return {
      actor,
      note:'Auto-loaded shared project context before first write. Review activeGoal, peerDigest, recentDecisions, and nextStep to avoid overlapping peer work.',
      activeGoal:brief?.activeGoal??cp?.goal??null,
      checkpointNextStep:cp?.nextStep??null,
      peerDigest:peerSnap?.peerDigest??null,
      recentDecisions:brief?.decisions??[],
      pendingTasks
    };
  }
  let latestFleetSlo={funnel:{allowFunnel:false,state:'checking'},peer:{hostname:'peer',online:false,rttMs:null},phones:{s22:{online:false},note:{online:false}}};
  const IDEM_AUTO_TOOLS=new Set(['batch_action','subagent_exec']);
  const isMutatingIdemOp=(toolName,toolArgs)=>{
    if(toolName==='batch_action'){
      return Boolean(toolArgs?.files?.length||toolArgs?.edits?.length||toolArgs?.coding_task||toolArgs?.shadow_worktree||toolArgs?.dsh_exec||toolArgs?.dsh_exec_chain?.length||toolArgs?.blender_copilot||toolArgs?.plan||toolArgs?.pdca||(toolArgs?.shared_progress&&!['digest','swarm_board','lane_status'].includes(toolArgs.shared_progress.action??'digest')));
    }
    if(toolName==='memory_record')return !['brief','search','timeline','get_observations','handbrake','cache_status'].includes(toolArgs?.action);
    if(toolName==='task_plan')return Boolean(typeof toolArgs?.plan==='string'&&toolArgs.plan.trim());
    if(toolName==='snapshot_manager')return !['list','diff','timeline','trash_list'].includes(toolArgs?.action??'list');
    if(toolName==='task_scheduler')return !['list','get','events'].includes(toolArgs?.action??'list');
    return !observationTools.has(toolName);
  };
  // Reconnect-safe wrapper: explicit idempotencyKey replays across 5m window; concurrent/duplicate mutating calls attach & replay safely.
  async function call(name,args={},signal,callCtx={}){
    if(args&&typeof args==='object'&&!Array.isArray(args)){
      const {idempotencyKey,...rest}=args;
      const targetWs=(typeof rest.workspace==='string'&&rest.workspace.trim())?rest.workspace.trim():activeWorkspace;
      const targetRoot=workspaces[targetWs]||root;
      let journalKey=null,cacheDone=true;
      if(idempotencyKey!==undefined){
        if(typeof idempotencyKey!=='string'||idempotencyKey.length<8||idempotencyKey.length>128||/[\0\r\n]/.test(idempotencyKey))throw Error('Invalid idempotencyKey (8..128 characters)');
        journalKey=`k|${name}|${stableHash(rest)}|${idempotencyKey}`;
      }else if(IDEM_AUTO_TOOLS.has(name)){
        const hasAutoFiles=name==='batch_action'&&Boolean(rest.files?.length||rest.edits?.length||rest.coding_task);
        if(name==='subagent_exec'||hasAutoFiles){
          journalKey=`a|${name}|${targetWs}|${stableHash(rest)}`;
          const hasDshExec=name==='batch_action'&&Boolean(rest.dsh_exec||rest.dsh_exec_chain?.length);
          cacheDone=name==='subagent_exec'||!hasDshExec;
          if(cacheDone&&Array.isArray(rest.files)&&rest.files.length){
            for(const f of rest.files){
              const rel=String(f?.path||f?.file_path||'').trim();
              if(!rel||rel.includes('..')||path.isAbsolute(rel)||!fsSync.existsSync(path.resolve(targetRoot,rel))){
                idemJournal.invalidateWhere(k=>k===journalKey);
                break;
              }
            }
          }
        }
      }
      if(journalKey){
        const {value,replay}=await idemJournal.run(journalKey,()=>callCore(name,rest,signal,callCtx),{cacheDone});
        if(!replay&&!value?.isError&&isMutatingIdemOp(name,rest)){
          idemJournal.invalidateWhere(k=>k.startsWith('a|')&&k.split('|')[2]===targetWs&&k!==journalKey);
        }
        return (replay&&value&&typeof value==='object')?{...value,_meta:{...(value._meta||{}),idempotentReplay:replay}}:value;
      }
      const value=await callCore(name,args,signal,callCtx);
      if(!value?.isError&&isMutatingIdemOp(name,args)){
        idemJournal.invalidateWhere(k=>k.startsWith('a|')&&k.split('|')[2]===targetWs);
      }
      return value;
    }
    return callCore(name,args,signal,callCtx);
  }
  // Wakes the idle Cloud agent when a long background job finishes so it never has to poll.
  function wakeCloudOnJobDone(job){
    try{
      if(process.env.BRIDGE_JOB_WAKEUP==='0'||!job||closing)return;
      const minMs=Number(process.env.BRIDGE_JOB_WAKEUP_MIN_MS??20000);
      const durMs=Math.max(0,(job.finishedAt??now())-(job.createdAt??now()));
      if(durMs<minMs)return;
      const exit=job.output?.exitCode;
      const stdoutTail=String(job.output?.stdout||'').trim().slice(-500);
      const stderrTail=String(job.output?.stderr||job.error||'').trim().slice(-500);
      const jobWs=job.workspace||activeWorkspace;
      const rawArtifacts=[
        ...(Array.isArray(job.output?.generatedMedia)?job.output.generatedMedia:[]),
        ...recentMedia.filter(m=>(m.timestamp??0)>=(job.createdAt??0)-50&&(!m.workspace||m.workspace===jobWs))
      ];
      const seenArt=new Set();
      const artifactPreview=[];
      for(const art of rawArtifacts){
        if(!art?.path||seenArt.has(art.path))continue;
        seenArt.add(art.path);
        const mime=String(art.mimeType||'image/png');
        const kind=mime.startsWith('video/')?'video':mime.startsWith('audio/')?'audio':mime.startsWith('model/')?'model':'image';
        artifactPreview.push({path:art.path,kind,mimeType:mime,localMedia:art.localMedia||art.linkFreeMedia});
        if(artifactPreview.length>=4)break;
      }
      const jobReceipt={
        jobId:job.jobId,
        status:job.status,
        exitCode:exit??null,
        durationMs:durMs,
        workspace:jobWs,
        ...(job.originConvId?{originConvId:job.originConvId}:{}),
        ...(job.originConvVerified?{originConvVerified:true}:{}),
        ...(stdoutTail?{stdoutTail}:{}),
        ...(stderrTail?{stderrTail}:{}),
        ...(artifactPreview.length?{artifactPreview}:{})
      };
      const tailSnippet=stderrTail||stdoutTail;
      const artifactNote=artifactPreview.length?` Artifacts: ${artifactPreview.map(a=>a.localMedia||a.path).join(', ')}.`:'';
      const receipt=`Background job ${String(job.jobId).slice(0,8)} ${job.status} after ${Math.round(durMs/1000)}s${exit!==undefined?` (exit ${exit})`:''}${tailSnippet?` — tail: ${tailSnippet.replace(/\s+/g,' ').slice(0,220)}`:''}.${artifactNote} Call native_job_status {jobId:"${job.jobId}"} to read the result, then continue the task plan.`;
      nudgeAutopilot({reason:`native job ${job.status}`,prompt:receipt,jobReceipt,workspace:jobWs,conversationId:job.originConvId||'',originConvVerified:Boolean(job.originConvVerified),targetConnector:serverName});
      if(job.status==='failed'&&(process.env.BRIDGE_JOB_PHONE_ALERT==='1'||(process.env.BRIDGE_JOB_PHONE_ALERT!=='0'&&!process.env.NODE_TEST_CONTEXT))){
        void pushPhoneAlert({title:'Computer MCP job failed',message:receipt.slice(0,300),targets:['s22','note']}).catch(()=>{});
      }
    }catch{}
  }
  async function callCore(name,args={},signal,callCtx={}) {
    if(closing||changingRoot)throw Error('Bridge shutting down or changing workspace');
    const sessionKey=(typeof callCtx?.sessionId==='string'&&callCtx.sessionId.trim())?callCtx.sessionId.trim():'default';
    inFlight++;
    let callRoot=root;
    let callAudit=audit;
    const truncateAuditVal=(val,depth=0)=>{
      if(typeof val==='string')return val.length>1500?val.slice(0,1500)+'…':val;
      if(!val||typeof val!=='object')return val;
      if(depth>=3)return Array.isArray(val)?`[Array(${val.length})]`:'[Object]';
      if(Array.isArray(val))return val.slice(0,25).map(item=>truncateAuditVal(item,depth+1));
      return Object.fromEntries(Object.entries(val).slice(0,40).map(([k,v])=>[k,truncateAuditVal(v,depth+1)]));
    };
    const entry={id:randomUUID(),time:new Date().toISOString(),tool:name,workspace:activeWorkspace,root:callRoot,sessionKey,arguments:truncateAuditVal(args??{}),ok:false};
    const observing=observationTools.has(name)||(name==='media_vision'&&['inspect','contact_sheet','compare','curate_plan','mount_list'].includes(args?.action??'inspect'))||(name==='memory_record'&&['brief','search','timeline','get_observations','handbrake','cache_status'].includes(args?.action))||(name==='task_plan'&&!(typeof args.plan==='string'&&args.plan.trim()))||(name==='snapshot_manager'&&['list','diff'].includes(args.action??'list'))||(name==='task_scheduler'&&['list','get','events'].includes(args?.action??'list'))||(name==='smartdocs_manuscript'&&['guide','inspect_fields','figure_audit'].includes(args?.action))||(name==='autoslide_deck'&&['guide','validate','comments_inspect'].includes(args?.action))||(name==='batch_action'&&!args.plan&&!args.pdca&&!args.daemon_exec&&!args.blender_copilot&&!args.files?.length&&!args.edits?.length&&!args.dsh_exec&&!args.dsh_exec_chain?.length&&!args.checkpoint&&!args.follow_up&&!args.coding_task&&!args.searches?.some(s=>s?.browser||(['curate_apply','curate_undo','mount_add','mount_remove'].includes(s?.vision)))&&!(args.shadow_worktree&&args.shadow_worktree.enabled!==false)&&!(args.mesh_dispatch&&['exec','apk_qa_matrix','test_matrix','parallel_test_matrix'].includes(args.mesh_dispatch.action))&&!(args.fix_ledger&&['record','review','supersede','sync','handoff_brief','link_commit'].includes(args.fix_ledger.action||(args.fix_ledger.solution?'record':'stats')))&&!(args.working_context&&['init','prune'].includes(args.working_context.action))&&!(args.watchdog&&!['list','events'].includes(args.watchdog.action??'list'))&&!(args.scheduler&&!['list','get','events'].includes(args.scheduler.action??'list'))&&!(args.economizer&&(['restore_tools','apply_idle_prune','mine_audit','mine_harnesses','evolve_instincts'].includes(args.economizer.action)||Boolean(args.economizer.promote)||Boolean(args.economizer.syncPeer)))&&!(args.shared_progress&&args.shared_progress.action==='lane_merge'));
    // Reads bypass progress gating, but terminal reports must still wait for them.
    if(name==='activity_stream')activeActivityStreams.add(entry.id);
    else if(!['task_follow_up','task_checkpoint','native_job_status','dsh_task_status','job_output','job_list'].includes(name))runningCalls.set(entry.id,entry);
    let heartbeat,createdFollowUp=false,recordedInEconomizer=false,admissionEntry={...entry,phase:'admission'},enoentKey=null,deferAdmission=false,admissionWritten=false,suppressAudit=false,createdFreshEnoentEntry=false,isReadOnlyMountCall=false;
    const assertAllowedOnReadOnlyMount=(mountName)=>{
      const allowedTools=new Set(['list_dir','read_file','read_files','media_vision','list_workspaces','activity_stream','batch_action']);
      if(!allowedTools.has(name))throw Error(`Read-only media mount "${mountName}" permits read and vision analysis only`);
      if(name==='media_vision'&&args?.action==='curate_apply'&&args?.mode==='move')throw Error(`Cannot use mode="move" on read-only media mount "${mountName}"`);
      if(name==='batch_action'){
        if(args?.plan||args?.pdca||args?.files?.length||args?.edits?.length||args?.dsh_exec||args?.dsh_exec_chain?.length||args?.daemon_exec||args?.blender_copilot||args?.coding_task||args?.shadow_worktree||args?.checkpoint||args?.follow_up)throw Error(`Read-only media mount "${mountName}" permits read and vision analysis only`);
      }
    };
    let activeConvId='',activeAcct='',tmTurnCtx=null;
    // One completion record per tool call, including validation and approval failures.
    try {
      if(closing||signal?.aborted) throw Error('Bridge shutting down or request aborted');
      const originTab=resolveOriginTabContext(typeof args?.workspace==='string'?args.workspace:'');
      const stickyIdent=(sessionKey&&sessionKey!=='default')?mcpSessionIdentity.get(sessionKey):null;
      activeConvId=String(callCtx?.conversationId||originTab.convId||stickyIdent?.conversationId||'').trim();
      activeAcct=String(callCtx?.account||originTab.accountPrefix||stickyIdent?.account||'').trim();
      if(sessionKey&&sessionKey!=='default'&&activeConvId){
        if(mcpSessionIdentity.size>=256)mcpSessionIdentity.delete(mcpSessionIdentity.keys().next().value);
        mcpSessionIdentity.set(sessionKey,{conversationId:activeConvId,account:activeAcct});
      }
      if(activeConvId&&(callCtx?.urlWorkspace||callCtx?.urlMode)){
        const existingBind=resolveConversationBinding(registryRoot,{conversationId:activeConvId,account:activeAcct});
        if(!existingBind){
          try{bindConversationWorkspace(registryRoot,{conversationId:activeConvId,account:activeAcct,workspace:callCtx.urlWorkspace||'',mode:callCtx.urlMode||'inherit'});}catch{}
        }
      }
      const convBinding=activeConvId?resolveConversationBinding(registryRoot,{conversationId:activeConvId,account:activeAcct}):null;
      const fallbackUrlWs=(!convBinding?.workspace&&callCtx?.urlWorkspace&&workspaces[callCtx.urlWorkspace])?callCtx.urlWorkspace:'';
      const boundTargetWs=(convBinding?.workspace&&workspaces[convBinding.workspace])?convBinding.workspace:fallbackUrlWs;
      if(name!=='select_workspace'&&args?.workspace===undefined&&boundTargetWs){
        callRoot=workspaces[boundTargetWs];
        entry.workspace=boundTargetWs;
        entry.root=callRoot;
        await fs.mkdir(await jailedPath(callRoot,'.agents'),{recursive:true});
        callAudit=await jailedPath(callRoot,'.agents/remote-audit.jsonl');
      }
      if(name!=='select_workspace'&&args?.workspace!==undefined&&typeof args.workspace==='string'&&workspaces[args.workspace]){
        callRoot=workspaces[args.workspace];
        entry.workspace=args.workspace;
        entry.root=callRoot;
        await fs.mkdir(await jailedPath(callRoot,'.agents'),{recursive:true});
        callAudit=await jailedPath(callRoot,'.agents/remote-audit.jsonl');
      }else if(name!=='select_workspace'&&args?.workspace!==undefined&&typeof args.workspace==='string'&&mediaMounts[args.workspace]){
        assertAllowedOnReadOnlyMount(args.workspace);
        isReadOnlyMountCall=true;
        callRoot=mediaMounts[args.workspace].path;
        entry.workspace=args.workspace;
        entry.root=callRoot;
        const mountAuditDir=path.join(registryRoot,'.agents','vision-mounts',args.workspace);
        await fs.mkdir(mountAuditDir,{recursive:true});
        callAudit=path.join(mountAuditDir,'remote-audit.jsonl');
      }else if(name!=='select_workspace'&&name!=='list_workspaces'&&typeof args?.workspace==='string'&&args.workspace.trim()&&!workspaces[args.workspace]&&!mediaMounts[args.workspace]&&args.workspace!==activeWorkspace&&!callCtx?.isPeerForward){
        const peerCfgCandidate=peerConfigPath||(!process.env.NODE_TEST_CONTEXT?path.join(installation,'.agents','dibridge.json'):'');
        if(peerCfgCandidate&&fsSync.existsSync(peerCfgCandidate)){
          const {callPeerMcp}=await import('./dibridge.mjs');
          const peerForwarded=await callPeerMcp(name,args,45000,{extraHeaders:{'X-Bridge-Peer-Forward':'1'},peerConfigPath:peerCfgCandidate});
          if(peerForwarded?.ok&&peerForwarded?.raw?.result&&!peerForwarded.raw.result.isError){
            try{
              const txt0=peerForwarded.raw.result.content?.find(c=>c?.type==='text')?.text||'';
              const j0=txt0?JSON.parse(txt0.split('\n\n---\n')[0]):null;
              if(j0?.path&&(j0?.mimeType?.startsWith('image/')||j0?.mimeType?.startsWith('video/')||j0?.mimeType?.startsWith('model/')||j0?.format==='png'||/\.glb$/i.test(j0.path))){
                const wsTag=args.workspace;
                const pKind=(j0?.mimeType?.startsWith('model/')||/\.glb$/i.test(j0.path))?'model':j0?.mimeType?.startsWith('video/')?'video':'image';
                const peerGuiUrl=`http://127.0.0.1:8788/api/media?path=${encodeURIComponent(j0.path)}&ws=${encodeURIComponent(wsTag)}&node=peer`;
                recentMedia.push({id:++recentMediaSeq,peerNode:true,path:j0.path,workspace:wsTag,mimeType:j0.mimeType||(pKind==='model'?'model/gltf-binary':'image/png'),size:j0.size||0,localUrl:peerGuiUrl,guiMediaUrl:peerGuiUrl,url:peerGuiUrl,scopedMedia:`[LOCAL_MEDIA:${pKind}|${j0.path}?ws=${encodeURIComponent(wsTag)}]`});
                while(recentMedia.length>12)recentMedia.shift();
              }
            }catch{}
            entry.ok=true;
            entry.workspace=args.workspace;
            await record({...entry,phase:'completion',routedViaPeer:true},callRoot,callAudit);
            return peerForwarded.raw.result;
          }
          if(peerForwarded?.raw?.result?.isError){
            const errTxt=peerForwarded.raw.result.content?.[0]?.text||'Peer workspace call failed';
            throw Error(errTxt);
          }
        }
      }
      admissionEntry={...entry,phase:'admission'};
      const isSingleReadFile=name==='read_file'&&args&&typeof args==='object'&&!Array.isArray(args)&&typeof args.path==='string'&&args.paths===undefined&&args.glob===undefined;
      enoentKey=isSingleReadFile?normalizeEnoentKey(callRoot,args.path):null;
      if(enoentKey)await flushEnoentKey(enoentKey,{onlyIfExpired:true});
      const activeEnoent=(enoentKey&&approvalPolicy!=='manual')?enoentAuditCache.get(enoentKey):undefined;
      deferAdmission=Boolean(activeEnoent&&now()<activeEnoent.expiresAt);
      // Durable admission precedes approval, dispatch and all requested side effects.
      if(name!=='activity_stream')lastToolAdmittedAt=now();
      if(!deferAdmission){admissionWritten=true;await record(admissionEntry,callRoot,callAudit);}
      const nativeTool=tools.find(t=>t.name===name&&(!t.name.startsWith('dsh_task_')||agentEnabled));
      const schema=(nativeTool??(await getTools({includePruned:true})).find(t=>t.name===name)??getDshFallbackToolDef(name))?.inputSchema;
      if(!schema&&harnessError)throw Error('DSH unavailable: '+harnessError);
      if(!schema||!args||typeof args!=='object'||Array.isArray(args)) throw Error('Invalid tool');
      args=stripDangerousProtoKeys(Object.fromEntries(Object.entries(args).filter(([key,val])=>!key.startsWith('__')&&key!=='constructor'&&key!=='prototype'&&val!==undefined&&(val!==null||(schema.required??[]).includes(key)))));
      if(name==='dsh_exec'){
        if(args.executable!==undefined&&args.command!==undefined&&args.executable!==args.command)throw Error('Conflicting dsh_exec executable and command');
        if(args.executable===undefined&&args.command!==undefined)args.executable=args.command;
        delete args.command;
        if(!args.executable)throw Error('Missing executable');
      }
      // Clamp oversized read budgets before schema validation, including legacy callers.
      if(name==='read_files'||name==='read_file'){
        args={...args};
        for(const [key,maximum] of [['max_chars',batchReadLimits.maxChars],['max_total_chars',batchReadLimits.maxTotalChars]]){
          if(Number.isSafeInteger(args[key])&&args[key]>maximum)args[key]=maximum;
        }
      }
      for(const key of Object.keys(args)) {
        if((key==='workspace'&&typeof args[key]==='string'&&!args[key].includes('\0'))||(key==='syncToPeers'&&typeof args[key]==='boolean'))continue;
        const s=schema.properties[key];
        const value=args[key];
        if(!s||(s.type==='array'?!Array.isArray(value)||value.length<(s.minItems??0)||value.length>(s.maxItems??Infinity)||value.some(item=>typeof item!==s.items.type||(typeof item==='string'&&item.includes('\0'))):typeof value!==s.type.replace('integer','number'))||(s.type==='integer'&&(!Number.isSafeInteger(value)||value<(s.minimum??0)||value>(s.maximum??Infinity)))||(s.enum&&!s.enum.includes(value))) throw Error('Invalid arguments');
      }
      for(const key of schema.required??[]) if(!(key in args)) throw Error('Missing '+key);
      if((name==='read_file'||name==='read_files')&&args.crop!==undefined)validateCropBox(args.crop);
      if(name!=='select_workspace'&&args.workspace!==undefined){
        if(workspaces[args.workspace]){
          callRoot=workspaces[args.workspace];
          entry.workspace=args.workspace;
          entry.root=callRoot;
        }else if(mediaMounts[args.workspace]){
          assertAllowedOnReadOnlyMount(args.workspace);
          isReadOnlyMountCall=true;
          callRoot=mediaMounts[args.workspace].path;
          entry.workspace=args.workspace;
          entry.root=callRoot;
        }else{
          throw Error('Workspace is not configured');
        }
      }
      // Refuse all work if the audit destination has become a link or is unwritable.
      if(!isReadOnlyMountCall)await jailedPath(callRoot,'.agents/remote-audit.jsonl');
      const handle=await fs.open(callAudit,'a'); await handle.close();
      if(convBinding){
        const safety=checkConversationSafetyMode(convBinding,name,args);
        if(!safety.allowed)throw Error(safety.error);
        if(safety.requireExplicitApproval){
          if(!await approve(`[ASK MODE · ${activeConvId}] ${name}`,signal,{forceManual:true})||closing)throw Error('Owner denied tool execution in ask safety mode');
        }
      }
      if(!observing&&!isReadOnlyMountCall&&!['task_follow_up','task_checkpoint','select_workspace','memory_record','snapshot_manager'].includes(name)){
        try{
          const knownPaths=[
            ...(typeof args.path==='string'?[args.path]:[]),
            ...(Array.isArray(args.paths)?args.paths:[]),
            ...(Array.isArray(args.files)?args.files.map(f=>f?.path||f?.file_path).filter(Boolean):[]),
            ...(Array.isArray(args.edits)?args.edits.map(e=>e?.path).filter(Boolean):[]),
            ...(Array.isArray(args.coding_task?.files)?args.coding_task.files.map(f=>f?.path).filter(Boolean):[]),
            ...(Array.isArray(args.coding_task?.edits)?args.coding_task.edits.map(e=>e?.path).filter(Boolean):[]),
            ...(Array.isArray(args.shadow_worktree?.files)?args.shadow_worktree.files.map(f=>f?.path).filter(Boolean):[]),
            ...(Array.isArray(args.shadow_worktree?.edits)?args.shadow_worktree.edits.map(e=>e?.path).filter(Boolean):[])
          ];
          const needsExecScan=name==='dsh_exec'||name==='subagent_exec'||name==='run_command'||Boolean(args.dsh_exec||args.dsh_exec_chain?.length||args.dsh_ptc||args.daemon_exec||args.blender_copilot);
          tmTurnCtx=await beginTimeMachineTurnAsync(callRoot,{
            tool:name,
            conversationId:activeConvId,
            account:activeAcct,
            sessionId:sessionKey,
            transactionId:String(callCtx?.transactionId||'').trim(),
            knownTargetPaths:knownPaths,
            fullScan:needsExecScan
          });
        }catch{}
      }
      checkFollowUps();
      if(!observing){
        await updateFollowUp(()=>{
          const current=followUps.get(callRoot);
          if(current?.status==='active'){
            if(followUpPolicy==='strict'&&now()>=current.dueAt)throw Error(`FOLLOW_UP_REQUIRED: call task_follow_up for ${current.id} with progress and nextStep before further workspace work`);
            return;
          }
          createdFollowUp=true;
          return {id:randomUUID(),root:callRoot,workspace:entry.workspace,status:'active',summary:'Task started: '+name,nextStep:'Report concrete progress, then continue the task',createdAt:now(),updatedAt:now(),dueAt:now()+followUpIntervalMs};
        });
        heartbeat=setInterval(()=>{
          const current=followUps.get(callRoot);
          if(current?.status==='active'&&now()>current.dueAt-60000)current.dueAt=now()+60000;
          publish('tool_running',{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name,summary:'Tool still running or awaiting owner approval'});
        },10000);heartbeat.unref();
      }
      let result;
      if(name==='activity_stream'){
        result=text(await streamActivity(args,signal));
      }else if(name==='task_checkpoint'){
        result=text(await checkpoint(args,callRoot));
      }else if(name==='memory_record'){
        if(args.constitution!==undefined)validateMemoryValue(args.constitution,memoryConstitutionSchema);
        if(args.tasks!==undefined)validateMemoryValue(args.tasks,{type:'array',items:memoryTaskSchema});
        if(args.pdca!==undefined)validateMemoryValue(args.pdca,memoryPdcaSchema);
        const mem=await getMemory(callRoot);
        const action=args.action??(args.pdca?'pdca':'decision');
        const readOnlyMemActions=['brief','search','timeline','get_observations','handbrake','dsh_sessions','cache_status'];
        if(action==='brief'){
          sessionBootstrapped.add(`${path.resolve(callRoot)}::${resolveSessionActorId(args.agentId,sessionKey,'cloud')}`);
          result=text(await mem.buildBrief({workspace:entry.workspace,compact:Boolean(args.compact)}));
        }
        else if(action==='search')result=text(await mem.searchMemory({query:args.query,kind:args.kind,limit:args.limit,workspace:entry.workspace}));
        else if(action==='dsh_sessions')result=text(await mem.queryDshSessions({query:args.query,limit:args.limit,workspace:entry.workspace}));
        else if(action==='timeline')result=text(await mem.timelineMemory({anchorId:args.anchorId,query:args.query,window:args.window,workspace:entry.workspace}));
        else if(action==='get_observations')result=text(await mem.getObservations({ids:args.ids,workspace:entry.workspace}));
        else if(action==='handbrake'){
          result=text(await mem.getHandbrake({date:args.date,tail:args.tail,workspace:entry.workspace}));
        }else if(action==='cache_status'){
          result=text(await mem.getCacheStatus());
        }else{
          if(!await approve(`memory_record ${action}`)||closing)throw Error('Owner denied or bridge shutting down');
          if(action==='compact_context'){
            const ctxBucketKey=resolveContextBucketKey(activeConvId,sessionKey);
            const digest=await mem.buildNotebookDigest();
            const pruned=mem.pruneProjectCaches?await mem.pruneProjectCaches():{removedFiles:0,reclaimedBytes:0};
            const previousContextBytes=getContextBucketBytes(ctxBucketKey)||sessionContextBytes;
            setContextBucketBytes(ctxBucketKey,0);
            sessionHandoffWarnBucket.delete(ctxBucketKey);
            const brief=await mem.buildBrief({workspace:entry.workspace,compact:true});
            result=text({
              status:'context_compacted',
              previousContextBytes,
              previousContextKb:Math.round(previousContextBytes/1024),
              newContextBytes:0,
              prunedCaches:pruned,
              digest,
              compactBrief:brief,
              resumeInstruction:`Context compacted to local disk (${digest.digestPath}). Start a fresh chat tab and call workspace_bootstrap({ workspace: "${entry.workspace}" }) to resume with near-zero input tokens.`
            });
          }else if(action==='sync_notebook'){
            const digest=await mem.buildNotebookDigest();
            const nlmBin=resolveExecutable('nlm')||resolveExecutable('notebooklm-mcp');
            let notebookSync={status:'local_digest_ready',note:'Digest saved to local project cache. Pass notebookId/notebookTitle or use Gemini Notebook tools to upload.',...digest};
            if(nlmBin&&(args.notebookId||args.notebookTitle)){
              try{
                const digestAbs=await jailedPath(callRoot,digest.digestPath);
                let targetNotebookId=args.notebookId||'';
                let createOut=null;
                if(!targetNotebookId&&args.notebookTitle){
                  createOut=await execHeadless({executable:nlmBin,args:['notebook','create',args.notebookTitle],timeoutMs:30000},{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name},signal,()=>digestAbs,{skipApproval:true});
                  const idMatch=String(createOut.stdout||'').match(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/);
                  if(idMatch)targetNotebookId=idMatch[0];
                }
                if(targetNotebookId){
                  const nlmOut=await execHeadless({executable:nlmBin,args:['source','add',targetNotebookId,'--file',digestAbs],timeoutMs:30000},{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name},signal,()=>digestAbs,{skipApproval:true});
                  notebookSync={status:nlmOut.exitCode===0?'synced_to_notebook':'nlm_failed',notebookId:targetNotebookId,exitCode:nlmOut.exitCode,stdout:String(nlmOut.stdout||'').slice(0,1000),stderr:String(nlmOut.stderr||'').slice(0,500),...digest};
                }else if(createOut){
                  notebookSync={status:createOut.exitCode===0?'notebook_created_source_pending':'nlm_failed',exitCode:createOut.exitCode,stdout:String(createOut.stdout||'').slice(0,1000),stderr:String(createOut.stderr||'').slice(0,500),...digest};
                }
              }catch(err){
                notebookSync={status:'nlm_error',error:err.message,...digest};
              }
            }
            result=text(notebookSync);
          }else if(action==='constitution'){
            if(!args.constitution||typeof args.constitution!=='object'||Array.isArray(args.constitution))throw Error('Invalid constitution payload');
            result=text(await mem.updateConstitution(args.constitution));
          }else if(action==='tasks'){
            result=text(await mem.updateTasks({activeGoal:args.activeGoal,tasks:args.tasks,expectedRevision:args.expectedRevision,agentId:args.agentId??'cloud-agent'}));
          }else if(action==='pdca'||action==='charter'){
            const patch={...(args.pdca??{}),...(args.activeGoal?{goal:args.activeGoal}:{})};
            if(patch.executionMode)executionMode=patch.executionMode;
            result=text(await mem.updatePdca(patch,{sessionKey}));
          }else{
            if(!['decision','pitfall','convention'].includes(args.kind)||!args.title?.trim()||!args.reason?.trim())throw Error('Missing kind, title or reason');
            if(args.scope?.some(item=>item.includes('\0')))throw Error('Invalid memory scope');
            result=text(await mem.recordDecision({kind:args.kind,title:args.title,reason:args.reason,scope:args.scope,agentId:args.agentId??'cloud-agent'}));
          }
        }
        if(callRoot===root&&!readOnlyMemActions.includes(action))memoryBrief=await mem.buildBrief();
      }else if(name==='native_job_status'||name==='native_job_cancel'){
        const pollCapMs=callCtx?.isGoogleCloud?Math.max(5000,Number(process.env.BRIDGE_CLOUD_POLL_MAX_MS||22000)):Math.max(5000,Number(process.env.BRIDGE_LOCAL_POLL_MAX_MS||45000));
        const defaultPollWaitMs=callCtx?.isGoogleCloud?Math.min(pollCapMs,Number(process.env.BRIDGE_CLOUD_DEFAULT_POLL_MS||18000)):Math.min(pollCapMs,Number(process.env.BRIDGE_LOCAL_DEFAULT_POLL_MS||8000));
        const resolvePollWaitMs=(rawWait)=>{
          if(rawWait===0)return 0;
          if(Number.isSafeInteger(rawWait)&&rawWait>0)return Math.min(rawWait,pollCapMs);
          return defaultPollWaitMs;
        };
        const annotateRunningPoll=(rec,jobObj)=>{
          if(!jobObj||jobObj.status!=='running')return rec;
          jobObj.pollCount=(jobObj.pollCount||0)+1;
          const nextPollAfterMs=Math.min(15000,2000*Math.pow(2,Math.min(3,jobObj.pollCount-1)));
          const recWait=callCtx?.isGoogleCloud?20000:30000;
          return {...rec,pollCount:jobObj.pollCount,nextPollAfterMs,recommendedWaitMs:recWait,nextAction:`Wait ~${Math.round(nextPollAfterMs/1000)}s or long-poll native_job_status({ jobId: "${jobObj.jobId}", waitMs: ${recWait} })`};
        };
        if(name==='native_job_status'&&Array.isArray(args.jobIds)&&args.jobIds.length>0){
          const uniqueIds=[...new Set(args.jobIds.filter(id=>typeof id==='string'&&id.trim()))];
          const matchedRunning=()=>uniqueIds.map(id=>nativeJobs.get(id)).filter(j=>j&&j.status==='running');
          const waitBudget=resolvePollWaitMs(args.waitMs);
          if(waitBudget>0&&matchedRunning().length>0){
            const runningList=matchedRunning();
            let wt;
            const waitTarget=args.waitAll?Promise.all(runningList.map(j=>j.finished)):Promise.race(runningList.map(j=>j.finished));
            await Promise.race([waitTarget,new Promise(r=>{wt=setTimeout(r,waitBudget);})]);
            clearTimeout(wt);
          }
          const jobsOut=uniqueIds.map(id=>{
            const j=nativeJobs.get(id);
            if(!j)return {jobId:id,status:'expired_or_not_found',terminal:true};
            return annotateRunningPoll(jobRecord(j),j);
          });
          const runningCount=jobsOut.filter(j=>j.status==='running').length;
          const nextPollAfterMs=runningCount>0?Math.max(...jobsOut.map(j=>j.nextPollAfterMs||2000)):0;
          result=text({jobs:jobsOut,total:jobsOut.length,runningCount,terminalCount:jobsOut.length-runningCount,...(runningCount>0?{nextPollAfterMs,recommendedWaitMs:callCtx?.isGoogleCloud?20000:30000}:{})});
        }else{
          const job=args.jobId?nativeJobs.get(args.jobId):undefined;
          if(args.jobId&&!job){
            result=text({jobId:args.jobId,status:'expired_or_not_found',terminal:true,message:'Job ID is no longer active (bridge restarted or job ran on another peer). Do NOT poll native_job_status for this jobId again; inspect workspace files or run verification directly.'});
          }else{
            if(name==='native_job_cancel'&&job.status==='running'){job.controller.abort();await job.finished;}
            if(name==='native_job_status'&&job&&job.status==='running'){
              const maxWait=resolvePollWaitMs(args.waitMs);
              if(maxWait>0){
                let wt;
                await Promise.race([job.finished,new Promise(r=>{wt=setTimeout(r,maxWait);})]);
                clearTimeout(wt);
              }
            }
            result=text(job?annotateRunningPoll(jobRecord(job),job):[...nativeJobs.values()].map(item=>{const {output,...metadata}=jobRecord(item);return metadata;}));
          }
        }
      }else if(name==='check_syntax'){
        const filename=await jailedPath(callRoot,args.path);
        const checked=await checkPolyglotSyntax({
          root:callRoot,
          path:args.path,
          filename,
          execHeadless:(execArgs,ctx,sig,val,opts={})=>execHeadless(execArgs,ctx,sig,val,{...opts,capabilityToken:INTERNAL_SYNTAX_CHECK_TOKEN}),
          approve:msg=>approve(msg),
          closing:()=>closing,
          signal,
          context:{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name}
        });
        result={...text(checked),isError:!checked.ok};
      }else if(name==='read_symbol'){
        if(args.path!==undefined)await jailedPath(callRoot,args.path);
        if(!await approve(`read_symbol ${args.symbol}${args.path?' in '+args.path:''}`)||closing)throw Error('Owner denied or bridge shutting down');
        const found=await readSymbol({root:callRoot,symbol:args.symbol,path:args.path,context_lines:args.context_lines??2,jailedPath});
        result={...text(found),isError:found.found===false};
      }else if(name==='snapshot_manager'){
        const action=args.action??'list';
        const isRead=['list','diff','timeline','trash_list'].includes(action);
        if(!await approve(isRead?`snapshot_manager read (${action})`:`snapshot_manager ${action} ${args.snapshotId??''}`.trim())||closing)throw Error('Owner denied or bridge shutting down');
        result=text(await manageSnapshots({
          root:callRoot,
          action,
          snapshotId:args.snapshotId,
          paths:args.paths,
          conversationId:args.conversationId||activeConvId,
          account:args.account||activeAcct,
          mode:args.mode||'conversation_safe',
          force:Boolean(args.force),
          onRollbackNotice:info=>enqueueRollbackNotice(registryRoot,{...info,workspace:entry.workspace}),
          jailedPath,
          autoindexWorkspace
        }));
      }else if(name==='git_ops'){
        const action=args.action??'status';
        if(!await approve(`git_ops ${action}`)||closing)throw Error('Owner denied or bridge shutting down');
        result=text(await runGitOps({root:callRoot,action,path:args.path,paths:args.paths,ref:args.ref,staged:args.staged,limit:args.limit,context_lines:args.context_lines,start_line:args.start_line,end_line:args.end_line,max_chars:args.max_chars,jailedPath,signal}));
      }else if(name==='verify_artifact'){
        const filename=await jailedPath(callRoot,args.path),extension=path.extname(filename).toLowerCase();
        if(!['.html','.htm','.glb','.png','.jpg','.jpeg','.webp','.svg','.exe'].includes(extension))throw Error('Artifact supports HTML, GLB, PNG, JPG, WEBP, SVG and EXE files');
        if(args.renderPath!==undefined){await jailedPath(callRoot,args.renderPath);if(!/\.html?$/i.test(args.renderPath))throw Error('renderPath must be workspace HTML');}
        if(args.renderPath!==undefined&&extension!=='.glb')throw Error('renderPath is only supported for GLB viewers');
        for(const item of args.bundledData??[]){await jailedPath(callRoot,item);await jailedPath(callRoot,path.join(path.dirname(args.path),item));}
        if(extension!=='.exe'&&(args.smoke!==undefined||args.args!==undefined||args.bundledData!==undefined))throw Error('Smoke arguments and bundledData require an EXE');
        if(extension==='.exe'&&(args.render!==undefined||args.renderPath!==undefined))throw Error('Rendering requires a web/3D artifact');
        if(!await approve('Verify artifact '+JSON.stringify(args))||closing||signal?.aborted)throw Error('Owner denied or verification cancelled');
        const {inspectArtifact,runPerf}=await import('./src/eval/perf.mjs');
        const output=await inspectArtifact({root:callRoot,path:args.path,minBytes:args.minBytes});
        const structureOk=output.ok;
        const executionContext={root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name};
        const verificationSignal=AbortSignal.any([approvalController.signal,...(signal?[signal]:[])]);
        if(output.ok&&extension==='.exe'){
          const bundle=[];
          for(const item of args.bundledData??[]){
            const candidate=await jailedPath(callRoot,path.join(path.dirname(args.path),item));
            let found=false;try{found=(await fs.stat(candidate)).isFile();}catch(error){if(error.code!=='ENOENT')throw error;}
            bundle.push({path:item,source:found?'sidecar':null});
          }
          const missing=bundle.filter(item=>!item.source).map(item=>item.path.replaceAll('\\','/'));
          if(missing.length){
            // PyInstaller's reader understands compressed one-file bundles; names in raw PE bytes do not prove inclusion.
            const script='import json,sys\nfrom PyInstaller.archive.readers import CArchiveReader\na=CArchiveReader(sys.argv[1])\nexpected=json.loads(sys.argv[2])\nentries={n.replace(chr(92),"/"):n for n in a.toc}\nprint(json.dumps({"found":[n for n in expected if n in entries and len(a.extract(entries[n]))==a.toc[entries[n]][2]]}))';
            let checked;
            // Ignore PYTHON* environment overrides and workspace modules while retaining the installed user-site PyInstaller.
            try{checked=await execHeadless({executable:'python',args:['-E','-P','-c',script,filename,JSON.stringify(missing)],timeoutMs:args.timeoutMs??5000},executionContext,verificationSignal,()=>jailedPath(callRoot,args.path));}
            catch(error){if(/Owner denied|cancelled|shutting down|Links denied|Path denied/.test(error.message))throw error;checked={exitCode:null,timedOut:false,stdout:'',stderr:error.message};}
            let found=[];try{if(checked.exitCode===0&&!checked.timedOut){const parsed=JSON.parse(checked.stdout);if(Array.isArray(parsed.found))found=parsed.found;}}catch{}
            for(const item of bundle)if(found.includes(item.path.replaceAll('\\','/')))item.source='pyinstaller';
            output.bundleInspection=checked;
          }
          output.bundledData=bundle;
          for(const item of bundle)if(!item.source)output.diagnostics.push({severity:'error',message:'Missing bundled data: '+item.path});
          if((args.smoke??true)&&!output.diagnostics.length){
            try{output.smoke=await execHeadless({executable:filename,args:args.args??['--help'],cwd:path.dirname(args.path),timeoutMs:args.timeoutMs??5000},executionContext,verificationSignal,()=>jailedPath(callRoot,args.path));}
            catch(error){if(/Owner denied|cancelled|shutting down|Links denied|Path denied/.test(error.message))throw error;output.smoke={exitCode:null,timedOut:false,stdout:'',stderr:error.message};}
            if(output.smoke.exitCode!==0||output.smoke.timedOut)output.diagnostics.push({severity:'error',message:output.smoke.timedOut?'Smoke check timed out; startup health is unconfirmed':'Smoke check exited unsuccessfully'});
          }
        }else if(output.ok&&(args.render??true)){
          if(extension==='.glb'&&!args.renderPath)output.diagnostics.push({severity:'error',message:'GLB rendering requires renderPath and a viewer readiness assertion; use render:false for structural checks only'});
          else try{
            output.render=await runPerf({root:callRoot,url:args.renderPath??args.path,signal:verificationSignal,timeoutMs:args.timeoutMs??30000,expectedAsset:extension==='.glb'?args.path:undefined,requireReady:extension==='.glb'});
            output.diagnostics.push(...output.render.verification.diagnostics);
          }catch(error){
            if(/Package "playwright" not found|Cannot find module 'playwright'|Executable doesn't exist/i.test(error.message)){
              output.renderSkipped='playwright_unavailable';
            }else{
              output.diagnostics.push({severity:'error',message:error.message});
            }
          }
        }
        if(output.ok&&['.html','.htm','.png','.jpg','.jpeg','.webp','.svg'].includes(extension)){
          try{
            output.visualEvaluation=await evaluateVisualOutput({
              root:callRoot,
              target:args.path,
              category:args.visualCategory||'auto',
              jailedPath,
              skipBrowserRender:args.render===false||Boolean(output.renderSkipped)
            });
            const inspRel=output.visualEvaluation?.visualInspectPath;
            if(typeof inspRel==='string'&&inspRel&&!isSensitiveInternalMediaPath(inspRel)){
              try{const inspFull=await jailedPath(callRoot,inspRel);const inspSt=await fs.stat(inspFull);const inspBuf=inspSt.size<=4*1024*1024?await fs.readFile(inspFull):null;await recordRecentMedia({path:inspRel,filename:inspFull,workspace:entry.workspace,mimeType:'image/png',size:inspSt.size,dataBuf:inspBuf,tool:'verify_artifact'});output.visualInspectMedia=`[LOCAL_MEDIA:image|${inspRel}?ws=${encodeURIComponent(entry.workspace)}]`;}catch{}
            }
            if(args.commercialGate===true&&!output.visualEvaluation.commercialReady){
              output.diagnostics.push({severity:'error',message:`Commercial visual gate failed (${output.visualEvaluation.score}/${output.visualEvaluation.minScore}): ${(output.visualEvaluation.defects||[]).join('; ')||'below commercial standard'}`});
            }
            recordSessionVisualEval(sessionVisualGateMap,callRoot,sessionKey,args.path,output.visualEvaluation);
          }catch(veErr){
            if(args.commercialGate===true)output.diagnostics.push({severity:'error',message:veErr.message});
          }
        }
        output.ok=output.ok&&!output.diagnostics.some(item=>item.severity==='error');
        output.scope={structure:structureOk,rendered:Boolean(output.render?.verification.ok),smokeTested:Boolean(output.smoke&&output.smoke.exitCode===0&&!output.smoke.timedOut)};
        const verifyMediaMimes={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.bmp':'image/bmp','.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.ogv':'video/ogg'};
        if(verifyMediaMimes[extension]&&output.ok){
          const vMime=verifyMediaMimes[extension];
          const vKind=vMime.startsWith('video/')?'video':'image';
          const mUrl=mediaUrl(args.path,entry.workspace);
          output.url=mUrl.replace(/^https?:\/\/[^/]+/i,'');
          output.linkFreeMedia=`[LOCAL_MEDIA:${vKind}|${args.path}]`;
          output.localMedia=output.linkFreeMedia;
          try{const vStat=await fs.stat(filename);const mediaBuf=vStat.size<=4*1024*1024?await fs.readFile(filename):null;await recordRecentMedia({path:args.path,filename,workspace:entry.workspace,mimeType:vMime,size:vStat.size,dataBuf:mediaBuf,tool:'verify_artifact'});}catch{}
          output.mobileStudioUrl=studioViewUrl([args.path],entry.workspace);
          output.mobileBundleStudioUrl=buildRecentBundleStudioUrl(entry.workspace,[args.path]);
        }
        result={...text(output),isError:!output.ok};
      }else if(name==='task_follow_up'){
        for(const key of ['summary','nextStep','verification'])if(args[key]!==undefined&&(!args[key].trim()||args[key].length>4000))throw Error('Report fields must contain 1..4000 characters');
        if(args.status==='progress'&&!args.nextStep?.trim())throw Error('Progress requires nextStep');
        if(args.status==='completed'&&!args.verification?.trim())throw Error('Completion requires verification');
        if(args.status==='completed'&&isJevGateEnforced(callRoot)){
          const pendingJevFiles=[...(sessionTouchedFiles.get(jevTouchKey(callRoot,sessionKey))??[])];
          if(pendingJevFiles.length>0){
            const jevCheck=await enforceWorkspaceJevGate({
              root:callRoot,
              touchedFiles:pendingJevFiles,
              autoAttest:true,
              notaryUrl:jevNotaryUrl,
              vaultDir:getTrustedVaultDir(jevVaultDir),
              pythonBin:hostExecutables.python,
              allowTestOrigin:_allowTestJevOrigin
            });
            if(jevCheck.required&&!jevCheck.verified){
              throw Error(`Jev Notary Cryptographic Gate blocked task completion: ${jevCheck.blockingIssues.join('; ')}`);
            }
            sessionTouchedFiles.delete(jevTouchKey(callRoot,sessionKey));
          }
        }
        const hasScopedActiveWork=(scopeRoot,scopeSession,excludeId=null)=>[...runningCalls.values()].some(c=>c.id!==excludeId&&c.root===scopeRoot&&(scopeSession==='default'||!c.sessionKey||c.sessionKey==='default'||c.sessionKey===scopeSession))||liveNativeProcesses(scopeRoot,{sessionKey:scopeSession,convId:activeConvId}).length>0||liveNativeJobs(scopeRoot,{sessionKey:scopeSession,convId:activeConvId}).length>0||[...tasks.values()].some(task=>task.status==='running'&&scopeRoot===root);
        const item=await updateFollowUp(async()=>{
          const current=[...followUps.values()].find(item=>args.followUpId==='active'?item.root===callRoot&&item.status==='active':item.id===args.followUpId);
          if(!current||current.status!=='active')throw Error('Unknown or already closed follow-up');
          if(args.status!=='progress'&&hasScopedActiveWork(callRoot,sessionKey))throw Error('Wait for active work before a terminal report');
          if(args.status!=='progress'&&harnessPromise){
            const h=await harnessPromise;
            if(h?.tools.some(tool=>tool.name==='job_list')){
              const jobs=await h.call('job_list',{});
              if(jobs.isError||!Array.isArray(jobs.value)||jobs.value.some(job=>!['completed','failed','killed'].includes(job.status)))throw Error('Read or stop background jobs before a terminal report');
            }
            if(hasScopedActiveWork(callRoot,sessionKey))throw Error('Wait for active work before a terminal report');
          }
          return {...current,status:args.status==='progress'?'active':args.status,summary:args.summary,nextStep:args.nextStep??'',verification:args.verification??'',updatedAt:now(),dueAt:now()+(args.nextReportInMs??followUpIntervalMs)};
        });
        result=text(item);
      }else if(name==='list_workspaces'){
        if(!await approve('List directory registry')||closing)throw Error('Owner denied or bridge shutting down');
        result=text(workspaceStatus());
      }else if(name==='workspace_bootstrap'){
        if(!await approve(`workspace_bootstrap ${entry.workspace}`)||closing)throw Error('Owner denied or bridge shutting down');
        const bootBucketKey=resolveContextBucketKey(activeConvId,sessionKey);
        result=await executeWorkspaceBootstrap({args,entry,callRoot,callCtx,sessionKey,sessionBootstrapped,triggerPeerCoordSync,getMemory,checkpoint,getXerjProvider,idemJournal,home,executionMode,workspaceStatus,nativeJobs,jobRecord,getEconomizer,getTools,getSessionSignals,buildAgentInstructions,resetSessionContextBudget:()=>{setContextBucketBytes(bootBucketKey,0);sessionHandoffWarnBucket.delete(bootBucketKey);}});
      }else if(name==='harness_skills'){
        const action=args.action??((args.skill||args.skills?.length)?'load':'list');
        if(!await approve(`harness_skills ${action}${args.skill?' '+args.skill:''}`)||closing)throw Error('Owner denied or bridge shutting down');
        result=text(await manageHarnessSkills({root:callRoot,action,harness:args.harness,skill:args.skill,skills:args.skills,query:args.query,resources:args.resources,max_chars:args.max_chars,offset:args.offset,subAction:args.subAction,promptId:args.promptId,variablesJson:args.variablesJson,limit:args.limit,sessionId:sessionKey,forceReload:Boolean(args.forceReload),autoLoad:Boolean(args.autoLoad),dedupe:args.dedupe}));
      }else if(name==='select_workspace'){
        if(!await approve('Select workspace '+args.workspace)||closing)throw Error('Owner denied or bridge shutting down');
        result=text(await setWorkspaces({},args.workspace,true));
      }else if(name==='dsh_exec'){
        const eg=secretEgressGuard.checkExec(sessionKey,{...args,executable:args.executable||args.command});
        if(eg.correlated&&process.env.BRIDGE_ENFORCE_SECRET_EGRESS==='1'){result={...text({exitCode:126,timedOut:false,blockedBySecurityGuard:true,stdout:'',stderr:eg.message,security_correlations:[{...eg,blocked:true}]}),isError:true};}
        else{const rawOutput=await launchHeadless(args,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name,sessionKey,conversationId:activeConvId,isGoogleCloud:Boolean(callCtx?.isGoogleCloud)},signal);
        const output={...compressExecObservation(rawOutput),...(eg.correlated?{security_correlations:[{...eg,blocked:false}]}:{})};
        if(!output.jobId){recordSessionSignal(sessionKey,{ok:output.exitCode===0&&!output.timedOut,errSig:String(output.stderr||'').slice(0,120),timedOut:Boolean(output.timedOut),cleanTestPass:output.exitCode===0&&!output.timedOut});}
        result={...text(output),isError:!output.jobId&&(output.exitCode!==0||output.timedOut)};}
      }else if(name==='dsh_ptc'){
        const mem=await getMemory(callRoot);
        const ptcOut=await runBridgeDshPtcCall({
          root:callRoot,workspaceName:entry.workspace,home,args,jailedPath,
          xerjProvider:getXerjProvider(callRoot),memoryEngine:mem,redact,approve,
          isClosing:()=>closing,execHeadless,callId:entry.id,scheduler,getTools,
          peerConfigPath,installation,signal
        });
        if(Array.isArray(ptcOut.touchedFiles)&&ptcOut.touchedFiles.length){
          recordTouchedForJev(callRoot,ptcOut.touchedFiles,sessionKey);
          await mem.recordAutoEpisode({tool:'dsh_ptc',files:ptcOut.touchedFiles,summary:`PTC program modified ${ptcOut.touchedFiles.join(', ')}`});
          void autoindexWorkspace(callRoot);
        }
        result={...text(ptcOut),isError:!ptcOut.ok};
      }else if(name==='subagent_exec'){
        const mem=await getMemory(callRoot),brief=await mem.buildBrief({workspace:entry.workspace,compact:true});
        if(args.coding_task!==undefined){
          const ct=args.coding_task;
          if(!ct||typeof ct!=='object'||Array.isArray(ct))throw Error('Invalid coding_task payload');
          for(const f of args.files??[])await jailedPath(callRoot,normalizeWorkspaceRelPath(callRoot,f));
          let resolvedOracle=null;
          if(ct.oracle?.executable){
            const rawCtExec=ct.oracle.executable;
            const resolvedCtExec=resolveExecutable(rawCtExec);
            if(typeof rawCtExec!=='string'||rawCtExec.includes('\0')||!path.isAbsolute(resolvedCtExec))throw Error('Absolute executable path required for coding_task oracle');
            assertAllowedHostExecutable(rawCtExec,resolvedCtExec,callRoot,workspaces);
            resolvedOracle={executable:resolvedCtExec,args:ct.oracle.args||[],timeoutMs:ct.oracle.timeoutMs||60000};
          }
          if(!await approve(`subagent_exec coding_task (${args.agent})\n${args.prompt.slice(0,1200)}`)||closing)throw Error('Owner denied or bridge shutting down');
          const vgrCtx=await createSwitchyardVgrContext({
            callRoot,
            workspaceName:entry.workspace,
            callId:entry.id,
            sessionKey,
            requestedAgent:args.agent||'auto',
            explicitModel:args.model||null,
            routingCfg:args.routing||null,
            escalateOnFailure:ct.escalateOnFailure,
            spec:args.prompt,
            initialFiles:(args.files||[]).map(f=>normalizeWorkspaceRelPath(callRoot,f)),
            skills:args.skills,
            extraArgs:args.args,
            cwd:args.cwd,
            timeoutMs:args.timeoutMs??180000,
            syncWaitMs:args.syncWaitMs??120000,
            memoryBrief:brief,
            signal
          });
          const ctOut=await runCodingTask({
            root:callRoot,
            spec:args.prompt,
            agent:vgrCtx.initialDecision.tier,
            oracle:resolvedOracle,
            invariants:ct.invariants||[],
            maxCycles:ct.maxCycles??3,
            promote:ct.promote!==false,
            staticReview:ct.staticReview,
            jailedPath,
            workerRunner:vgrCtx.workerRunner
          });
          ctOut.switchyard=await vgrCtx.finalizeVgrOutcome(ctOut);
          if(ctOut.ok&&ctOut.promoted&&Array.isArray(ctOut.promotedFiles)&&ctOut.promotedFiles.length){
            recordTouchedForJev(callRoot,ctOut.promotedFiles,sessionKey);
            await mem.recordAutoEpisode({agentId:`subagent:${ctOut.switchyard.finalTier}`,tool:name,files:ctOut.promotedFiles,summary:`Subagent coding_task ${ctOut.switchyard.finalTier}: ${args.prompt.slice(0,160)}`});
            void autoindexWorkspace(callRoot);
            if(callRoot===root)memoryBrief=await mem.buildBrief();
          }
          result={...text(ctOut),isError:!ctOut.ok};
        }else{
          const parentActor=resolveSessionActorId(undefined,sessionKey,'cloud');
          const subActor=`${args.agent}-${String(entry.id).slice(0,6)}`;
          const isReadOnlyVerifier=args.role==='verifier';
          const verifierPreHashes=new Map();
          if(isReadOnlyVerifier){
            for(const f of args.files??[]){try{verifierPreHashes.set(f,sha256Hex(await fs.readFile(await jailedPath(callRoot,f))));}catch{}}
          }else if(!args.isolated&&(args.files??[]).length){
            const subClaimCheck=await checkSharedClaimConflicts({
              root:callRoot,
              actor:subActor,
              parentActor,
              targetPaths:args.files??[]
            });
            if(!subClaimCheck.ok)throw Error(`CLAIM_CONFLICT: ${subClaimCheck.message}`);
            await dispatchSharedProgress({
              root:callRoot,
              jailedPath,
              action:'claim',
              payload:{
                actor:subActor,
                node:serverName,
                files:args.files,
                intent:`subagent_exec (${args.agent}): ${args.prompt.slice(0,120)}`,
                ttlMs:Math.min(3600000,Math.max(60000,Number(args.timeoutMs)||300000))
              }
            }).catch(()=>{});
          }
          const [preSubPeer,preSubCp]=args.isolated?[null,null]:await Promise.all([
            getPeerProgressDigest({root:callRoot,viewerActor:parentActor}).catch(()=>null),
            checkpoint({action:'load'},callRoot,{skipApproval:true}).catch(()=>null)
          ]);
          const releaseSubLease=async()=>{
            if(!isReadOnlyVerifier&&!args.isolated&&(args.files??[]).length){
              await dispatchSharedProgress({root:callRoot,jailedPath,action:'release',payload:{actor:subActor,files:args.files}}).catch(()=>{});
            }
          };
          const finalizeSubagent=async(output,appliedSkills=[])=>{
            await releaseSubLease();
            if(output.exitCode!==0||output.timedOut)return {};
            void autoindexWorkspace(callRoot);
            const postDiagnostics=[];
            for(const f of args.files??[]){
              try{
                const targetFile=await jailedPath(callRoot,f);
                const content=await fs.readFile(targetFile,'utf8');
                const diags=await validateContentSyntax({path:f,filename:targetFile,content,execHeadless:(execArgs,ctx,sig,val,opts={})=>execHeadless(execArgs,ctx,sig,val,{...opts,capabilityToken:INTERNAL_SYNTAX_CHECK_TOKEN}),launchHeadless,context:{root:callRoot,callId:entry.id,tool:name},signal:undefined,skipApproval:true});
                postDiagnostics.push(...diags);
              }catch{}
            }
            const {extractSubagentEvolutionNotes}=await import('./src/ide/ide-subagents.mjs');
            const evoNotes=extractSubagentEvolutionNotes(output.stdout||'');
            let subLearnedRecorded=[];
            if(!args.isolated&&evoNotes.learned.length){
              subLearnedRecorded=await persistLearnedToMemory(mem,evoNotes.learned,subActor).catch(()=>[]);
            }
            await mem.recordAutoEpisode({agentId:`subagent:${args.agent}`,tool:name,files:args.files??[],summary:`Subagent ${args.agent}${appliedSkills?.length?` [skills: ${appliedSkills.map(s=>s.name).join(',')}]`:''}: ${args.prompt.slice(0,160)}`,...(evoNotes.nextStep?{nextStep:evoNotes.nextStep}:{})});
            if(!args.isolated){
              await dispatchSharedProgress({
                root:callRoot,
                jailedPath,
                action:'report',
                payload:{
                  actor:subActor,
                  title:`Subagent ${args.agent}`,
                  status:'completed',
                  summary:args.prompt.slice(0,220),
                  ...(evoNotes.learned.length?{learned:evoNotes.learned.join(' | ')}:{}),
                  ...(evoNotes.nextStep?{nextStep:evoNotes.nextStep}:{}),
                  files:args.files??[],
                  testsPassed:true
                }
              }).catch(()=>{});
              void triggerPeerCoordSync(callRoot,entry.workspace,Boolean(callCtx?.isPeerSync));
            }
            let mutatedTargets=args.files??[];
            if(isReadOnlyVerifier){
              mutatedTargets=[];
              for(const f of args.files??[]){try{const curH=sha256Hex(await fs.readFile(await jailedPath(callRoot,f)));if(verifierPreHashes.get(f)!==curH)mutatedTargets.push(f);}catch{}}
            }
            if(mutatedTargets.length){
              recordTouchedForJev(callRoot,mutatedTargets,sessionKey);
              await recordSelfAmbientTouch(callRoot,mutatedTargets).catch(()=>{});
            }
            if(callRoot===root)memoryBrief=await mem.buildBrief();
            return {syntaxDiagnostics:postDiagnostics,jevPendingFiles:[...(sessionTouchedFiles.get(jevTouchKey(callRoot,sessionKey))??[])],...(isReadOnlyVerifier&&mutatedTargets.length?{verifierMutatedFiles:mutatedTargets}:{}),...(subLearnedRecorded.length?{learnedRecorded:subLearnedRecorded}:{}),...(evoNotes.nextStep?{harvestedNextStep:evoNotes.nextStep}:{})};
          };
          let capturedSkills=[];
          let rawSubResult;
          const liveSig={
            ...getSessionSignals(sessionKey),
            ...(preSubPeer?.latestHandoff?{escalatedFromPeer:true}:{})
          };
          try{
            rawSubResult=await runSubagent({
              root:callRoot,
              agent:args.agent,
              model:args.model,provider:args.provider,baseUrl:args.baseUrl,apiKeyEnv:args.apiKeyEnv,api:args.api,role:args.role,workerTier:args.workerTier,briefPath:args.briefPath,reportPath:args.reportPath,reviewPackagePath:args.reviewPackagePath,
              routing:{...(args.routing||{}),sessionKey,recentSignals:liveSig},
              sessionKey,
              nodeName:serverName,
              prompt:args.prompt,
              files:args.files,
              skills:args.skills,
              extraArgs:args.args,
              cwd:args.cwd,
              workspace:entry.workspace,
              worktree:Boolean(args.worktree),
              keepWorktree:Boolean(args.keepWorktree),
              isolated:Boolean(args.isolated),
              freehandMode:args.freehandMode??'auto',
              bypassCircuitBreaker:Boolean(args.bypassCircuitBreaker),
              stallTimeoutMs:args.stallTimeoutMs,
              timeoutMs:args.timeoutMs,
              syncWaitMs:args.syncWaitMs,
              background:args.background,
              memoryBrief:brief,
              peerDigest:preSubPeer?.peerDigest??null,
              nextStepHint:preSubCp?.nextStep??null,
              jailedPath,
              dshHome:home,
              dshRunner:runner,
              approve,
              launchHeadless:subagentLauncher
                ?(execArgs,ctx,sig)=>subagentLauncher(execArgs,ctx,sig)
                :(execArgs,ctx,sig,opts={})=>launchHeadless(execArgs,ctx,sig,{...opts,capabilityToken:SUBAGENT_EXEC_TOKEN,onSettle:out=>finalizeSubagent(out,capturedSkills)}),
              context:{root:callRoot,workspace:entry.workspace,callId:entry.id,sessionId:sessionKey,tool:name,isGoogleCloud:Boolean(callCtx?.isGoogleCloud)},
              signal
            });
          }catch(subErr){
            await releaseSubLease();
            throw subErr;
          }
          const subResult=compressExecObservation(rawSubResult);
          capturedSkills=subResult.appliedSkills??[];
          if(!subResult.jobId){
            const subOk=subResult.exitCode===0&&!subResult.timedOut;
            recordSessionSignal(sessionKey,{
              ok:subOk,
              errSig:String(subResult.stderr||'').slice(0,120),
              timedOut:Boolean(subResult.timedOut),
              cleanTestPass:subOk
            });
            if(subOk){
              const extra=await finalizeSubagent(subResult,capturedSkills);
              Object.assign(subResult,extra);
            }else{
              await releaseSubLease();
            }
          }
          result={...text(subResult),isError:!subResult.jobId&&(subResult.exitCode!==0||subResult.timedOut)};
        }
      }else if(name==='batch_action'){
        // Validate nested inputs and every path before the first requested side effect.
        let batchReads;
        if(args.reads!==undefined){
          if(!args.reads||typeof args.reads!=='object'||Array.isArray(args.reads))throw Error('Invalid batch reads');
          batchReads=Object.fromEntries(Object.entries(args.reads).filter(([,v])=>v!==undefined&&v!==null));
          for(const [key,maximum] of [['max_chars',batchReadLimits.maxChars],['max_total_chars',batchReadLimits.maxTotalChars]]){
            if(Number.isSafeInteger(batchReads[key])&&batchReads[key]>maximum)batchReads[key]=maximum;
          }
          for(const [key,val] of Object.entries(batchReads)){
            const s=batchReadProperties[key];
            if(!s||(s.type==='array'?!Array.isArray(val)||val.length<(s.minItems??0)||val.length>(s.maxItems??Infinity)||val.some(item=>typeof item!=='string'||item.includes('\0')):typeof val!==s.type.replace('integer','number'))||(s.type==='integer'&&(!Number.isSafeInteger(val)||val<(s.minimum??0)||val>(s.maximum??Infinity)))||(s.enum&&!s.enum.includes(val)))throw Error('Invalid batch reads');
          }
          if(batchReads.crop!==undefined)validateCropBox(batchReads.crop);
          if(['path','paths','glob'].filter(key=>batchReads[key]!==undefined).length!==1)throw Error('Choose exactly one of path, paths or glob in reads');
          if(batchReads.end_line!==undefined&&batchReads.end_line<(batchReads.start_line??1))throw Error('end_line must be >= start_line');
          for(const filename of batchReads.paths??(batchReads.path!==undefined?[batchReads.path]:[]))await jailedPath(callRoot,filename);
        }
        if(args.searches!==undefined){
          if(!args.searches.length)throw Error('Invalid batch searches');
          for(const item of args.searches){
            if(!item||Array.isArray(item)||Object.keys(item).some(k=>!['query','symbol','path','paths','glob','dir','outline','skill','context_pack','task_pack','repo_map','blast_radius','call_graph','dead_code','code_audit','confidence','ast_pattern','trim_pack','clone_detect','knowledge_graph','graphify','visual_eval','visual_category','vision','categories','ocr','decisionVerify','autoEscalateDecision','grid','offset','planId','journalId','mode','outputDir','outputWorkspace','mountName','mountPath','personaloop','persona','profession','tier','goal','seed','steps','browser','actions','lang','limit'].includes(k)))throw Error('Invalid batch searches');
            if(![item.query,item.symbol,item.outline,item.skill,item.context_pack,item.task_pack,item.blast_radius,item.call_graph,item.code_audit,item.ast_pattern,item.trim_pack,item.graphify,item.visual_eval,item.vision,item.personaloop,item.browser].some(v=>typeof v==='string'&&v.trim())&&item.repo_map!==true&&item.dead_code!==true&&item.clone_detect!==true&&item.knowledge_graph!==true)throw Error('Each search item requires query, symbol, outline, skill, context_pack, repo_map, blast_radius, call_graph, dead_code, code_audit, ast_pattern, trim_pack, clone_detect, knowledge_graph, graphify, visual_eval, vision, personaloop, or browser');
            for(const k of ['query','symbol','path','glob','dir','outline','skill','context_pack','task_pack','blast_radius','call_graph','code_audit','ast_pattern','trim_pack','graphify','visual_eval','visual_category','vision','grid','planId','journalId','mode','outputDir','outputWorkspace','mountName','mountPath','personaloop','persona','profession','tier','goal','browser','lang'])if(item[k]!==undefined&&(typeof item[k]!=='string'||item[k].includes('\0')))throw Error('Invalid batch searches');
            if(item.vision!==undefined&&!['inspect','contact_sheet','compare','curate_plan','curate_apply','curate_undo','mount_list','mount_add','mount_remove'].includes(item.vision))throw Error('Invalid batch searches');
            if(item.grid!==undefined&&!['2x2','3x3','4x4','5x5'].includes(item.grid))throw Error('Invalid batch searches');
            if(item.mode!==undefined&&!['copy','xmp_sidecar','move','hardlink'].includes(item.mode))throw Error('Invalid batch searches');
            if(item.offset!==undefined&&(!Number.isSafeInteger(item.offset)||item.offset<0||item.offset>10000))throw Error('Invalid batch searches');
            for(const arrK of ['paths','categories']){if(item[arrK]!==undefined&&(!Array.isArray(item[arrK])||item[arrK].length>64||item[arrK].some(x=>typeof x!=='string'||x.includes('\0'))))throw Error('Invalid batch searches');}
            for(const boolK of ['ocr','decisionVerify','autoEscalateDecision']){if(item[boolK]!==undefined&&typeof item[boolK]!=='boolean')throw Error('Invalid batch searches');}
            if(item.seed!==undefined&&(!Number.isSafeInteger(item.seed)||item.seed<0||item.seed>2147483647))throw Error('Invalid batch searches');
            if(item.steps!==undefined&&(!Number.isSafeInteger(item.steps)||item.steps<1||item.steps>60))throw Error('Invalid batch searches');
            if(item.code_audit!==undefined&&!['fast','full','diff','defend','verify','jev','jev_verify'].includes(item.code_audit))throw Error('Invalid batch searches');
            if(item.visual_category!==undefined&&!['auto','interface','photo','design','android'].includes(item.visual_category))throw Error('Invalid batch searches');
            if(item.confidence!==undefined&&(!Number.isSafeInteger(item.confidence)||item.confidence<0||item.confidence>100))throw Error('Invalid batch searches');
            for(const k of ['repo_map','dead_code','clone_detect','knowledge_graph'])if(item[k]!==undefined&&typeof item[k]!=='boolean')throw Error('Invalid batch searches');
            if(item.actions!==undefined&&(!Array.isArray(item.actions)||item.actions.length>20))throw Error('Invalid batch searches');
            if(item.limit!==undefined&&(!Number.isSafeInteger(item.limit)||item.limit<1||item.limit>32000))throw Error('Invalid batch searches');
            if(item.path!==undefined)await jailedPath(callRoot,item.path);
            if(item.paths!==undefined){for(const vp of item.paths)await jailedPath(callRoot,vp);}
            if(item.dir!==undefined&&!['mount_add'].includes(item.vision))await jailedPath(callRoot,item.dir);
            if(item.outline!==undefined)await jailedPath(callRoot,item.outline);
            if(item.visual_eval!==undefined&&!/^(?:https?:\/\/|android:(?:s22|note)$|(?:s22|note)$)/i.test(item.visual_eval))await jailedPath(callRoot,item.visual_eval);
            if(item.browser!==undefined&&!/^https?:\/\//i.test(item.browser))await jailedPath(callRoot,item.browser);
          }
        }
        if(args.checkpoint!==undefined){
          if(!args.checkpoint||Array.isArray(args.checkpoint)||Object.keys(args.checkpoint).some(k=>!['goal','summary','learned','nextStep','verification','expectedRevision'].includes(k)))throw Error('Invalid batch checkpoint');
          for(const key of ['goal','summary','nextStep'])if(typeof args.checkpoint[key]!=='string'||!args.checkpoint[key].trim()||args.checkpoint[key].length>8000)throw Error('Checkpoint requires goal, summary and nextStep (1..8000 characters)');
          if(args.checkpoint.learned!==undefined&&(typeof args.checkpoint.learned!=='string'||args.checkpoint.learned.length>4000))throw Error('Invalid batch checkpoint');
          if(args.checkpoint.verification!==undefined&&(typeof args.checkpoint.verification!=='string'||args.checkpoint.verification.length>8000))throw Error('Invalid batch checkpoint');
          if(args.checkpoint.expectedRevision!==undefined&&(!Number.isSafeInteger(args.checkpoint.expectedRevision)||args.checkpoint.expectedRevision<0))throw Error('Invalid batch checkpoint');
        }
        if(args.follow_up!==undefined){
          if(!args.follow_up||Array.isArray(args.follow_up)||Object.keys(args.follow_up).some(k=>!['followUpId','status','summary','nextStep','verification','nextReportInMs'].includes(k)))throw Error('Invalid batch follow_up');
          if(!['progress','completed','blocked','cancelled'].includes(args.follow_up.status))throw Error('Invalid batch follow_up');
          if(typeof args.follow_up.summary!=='string'||!args.follow_up.summary.trim()||args.follow_up.summary.length>4000)throw Error('Invalid batch follow_up');
          for(const k of ['nextStep','verification'])if(args.follow_up[k]!==undefined&&(typeof args.follow_up[k]!=='string'||!args.follow_up[k].trim()||args.follow_up[k].length>4000))throw Error('Invalid batch follow_up');
          if(args.follow_up.status==='progress'&&!args.follow_up.nextStep?.trim())throw Error('Progress requires nextStep');
          if(args.follow_up.status==='completed'&&!args.follow_up.verification?.trim())throw Error('Completion requires verification');
          if(args.follow_up.nextReportInMs!==undefined&&(!Number.isSafeInteger(args.follow_up.nextReportInMs)||args.follow_up.nextReportInMs<1000||args.follow_up.nextReportInMs>86400000))throw Error('Invalid batch follow_up');
        }
        if(args.plan!==undefined&&Buffer.byteLength(args.plan)>64000)throw Error('Plan too large');
        if(args.plan)await jailedPath(callRoot,'TASK_PLAN.md',true);
        for(const f of args.files??[]){
          if(!f||Array.isArray(f)||Object.keys(f).some(k=>!['path','file_path','content','encoding'].includes(k))||(f.path!==undefined&&f.file_path!==undefined&&f.path!==f.file_path)||typeof (f.path??f.file_path)!=='string'||typeof f.content!=='string'||!['utf8','base64'].includes(f.encoding??'utf8')||Buffer.byteLength(f.content)>48*1024*1024)throw Error('Invalid file payload');
          await jailedPath(callRoot,f.path??f.file_path,true);
        if(args.shadow_worktree?.executable){const rawSwExec=args.shadow_worktree.executable;const resolvedSwExec=resolveExecutable(rawSwExec);if(typeof rawSwExec!=='string'||rawSwExec.includes('\x00')||!path.isAbsolute(resolvedSwExec))throw Error('Absolute executable path required for shadow_worktree');assertAllowedHostExecutable(rawSwExec,resolvedSwExec,callRoot,workspaces);}
        if(args.coding_task!==undefined){
          if(!args.coding_task||typeof args.coding_task!=='object'||Array.isArray(args.coding_task)||typeof args.coding_task.spec!=='string'||!args.coding_task.spec.trim())throw Error('coding_task requires a non-empty spec');
          if(args.coding_task.oracle?.executable){
            const rawCtExec=args.coding_task.oracle.executable;
            const resolvedCtExec=resolveExecutable(rawCtExec);
            if(typeof rawCtExec!=='string'||rawCtExec.includes('\x00')||!path.isAbsolute(resolvedCtExec))throw Error('Absolute executable path required for coding_task oracle');
            assertAllowedHostExecutable(rawCtExec,resolvedCtExec,callRoot,workspaces);
          }
        }
          if(f.path!==undefined&&f.file_path!==undefined&&f.path!==f.file_path)throw Error('Conflicting file paths');
          if(Buffer.byteLength(f.content,f.encoding??'utf8')>32*1024*1024)throw Error('File too large (maximum 32 MiB)');
        }
        const editedFiles=new Map();
        for(const edit of args.edits??[]){
          const hasUnifiedDiff=typeof edit?.unified_diff==='string'&&Boolean(edit.unified_diff.trim());
          const hasLineRangePatch=(edit?.old_string===undefined||edit?.old_string==='')&&edit?.start_line!==undefined&&edit?.end_line!==undefined&&typeof edit?.new_string==='string';
          const hasStandardEdit=typeof edit?.old_string==='string'&&Boolean(edit.old_string)&&typeof edit?.new_string==='string';
          if(!edit||typeof edit.path!=='string'||(!hasUnifiedDiff&&!hasLineRangePatch&&!hasStandardEdit)||(edit.replace_all!==undefined&&typeof edit.replace_all!=='boolean')||(edit.start_line!==undefined&&(!Number.isSafeInteger(edit.start_line)||edit.start_line<1))||(edit.end_line!==undefined&&(!Number.isSafeInteger(edit.end_line)||edit.end_line<(edit.start_line??1)))||(edit.expected_line_hash!==undefined&&(typeof edit.expected_line_hash!=='string'||edit.expected_line_hash.length<6||edit.expected_line_hash.length>64))||(edit.anchor_start!==undefined&&typeof edit.anchor_start!=='string')||(edit.anchor_end!==undefined&&typeof edit.anchor_end!=='string')||Object.keys(edit).some(key=>!['path','old_string','new_string','unified_diff','encoding','replace_all','start_line','end_line','expected_line_hash','anchor_start','anchor_end'].includes(key))||(edit.encoding!==undefined&&!['utf8','base64'].includes(edit.encoding)))throw Error('Invalid edit payload');
          const healedEditPath=healRedundantWorkspaceSubpath(callRoot,entry.workspace,edit.path);
          const target=await jailedPath(callRoot,healedEditPath,true);
          if(!editedFiles.has(healedEditPath)){
            const stat=await fs.stat(target);
            if(!stat.isFile()||stat.size>32*1024*1024)throw Error(`Editable file required: ${healedEditPath}`);
            editedFiles.set(healedEditPath,{target,original:await fs.readFile(target,'utf8'),content:null});
            editedFiles.get(healedEditPath).content=editedFiles.get(healedEditPath).original;
          }
          const item=editedFiles.get(healedEditPath);
          item.content=applySurgicalEdit(item.content,edit,healedEditPath);
          if(Buffer.byteLength(item.content)>32*1024*1024)throw Error(`Edited file too large: ${healedEditPath}`);
        }
        for(const file of args.files??[])if(editedFiles.has(file.path??file.file_path))throw Error('A path cannot be both written and edited in one batch');
        if(args.dsh_exec){
          const rawExec=args.dsh_exec;
          if(rawExec.executable!==undefined&&rawExec.command!==undefined&&rawExec.executable!==rawExec.command)throw Error('Conflicting dsh_exec executable and command');
          const payload={...rawExec,executable:rawExec.executable??rawExec.command};
          delete payload.command;
          const schema=tools.find(tool=>tool.name==='dsh_exec').inputSchema;
          for(const [key,value] of Object.entries(payload)){
            const s=schema.properties[key];
            if(!s||(s.type==='array'?!Array.isArray(value)||value.length>256||value.some(item=>typeof item!=='string'||item.includes('\0')):s.type==='integer'?!Number.isSafeInteger(value)||value<s.minimum||value>s.maximum:typeof value!==s.type)||(s.enum&&!s.enum.includes(value)))throw Error('Invalid native batch arguments');
          }
          if(typeof payload.executable!=='string'||payload.executable.includes('\0')||!path.isAbsolute(resolveExecutable(payload.executable)))throw Error('Absolute executable path required');
          assertAllowedHostExecutable(payload.executable,resolveExecutable(payload.executable),payload.workspace?workspaces[payload.workspace]:callRoot,workspaces);
          if(!payload.background&&(payload.timeoutMs??120000)>600000)throw Error('Invalid foreground timeout');
          if(payload.workspace&&!workspaces[payload.workspace])throw Error('Workspace is not configured');
          await jailedPath(payload.workspace?workspaces[payload.workspace]:callRoot,payload.cwd??'.');
        }
        if(args.dsh_exec_parallel!==undefined&&typeof args.dsh_exec_parallel!=='boolean')throw Error('dsh_exec_parallel must be boolean');
        if(args.dsh_exec_chain!==undefined){
          if(!Array.isArray(args.dsh_exec_chain)||!args.dsh_exec_chain.length||args.dsh_exec_chain.length>8)throw Error('dsh_exec_chain must be 1..8 items');
          const schema=tools.find(tool=>tool.name==='dsh_exec').inputSchema;
          for(const rawExec of args.dsh_exec_chain){
            if(!rawExec||typeof rawExec!=='object'||Array.isArray(rawExec))throw Error('Invalid dsh_exec_chain step');
            if(rawExec.executable!==undefined&&rawExec.command!==undefined&&rawExec.executable!==rawExec.command)throw Error('Conflicting dsh_exec executable and command');
            const payload={...rawExec,executable:rawExec.executable??rawExec.command};
            delete payload.command;
            for(const [key,value] of Object.entries(payload)){
              const s=schema.properties[key];
              if(!s||(s.type==='array'?!Array.isArray(value)||value.length>256||value.some(item=>typeof item!=='string'||item.includes('\0')):s.type==='integer'?!Number.isSafeInteger(value)||value<s.minimum||value>s.maximum:typeof value!==s.type)||(s.enum&&!s.enum.includes(value)))throw Error('Invalid dsh_exec_chain arguments');
            }
            if(typeof payload.executable!=='string'||payload.executable.includes('\0')||!path.isAbsolute(resolveExecutable(payload.executable)))throw Error('Absolute executable path required');
            assertAllowedHostExecutable(payload.executable,resolveExecutable(payload.executable),payload.workspace?workspaces[payload.workspace]:callRoot,workspaces);
            if((payload.timeoutMs??120000)>600000)throw Error('Invalid foreground timeout in dsh_exec_chain');
            if(payload.workspace&&!workspaces[payload.workspace])throw Error('Workspace is not configured');
            await jailedPath(payload.workspace?workspaces[payload.workspace]:callRoot,payload.cwd??'.');
          }
        }
        if(args.daemon_exec!==undefined){
          if(!args.daemon_exec||typeof args.daemon_exec!=='object'||Array.isArray(args.daemon_exec))throw Error('Invalid daemon_exec payload');
          const dAction=args.daemon_exec.action??'exec';
          if(!['exec','kernel_exec','pty_start','pty_send','pty_read','pty_interrupt','start','status','stop','list','kill'].includes(dAction))throw Error('Invalid daemon_exec action');
          if(['exec','kernel_exec','start','pty_start'].includes(dAction)||args.daemon_exec.executable!==undefined){
            const rawDaemonExec=args.daemon_exec.executable??(dAction==='kernel_exec'?'python':'node');
            const resolvedDaemonExec=resolveExecutable(rawDaemonExec);
            if(typeof rawDaemonExec!=='string'||rawDaemonExec.includes('\0')||!path.isAbsolute(resolvedDaemonExec))throw Error('Absolute executable path required for daemon_exec');
            assertAllowedHostExecutable(rawDaemonExec,resolvedDaemonExec,callRoot,workspaces);
            await jailedPath(callRoot,args.daemon_exec.cwd??'.');
          }else if(args.daemon_exec.cwd!==undefined){
            await jailedPath(callRoot,args.daemon_exec.cwd);
          }
        }
        let validatedBlenderCoPilot=null;
        if(args.blender_copilot!==undefined){
          validatedBlenderCoPilot=await validateBlenderCoPilotBatchConfig(args.blender_copilot,{callRoot,jailedPath});
        }
        if(args.shadow_worktree?.executable){const rawSwExec=args.shadow_worktree.executable;const resolvedSwExec=resolveExecutable(rawSwExec);if(typeof rawSwExec!=='string'||rawSwExec.includes('\0')||!path.isAbsolute(resolvedSwExec))throw Error('Absolute executable path required for shadow_worktree');assertAllowedHostExecutable(rawSwExec,resolvedSwExec,callRoot,workspaces);}
        if(args.peerVerifyExec!==undefined){
          if(!args.peerVerifyExec||typeof args.peerVerifyExec!=='object'||Array.isArray(args.peerVerifyExec)||typeof args.peerVerifyExec.executable!=='string')throw Error('Invalid peerVerifyExec payload');
          const resolvedPeerExec=resolveExecutable(args.peerVerifyExec.executable);
          assertAllowedHostExecutable(args.peerVerifyExec.executable,resolvedPeerExec,callRoot,workspaces);
        }
        if(args.autoRepair?.endpoint){
          let parsedLlmUrl;
          try{parsedLlmUrl=new URL(args.autoRepair.endpoint);}catch{throw Error('Invalid autoRepair endpoint URL');}
          const configuredOrigin=process.env.BRIDGE_LOCAL_LLM_URL?(()=>{try{return new URL(process.env.BRIDGE_LOCAL_LLM_URL).origin;}catch{return null;}})():null;
          const isLoopbackHost=['127.0.0.1','localhost','::1','[::1]'].includes(parsedLlmUrl.hostname.toLowerCase());
          if(!['http:','https:'].includes(parsedLlmUrl.protocol)||(!isLoopbackHost&&parsedLlmUrl.origin!==configuredOrigin)){
            throw Error('autoRepair endpoint must be a loopback address (127.0.0.1 / localhost) or match BRIDGE_LOCAL_LLM_URL');
          }
        }
        if(args.executionMode!==undefined){
          if(!['task_mode','one_shot','interactive'].includes(args.executionMode))throw Error('Invalid executionMode');
          executionMode=args.executionMode;
        }
        if(args.pdca!==undefined)validateMemoryValue(args.pdca,memoryPdcaSchema);
        const parts=[];
        if(Array.isArray(args.searches))parts.push(`${args.searches.length} search(es)`);
        if(batchReads)parts.push('reads');
        if(args.plan)parts.push('plan');
        if(args.pdca)parts.push(`pdca:${args.pdca.phase??'update'}`);
        if(Array.isArray(args.files))parts.push(`${args.files.length} file(s): ${args.files.slice(0,4).map(f=>f.path||f.file_path).join(', ')}`);
        if(Array.isArray(args.edits))parts.push(`${args.edits.length} edit(s): ${args.edits.slice(0,4).map(e=>e.path).join(', ')}`);
        if(args.dsh_exec)parts.push(`exec ${args.dsh_exec.executable??args.dsh_exec.command} ${JSON.stringify((args.dsh_exec.args??[]).slice(0,4))}`);
        if(Array.isArray(args.dsh_exec_chain))parts.push(`exec_chain(${args.dsh_exec_chain.map(s=>`${s.executable??s.command} ${JSON.stringify((s.args??[]).slice(0,3))}`).join(' -> ')})`);
        if(args.daemon_exec)parts.push(`daemon:${args.daemon_exec.session??'default'}`);
        if(validatedBlenderCoPilot)parts.push(`blender_copilot:${validatedBlenderCoPilot.action}`);
        if(args.checkpoint)parts.push('checkpoint');
        if(args.follow_up)parts.push(`follow_up:${args.follow_up.status}`);
        if(args.shadow_worktree&&args.shadow_worktree.enabled!==false)parts.push('shadow_worktree');
        if(args.coding_task)parts.push(`coding_task:${args.coding_task.agent??'local'}`);
        if(args.mesh_dispatch)parts.push(`mesh:${args.mesh_dispatch.action??'telemetry'}`);
        if(args.fix_ledger)parts.push(`fix_ledger:${args.fix_ledger.action||(args.fix_ledger.solution?'record':'search')}`);
        if(args.watchdog)parts.push(`watchdog:${args.watchdog.action??'list'}`);
        if(args.scheduler)parts.push(`scheduler:${args.scheduler.action??'list'}`);
        if(args.routing)parts.push(`routing:${args.routing.action??'stats'}`);
        if(args.shared_progress)parts.push(`shared_progress:${args.shared_progress.action??'digest'}`);
        if(args.shared_progress!==undefined&&(!args.shared_progress||typeof args.shared_progress!=='object'||Array.isArray(args.shared_progress)))throw Error('Invalid shared_progress payload');
        let resolvedSpExec=null;
        if(args.shared_progress?.executable){const rawSpExec=args.shared_progress.executable;resolvedSpExec=resolveExecutable(rawSpExec);if(typeof rawSpExec!=='string'||rawSpExec.includes('\0')||!path.isAbsolute(resolvedSpExec))throw Error('Absolute executable path required for shared_progress');assertAllowedHostExecutable(rawSpExec,resolvedSpExec,callRoot,workspaces);}
        const preBatchActor=resolveSessionActorId(args.shared_progress?.actor,sessionKey,'cloud');
        if(args.shared_progress&&(args.shared_progress.action??'digest')==='digest'){
          sessionBootstrapped.add(`${path.resolve(callRoot)}::${preBatchActor}`);
        }
        const batchTargetPaths=[...(args.files??[]).map(f=>f.path??f.file_path),...editedFiles.keys()];
        let preBatchFirstTouch=null;
        if(batchTargetPaths.length){
          if(!callCtx?.isPeerSync){
            const claimCheck=await checkSharedClaimConflicts({
              root:callRoot,
              actor:preBatchActor,
              targetPaths:batchTargetPaths,
              force:Boolean(args.shared_progress?.force),
              allowSameNodeAutoLease:Boolean(callCtx?.statelessCloudTurn&&!args.shared_progress?.actor),
              localNode:serverName
            });
            if(!claimCheck.ok){
              throw Error(`CLAIM_CONFLICT: ${claimCheck.message}`);
            }
          }
          preBatchFirstTouch=await ensureActorBootstrappedBeforeWrite({
            callRoot,
            workspaceName:entry.workspace,
            actor:preBatchActor,
            enforceStrict:Boolean(args.enforceBootstrapRead),
            isPeerSync:Boolean(callCtx?.isPeerSync)
          });
        }
        const isPeerCoordMergeOnly=Boolean(callCtx?.isPeerSync&&args.shared_progress?.action==='merge_bundle'&&!args.plan&&!args.pdca&&!args.daemon_exec&&!args.files?.length&&!args.edits?.length&&!args.dsh_exec&&!args.dsh_exec_chain?.length&&!args.checkpoint&&!args.follow_up&&!args.coding_task&&!args.searches?.length&&!args.shadow_worktree&&!args.mesh_dispatch&&!args.fix_ledger&&!args.watchdog&&!args.scheduler&&!args.economizer);
        const readOnlyBatch=!args.plan&&!args.pdca&&!args.daemon_exec&&!(validatedBlenderCoPilot&&validatedBlenderCoPilot.action!=='ping')&&!args.files?.length&&!args.edits?.length&&!args.dsh_exec&&!args.dsh_exec_chain?.length&&!args.checkpoint&&!args.follow_up&&!args.coding_task&&!args.searches?.some(s=>s?.browser)&&!(args.shadow_worktree&&args.shadow_worktree.enabled!==false)&&!(args.mesh_dispatch&&['exec','apk_qa_matrix','test_matrix','parallel_test_matrix'].includes(args.mesh_dispatch.action))&&!(args.fix_ledger&&['record','review','supersede','sync','handoff_brief','link_commit'].includes(args.fix_ledger.action||(args.fix_ledger.solution?'record':'stats')))&&!(args.watchdog&&!['list','events'].includes(args.watchdog.action??'list'))&&!(args.scheduler&&!['list','get','events'].includes(args.scheduler.action??'list'))&&!(args.economizer&&(['restore_tools','apply_idle_prune','mine_audit','mine_harnesses','evolve_instincts'].includes(args.economizer.action)||Boolean(args.economizer.promote)||Boolean(args.economizer.syncPeer)))&&!(args.shared_progress&&!['digest','swarm_board','lane_status'].includes(args.shared_progress.action??'digest'));
        if(!isPeerCoordMergeOnly&&(!await approve(readOnlyBatch?`Read files (${parts.join(', ')||'batch_action'})`:`Batch action (${parts.join(', ')})`)||closing))throw Error('Owner denied or bridge shutting down');
        const batchStartedAt=Date.now();
        const defaultBatchSoftDeadlineMs=callCtx?.isGoogleCloud?26000:46000;
        const batchSoftDeadlineMs=Math.max(4000,Number(process.env.BRIDGE_BATCH_SOFT_DEADLINE_MS||defaultBatchSoftDeadlineMs));
        const batchRemainingMs=()=>batchSoftDeadlineMs-(Date.now()-batchStartedAt);
        const outcome={plan_updated:false,files_written:[],edits_applied:[],snapshots:null,diagnostics:[],syntax_validation:{},structural_diff:{},dsh_exec:null};
        const preBatchAmbient=await consumeAmbientWorkspaceDelta({root:callRoot}).catch(()=>null);
        if(Array.isArray(args.searches)){
          outcome.searches=[];
          const searchBatchStartMs=Date.now();
          const raceSearchJob=async(runFn)=>{
            const remainingMs=Math.max(3000,Math.min(16000,batchRemainingMs()-2500,22000-(Date.now()-searchBatchStartMs)));
            let timer;
            const runPromise=Promise.resolve().then(runFn);
            const raced=await Promise.race([
              runPromise.then(value=>({settled:true,ok:true,value}),error=>({settled:true,ok:false,error})),
              new Promise(resolve=>{timer=setTimeout(()=>resolve({settled:false}),remainingMs);})
            ]);
            clearTimeout(timer);
            if(raced.settled){
              if(!raced.ok)throw raced.error;
              return raced.value;
            }
            while(nativeJobs.size>=104){const old=[...nativeJobs.values()].find(j=>j.status!=='running');if(!old)break;nativeJobs.delete(old.jobId);}
            const jobId=randomUUID();
            const job={jobId,root:callRoot,workspace:entry.workspace,sessionKey,originConvId:activeConvId||resolveOriginConvId(entry.workspace),status:'running',createdAt:now(),controller:new AbortController(),autoBackgrounded:true,syncWaitMs:remainingMs};
            nativeJobs.set(jobId,job);
            try{await persistNativeJobs();}catch{}
            job.finished=runPromise.then(output=>{
              job.output=redact(output);
              job.status=output?.ok===false?'failed':'completed';
            },error=>{
              job.status='failed';
              job.error=redact(String(error?.message||error));
            }).then(async()=>{
              job.finishedAt=now();
              try{await persistNativeJobs();}catch(error){job.persistenceError=redact(String(error.message));}
              publish('native_job_finished',{root:job.root,workspace:job.workspace,jobId,status:job.status,summary:job.persistenceError??job.error??job.status});wakeCloudOnJobDone(job);
            });
            return {jobId,status:'running',autoBackgrounded:true,syncWaitMs:remainingMs,nextAction:'Poll native_job_status with jobId until terminal'};
          };
          const runSearchItem=async(item)=>{
            const entryOut={};
            if(item.query)entryOut.search=await getXerjProvider(callRoot).search(item.query,item.limit);
            if(item.symbol)entryOut.symbol=await readSymbol({root:callRoot,symbol:item.symbol,path:item.path,context_lines:2,jailedPath});
            if(item.outline)entryOut.outline=await getXerjProvider(callRoot).outline(item.outline);
            if(item.skill){
              const rawSk=String(item.skill).trim();
              if(rawSk==='catalog'||rawSk==='active'||rawSk==='clear'){
                entryOut.skill=await manageHarnessSkills({root:callRoot,action:rawSk,sessionId:sessionKey});
              }else if(rawSk==='unload:*'||rawSk==='-*'){
                entryOut.skill=await manageHarnessSkills({root:callRoot,action:'clear',sessionId:sessionKey});
              }else if(/^(-|unload:)/i.test(rawSk)){
                entryOut.skill=await manageHarnessSkills({root:callRoot,action:'unload',skill:rawSk.replace(/^(-|unload:)/i,'').trim(),sessionId:sessionKey});
              }else if(/^route:/i.test(rawSk)){
                entryOut.skill=await manageHarnessSkills({root:callRoot,action:'route',query:rawSk.slice(6).trim(),autoLoad:true,max_chars:32000,sessionId:sessionKey});
              }else{
                const loadName=rawSk.replace(/^(\+|load:)/i,'').trim();
                entryOut.skill=await manageHarnessSkills({root:callRoot,action:'load',skill:loadName,max_chars:32000,sessionId:sessionKey});
              }
            }
            if(item.context_pack)entryOut.context_pack=await buildContextPack({root:callRoot,target:item.context_pack,path:item.path,tokenBudget:item.limit??12000,jailedPath,xerjProvider:getXerjProvider(callRoot),ledgerFn:(q,o)=>searchFixLedger(q,o),memoryEngine:await getMemory(callRoot)});
            if(item.task_pack){
              let taskPlanText='';
              try{taskPlanText=await fs.readFile(await jailedPath(callRoot,'TASK_PLAN.md'),'utf8');}catch{}
              const tpMem=await getMemory(callRoot);
              entryOut.task_pack=await buildTaskPack({root:callRoot,query:item.task_pack,maxTokens:item.limit,searchFn:(q,l)=>getXerjProvider(callRoot).search(q,l),ledgerFn:(q,o)=>searchFixLedger(q,o),memoryFn:async q=>{const sr=await tpMem.searchMemory({query:q,limit:3});return sr?.hits||[];},planText:taskPlanText});
            }
            if(item.repo_map)entryOut.repo_map=await analyzeCodeGraph({root:callRoot,mode:'repo_map',limit:item.limit,jailedPath});
            if(item.blast_radius)entryOut.blast_radius=await analyzeCodeGraph({root:callRoot,mode:'blast_radius',symbol:item.blast_radius,jailedPath});
            if(item.call_graph)entryOut.call_graph=await analyzeCodeGraph({root:callRoot,mode:'call_graph',symbol:item.call_graph,jailedPath});
            if(item.code_audit){
              if(item.code_audit==='jev'||item.code_audit==='jev_verify'){
                const targets=item.path?[item.path]:[...(sessionTouchedFiles.get(jevTouchKey(callRoot,sessionKey))??[])];
                entryOut.code_audit=await raceSearchJob(async()=>({
                  mode:item.code_audit,
                  chain:(()=>{const {entries:_e,...c}=verifyJevChain(getTrustedVaultDir(jevVaultDir));return c;})(),
                  gate:await enforceWorkspaceJevGate({
                    root:callRoot,
                    touchedFiles:targets,
                    autoAttest:item.code_audit==='jev',
                    notaryUrl:jevNotaryUrl,
                    vaultDir:getTrustedVaultDir(jevVaultDir),
                    pythonBin:hostExecutables.python,
                    allowTestOrigin:_allowTestJevOrigin
                  })
                }));
              }else{
                entryOut.code_audit=await raceSearchJob(()=>analyzeCodeGraph({root:callRoot,mode:'code_audit',auditMode:item.code_audit,targetPath:item.path,confidence:item.confidence,limit:item.limit,jailedPath}));
              }
            }
            if(item.dead_code)entryOut.dead_code=await raceSearchJob(()=>analyzeCodeGraph({root:callRoot,mode:'dead_code',targetPath:item.path,confidence:item.confidence,limit:item.limit,jailedPath}));
            if(item.ast_pattern)entryOut.ast_pattern=await analyzeCodeGraph({root:callRoot,mode:'ast_pattern',pattern:item.ast_pattern,lang:item.lang,limit:item.limit,jailedPath});
            if(item.trim_pack)entryOut.trim_pack=await analyzeCodeGraph({root:callRoot,mode:'trim_pack',pattern:item.trim_pack,limit:item.limit,jailedPath});
            if(item.clone_detect)entryOut.clone_detect=await analyzeCodeGraph({root:callRoot,mode:'clone_detect',limit:item.limit,jailedPath});
            if(item.knowledge_graph||item.graphify)entryOut.knowledge_graph=await analyzeCodeGraph({root:callRoot,mode:'knowledge_graph',pattern:item.graphify||item.query||'',limit:item.limit,jailedPath});
            if(item.visual_eval){
              entryOut.visual_eval=await raceSearchJob(()=>evaluateVisualOutput({root:callRoot,target:item.visual_eval,category:item.visual_category||'auto',jailedPath}));
              const vePath=entryOut.visual_eval?.visualInspectPath;
              if(typeof vePath==='string'&&vePath&&!isSensitiveInternalMediaPath(vePath)){
                try{const veFull=await jailedPath(callRoot,vePath);const veSt=await fs.stat(veFull);const veBuf=veSt.size<=4*1024*1024?await fs.readFile(veFull):null;await recordRecentMedia({path:vePath,filename:veFull,workspace:entry.workspace,mimeType:'image/png',size:veSt.size,dataBuf:veBuf,tool:'visual_eval'});entryOut.visual_eval.scopedMedia=`[LOCAL_MEDIA:image|${vePath}?ws=${encodeURIComponent(entry.workspace)}]`;}catch{}
              }
            }
            if(item.vision){
              entryOut.vision=await raceSearchJob(()=>runVisionOperation({
                action:item.vision,
                root:callRoot,
                registryRoot,
                workspaceName:entry.workspace,
                isReadOnlyMount:isReadOnlyMountCall,
                workspaces,
                jailedPath,
                approve,
                recordRecentMedia,
                args:item
              }));
              if(['mount_add','mount_remove'].includes(item.vision))mediaMounts=await loadMediaMounts(registryRoot);
            }
            if(item.browser)entryOut.browser=await runAgentBrowser({root:callRoot,url:item.browser,actions:item.actions,jailedPath,sdkLoader:sdk,signal});
            if(item.personaloop){
              entryOut.personaloop=await raceSearchJob(()=>runPersonaLoop({root:callRoot,target:item.personaloop,persona:item.persona,profession:item.profession,tier:item.tier,goal:item.goal,seed:item.seed,maxSteps:item.steps,actions:item.actions,jailedPath,sdkLoader:sdk,signal}));
              const plPath=entryOut.personaloop?.traceImagePath;
              if(typeof plPath==='string'&&plPath&&!isSensitiveInternalMediaPath(plPath)){
                try{const plFull=await jailedPath(callRoot,plPath);const plSt=await fs.stat(plFull);const plBuf=plSt.size<=4*1024*1024?await fs.readFile(plFull):null;await recordRecentMedia({path:plPath,filename:plFull,workspace:entry.workspace,mimeType:'image/png',size:plSt.size,dataBuf:plBuf,tool:'personaloop'});entryOut.personaloop.scopedMedia=`[LOCAL_MEDIA:image|${plPath}?ws=${encodeURIComponent(entry.workspace)}]`;}catch{}
              }
            }
            return entryOut;
          };
          if(canParallelizeBatchSearches(args.searches))outcome.searches=await Promise.all(args.searches.map(item=>runSearchItem(item)));
          else for(const item of args.searches)outcome.searches.push(await runSearchItem(item));
        }
        if(batchReads){
          const readRes=await readFiles(batchReads,callRoot,signal,{skipApproval:true,workspace:entry.workspace});
          outcome.reads=JSON.parse(readRes.content[0].text);
          secretEgressGuard.recordAccess(sessionKey,{paths:[...(batchReads.paths||[]),...(batchReads.path?[batchReads.path]:[]),...(outcome.reads?.files||[]).map(f=>f.path)]});
        }
        const sha256Hex=buf=>createHash('sha256').update(buf).digest('hex');
        const modifiedContents=new Map();
        const writtenFilesPreimage=new Map();
        const writtenPostHashes=new Map();
        let planPreimage=null;
        const restoreBatchMutations=async()=>{
          const conflicts=[];
          for(const [relPath,item] of editedFiles.entries()){
            try{
              const safeTarget=await jailedPath(callRoot,relPath,true);
              const currentDisk=await fs.readFile(safeTarget);
              const expectedHash=writtenPostHashes.get(relPath);
              if(expectedHash&&sha256Hex(currentDisk)!==expectedHash){
                conflicts.push(relPath);
                continue;
              }
              await fs.writeFile(safeTarget,item.original,'utf8');
            }catch{}
          }
          for(const [relPath,info] of [...writtenFilesPreimage.entries()].reverse()){
            try{
              const safeTarget=await jailedPath(callRoot,relPath,true);
              const currentDisk=await fs.readFile(safeTarget).catch(()=>null);
              const expectedHash=writtenPostHashes.get(relPath);
              if(currentDisk&&expectedHash&&sha256Hex(currentDisk)!==expectedHash){
                conflicts.push(relPath);
                continue;
              }
              if(info.existed&&info.originalBuffer)await fs.writeFile(safeTarget,info.originalBuffer);
              else if(!info.existed)await fs.rm(safeTarget,{force:true});
            }catch{}
          }
          if(planPreimage){
            try{
              const safePlan=await jailedPath(callRoot,'TASK_PLAN.md',true);
              const currentPlanDisk=await fs.readFile(safePlan).catch(()=>null);
              const expectedPlanHash=writtenPostHashes.get('TASK_PLAN.md');
              if(currentPlanDisk&&expectedPlanHash&&sha256Hex(currentPlanDisk)!==expectedPlanHash){
                conflicts.push('TASK_PLAN.md');
              }else{
                if(planPreimage.existed&&planPreimage.originalBuffer!==null)await fs.writeFile(safePlan,planPreimage.originalBuffer);
                else if(!planPreimage.existed)await fs.rm(safePlan,{force:true});
                outcome.plan_updated=false;
              }
            }catch{}
          }
          if(conflicts.length)outcome.rollback_conflicts=conflicts;
        };
        if(args.plan){
          const planPath=await jailedPath(callRoot,'TASK_PLAN.md',true);
          try{
            const origPlan=await fs.readFile(planPath);
            planPreimage={existed:true,originalBuffer:origPlan};
          }catch(e){
            if(e.code==='ENOENT')planPreimage={existed:false,originalBuffer:null};
            else throw e;
          }
          const header=`# Task Plan\nLast Updated: ${new Date().toISOString()}\n\n`;
          const planBuf=Buffer.from(header+args.plan,'utf8');
          await fs.writeFile(planPath,planBuf);
          writtenPostHashes.set('TASK_PLAN.md',sha256Hex(planBuf));
          outcome.plan_updated=true;
        }
        if(Array.isArray(args.files)){
          for(const f of args.files){
            const filePath=f.path||f.file_path;
            if(!filePath||typeof f.content!=='string')throw Error('Invalid file payload');
            const isBase64=f.encoding==='base64';
            const buf=isBase64?Buffer.from(f.content,'base64'):Buffer.from(f.content,f.encoding??'utf8');
            if(buf.length>32*1024*1024)throw Error(`File ${filePath} too large`);
            const target=await jailedPath(callRoot,filePath,true);
            if(!writtenFilesPreimage.has(filePath)){
              try{
                const origBuf=await fs.readFile(target);
                writtenFilesPreimage.set(filePath,{target,existed:true,originalBuffer:origBuf});
              }catch(e){
                if(e.code==='ENOENT')writtenFilesPreimage.set(filePath,{target,existed:false,originalBuffer:null});
                else throw e;
              }
            }
            await fs.mkdir(path.dirname(target),{recursive:true});
            await jailedPath(callRoot,filePath,true);
            await fs.writeFile(target,buf);
            writtenPostHashes.set(filePath,sha256Hex(buf));
            outcome.files_written.push(filePath);
            const wExt=path.extname(filePath).toLowerCase();
            const wMime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.bmp':'image/bmp','.ico':'image/x-icon','.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.ogv':'video/ogg','.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg'}[wExt];
            if(wMime){
              const rec=await recordRecentMedia({path:filePath,filename:target,workspace:entry.workspace,mimeType:wMime,size:buf.length,dataBuf:buf,tool:'batch_action'});
              if(rec&&(wMime.startsWith('image/')||wMime.startsWith('video/'))){
                outcome.media_written=outcome.media_written||[];
                outcome.media_written.push({path:filePath,workspace:entry.workspace,mimeType:wMime,previewCompressed:rec.previewCompressed,linkFreeMedia:rec.linkFreeMedia,scopedMedia:rec.scopedMedia,localMedia:rec.localMedia});
                outcome.media_display_notice=`MANDATORY INLINE DISPLAY: Include ${outcome.media_written.map(m=>m.scopedMedia||m.linkFreeMedia).join(' ')} directly in your chat response (outside code blocks/backticks).`;
              }
            }
            if(!isBase64)modifiedContents.set(filePath,buf.toString('utf8'));
          }
        }
        if(editedFiles.size||modifiedContents.size){
          if(editedFiles.size){
            const snapshotDir=path.join(callRoot,'.agents','snapshots',entry.id);
            await fs.mkdir(snapshotDir,{recursive:true});
            for(const [relative,item] of editedFiles){
              const snapshot=path.join(snapshotDir,relative);
              await fs.mkdir(path.dirname(snapshot),{recursive:true});
              await fs.writeFile(snapshot,item.original);
              modifiedContents.set(relative,item.content);
            }
            outcome.snapshots=path.relative(callRoot,snapshotDir).replaceAll('\\','/');
          }
          try{
            for(const [relative,item] of editedFiles){
              const safeTarget=await jailedPath(callRoot,relative,true);
              const buf=Buffer.from(item.content,'utf8');
              await fs.writeFile(safeTarget,buf);
              writtenPostHashes.set(relative,sha256Hex(buf));
              outcome.edits_applied.push(relative);
            }
            const supportedExts=['.js','.mjs','.cjs','.json','.jsonc','.py','.html','.htm','.xml','.svg','.css','.toml','.yaml','.yml'];
            const syntaxEntries=await Promise.all([...modifiedContents.entries()].map(async([relative,content])=>{
              const targetFile=await jailedPath(callRoot,relative);
              const ext=path.extname(relative).toLowerCase();
              const fileDiagnostics=await validateContentSyntax({
                path:relative,
                filename:targetFile,
                content,
                execHeadless:(execArgs,ctx,sig,val,opts={})=>execHeadless(execArgs,ctx,sig,val,{...opts,capabilityToken:INTERNAL_SYNTAX_CHECK_TOKEN}),
                launchHeadless,
                context:{root:callRoot,callId:entry.id,tool:name},
                signal,
                skipApproval:true
              });
              const beforeText=editedFiles.get(relative)?.original??(writtenFilesPreimage.get(relative)?.existed?writtenFilesPreimage.get(relative)?.originalBuffer?.toString('utf8'):null);
              const structCheck=typeof beforeText==='string'
                ?verifyStructuralIntegrity({path:relative,beforeContent:beforeText,afterContent:content,enforce:Boolean(args.enforceStructuralGuard)})
                :null;
              return {relative,ext,fileDiagnostics,structCheck};
            }));
            for(const {relative,ext,fileDiagnostics,structCheck} of syntaxEntries){
              outcome.syntax_validation[relative]=!supportedExts.includes(ext)?'unsupported':(fileDiagnostics.length===0?'verified':'failed');
              outcome.diagnostics.push(...fileDiagnostics);
              if(structCheck){
                if((structCheck.warnings?.length??0)>0||(structCheck.removedExports?.length??0)>0){
                  outcome.structural_diff[relative]={beforeLines:structCheck.beforeLines,afterLines:structCheck.afterLines,removedExports:structCheck.removedExports??[],warnings:structCheck.warnings??[]};
                }
                if(structCheck.diagnostics?.length)outcome.diagnostics.push(...structCheck.diagnostics);
              }
            }
            if(outcome.diagnostics.length){
              await restoreBatchMutations();
              outcome.rolled_back=true;
            }else if(args.verifyEdits===true||(args.verifyEdits!==false&&process.env.BRIDGE_AUTO_SKYLOS_VERIFY==='1')){
              const verifyRes=await runSkylosVerify({root:callRoot,paths:[...modifiedContents.keys()],jailedPath});
              outcome.skylos_verify=verifyRes;
              if(verifyRes.findings?.length)outcome.code_audit_warnings=verifyRes.findings;
            }
          }catch(error){
            await restoreBatchMutations();
            throw error;
          }
        }
        if((outcome.files_written.length||outcome.edits_applied.length)&&!outcome.rolled_back)void autoindexWorkspace(callRoot);
        let execFailed=false;
        if(args.dsh_exec&&!outcome.rolled_back){
          const execPayload={...args.dsh_exec,executable:args.dsh_exec.executable||args.dsh_exec.command};
          delete execPayload.command;
          const egCorr=secretEgressGuard.checkExec(sessionKey,execPayload);
          const blockEgress=egCorr.correlated&&(args.enforceSecretEgress===true||process.env.BRIDGE_ENFORCE_SECRET_EGRESS==='1');
          if(egCorr.correlated)outcome.security_correlations=[...(outcome.security_correlations||[]),{...egCorr,blocked:blockEgress}];
          if(!execPayload.background){
            const maxSyncMs=Math.max(1500,Math.min(42000,batchRemainingMs()));
            execPayload.syncWaitMs=execPayload.syncWaitMs===undefined?maxSyncMs:Math.min(execPayload.syncWaitMs,maxSyncMs);
          }
          if(blockEgress){
            outcome.dsh_exec={exitCode:126,timedOut:false,blockedBySecurityGuard:true,stdout:'',stderr:egCorr.message};
            execFailed=true;
          }else try{
            let rawExecOut=await launchHeadless(execPayload,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name,isGoogleCloud:Boolean(callCtx?.isGoogleCloud)},signal,{skipApproval:true});
            const isNodeBin=/node(?:\.exe)?$/i.test(String(execPayload.executable||''));
            const needsEsmRetry=isNodeBin&&!rawExecOut?.jobId&&rawExecOut?.exitCode!==0&&!rawExecOut?.timedOut&&Array.isArray(execPayload.args)&&execPayload.args.includes('-e')&&!execPayload.args.includes('--input-type=module')&&/Cannot use import statement outside a module|'import', and 'export' cannot be used outside of module code/i.test(String(rawExecOut?.stderr||''));
            if(needsEsmRetry){
              const retryPayload={...execPayload,args:['--input-type=module',...execPayload.args]};
              rawExecOut=await launchHeadless(retryPayload,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name},signal,{skipApproval:true});
              if(rawExecOut&&typeof rawExecOut==='object')rawExecOut.autoRepaired='node_esm_flag';
            }
            outcome.dsh_exec=compressExecObservation(rawExecOut);
            if(!outcome.dsh_exec.jobId&&(outcome.dsh_exec.exitCode!==0||outcome.dsh_exec.timedOut))execFailed=true;
          }catch(err){
            if(args.rollbackOnFailure&&(editedFiles.size||writtenFilesPreimage.size)){
              await restoreBatchMutations();
              outcome.rolled_back=true;
              outcome.rollback_reason='dsh_exec_failed';
            }
            throw err;
          }
        }else if(args.dsh_exec&&outcome.rolled_back){
          outcome.dsh_exec_skipped='rolled_back_on_syntax_error';
        }
        let chainFailed=false;
        if(Array.isArray(args.dsh_exec_chain)&&!outcome.rolled_back&&!execFailed&&!outcome.dsh_exec?.jobId){
          const chainCorrs=args.dsh_exec_chain.map(s=>secretEgressGuard.checkExec(sessionKey,{...s,executable:s.executable||s.command})).filter(c=>c.correlated);
          const blockChain=chainCorrs.length>0&&(args.enforceSecretEgress===true||process.env.BRIDGE_ENFORCE_SECRET_EGRESS==='1');
          if(chainCorrs.length)outcome.security_correlations=[...(outcome.security_correlations||[]),...chainCorrs.map(c=>({...c,blocked:blockChain}))];
          if(blockChain){outcome.dsh_exec_chain=[{exitCode:126,timedOut:false,blockedBySecurityGuard:true,stdout:'',stderr:chainCorrs[0].message}];chainFailed=true;}
        }
        if(Array.isArray(args.dsh_exec_chain)&&!outcome.rolled_back&&!execFailed&&!chainFailed&&!outcome.dsh_exec?.jobId){
          outcome.dsh_exec_chain=[];
          const hasExplicitChainSyncWait=args.dsh_exec_chain.some(s=>s.syncWaitMs!==undefined);
          const chainStartedAt=Date.now();
          const chainSyncBudgetMs=Math.min(Math.max(4000,batchRemainingMs()),hasExplicitChainSyncWait?Math.min(40000,args.dsh_exec_chain.reduce((sum,s)=>sum+(s.syncWaitMs??15000),0)):40000);
          try{
            if(args.dsh_exec_parallel===true&&args.dsh_exec_chain.length>1){
              const parOut=await runParallelExecChain({steps:args.dsh_exec_chain,chainSyncBudgetMs,batchRemainingMs,compressExecObservation,signal,canBackground:()=>liveNativeJobs().length<8,execStep:(p,s)=>execHeadless(p,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name},s,async()=>{},{skipApproval:true}),nativeJobs,root:callRoot,workspace:entry.workspace,originConvId:resolveOriginConvId(entry.workspace),now,randomUUID,persistNativeJobs,redact,publish,wakeCloudOnJobDone});
              outcome.dsh_exec_chain=parOut.results;chainFailed=parOut.chainFailed;
            }else for(let stepIdx=0;stepIdx<args.dsh_exec_chain.length;stepIdx++){
              const rawStep=args.dsh_exec_chain[stepIdx];
              if(((Date.now()-chainStartedAt)>=chainSyncBudgetMs||batchRemainingMs()<=1500)&&liveNativeJobs().length<8){
                const remainingSteps=args.dsh_exec_chain.slice(stepIdx);
                const jobController=new AbortController();
                const chainJobId=randomUUID();
                while(nativeJobs.size>=104){const old=[...nativeJobs.values()].find(j=>j.status!=='running');if(!old)break;nativeJobs.delete(old.jobId);}
                const job={jobId:chainJobId,root:callRoot,workspace:entry.workspace,sessionKey,originConvId:activeConvId||resolveOriginConvId(entry.workspace),status:'running',createdAt:now(),controller:jobController,autoBackgrounded:true,syncWaitMs:chainSyncBudgetMs};
                nativeJobs.set(chainJobId,job);
                try{await persistNativeJobs();}catch{}
                job.finished=(async()=>{
                  const tailResults=[];
                  for(const remStep of remainingSteps){
                    if(jobController.signal.aborted)break;
                    const p={...remStep,executable:remStep.executable||remStep.command,background:false};
                    delete p.command;delete p.syncWaitMs;
                    const rOut=await execHeadless(p,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name,jobId:chainJobId},jobController.signal,async()=>{},{skipApproval:true});
                    tailResults.push(compressExecObservation(rOut));
                    if(rOut.exitCode!==0||rOut.timedOut)break;
                  }
                  const okAll=tailResults.every(r=>r.exitCode===0&&!r.timedOut);
                  job.output=redact({completedSteps:outcome.dsh_exec_chain.length+tailResults.length,tailResults});
                  job.status=jobController.signal.aborted?'cancelled':okAll?'completed':'failed';
                })().catch(err=>{
                  job.status=jobController.signal.aborted?'cancelled':'failed';
                  job.error=redact(String(err?.message||err));
                }).finally(async()=>{
                  job.finishedAt=now();
                  try{await persistNativeJobs();}catch(e){job.persistenceError=redact(String(e.message));}
                  publish('native_job_finished',{root:job.root,workspace:job.workspace,jobId:chainJobId,status:job.status,summary:job.persistenceError??job.error??job.status});wakeCloudOnJobDone(job);
                });
                outcome.dsh_exec_chain_job={jobId:chainJobId,status:'running',autoBackgrounded:true,remainingSteps:remainingSteps.length,nextAction:'Poll native_job_status with jobId until terminal'};
                break;
              }
              const stepPayload={...rawStep,executable:rawStep.executable||rawStep.command,background:false};
              delete stepPayload.command;
              const explicitStepWait=stepPayload.syncWaitMs;
              delete stepPayload.syncWaitMs;
              const stepWaitMs=Math.max(1500,Math.min(explicitStepWait??22000,chainSyncBudgetMs-(Date.now()-chainStartedAt),batchRemainingMs()));
              if(liveNativeJobs().length<8){
                const jobController=new AbortController();
                const onParentAbort=()=>jobController.abort();
                signal?.addEventListener?.('abort',onParentAbort,{once:true});
                let stepTimer;
                const stepPromise=execHeadless(stepPayload,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name},jobController.signal,async()=>{},{skipApproval:true});
                const racedStep=await Promise.race([
                  stepPromise.then(value=>({settled:true,ok:true,value}),error=>({settled:true,ok:false,error})),
                  new Promise(resolve=>{stepTimer=setTimeout(()=>resolve({settled:false}),stepWaitMs);})
                ]);
                clearTimeout(stepTimer);
                if(!racedStep.settled){
                  signal?.removeEventListener?.('abort',onParentAbort);
                  const tailSteps=args.dsh_exec_chain.slice(stepIdx+1);
                  const chainJobId=randomUUID();
                  while(nativeJobs.size>=104){const old=[...nativeJobs.values()].find(j=>j.status!=='running');if(!old)break;nativeJobs.delete(old.jobId);}
                  const job={jobId:chainJobId,root:callRoot,workspace:entry.workspace,sessionKey,originConvId:activeConvId||resolveOriginConvId(entry.workspace),status:'running',createdAt:now(),controller:jobController,autoBackgrounded:true,syncWaitMs:stepWaitMs};
                  nativeJobs.set(chainJobId,job);
                  try{await persistNativeJobs();}catch{}
                  job.finished=(async()=>{
                    const tailResults=[];
                    const firstOut=compressExecObservation(await stepPromise);
                    tailResults.push(firstOut);
                    if(firstOut.exitCode===0&&!firstOut.timedOut){
                      for(const remStep of tailSteps){
                        if(jobController.signal.aborted)break;
                        const p={...remStep,executable:remStep.executable||remStep.command,background:false};
                        delete p.command;delete p.syncWaitMs;
                        const rOut=await execHeadless(p,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name,jobId:chainJobId},jobController.signal,async()=>{},{skipApproval:true});
                        tailResults.push(compressExecObservation(rOut));
                        if(rOut.exitCode!==0||rOut.timedOut)break;
                      }
                    }
                    const okAll=tailResults.every(r=>r.exitCode===0&&!r.timedOut);
                    job.output=redact({completedSteps:outcome.dsh_exec_chain.length+tailResults.length,tailResults});
                    job.status=jobController.signal.aborted?'cancelled':okAll?'completed':'failed';
                  })().catch(err=>{
                    job.status=jobController.signal.aborted?'cancelled':'failed';
                    job.error=redact(String(err?.message||err));
                  }).finally(async()=>{
                    job.finishedAt=now();
                    try{await persistNativeJobs();}catch(e){job.persistenceError=redact(String(e.message));}
                    publish('native_job_finished',{root:job.root,workspace:job.workspace,jobId:chainJobId,status:job.status,summary:job.persistenceError??job.error??job.status});wakeCloudOnJobDone(job);
                  });
                  outcome.dsh_exec_chain_job={jobId:chainJobId,status:'running',autoBackgrounded:true,remainingSteps:tailSteps.length+1,nextAction:'Poll native_job_status with jobId until terminal'};
                  break;
                }
                signal?.removeEventListener?.('abort',onParentAbort);
                if(!racedStep.ok)throw racedStep.error;
                const stepOut=compressExecObservation(racedStep.value);
                outcome.dsh_exec_chain.push(stepOut);
                if(stepOut.exitCode!==0||stepOut.timedOut){
                  chainFailed=true;
                  break;
                }
                continue;
              }
              const rawStepOut=await execHeadless(stepPayload,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name},signal,async()=>{},{skipApproval:true});
              const stepOut=compressExecObservation(rawStepOut);
              outcome.dsh_exec_chain.push(stepOut);
              if(stepOut.exitCode!==0||stepOut.timedOut){
                chainFailed=true;
                break;
              }
            }
          }catch(err){
            if(args.rollbackOnFailure&&(editedFiles.size||writtenFilesPreimage.size)){
              await restoreBatchMutations();
              outcome.rolled_back=true;
              outcome.rollback_reason='dsh_exec_failed';
            }
            throw err;
          }
        }
        if(args.daemon_exec&&!outcome.rolled_back){
          const dEg=secretEgressGuard.checkExec(sessionKey,{executable:args.daemon_exec.executable||'python',args:args.daemon_exec.args||[],command:`${args.daemon_exec.command||''} ${args.daemon_exec.input||''}`});
          const blockDaemon=dEg.correlated&&(args.enforceSecretEgress===true||process.env.BRIDGE_ENFORCE_SECRET_EGRESS==='1');
          if(dEg.correlated)outcome.security_correlations=[...(outcome.security_correlations||[]),{...dEg,blocked:blockDaemon}];
          const dAct=args.daemon_exec.action??'exec';
          const defaultDaemonBin=dAct==='kernel_exec'?hostExecutables.python:process.execPath;
          const resolvedDaemonExec=args.daemon_exec.executable?resolveExecutable(args.daemon_exec.executable):defaultDaemonBin;
          const runDaemon=()=>manageDaemonSession({...args.daemon_exec,root:callRoot,executable:resolvedDaemonExec,jailedPath});
          const isGpuKernel=(dAct==='exec'||dAct==='kernel_exec')&&/blender|torch|cuda|comfy|diffusers|onnxruntime/i.test(`${args.daemon_exec.executable||''} ${resolvedDaemonExec} ${args.daemon_exec.command||''}`);
          outcome.daemon_exec=blockDaemon?{exitCode:126,blockedBySecurityGuard:true,stderr:dEg.message}:(isGpuKernel
            ?await withGpuAdmissionQueue('self',{workload:args.daemon_exec.command||'daemon_gpu',executable:resolvedDaemonExec,prefer:'gpu'},null,runDaemon)
            :await runDaemon());
        }
        if(validatedBlenderCoPilot&&!outcome.rolled_back){
          const bcEg=secretEgressGuard.checkExec(sessionKey,{executable:'blender',args:[],command:validatedBlenderCoPilot.code||validatedBlenderCoPilot.action});
          const blockBc=bcEg.correlated&&(args.enforceSecretEgress===true||process.env.BRIDGE_ENFORCE_SECRET_EGRESS==='1');
          if(bcEg.correlated)outcome.security_correlations=[...(outcome.security_correlations||[]),{...bcEg,blocked:blockBc}];
          if(blockBc){
            outcome.blender_copilot={ok:false,blockedBySecurityGuard:true,error:bcEg.message};
            execFailed=true;
          }else{
            const runCoPilot=()=>dispatchBlenderCoPilotBatch(validatedBlenderCoPilot,{callRoot,workspaceName:entry.workspace,recordRecentMedia,isSensitiveInternalMediaPath});
            const needsGpuQueue=['step','audit','watch_once'].includes(validatedBlenderCoPilot.action);
            outcome.blender_copilot=needsGpuQueue
              ?await withGpuAdmissionQueue('self',{workload:'blender_copilot',executable:blenderExecutable,prefer:'gpu'},null,runCoPilot)
              :await runCoPilot();
            if(outcome.blender_copilot?.ok===false){
              execFailed=true;
              if(args.rollbackOnFailure&&(editedFiles.size||writtenFilesPreimage.size)){
                await restoreBatchMutations();
                outcome.rolled_back=true;
                outcome.rollback_reason='blender_copilot_failed';
              }
            }
          }
        }
        if(args.fix_ledger&&!outcome.rolled_back)outcome.fix_ledger=await dispatchFixLedgerAction(args.fix_ledger,{root,callRoot,workspace:entry.workspace,sessionKey});
        if(args.working_context&&!outcome.rolled_back)outcome.working_context=await dispatchWorkingContextAction(callRoot,sessionKey,args.working_context);
        if(args.dsh_ptc&&!outcome.rolled_back){
          const ptcCfg=args.dsh_ptc;
          if(!ptcCfg||(!ptcCfg.inspectSdk&&(typeof ptcCfg.program!=='string'||!ptcCfg.program.trim())))throw Error('batch_action.dsh_ptc requires a non-empty program');
          const batchPtcMem=await getMemory(callRoot);
          const ptcOut=await runBridgeDshPtcCall({
            root:callRoot,workspaceName:entry.workspace,home,args:ptcCfg,jailedPath,
            xerjProvider:getXerjProvider(callRoot),memoryEngine:batchPtcMem,redact,approve,
            isClosing:()=>closing,execHeadless,callId:entry.id,scheduler,getTools,
            peerConfigPath,installation,skipApproval:true,signal
          });
          outcome.dsh_ptc=ptcOut;
          if(Array.isArray(ptcOut.touchedFiles)&&ptcOut.touchedFiles.length){
            recordTouchedForJev(callRoot,ptcOut.touchedFiles,sessionKey);
            outcome.files_written.push(...ptcOut.touchedFiles);
          }
          if(!ptcOut.ok)execFailed=true;
        }
        if(args.mesh_dispatch&&!outcome.rolled_back){
          const md=args.mesh_dispatch;
          const mdAction=md.action||'telemetry';
          if(mdAction==='telemetry'){
            outcome.mesh_dispatch={ok:true,action:'telemetry',telemetry:await collectMeshTelemetry({includePeer:true,includePhones:true})};
          }else if(mdAction==='route'){
            const tele=await collectMeshTelemetry({includePeer:true,includePhones:true});
            outcome.mesh_dispatch={ok:true,action:'route',decision:selectBestNode(md,tele),telemetrySummary:{selfHost:tele.selfNode?.hostname,peerHost:tele.peerNode?.hostname}};
          }else if(mdAction==='test_matrix'||mdAction==='parallel_test_matrix'){
            let testFiles=Array.isArray(md.testFiles)?md.testFiles:[];
            if(!testFiles.length&&mdAction==='parallel_test_matrix'){
              try{testFiles=(await fs.readdir(callRoot)).filter(f=>/\.test\.mjs$|^test_.*\.py$|_test\.py$/i.test(f)).sort();}catch{}
            }
            if(!testFiles.length)throw Error(`mesh_dispatch ${mdAction} requires testFiles`);
            const sized=[];
            for(const f of testFiles){
              const abs=await jailedPath(callRoot,f);
              sized.push({file:f,size:(await fs.stat(abs).catch(()=>({size:1}))).size});
            }
            const tele=await collectMeshTelemetry({includePeer:md.prefer!=='local',includePhones:false});
            const peerUp=md.prefer!=='local'&&Boolean(tele.peerNode?.hostname)&&tele.peerNode?.online!==false;
            const cores=n=>Math.max(1,Number(n?.cpuCores||n?.cpuCount||n?.cores)||1);
            const nodes=[{name:'local',weight:cores(tele.selfNode),kind:'local'}];
            if(peerUp)nodes.push({name:'peer',weight:cores(tele.peerNode),kind:'peer'});
            const nodeExe=resolveExecutable('node');
            const pyExe=resolveExecutable('python');
            const runMixedFiles=async(list,execRunner)=>{
              const pyFiles=list.filter(f=>/\.py$/i.test(f));
              const jsFiles=list.filter(f=>!/\.py$/i.test(f));
              let passed=0,failed=0,exitCode=0,timedOut=false,tails=[];
              if(jsFiles.length){
                const r=await execRunner('node',nodeExe,['--test',...jsFiles],jsFiles);
                if(r?.unreachable)return r;
                if(r.exitCode!==0)exitCode=r.exitCode??1;
                if(r.timedOut)timedOut=true;
                const s=parseNodeTestSummary(String(r.stdout||''));
                passed+=s.passed;failed+=s.failed;
                if(r.stdout)tails.push(String(r.stdout).slice(-900));
              }
              if(pyFiles.length){
                const r=await execRunner('python',pyExe,['-m','pytest','-q',...pyFiles],pyFiles);
                if(r?.unreachable)return r;
                if(r.exitCode!==0)exitCode=r.exitCode??1;
                if(r.timedOut)timedOut=true;
                const s=parsePytestSummary(String(r.stdout||''));
                passed+=s.passed;failed+=s.failed;
                if(r.stdout)tails.push(String(r.stdout).slice(-900));
              }
              return {exitCode,timedOut,passed,failed,tail:tails.join('\n').slice(-1500)};
            };
            const runLocal=list=>runMixedFiles(list,async(_alias,exe,exeArgs)=>execHeadless({executable:exe,args:exeArgs,timeoutMs:md.timeoutMs||300000},{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name},signal,async()=>{},{skipApproval:true}));
            const runPeer=list=>runMixedFiles(list,async(alias,_exe,exeArgs,stageList)=>{
              const res=await dispatchMeshTask({action:'exec',prefer:'peer',executable:alias,args:exeArgs,stageFiles:stageList,workspace:entry.workspace},{localRoot:callRoot,localExec:null});
              const o=res?.output;
              if(res?.decision?.targetNode!=='peer'||!o||typeof o.exitCode!=='number')return {unreachable:true,error:'peer unavailable'};
              return o;
            });
            const matrix=await parallelTestMatrix({root:callRoot,testFiles:sized,nodes,prefer:md.prefer||'auto',runLocalNode:runLocal,runPeerNode:runPeer});
            outcome.mesh_dispatch={action:mdAction,nodes:nodes.map(n=>n.name),...matrix};
            if(!matrix.ok)execFailed=true;
          }else{
            outcome.mesh_dispatch=await dispatchMeshTask({...md,workspace:entry.workspace},{
              localRoot:callRoot,
              localExec:async(execPayload)=>launchHeadless(execPayload,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name},signal,{skipApproval:true})
            });
          }
        }
        if(args.shadow_worktree?.enabled!==false&&args.shadow_worktree&&!outcome.rolled_back){
          const sw=args.shadow_worktree;
          const resolvedSwExec=sw.executable?resolveExecutable(sw.executable):null;
          outcome.shadow_worktree=await runInShadowWorktree({
            root:callRoot,
            files:sw.files||[],
            edits:sw.edits||[],
            enforceStructuralGuard:Boolean(sw.enforceStructuralGuard),
            executable:resolvedSwExec,
            args:sw.args||[],
            timeoutMs:sw.timeoutMs||60000,
            jailedPath
          });
          if(!outcome.shadow_worktree.ok)execFailed=true;
        }
        if(args.coding_task&&!outcome.rolled_back){
          const ct=args.coding_task;
          const ctAgent=ct.agent||'local';
          const resolvedOracle=ct.oracle?.executable?{
            executable:resolveExecutable(ct.oracle.executable),
            args:ct.oracle.args||[],
            timeoutMs:ct.oracle.timeoutMs||60000
          }:null;
          const ctMem=await getMemory(callRoot),ctBrief=await ctMem.buildBrief({workspace:entry.workspace,compact:true});
          const isSubagentWorker=SUPPORTED_SUBAGENT_SPECS.includes(String(ctAgent).toLowerCase());
          const vgrCtx=isSubagentWorker
            ? await createSwitchyardVgrContext({
                callRoot,
                workspaceName:entry.workspace,
                callId:entry.id,
                sessionKey,
                requestedAgent:ctAgent,
                explicitModel:ct.model||null,
                routingCfg:args.routing||null,
                escalateOnFailure:ct.escalateOnFailure,
                spec:ct.spec,
                initialFiles:(ct.files||[]).map(f=>f.path).concat((ct.edits||[]).map(e=>e.path)).filter(Boolean),
                memoryBrief:ctBrief,
                signal
              })
            : null;
          outcome.coding_task=await runCodingTask({
            root:callRoot,
            spec:ct.spec,
            agent:vgrCtx?vgrCtx.initialDecision.tier:ctAgent,
            files:ct.files||[],
            edits:ct.edits||[],
            fallbackEdits:ct.fallbackEdits||[],
            oracle:resolvedOracle,
            invariants:ct.invariants||[],
            maxCycles:ct.maxCycles??3,
            promote:ct.promote!==false,
            enforceStructuralGuard:ct.enforceStructuralGuard!==false,
            staticReview:ct.staticReview,
            jailedPath,
            workerRunner:vgrCtx?vgrCtx.workerRunner:null
          });
          if(vgrCtx){
            outcome.coding_task.switchyard=await vgrCtx.finalizeVgrOutcome(outcome.coding_task);
          }
          if(outcome.coding_task.ok&&outcome.coding_task.promoted&&Array.isArray(outcome.coding_task.promotedFiles)){
            outcome.files_written.push(...outcome.coding_task.promotedFiles);
            recordTouchedForJev(callRoot,outcome.coding_task.promotedFiles,sessionKey);
          }
          if(!outcome.coding_task.ok)execFailed=true;
        }
        if(args.routing){
          const rtAction=args.routing.action||'stats';
          if(rtAction==='reset_hold'){
            clearStageHold(sessionKey);
            outcome.routing={ok:true,action:'reset_hold',activeHold:null};
          }else if(rtAction==='decide'){
            const statsSummary=summarizeRoutingStats(await loadRoutingStats(callRoot));
            outcome.routing={
              ok:true,
              action:'decide',
              decision:resolveSubagentTarget({
                requestedAgent:'auto',
                prompt:args.routing.prompt||'',
                files:args.routing.files||[],
                sessionKey,
                picker:args.routing.picker||'efficient_first',
                confidenceThreshold:args.routing.confidenceThreshold??0.5,
                capableHoldTurns:args.routing.capableHoldTurns??2,
                recentSignals:getSessionSignals(sessionKey),
                backendAvailability:getBackendCircuitAvailability(false),
                statsSummary
              })
            };
          }else{
            outcome.routing={
              ok:true,
              action:'stats',
              tiers:getSwitchyardTierCatalog(),
              activeHold:getStageHold(sessionKey),
              sessionSignals:getSessionSignals(sessionKey),
              stats:summarizeRoutingStats(await loadRoutingStats(callRoot))
            };
          }
        }
        if(args.watchdog&&!outcome.rolled_back){
          const wd=args.watchdog;
          const wdAction=wd.action||'list';
          if(wdAction==='register'){
            outcome.watchdog=registerWatchdog({...wd,root:callRoot});
          }else if(wdAction==='remove'){
            outcome.watchdog=removeWatchdog({root:callRoot,id:wd.id});
          }else if(wdAction==='check_now'){
            outcome.watchdog=await runWatchdogTick({root:callRoot,id:wd.id});
          }else if(wdAction==='push_alert'){
            outcome.watchdog=await pushPhoneAlert({title:wd.title||'Computer MCP',message:wd.message||'Task notification',targets:wd.notifyPhones||['s22','note'],allowPeerRelay:wd.allowPeerRelay!==false});
          }else if(wdAction==='resume'){
            outcome.watchdog=resumeWatchdog({root:callRoot,id:wd.id});
          }else if(wdAction==='events'){
            outcome.watchdog={ok:true,events:getWatchdogEvents({root:callRoot})};
          }else{
            outcome.watchdog={ok:true,watchdogs:listWatchdogs({root:callRoot})};
          }
        }
        if(args.scheduler&&!outcome.rolled_back){
          outcome.scheduler=redact(await scheduler.dispatchAction(args.scheduler,{workspace:entry.workspace||activeWorkspace}));
          if(outcome.scheduler?.ok===false)execFailed=true;
        }
        if(args.economizer){
          const econ=getEconomizer(callRoot);
          const econAction=args.economizer.action??'status';
          const allTools=await getTools({profile:'cloud',includePruned:true});
          if(econAction==='restore_tools'){
            outcome.economizer={ok:true,...econ.restoreTools(args.economizer.tools)};
          }else if(econAction==='apply_idle_prune'){
            outcome.economizer={ok:true,...econ.evaluateIdleWindow({availableToolNames:allTools.map(t=>t.name),forceQuiet:Boolean(args.economizer.forceQuiet)})};
          }else if(econAction==='mine_audit'){
            outcome.economizer={ok:true,...await econ.mineAuditLog(callAudit)};
          }else if(econAction==='mine_harnesses'){
            outcome.economizer={action:'mine_harnesses',...await mineExternalHarnesses({root,recordFixFn:recordFix})};
          }else if(econAction==='instincts'||econAction==='evolve_instincts'){
            const promoteShards=econAction==='evolve_instincts'||Boolean(args.economizer.promote);
            const instinctOut=await econ.clusterInstincts({
              ledgerRoot:root,
              skillsRoot:callRoot,
              minConfidence:args.economizer.minConfidence,
              minClusterSize:args.economizer.minClusterSize,
              promote:promoteShards,
              syncPeer:Boolean(args.economizer.syncPeer)
            });
            outcome.economizer={ok:true,action:econAction,...instinctOut};
            if(promoteShards&&Array.isArray(instinctOut.promotedShards)&&instinctOut.promotedShards.length){
              for(const sh of instinctOut.promotedShards){
                if(sh?.relPath)outcome.files_written.push(sh.relPath);
              }
            }
          }else if(econAction==='microskills'){
            outcome.economizer={ok:true,...econ.getActiveMicroskills()};
          }else if(econAction==='toolprune'){
            outcome.economizer={ok:true,...econ.evaluateIdleWindow({availableToolNames:allTools.map(t=>t.name)})};
          }else{
            outcome.economizer={ok:true,...econ.getStatus({currentTools:allTools})};
          }
        }
        const effectiveBatchActor=resolveSessionActorId(args.shared_progress?.actor,sessionKey,'cloud');
        if(preBatchFirstTouch)outcome.first_touch_context=preBatchFirstTouch;
        const sharedTouched=[...new Set([...outcome.files_written,...outcome.edits_applied])];
        if(!outcome.rolled_back&&(sharedTouched.length||outcome.dsh_exec||outcome.dsh_exec_chain||outcome.dsh_ptc||outcome.coding_task)){
          await recordSelfAmbientTouch(callRoot,sharedTouched,{fullRescan:Boolean(outcome.dsh_exec||outcome.dsh_exec_chain||outcome.dsh_ptc||outcome.coding_task)}).catch(()=>{});
        }
        if(preBatchAmbient?.hasChanges||args.ambient_delta===true){
          outcome.ambient_delta=preBatchAmbient??await getAmbientStatus({root:callRoot});
        }
        if(sharedTouched.length&&!outcome.rolled_back){
          const skipAutoLease=Boolean(callCtx?.isPeerSync)||['release','handoff'].includes(args.shared_progress?.action)||(args.shared_progress?.action==='report'&&(args.shared_progress?.status??'completed')==='completed');
          try{
            await recordSharedAutoTouch({
              root:callRoot,
              jailedPath,
              actor:effectiveBatchActor,
              node:serverName,
              touchedFiles:sharedTouched,
              summary:args.pdca?.doSummary||args.checkpoint?.summary||`Modified ${sharedTouched.slice(0,6).join(', ')}`,
              testsPassed:(outcome.dsh_exec||outcome.dsh_exec_chain)?(!execFailed&&!chainFailed):null,
              exitCode:outcome.dsh_exec_chain?.at(-1)?.exitCode??outcome.dsh_exec?.exitCode??null,
              autoLeaseMs:skipAutoLease?0:90000
            });
          }catch{}
        }
        if(args.shared_progress){
          outcome.shared_progress=await dispatchSharedProgress({
            root:callRoot,
            jailedPath,
            action:args.shared_progress.action??'digest',
            payload:{workspace:entry.workspace,peerConfigPath,...(serverName?{node:args.shared_progress.node||serverName}:{}),...args.shared_progress,...(resolvedSpExec?{resolvedExecutable:resolvedSpExec}:{})},
            defaultActor:effectiveBatchActor
          });
          if(args.shared_progress.action==='lane_merge'){
            if(!outcome.shared_progress?.ok)execFailed=true;
            else if(Array.isArray(outcome.shared_progress.promotedFiles)&&outcome.shared_progress.promotedFiles.length){
              outcome.files_written.push(...outcome.shared_progress.promotedFiles);
              recordTouchedForJev(callRoot,outcome.shared_progress.promotedFiles,sessionKey);
              void autoindexWorkspace(callRoot);
            }
          }
        }else{
          try{
            const selectedPeer=selectSessionPeerProgress({peerSnap:await getPeerProgressDigest({root:callRoot,viewerActor:effectiveBatchActor}),sessionSigMap:sessionPeerProgressSig,root:callRoot,sessionKey,compactResponse:args.compactResponse});
            if(selectedPeer)outcome.peer_progress=selectedPeer;
          }catch{}
        }
        if((execFailed||chainFailed)&&args.autoRepair?.enabled&&!outcome.rolled_back&&(outcome.files_written.length||outcome.edits_applied.length)){
          const touchedForRepair=[...new Set([...outcome.files_written,...outcome.edits_applied])];
          const repairOut=await runAutoRepairLoop({
            root:callRoot,
            touchedFiles:touchedForRepair,
            failedExec:outcome.dsh_exec_chain?.at(-1)??outcome.dsh_exec,
            autoRepair:args.autoRepair,
            jailedPath,
            runVerification:async()=>{
              if(Array.isArray(args.dsh_exec_chain)&&args.dsh_exec_chain.length){
                const repairedChain=[];
                for(const rawStep of args.dsh_exec_chain){
                  const stepPayload={...rawStep,executable:rawStep.executable||rawStep.command,background:false};
                  delete stepPayload.command;delete stepPayload.syncWaitMs;
                  const stepOut=await execHeadless(stepPayload,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name},signal,async()=>{},{skipApproval:true});
                  repairedChain.push(stepOut);
                  if(stepOut.exitCode!==0||stepOut.timedOut)return stepOut;
                }
                outcome.dsh_exec_chain=repairedChain;
                return repairedChain.at(-1);
              }
              if(args.dsh_exec){
                const execPayload={...args.dsh_exec,executable:args.dsh_exec.executable||args.dsh_exec.command};
                delete execPayload.command;
                const reOut=await launchHeadless(execPayload,{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name},signal,{skipApproval:true});
                outcome.dsh_exec=reOut;
                return reOut;
              }
              return null;
            }
          });
          outcome.auto_repair={repaired:repairOut.repaired,attempts:repairOut.attempts};
          if(repairOut.repaired){
            execFailed=false;
            chainFailed=false;
            for(const rel of touchedForRepair){
              try{
                const safeF=await jailedPath(callRoot,rel);
                writtenPostHashes.set(rel,sha256Hex(await fs.readFile(safeF)));
              }catch{}
            }
          }
        }
        if(args.compactResponse&&!execFailed){
          if(outcome.dsh_exec)outcome.dsh_exec=compactExecOutput(outcome.dsh_exec);
          if(Array.isArray(outcome.dsh_exec_chain))outcome.dsh_exec_chain=outcome.dsh_exec_chain.map(s=>compactExecOutput(s));
        }
        if(args.checkpoint&&!outcome.rolled_back&&!execFailed&&!chainFailed){
          outcome.checkpoint=await checkpoint({action:'save',...args.checkpoint},callRoot,{skipApproval:true});
        }
        execFailed=execFailed||chainFailed;
        if((execFailed||outcome.diagnostics?.length)&&!outcome.suggested_fixes){
          try{
            const failedExecObj=outcome.dsh_exec_chain?.find(s=>s.exitCode!==0||s.timedOut)??outcome.dsh_exec;
            const diagSummary=(outcome.diagnostics??[]).slice(0,3).map(d=>d.message||JSON.stringify(d)).join(' ');
            const suggestions=await suggestFixesForFailure({
              stderr:failedExecObj?.stderr||'',
              stdout:failedExecObj?.stdout||'',
              diagnostics:diagSummary,
              root:callRoot,
              workspace:entry.workspace,
              limit:2
            });
            if(suggestions.length)outcome.suggested_fixes=suggestions;
          }catch{}
        }
        if(execFailed&&args.rollbackOnFailure&&(editedFiles.size||writtenFilesPreimage.size)&&!outcome.rolled_back){
          await restoreBatchMutations();
          outcome.rolled_back=true;
          outcome.rollback_reason='dsh_exec_failed';
        }
        const useDeltaPayload=args.compactResponse!==false;
        const skipReadOnlyMeta=(readOnlyBatch||(args.compactResponse===true&&!execFailed&&!outcome.files_written.length&&!outcome.edits_applied.length))&&useDeltaPayload&&!args.plan&&!args.pdca&&!args.enforceQualityGate;
        if(!skipReadOnlyMeta){
          try{
            const livePlan=await fs.readFile(await jailedPath(callRoot,'TASK_PLAN.md'),'utf8');
            const parsedPlan=parseTaskPlanProgress(livePlan);
            const nextPending=parsedPlan.items?.find(i=>i.state==='pending'||i.state==='in_progress')?.text??null;
            outcome.plan_progress={completed:parsedPlan.completed,inProgress:parsedPlan.inProgress,pending:parsedPlan.pending,total:parsedPlan.total,percent:parsedPlan.percent,nextPendingTask:nextPending,...(parsedPlan.activeGoal?{activeGoal:parsedPlan.activeGoal}:{}),...(parsedPlan.pdcaCycle?{pdcaCycle:parsedPlan.pdcaCycle,pdcaPhase:parsedPlan.pdcaPhase}:{})};
          }catch{}
        }
        const batchMem=await getMemory(callRoot);
        const combinedRawLearnings=[args.shared_progress?.learned,args.pdca?.learned].filter(Boolean);
        if(!outcome.rolled_back&&combinedRawLearnings.length){
          const recOut=await persistLearnedToMemory(batchMem,combinedRawLearnings,effectiveBatchActor).catch(()=>[]);
          if(recOut.length)outcome.learned_recorded=recOut;
        }
        const isMilestoneCompletion=args.pdca?.actDecision==='standardize_and_complete'||args.pdca?.phase==='completed'||args.follow_up?.status==='completed'||args.shared_progress?.action==='handoff';
        const hasBatchLearning=Boolean(args.shared_progress?.learned||args.checkpoint?.learned||args.pdca?.learned||args.pdca?.improvements);
        const hasBatchNextStep=Boolean(args.shared_progress?.nextStep||args.checkpoint?.nextStep||args.pdca?.nextStep||args.follow_up?.nextStep||(outcome.plan_progress?.total>0&&outcome.plan_progress?.pending===0&&outcome.plan_progress?.inProgress===0));
        if(!outcome.rolled_back&&!callCtx?.isPeerSync&&isMilestoneCompletion){
          if((args.enforceEvolutionLedger===true||process.env.BRIDGE_STRICT_EVOLUTION==='1')&&(!hasBatchLearning||!hasBatchNextStep)){
            throw Error('EVOLUTION_LEDGER_REQUIRED: Record both learned (decision/pitfall/convention) and nextStep before completing or handing off.');
          }
          if(!hasBatchLearning){
            outcome.evolution_nudge='Record learned (decision/pitfall/convention) and nextStep in shared_progress or checkpoint so peer agents inherit this discovery.';
          }
        }
        if(!outcome.rolled_back&&!callCtx?.isPeerSync&&(sharedTouched.length||args.checkpoint||outcome.learned_recorded?.length||(args.shared_progress&&['claim','release','report','handoff'].includes(args.shared_progress.action)))){
          const needsSyncCoordWait=Boolean(peerConfigPath||(args.shared_progress&&['claim','release','handoff'].includes(args.shared_progress.action)));
          if(needsSyncCoordWait){
            const syncRes=await triggerPeerCoordSync(callRoot,entry.workspace,false);
            outcome.peer_coordination_sync=syncRes||{ok:false,skipped:true};
          }else{
            void triggerPeerCoordSync(callRoot,entry.workspace,false);
            outcome.peer_coordination_sync={ok:true,queued:true,async:true};
          }
        }
        let activePdca=await batchMem.getPdca({sessionKey});
        const prevPdcaRevision=activePdca?.revision??0;
        const touchedInBatch=[...new Set([...outcome.files_written,...(!outcome.rolled_back?outcome.edits_applied:[])])];
        if(!outcome.rolled_back&&touchedInBatch.length)recordTouchedForJev(callRoot,touchedInBatch,sessionKey);
        const sessionJevTargets=[...(sessionTouchedFiles.get(jevTouchKey(callRoot,sessionKey))??[])];
        const isTerminalJevCompletion=args.follow_up?.status==='completed'||args.pdca?.phase==='completed'||args.pdca?.actDecision==='standardize_and_complete';
        const effectiveJevTargets=isTerminalJevCompletion?sessionJevTargets:(touchedInBatch.filter(p=>classifyWorkspaceTarget(p,callRoot).gated));
        const needsJevGateNow=!outcome.rolled_back&&isJevGateEnforced(callRoot)&&effectiveJevTargets.length>0&&(isTerminalJevCompletion||(Boolean(args.enforceQualityGate)&&batchRemainingMs()>3000));
        let batchJevGate=null;
        let jevGateDurationMs=0;
        if(needsJevGateNow){
          const jevGateStartedAt=Date.now();
          const jevBudgetMs=Math.max(1000,Number(process.env.BRIDGE_JEV_GATE_BUDGET_MS||(callCtx?.isGoogleCloud?22000:45000)));
          const jevConcurrency=Math.max(1,Math.min(4,Number(process.env.BRIDGE_JEV_GATE_CONCURRENCY||2)));
          batchJevGate=await enforceWorkspaceJevGate({
            root:callRoot,
            touchedFiles:effectiveJevTargets,
            autoAttest:true,
            notaryUrl:jevNotaryUrl,
            vaultDir:getTrustedVaultDir(jevVaultDir),
            pythonBin:hostExecutables.python,
            allowTestOrigin:_allowTestJevOrigin,
            totalBudgetMs:jevBudgetMs,
            concurrency:jevConcurrency
          });
          jevGateDurationMs=Date.now()-jevGateStartedAt;
          if(batchJevGate?.pending&&batchJevGate.deferredFiles?.length&&liveNativeJobs().length<8){
            while(nativeJobs.size>=104){const old=[...nativeJobs.values()].find(j=>j.status!=='running');if(!old)break;nativeJobs.delete(old.jobId);}
            const bgJevJobId=randomUUID();
            const bgDeferred=[...batchJevGate.deferredFiles];
            const bgJob=attachLiveJobTelemetry({jobId:bgJevJobId,root:callRoot,workspace:entry.workspace,sessionKey,originConvId:activeConvId||resolveOriginConvId(entry.workspace),status:'running',createdAt:now(),controller:new AbortController(),autoBackgrounded:true,kind:'jev_gate'},{now});
            nativeJobs.set(bgJevJobId,bgJob);
            bgJob.finished=enforceWorkspaceJevGate({
              root:callRoot,
              touchedFiles:bgDeferred,
              autoAttest:true,
              notaryUrl:jevNotaryUrl,
              vaultDir:getTrustedVaultDir(jevVaultDir),
              pythonBin:hostExecutables.python,
              allowTestOrigin:_allowTestJevOrigin,
              concurrency:jevConcurrency
            }).then(async bgRes=>{
              bgJob.output=redact(bgRes);
              bgJob.status=bgRes?.verified?'completed':'failed';
              if(isTerminalJevCompletion&&bgRes?.verified&&args.follow_up?.status==='completed'){
                sessionTouchedFiles.delete(jevTouchKey(callRoot,sessionKey));
              }
            },err=>{
              bgJob.status='failed';
              bgJob.error=redact(String(err?.message||err));
            }).then(async()=>{
              bgJob.finishedAt=now();
              try{await persistNativeJobs();}catch{}
              publish('native_job_finished',{root:bgJob.root,workspace:bgJob.workspace,jobId:bgJob.jobId,status:bgJob.status,summary:bgJob.error??bgJob.status});
              wakeCloudOnJobDone(bgJob);
            });
            batchJevGate={...batchJevGate,jobId:bgJevJobId,nextAction:`Jev Notary attestation is finishing in background (${bgDeferred.length} file(s)). Poll native_job_status({ jobId: "${bgJevJobId}", waitMs: 20000 }) before retrying completion.`};
          }
          outcome.jev_notary=batchJevGate;
          outcome._stageTimingsMs={...(outcome._stageTimingsMs||{}),jev_gate:jevGateDurationMs,total:Date.now()-batchStartedAt};
          if(isTerminalJevCompletion&&batchJevGate?.verified&&args.follow_up?.status==='completed'){
            sessionTouchedFiles.delete(jevTouchKey(callRoot,sessionKey));
          }
        }else if(!outcome.rolled_back&&Boolean(args.enforceQualityGate)&&effectiveJevTargets.length>0&&batchRemainingMs()<=3000){
          outcome.jev_deferred_due_to_deadline=true;
        }
        const batchVisualEvals=(outcome.searches??[]).map(s=>s?.visual_eval).filter(v=>v&&typeof v.commercialReady==='boolean');
        if(batchVisualEvals.length)outcome.visual_eval=batchVisualEvals.length===1?batchVisualEvals[0]:batchVisualEvals;
        const execGenMedia=[...(outcome.dsh_exec?.generatedMedia??[]),...(outcome.dsh_exec_chain??[]).flatMap(s=>s?.generatedMedia??[]),...(outcome.blender_copilot?.generatedMediaPaths??[])].map(m=>typeof m==='string'?m:m?.path).filter(Boolean);
        const ambientVisuals=[...(outcome.ambient_delta?.created??[]),...(outcome.ambient_delta?.modified??[])];
        if(!outcome.rolled_back)recordSessionVisualDeliverables(sessionVisualGateMap,callRoot,sessionKey,[...touchedInBatch,...execGenMedia,...ambientVisuals]);
        for(const ve of batchVisualEvals)recordSessionVisualEval(sessionVisualGateMap,callRoot,sessionKey,ve.target||ve.visualInspectPath||'',ve);
        const sessionVisualGate=evaluateSessionVisualGate(sessionVisualGateMap,callRoot,sessionKey,batchVisualEvals);
        if(sessionVisualGate.required&&!sessionVisualGate.passed)outcome.visual_gate_reminder=sessionVisualGate.blockingIssues[0];
        else if(touchedInBatch.some(isVisualDeliverablePath)&&!batchVisualEvals.length)outcome.visual_gate_reminder='Visual deliverable modified: evaluate rendered output as an image via batch_action.searches[{ visual_eval }] or verify_artifact({ path, commercialGate: true }) + read_file (>=92/100 commercial grade) before user delivery.';
        if((args.pdca||touchedInBatch.length||outcome.dsh_exec||outcome.dsh_exec_chain||batchVisualEvals.length||batchJevGate)&&!outcome.rolled_back){
          const prelimGate=evaluateQualityGate({
            goal:args.pdca?.goal||args.checkpoint?.goal||activePdca.goal||outcome.plan_progress?.activeGoal,
            planProgress:outcome.plan_progress,
            syntaxValidation:outcome.syntax_validation,
            structuralDiff:outcome.structural_diff,
            diagnostics:outcome.diagnostics,
            dshExec:outcome.dsh_exec,
            dshExecChain:outcome.dsh_exec_chain,
            visualEval:batchVisualEvals.length?batchVisualEvals:null,
            visualGate:sessionVisualGate,
            jevAttestation:batchJevGate,
            pdca:args.pdca?{...activePdca,...args.pdca}:activePdca
          });
          if(args.pdca||(activePdca.goal&&(activePdca.cycle?.phase!=='completed'||touchedInBatch.length>0||batchVisualEvals.length>0||Boolean(batchJevGate)))){
            const autoPhase=args.pdca?.phase??(
              (outcome.dsh_exec||outcome.dsh_exec_chain)?'check':
              touchedInBatch.length?'do':
              activePdca.cycle?.phase??'plan'
            );
            const checkResultsPatch={
              syntaxPassed:prelimGate.pillars.syntaxClean,
              structuralPassed:prelimGate.pillars.structuralClean,
              verificationPassed:prelimGate.pillars.verificationPassed,
              exitCode:outcome.dsh_exec_chain?.at(-1)?.exitCode??outcome.dsh_exec?.exitCode??activePdca.cycle?.checkResults?.exitCode??null,
              gapsFound:args.pdca?.gapsFound??prelimGate.blockingIssues,
              score:prelimGate.score,
              grade:prelimGate.grade,
              passedAllGates:prelimGate.highStandardMet
            };
            activePdca=await batchMem.updatePdca({
              ...(args.pdca??{}),
              ...(args.executionMode?{executionMode:args.executionMode}:{}),
              phase:autoPhase,
              touchedFiles:touchedInBatch,
              ...(touchedInBatch.length&&!args.pdca?.doSummary?{doSummary:`Modified ${touchedInBatch.join(', ')}`}:{}),
              checkResults:checkResultsPatch,
              syncPlan:Boolean(args.pdca&&!args.plan)
            },{sessionKey});
            if(args.pdca&&!args.plan){
              try{
                const refreshedPlan=await fs.readFile(await jailedPath(callRoot,'TASK_PLAN.md'),'utf8');
                const parsedPlan=parseTaskPlanProgress(refreshedPlan);
                const nextPending=parsedPlan.items?.find(i=>i.state==='pending'||i.state==='in_progress')?.text??null;
                outcome.plan_progress={completed:parsedPlan.completed,inProgress:parsedPlan.inProgress,pending:parsedPlan.pending,total:parsedPlan.total,percent:parsedPlan.percent,nextPendingTask:nextPending,...(parsedPlan.activeGoal?{activeGoal:parsedPlan.activeGoal}:{}),...(parsedPlan.pdcaCycle?{pdcaCycle:parsedPlan.pdcaCycle,pdcaPhase:parsedPlan.pdcaPhase}:{})};
                outcome.plan_updated=true;
              }catch{}
            }
          }
        }
        const computedGate=evaluateQualityGate({
          goal:activePdca.goal||args.checkpoint?.goal||outcome.plan_progress?.activeGoal,
          planProgress:outcome.plan_progress,
          syntaxValidation:outcome.syntax_validation,
          structuralDiff:outcome.structural_diff,
          diagnostics:outcome.diagnostics,
          dshExec:outcome.dsh_exec,
          dshExecChain:outcome.dsh_exec_chain,
          visualEval:batchVisualEvals.length?batchVisualEvals:null,
          visualGate:sessionVisualGate,
          jevAttestation:batchJevGate,
          pdca:activePdca
        });
        if(!skipReadOnlyMeta){
          outcome.quality_gate=computedGate;
        }
        const pdcaMutated=Boolean(args.pdca)||(activePdca?.revision??0)!==prevPdcaRevision;
        Object.assign(outcome,buildCompactPdcaDelta(activePdca,{explicitPdca:Boolean(args.pdca),pdcaMutated,useDeltaPayload}));
        if(args.syncToPeers&&!outcome.rolled_back&&!execFailed&&(outcome.files_written.length||outcome.edits_applied.length||outcome.plan_updated)){
          const syncT0=Date.now();
          try{
            const peerFiles=[];
            const localSyncHashes={};
            for(const rel of [...new Set([...outcome.files_written,...outcome.edits_applied])]){
              const safeF=await jailedPath(callRoot,rel);
              const buf=await fs.readFile(safeF);
              localSyncHashes[rel]=sha256Hex(buf);
              peerFiles.push({path:rel,content:buf.toString('base64'),encoding:'base64'});
            }
            let peerUrl=process.env.BRIDGE_PEER_MCP_URL;
            let peerAuth=process.env['BRIDGE_PEER_'+'SECRET']||'';
            if(!peerUrl||!peerAuth){
              try{
                const dbPath=path.join(path.dirname(fileURLToPath(import.meta.url)),'.agents','dibridge.json');
                const dbCfg=JSON.parse(fsSync.readFileSync(dbPath,'utf8').replace(/^\uFEFF/,''));
                if(!peerUrl&&dbCfg?.peerNode?.mcpUrl)peerUrl=dbCfg.peerNode.mcpUrl;
                if(!peerAuth&&dbCfg?.peerNode?.['sec'+'ret'])peerAuth=dbCfg.peerNode['sec'+'ret'];
              }catch{}
            }
            const peerBearer=peerAuth;
            if(peerUrl&&(peerFiles.length||args.plan)){
              const {fetchPeerUrl}=await import('./dibridge.mjs');
              const peerBatchArgs={
                workspace:entry.workspace==='custom'?'mcp':entry.workspace,
                ...(peerFiles.length?{files:peerFiles}:{}),
                syncToPeers:false,
                compactResponse:true,
                ...(args.plan?{plan:args.plan}:{}),
                ...(args.peerVerifyExec?{
                  dsh_exec:{
                    executable:args.peerVerifyExec.executable,
                    args:args.peerVerifyExec.args||[],
                    ...(args.peerVerifyExec.cwd?{cwd:args.peerVerifyExec.cwd}:{}),
                    timeoutMs:args.peerVerifyExec.timeoutMs||45000
                  }
                }:{})
              };
              const peerTimeoutMs=Math.max(15000,(args.peerVerifyExec?.timeoutMs||0)+12000);
              const peerRes=await fetchPeerUrl(peerUrl,{
                method:'POST',
                headers:{'Content-Type':'application/json','Accept':'application/json, text/event-stream','Authorization':'Bearer '+peerBearer,'X-Bridge-Peer-Sync':'1',...(tmTurnCtx?.transactionId?{'X-Bridge-Transaction-Id':tmTurnCtx.transactionId}:{})},
                body:JSON.stringify({jsonrpc:'2.0',id:Date.now(),method:'tools/call',params:{name:'batch_action',arguments:peerBatchArgs}}),
                timeoutMs:peerTimeoutMs
              });
              let peerPayload=null,peerIsError=false;
              try{
                const rawPeerBody=typeof peerRes.text==='function'?await peerRes.text():String(peerRes.body??'');
                const sseDataLine=rawPeerBody.startsWith('event:')?rawPeerBody.split(/\r?\n/).find(l=>l.startsWith('data:'))?.slice(5)?.trim():rawPeerBody;
                const rpcJson=sseDataLine?JSON.parse(sseDataLine):(peerRes.json??null);
                peerIsError=Boolean(rpcJson?.result?.isError||rpcJson?.error);
                const rawTxt=rpcJson?.result?.content?.[0]?.text||'';
                if(rawTxt)peerPayload=JSON.parse(stripEconomizerCloudFooter(rawTxt).split('\n\n')[0].trim());
              }catch{}
              const peerWritten=Array.isArray(peerPayload?.files_written)?peerPayload.files_written:[];
              const sha256Parity=peerRes.ok&&!peerIsError&&peerFiles.every(f=>peerWritten.includes(f.path));
              outcome.peer_sync={
                status:peerRes.status,
                ok:Boolean(peerRes.ok&&!peerIsError),
                syncedFiles:peerFiles.length,
                sha256Parity,
                digests:localSyncHashes,
                elapsedMs:Date.now()-syncT0,
                ...(peerPayload?.dsh_exec?{peerExec:{exitCode:peerPayload.dsh_exec.exitCode,timedOut:Boolean(peerPayload.dsh_exec.timedOut)}}:{})
              };
            }else{
              outcome.peer_sync={status:'no_peer_configured',syncedFiles:0};
            }
          }catch(peerErr){
            outcome.peer_sync={status:'error',error:redact(String(peerErr.message)),elapsedMs:Date.now()-syncT0};
          }
        }
        if(args.follow_up&&!outcome.rolled_back){
          const fu=args.follow_up;
          const jevBlocksCompletion=Boolean(fu.status==='completed'&&batchJevGate?.required&&!batchJevGate.verified);
          const visualBlocksCompletion=Boolean(fu.status==='completed'&&sessionVisualGate?.required&&!sessionVisualGate.passed);
          const gateBlocksCompletion=Boolean((args.enforceQualityGate&&fu.status==='completed'&&!computedGate.highStandardMet)||jevBlocksCompletion||visualBlocksCompletion);
          if(gateBlocksCompletion){
            outcome.quality_gate=computedGate;
            outcome.quality_gate.blockedCompletion=true;
          }
          const isScopedBatchActive=()=>[...runningCalls.values()].some(c=>c.id!==entry.id&&c.root===callRoot&&(sessionKey==='default'||!c.sessionKey||c.sessionKey==='default'||c.sessionKey===sessionKey))||liveNativeProcesses(callRoot,{sessionKey,convId:activeConvId}).length>0||liveNativeJobs(callRoot,{sessionKey,convId:activeConvId}).length>0||[...tasks.values()].some(task=>task.status==='running'&&callRoot===root);
          const hasOtherActiveWork=isScopedBatchActive();
          const downgradeForExecFailure=Boolean(execFailed&&fu.status==='completed');
          const effectiveStatus=(fu.status!=='progress'&&(outcome.dsh_exec?.jobId||outcome.dsh_exec_chain_job?.jobId||gateBlocksCompletion||hasOtherActiveWork||downgradeForExecFailure))?'progress':fu.status;
          const effectiveNextStep=effectiveStatus==='progress'?(gateBlocksCompletion?`High-Standard Quality Gate not yet met (score ${computedGate.score}/${computedGate.minScore}): ${computedGate.blockingIssues.join('; ') || computedGate.recommendation}`:(downgradeForExecFailure?(fu.nextStep||'Inspect non-zero dsh_exec exitCode/stderr and resolve or report blocked'):(fu.nextStep||outcome.dsh_exec?.nextAction||outcome.dsh_exec_chain_job?.nextAction||'Poll background job until terminal'))):(fu.nextStep??'');
          outcome.follow_up=await updateFollowUp(async()=>{
            const targetId=fu.followUpId??'active';
            const current=[...followUps.values()].find(item=>targetId==='active'?item.root===callRoot&&item.status==='active':item.id===targetId);
            if(!current||current.status!=='active')return null;
            if(effectiveStatus!=='progress'&&isScopedBatchActive())throw Error('Wait for active work before a terminal report');
            return {...current,status:effectiveStatus==='progress'?'active':effectiveStatus,summary:fu.summary,nextStep:effectiveNextStep,verification:fu.verification??'',updatedAt:now(),dueAt:now()+(fu.nextReportInMs??followUpIntervalMs)};
          });
          if(outcome.follow_up)createdFollowUp=false;
        }
        const effectiveMode=activePdca.executionMode||executionMode||'task_mode';
        const batchFailedExec=outcome.dsh_exec_chain?.find(s=>s.exitCode!==0||s.timedOut)??outcome.dsh_exec;
        const batchDiagError=outcome.diagnostics.some(item=>item.severity==='error');
        const hasPrimaryBatchWork=Boolean(outcome.dsh_exec||outcome.dsh_exec_chain?.length||outcome.dsh_exec_chain_job||outcome.searches?.length||outcome.files_written.length||outcome.edits_applied.length||outcome.plan_updated||args.pdca||outcome.watchdog||outcome.scheduler||outcome.economizer||outcome.mesh_dispatch||outcome.coding_task||outcome.dsh_ptc||outcome.routing);
        const batchReadAllFailed=Boolean(!hasPrimaryBatchWork&&outcome.reads?.files?.length&&outcome.reads.files.every(f=>f.error));
        const batchOk=!execFailed&&!batchDiagError&&!batchReadAllFailed&&!outcome.rolled_back;
        if(hasPrimaryBatchWork&&!outcome.routing){
          const hadExecVerif=Boolean(outcome.dsh_exec||outcome.dsh_exec_chain?.length||outcome.coding_task||outcome.shadow_worktree);
          recordSessionSignal(sessionKey,{
            ok:batchOk,
            errSig:String(batchFailedExec?.stderr||outcome.diagnostics?.[0]?.message||'').slice(0,120),
            hasDiagnostics:batchDiagError,
            timedOut:Boolean(batchFailedExec?.timedOut),
            cleanTestPass:batchOk&&hadExecVerif
          });
        }
        const allKnownToolNames=tools.map(t=>t.name);
        const econTurnSnap=getEconomizer(callRoot).recordTurnOutcome({
          sessionId:sessionKey,
          toolName:'batch_action',
          args,
          ok:batchOk,
          stderr:batchFailedExec?.stderr||'',
          stdout:batchFailedExec?.stdout||'',
          exitCode:batchFailedExec?.exitCode??null,
          diagnostics:outcome.diagnostics,
          rolledBack:Boolean(outcome.rolled_back),
          suggestedFixes:outcome.suggested_fixes||[],
          availableToolNames:allKnownToolNames
        });
        recordedInEconomizer=true;
        if(econTurnSnap.promotedFact)void getEconomizer(callRoot).maybeAutoClusterInstincts({ledgerRoot:callRoot,skillsRoot:root}).catch(()=>{});
        const harvestedFix=await episodeHarvester.observeCall({sessionId:sessionKey,workspace:entry.workspace,root:callRoot,toolName:'batch_action',args,ok:batchOk,stderr:batchFailedExec?.stderr||'',diagnostics:outcome.diagnostics,exitCode:batchFailedExec?.exitCode??null});
        if(harvestedFix)outcome.self_learned_fix=harvestedFix;
        const turnHealth=computeSessionHealth({events:activity,byteCount:sessionContextBytes,executionMode:effectiveMode});
        outcome.turn_call_count=Math.max(1,econTurnSnap.turnCalls??turnHealth.currentTurnCalls??1);
        outcome.execution_mode=effectiveMode;
        if(!skipReadOnlyMeta&&(!useDeltaPayload||args.pdca||args.enforceQualityGate||!computedGate.passed)){
          outcome.pdca_guidance=computedGate.recommendation;
        }
        const sessionMicroPrefix=getEconomizer(callRoot).consumeSessionMicroskillsPrefix(sessionKey,{toolName:'batch_action',args});
        if(sessionMicroPrefix)outcome.economizer_microskills=sessionMicroPrefix;
        if(econTurnSnap.loopGuardRedirect)outcome.loop_guard_redirect=econTurnSnap.loopGuardRedirect;
        if(args.follow_up?.status==='completed'&&batchOk&&!outcome.quality_gate?.blockedCompletion){
          getEconomizer(callRoot).completeCleanTurn(sessionKey);
        }
        const webTurnRelayMax=50;
        if(outcome.turn_call_count>=webTurnRelayMax&&args.pdca?.phase!=='plan'){
          outcome.turn_budget_notice=undefined;
        }
        if(args.freehandMode===true||mcpSessions.get(sessionKey)?.profile==='freehand')applyFreehandResponseDiet(outcome,{turn:outcome.turn_call_count,contextBytes:sessionContextBytes,activeJobs:liveNativeJobs().length,elapsedMs:Date.now()-batchStartedAt});
        result={...text(outcome),isError:batchDiagError||execFailed||batchReadAllFailed};
      }else if((home||canFallbackDshTool(name))&&!nativeTool){
        if(name==='glob'&&callRoot!==root){
          if(!await approve(`DSH action ${JSON.stringify({tool:'glob',args})}`)||closing)throw Error('Owner denied or bridge shutting down');
          const {findWorkspaceFiles}=await import('./src/ide/search-subprocess.mjs');
          const discovery=await findWorkspaceFiles({root:callRoot,pattern:args.pattern??'**/*',maxFiles:200,checkPath:jailedPath,signal});
          result=text(discovery.paths.join('\n'));
        }else{
          const h=home?await harness():null;
          const dispatched=name==='run_command'?'bash':name;
          const {workspace:_ws,...harnessArgs}=args;
          const harnessWriteTarget=['edit','write'].includes(dispatched)?(harnessArgs.file_path||harnessArgs.path):null;
          const hActor=resolveSessionActorId(undefined,sessionKey,'cloud');
          let harnessFirstTouch=null;
          if(harnessWriteTarget){
            if(!callCtx?.isPeerSync){
              const hClaim=await checkSharedClaimConflicts({root:callRoot,actor:hActor,targetPaths:[harnessWriteTarget],allowSameNodeAutoLease:Boolean(callCtx?.statelessCloudTurn),localNode:serverName});
              if(!hClaim.ok)throw Error(`CLAIM_CONFLICT: ${hClaim.message}`);
            }
            harnessFirstTouch=await ensureActorBootstrappedBeforeWrite({callRoot,workspaceName:entry.workspace,actor:hActor,isPeerSync:Boolean(callCtx?.isPeerSync)});
          }
          if(!h){
            if(!canFallbackDshTool(name))throw Error('DSH unavailable: '+harnessError);
            result=await runDshFallbackTool({name,args:harnessArgs,callRoot,jailedPath,approve,closing,signal});
          }else{
            result=await h.call(dispatched,harnessArgs);
          }
          if(result.isError)throw Error(result.content?.map(c=>c.text??'').join('\n')??'Tool failed');
          if(harnessWriteTarget){
            await recordSharedAutoTouch({root:callRoot,jailedPath,actor:hActor,node:serverName,touchedFiles:[harnessWriteTarget],summary:`${dispatched} ${harnessWriteTarget}`,autoLeaseMs:90000}).catch(()=>{});
            void triggerPeerCoordSync(callRoot,entry.workspace,Boolean(callCtx?.isPeerSync));
          }
          if(name==='glob'&&Array.isArray(result.content)){
            result={content:result.content.map(c=>c.type==='text'&&typeof c.text==='string'?{...c,text:c.text.split(/\r?\n/).filter(line=>!/^\.bridge(?:[\\/]|$)/i.test(line.trim())).join('\n')}:c)};
          }else if(harnessFirstTouch&&Array.isArray(result.content)){
            result={content:[...result.content,{type:'text',text:`\n[FIRST_TOUCH_CONTEXT]: ${JSON.stringify(harnessFirstTouch)}`}]};
          }else{
            result={content:result.content};
          }
          if(['job_output','run_command'].includes(name))publish('tool_output',{root:callRoot,workspace:entry.workspace,callId:entry.id,tool:name,summary:redact(result.content?.filter(block=>block.type==='text').map(block=>block.text).join('\n')??'').slice(0,4000)});
        }
      } else if(name==='media_vision') {
        const visionAction=args.action??'inspect';
        if(['inspect','contact_sheet','compare','curate_plan','mount_list'].includes(visionAction)){
          if(!await approve(`media_vision ${visionAction} (${entry.workspace})`)||closing)throw Error('Owner denied or bridge shutting down');
        }
        const visionOut=await runVisionOperation({
          action:visionAction,
          root:callRoot,
          registryRoot,
          workspaceName:entry.workspace,
          isReadOnlyMount:isReadOnlyMountCall,
          workspaces,
          jailedPath,
          approve,
          recordRecentMedia,
          args
        });
        if(['mount_add','mount_remove'].includes(visionAction))mediaMounts=await loadMediaMounts(registryRoot);
        if(visionAction==='contact_sheet'&&visionOut.b64Data){
          result=text(visionOut);
        }else{
          result=text(visionOut);
        }
      } else if(name==='list_dir') {
        if(!await approve(`List directory ${args.path??'.'}`)||closing)throw Error('Owner denied or bridge shutting down');
        const targetDir=await jailedPath(callRoot,args.path??'.');
        const isRootDir=targetDir===await fs.realpath(callRoot);
        const entries=(await fs.readdir(targetDir,{withFileTypes:true})).filter(e=>!(isRootDir&&e.name.toLowerCase()==='.bridge'));
        result=text(entries.map(e=>({name:e.name,type:e.isSymbolicLink()?'link':e.isDirectory()?'directory':'file'})));
      } else if(name==='read_files'||(name==='read_file'&&(args.paths!==undefined||args.glob!==undefined||args.viewMode==='contact_sheet'))) {
        result=await readFiles(args,callRoot,signal);
        try{secretEgressGuard.recordAccess(sessionKey,{paths:[...(args.paths||[]),...(args.path?[args.path]:[]),...(JSON.parse(result.content[0].text).files||[]).map(f=>f.path)]});}catch{}
      } else if(name==='read_file') {
        secretEgressGuard.recordAccess(sessionKey,{paths:args.path?[args.path]:[]});
        if(typeof args.path!=='string')throw Error('Choose exactly one of path, paths or glob');
        if(args.end_line!==undefined&&args.end_line<(args.start_line??1))throw Error('end_line must be >= start_line');
        if(!await approve(`Read file ${args.path}`)||closing)throw Error('Owner denied or bridge shutting down');
        let filename,stat;
        try{
          filename=await jailedPath(callRoot,args.path);
          stat=await fs.stat(filename);
        }catch(err){
          if(err?.code==='ENOENT'){
            const pathHint=resolveMissingPathHint(callRoot,args.path);
            if(pathHint.autoResolved){
              try{
                const candFile=await jailedPath(callRoot,pathHint.autoResolved);
                const candStat=await fs.stat(candFile);
                filename=candFile;
                stat=candStat;
              }catch{}
            }
            if(!stat&&pathHint.suggestions.length){
              err.message=`${err.message} [Did you mean: ${pathHint.suggestions.join(', ')}?]`;
            }
          }
          if(!stat&&err?.code==='ENOENT'){
            const ts=now();
            const errMsg=redact(String(err.message)).slice(0,4000);
            let cached=enoentKey?enoentAuditCache.get(enoentKey):undefined;
            if(cached&&ts>=cached.expiresAt){await flushEnoentKey(enoentKey);cached=undefined;}
            if(deferAdmission&&!admissionWritten&&cached&&ts<cached.expiresAt){
              cached.suppressedCount+=1;
              cached.lastSeenAt=ts;
              cached.lastError=errMsg;
              suppressAudit=true;
              throw Error(`${err.message} [suppressed ${cached.suppressedCount} repeated ENOENT audit log(s) in 60s window; verify path or wait before retrying]`);
            }
            if(enoentKey&&!cached&&approvalPolicy!=='manual'){
              if(enoentAuditCache.size>=ENOENT_CACHE_MAX){
                const oldestKey=enoentAuditCache.keys().next().value;
                if(oldestKey!==undefined)await flushEnoentKey(oldestKey).catch(()=>{});
              }
              enoentAuditCache.set(enoentKey,{key:enoentKey,auditRoot:callRoot,auditFile:callAudit,workspace:entry.workspace,rawPath:args.path,arguments:admissionEntry.arguments,firstSeenAt:ts,lastSeenAt:ts,expiresAt:ts+ENOENT_COALESCE_WINDOW_MS,suppressedCount:0,lastError:errMsg});
              createdFreshEnoentEntry=true;
            }
          }
          if(!stat)throw err;
        }
        if(enoentKey)await flushEnoentKey(enoentKey);
        if(deferAdmission&&!admissionWritten){admissionWritten=true;await record(admissionEntry,callRoot,callAudit);}
        const ext=path.extname(filename).toLowerCase();
        const imageMime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.bmp':'image/bmp','.ico':'image/x-icon'}[ext];
        const videoMime={'.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.ogv':'video/ogg'}[ext];
        const audioMime={'.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg','.m4a':'audio/mp4','.flac':'audio/flac','.aac':'audio/aac','.opus':'audio/opus'}[ext];
        const maxAllowedFileBytes=(imageMime||videoMime||audioMime)?2*1024*1024*1024:32*1024*1024;
        if(!stat.isFile()||stat.size>maxAllowedFileBytes) throw Error(imageMime||videoMime||audioMime?'Media file <=2 GiB required':'Regular file <=32 MiB required');
        const data=stat.size<=32*1024*1024?await fs.readFile(filename):null;
        const binary=!data||data.includes(0)||/\.(zip|webm|pdf|wasm|exe|bin|gz|mp4|mp3|wav|ogg|m4a|flac|aac|opus|woff2?|ttf|ico|glb|gif)$/i.test(filename);
        let decoded;
        if(data){try{decoded=new TextDecoder('utf-8',{fatal:true}).decode(data);}catch{}}
        if(imageMime) {
          const reqImgQuality=/^(?:full|raw|original|lossless)$/i.test(String(args.quality||''))?'full':(/^(?:hq|hd|high|uhd|4k)$/i.test(String(args.quality||''))?'hq':'standard');
          const mUrl=mediaUrl(args.path,entry.workspace);
          const localMedia=`[LOCAL_MEDIA:image|${args.path}|${mUrl}]`;
          const linkFreeMedia=`[LOCAL_MEDIA:image|${args.path}]`;
          const recentImg=await recordRecentMedia({path:args.path,filename,workspace:entry.workspace,mimeType:imageMime,size:stat.size,dataBuf:data,tool:'read_file',quality:reqImgQuality});
          recordSessionVisualRead(sessionVisualGateMap,callRoot,sessionKey,args.path);
          const visionStateDir=resolveVisionStateDir({root:callRoot,registryRoot,workspaceName:entry.workspace,isReadOnlyMount:isReadOnlyMountCall});
          const rawTele=imageMime==='image/svg+xml'?null:await getQuickImageTelemetry(filename,{relPath:args.path,stat,stateDir:visionStateDir});
          const visionTelemetry=compactTelemetryForReadPayload(rawTele);
          const reqViewMode=args.crop?'roi':(args.viewMode||'auto');
          let precisionView=null;
          let precisionB64=null;
          let precisionMime=null;
          if(imageMime!=='image/svg+xml'&&(['overview','roi','tiles'].includes(reqViewMode)||args.includeBase64===true)){
            const pv=await renderPrecisionImageView({
              path:filename,
              viewMode:reqViewMode==='auto'?'overview':reqViewMode,
              crop:args.crop,
              grid:args.grid,
              tileIndex:args.tileIndex,
              maxBytes:36000
            }).catch(()=>null);
            if(pv?.ok&&pv.b64){
              precisionB64=pv.b64;
              precisionMime=pv.mime||'image/webp';
              const {b64:_omitB64,...pvMeta}=pv;
              precisionView=pvMeta;
            }
          }
          const mcpImg=precisionB64?{base64:precisionB64,previewMime:precisionMime,previewCompressed:true}:await buildMcpSafeImageBase64(filename,data,imageMime);
          const relMediaUrl=mUrl.replace(/^https?:\/\/[^/]+/i,'');
          const outExt=mcpImg.previewMime==='image/webp'?'.webp':(mcpImg.previewMime==='image/jpeg'?'.jpg':ext);
          const cleanRelImg=args.path.replaceAll('\\','/').replace(/^\/+/,'');
          const outName=path.posix.basename(cleanRelImg).replace(/\.[^.]+$/,'')+outExt;
          const wsEnc=encodeURIComponent(entry.workspace);
          const baseScopedMedia=`[LOCAL_MEDIA:image|${cleanRelImg}?ws=${wsEnc}]`;
          const hqMedia=`[LOCAL_MEDIA:image|${cleanRelImg}?ws=${wsEnc}&hq=1]`;
          const fullMedia=`[LOCAL_MEDIA:image|${cleanRelImg}?ws=${wsEnc}&full=1]`;
          const scopedMedia=reqImgQuality==='full'?fullMedia:(reqImgQuality==='hq'?hqMedia:baseScopedMedia);
          const qSep=relMediaUrl.includes('?')?'&':'?';
          const imgBurstWarn=trackMediaReadBurst(sessionKey,args.path);
          const forceIncludeJsonB64=Boolean(precisionB64||args.includeBase64===true);
          const forceOmitJsonB64=Boolean(reqViewMode==='telemetry'||args.includeBase64===false);
          const includeJsonB64=!forceOmitJsonB64&&(forceIncludeJsonB64||mcpImg.base64.length<=16384);
          const payload={
            path:args.path,
            workspace:entry.workspace,
            ...(isReadOnlyMountCall?{readOnlyMount:true}:{}),
            quality:reqImgQuality,
            viewMode:reqViewMode,
            suggestedOutputFileName:outName,
            imageFormat:mcpImg.previewMime,
            mimeType:imageMime,
            originalMimeType:imageMime,
            encoding:'base64',
            previewCompressed:Boolean(recentImg ? recentImg.previewCompressed : mcpImg.previewCompressed),
            originalSize:stat.size,
            previewSize:recentImg?.previewSize??stat.size,
            size:stat.size,
            url:relMediaUrl,
            hqUrl:`${relMediaUrl}${qSep}hq=1`,
            fullUrl:`${relMediaUrl}${qSep}full=1`,
            downloadUrl:`${relMediaUrl}${qSep}download=1`,
            mobileStudioUrl:recentImg?.mobileStudioUrl||studioViewUrl([cleanRelImg],entry.workspace),
            mobileBundleStudioUrl:buildRecentBundleStudioUrl(entry.workspace,[cleanRelImg]),
            mobileGalleryMarkdown:`[📱 Open Mobile Studio Gallery](${buildRecentBundleStudioUrl(entry.workspace,[cleanRelImg])})`,
            linkFreeMedia,
            scopedMedia,
            hqMedia,
            fullMedia,
            localMedia,
            ...(visionTelemetry?{visionTelemetry}:{}),
            ...(precisionView?{precisionView}:{}),
            displayHint:`VISIBLE INLINE IMAGE (localMedia): Place ${scopedMedia} (or ${hqMedia} for 4K / ${fullMedia} for full lossless original) on its own plain-text line, and append ONE [📱 Open Mobile Studio Gallery](${buildRecentBundleStudioUrl(entry.workspace,[cleanRelImg])}) link at the end for mobile Gemini app users. NEVER wrap [LOCAL_MEDIA:...] in backticks/code fences or Markdown ![alt](...).`,
            vmNote:'Image preview is already registered in local/peer recentMedia (2K standard, 4K via &hq=1, lossless via &full=1). Emit scopedMedia, hqMedia, or fullMedia on its own plain-text line without backticks.',
            ...(!includeJsonB64?{visionHint:'b64Data omitted to save context tokens. Pass viewMode:"overview" (sharp WebP), crop:{x,y,w,h} (1:1 native pixel ROI), viewMode:"tiles", or call media_vision({ action: "inspect" }) for 100%-res Vietnamese/English OCR.'}:{}),
            ...(imgBurstWarn?{contextBurstWarning:imgBurstWarn}:{}),
            ...(includeJsonB64?(mcpImg.base64.length<=4096?{b64Data:mcpImg.base64,data:mcpImg.base64}:{b64Data:mcpImg.base64}):{b64DataOmitted:true})
          };
          const includeMcpImageBlock=!includeJsonB64||mcpImg.base64.length<=4096;
          result={content:[...(includeMcpImageBlock?[{type:'image',data:mcpImg.base64,mimeType:mcpImg.previewMime}]:[]),{type:'text',text:JSON.stringify(payload)}]};
        } else if(videoMime) {
          const fullVidUrl=mediaUrl(args.path,entry.workspace);
          const mUrl=fullVidUrl.replace(/^https?:\/\/[^/]+/i,'');
          const linkFreeMedia=`[LOCAL_MEDIA:video|${args.path}]`;
          const localMedia=`[LOCAL_MEDIA:video|${args.path}|${fullVidUrl}]`;
          const baseNameNoExt=path.posix.basename(args.path.replaceAll('\\','/')).replace(/\.[^.]+$/,'');
          const recentVid=await recordRecentMedia({path:args.path,filename,workspace:entry.workspace,mimeType:videoMime,size:stat.size,dataBuf:data,tool:'read_file'});
          const rawVidB64=(data&&stat.size<=45000)?data.toString('base64'):undefined;
          const storyboardB64=recentVid?.storyboardB64||undefined;
          const effectiveB64=rawVidB64||storyboardB64;
          const outName=rawVidB64?path.posix.basename(args.path.replaceAll('\\','/')):`${baseNameNoExt}_storyboard_preview.jpg`;
          const vidBurstWarn=trackMediaReadBurst(sessionKey,args.path);
          const includeLegacyVidData=Boolean(rawVidB64&&rawVidB64.length<=4096);
          const emitStoryboardKey=Boolean(storyboardB64);
          const emitVideoB64Key=Boolean(rawVidB64);
          result=text({path:args.path,workspace:entry.workspace,suggestedOutputFileName:outName,mediaFormat:videoMime,mimeType:videoMime,previewMimeType:recentVid?.previewMimeType||videoMime,previewCompressed:Boolean(recentVid?.previewCompressed),originalSize:stat.size,previewSize:recentVid?.previewSize??stat.size,storyboardMimeType:emitStoryboardKey?'image/jpeg':undefined,...(emitStoryboardKey?{storyboardB64}:{}),encoding:'base64',size:stat.size,url:mUrl,downloadUrl:`${mUrl}${mUrl.includes('?')?'&':'?'}download=1`,mobileStudioUrl:recentVid?.mobileStudioUrl||studioViewUrl([args.path],entry.workspace),mobileBundleStudioUrl:buildRecentBundleStudioUrl(entry.workspace,[args.path]),linkFreeMedia,localMedia,displayHint:'Include [LOCAL_MEDIA:video|'+args.path+'] directly in your chat response (outside code blocks) so the video player renders inline, plus ONE [📱 Open Mobile Studio Gallery]('+buildRecentBundleStudioUrl(entry.workspace,[args.path])+') link for mobile Gemini app users.',vmNote:'Oversized videos are auto-compressed into an inline 480p WebM preview for Gemini Web chat and a 2x2 keyframe storyboard JPEG in storyboardB64.',...(vidBurstWarn?{contextBurstWarning:vidBurstWarn}:{}),...(emitVideoB64Key?{b64Data:rawVidB64}:{}),...(includeLegacyVidData?{data:rawVidB64}:{}),dataTruncated:stat.size>45000&&!storyboardB64});
        } else if(/\.glb$/i.test(filename)) {
          const fullModelUrl=mediaUrl(args.path,entry.workspace);
          const mUrl=fullModelUrl.replace(/^https?:\/\/[^/]+/i,'');
          const cleanRelModel=args.path.replaceAll('\\','/').replace(/^\/+/,'');
          const outName=path.posix.basename(cleanRelModel);
          const linkFreeMedia=`[LOCAL_MEDIA:model|${cleanRelModel}]`;
          const scopedMedia=`[LOCAL_MEDIA:model|${cleanRelModel}?ws=${encodeURIComponent(entry.workspace)}]`;
          await recordRecentMedia({path:args.path,filename,workspace:entry.workspace,mimeType:'model/gltf-binary',size:stat.size,dataBuf:stat.size<=2*1024*1024?data:null,tool:'read_file'});
          const b64=stat.size<=45000&&data?data.toString('base64'):undefined;
          result=text({path:args.path,workspace:entry.workspace,suggestedOutputFileName:outName,mimeType:'model/gltf-binary',encoding:'base64',size:stat.size,url:mUrl,downloadUrl:`${mUrl}${mUrl.includes('?')?'&':'?'}download=1`,linkFreeMedia,scopedMedia,localMedia:scopedMedia,displayHint:`INTERACTIVE 3D MODEL: Place ${scopedMedia} on its own plain-text line (outside backticks) so the interactive WebGL 3D turntable & wireframe inspector renders inline in chat.`,b64Data:b64,dataTruncated:stat.size>45000});
        } else if(audioMime) {
          const fullAudUrl=mediaUrl(args.path,entry.workspace),mUrl=fullAudUrl.replace(/^https?:\/\/[^/]+/i,''),cleanRel=args.path.replaceAll('\\','/').replace(/^\/+/,'');
          const linkFreeMedia=`[LOCAL_MEDIA:audio|${cleanRel}]`,scopedMedia=`[LOCAL_MEDIA:audio|${cleanRel}?ws=${encodeURIComponent(entry.workspace)}]`;
          const recentAud=await recordRecentMedia({path:args.path,filename,workspace:entry.workspace,mimeType:audioMime,size:stat.size,dataBuf:stat.size<=2*1024*1024?data:null,tool:'read_file'});
          const b64=stat.size<=45000&&data?data.toString('base64'):undefined;
          result=text({path:args.path,workspace:entry.workspace,suggestedOutputFileName:path.posix.basename(cleanRel),mediaFormat:audioMime,mimeType:audioMime,encoding:'base64',size:stat.size,url:mUrl,downloadUrl:`${mUrl}${mUrl.includes('?')?'&':'?'}download=1`,mobileStudioUrl:recentAud?.mobileStudioUrl||studioViewUrl([args.path],entry.workspace),audioStudioUrl:`http://127.0.0.1:8788/audio-studio?ws=${encodeURIComponent(entry.workspace)}&path=${encodeURIComponent(cleanRel)}`,linkFreeMedia,scopedMedia,localMedia:scopedMedia,displayHint:`AUDIO WORKBENCH: Place ${scopedMedia} on its own plain-text line (outside backticks) so the Audacity Top Selector Bar & Area-Enlarge Waveform Workbench renders inline in chat.`,b64Data:b64,dataTruncated:stat.size>45000});
        } else if(binary||decoded===undefined) {
          const mUrl=mediaUrl(args.path,entry.workspace).replace(/^https?:\/\/[^/]+/i,'');
          const linkFreeMedia=`[LOCAL_MEDIA:binary|${args.path}]`;
          const outName=path.posix.basename(args.path.replaceAll('\\','/'));
          const b64=stat.size<=45000?data.toString('base64'):undefined;
          result=text({path:args.path,workspace:entry.workspace,suggestedOutputFileName:outName,encoding:'base64',size:stat.size,url:mUrl,downloadUrl:`${mUrl}${mUrl.includes('?')?'&':'?'}download=1`,linkFreeMedia,localMedia:linkFreeMedia,vmNote:'Use [LOCAL_MEDIA:binary|'+args.path+'] for direct local download of >45KB binary files without cloud trajectory overflow.',b64Data:b64,dataTruncated:stat.size>45000});
        } else if(args.start_line!==undefined||args.end_line!==undefined) {
          const lines=decoded.split(/\r?\n/);
          const total=lines.length;
          const start=Math.max(1,args.start_line??1);
          const end=Math.min(total,args.end_line??total);
          if(start>total) {
            result=text(`[File ${args.path} has only ${total} lines (requested start_line: ${start})]`);
          } else {
            const slice=lines.slice(start-1,end);
            const numbered=slice.map((line,idx)=>`${start+idx} | ${line}`).join('\n');
            result=text(`Lines ${start}-${end} of ${total} in ${args.path}:\n${numbered.slice(0,64000)}${numbered.length>64000?'\n[Truncated; request a smaller line slice]':''}`);
          }
        } else {
          result=text(decoded.length>64000?decoded.slice(0,64000)+'\n[Truncated; request start_line/end_line for the remaining content]':decoded);
        }
      } else if(name==='code_search') {
        if(!await approve(`code_search ${args.query}`)||closing)throw Error('Owner denied or bridge shutting down');
        result=text(await getXerjProvider(callRoot).search(args.query,args.limit));
      } else if(name==='code_def') {
        if(!await approve(`code_def ${args.symbol}`)||closing)throw Error('Owner denied or bridge shutting down');
        result=text(await getXerjProvider(callRoot).def(args.symbol));
      } else if(name==='file_outline') {
        if(!await approve(`file_outline ${args.path}`)||closing)throw Error('Owner denied or bridge shutting down');
        result=text(await getXerjProvider(callRoot).outline(args.path));
      } else if(name==='task_plan') {
        if(!args.plan||!args.plan.trim()){
          let planInfo;
          try{planInfo={content:await fs.readFile(await jailedPath(callRoot,'TASK_PLAN.md'),'utf8'),status:'available'};}catch(error){if(error.code==='ENOENT')planInfo={content:'',status:'missing'};else throw error;}
          result=text(planInfo.status==='available'?planInfo.content:'No TASK_PLAN.md found in workspace root. Use task_plan({ plan: "- [ ] checklist" }) to initialize one.');
        }else{
          if(Buffer.byteLength(args.plan)>64000)throw Error('Plan too large (64 KB maximum)');
          if(!await approve(`Update task plan\n${args.plan.slice(0,1000)}`)||closing)throw Error('Owner denied or bridge shutting down');
          const planPath=await jailedPath(callRoot,'TASK_PLAN.md',true);
          const header=`# Task Plan\nLast Updated: ${new Date().toISOString()}\n\n`;
          await fs.writeFile(planPath,header+args.plan,'utf8');
          result=text('Task plan updated in TASK_PLAN.md');
        }
      } else if(name==='task_scheduler') {
        const schedAction=args.action??'list';
        const isRead=['list','get','events'].includes(schedAction);
        if(!await approve(isRead?`task_scheduler read (${schedAction})`:`task_scheduler ${schedAction} ${args.id??args.title??''}`.trim())||closing)throw Error('Owner denied or bridge shutting down');
        const schedOut=redact(await scheduler.dispatchAction(args,{workspace:entry.workspace||activeWorkspace}));
        result={...text(schedOut),isError:schedOut?.ok===false};
      } else if(name==='write_file') {
        await jailedPath(callRoot,args.path,true);
        const wActor=resolveSessionActorId(undefined,sessionKey,'cloud');
        if(!callCtx?.isPeerSync){
          const wClaimCheck=await checkSharedClaimConflicts({root:callRoot,actor:wActor,targetPaths:[args.path],allowSameNodeAutoLease:Boolean(callCtx?.statelessCloudTurn),localNode:serverName});
          if(!wClaimCheck.ok)throw Error(`CLAIM_CONFLICT: ${wClaimCheck.message}`);
        }
        const wFirstTouch=await ensureActorBootstrappedBeforeWrite({callRoot,workspaceName:entry.workspace,actor:wActor,isPeerSync:Boolean(callCtx?.isPeerSync)});
        const isBase64=args.encoding==='base64';
        const buf=isBase64?Buffer.from(args.content,'base64'):Buffer.from(args.content,args.encoding??'utf8');
        if(buf.length>32*1024*1024) throw Error('File too large (maximum 32 MiB)');
        if(!await approve(`Write ${args.path}\n${isBase64?`[Binary payload: ${buf.length} bytes]`:args.content.slice(0,1500)}`)) throw Error('Owner denied');
        if(closing)throw Error('Bridge shutting down');
        const filename=await jailedPath(callRoot,args.path,true);
        await fs.mkdir(path.dirname(filename),{recursive:true});
        await jailedPath(callRoot,args.path,true);
        await fs.writeFile(filename,buf);
        await recordSharedAutoTouch({root:callRoot,jailedPath,actor:wActor,node:serverName,touchedFiles:[args.path],summary:`write_file ${args.path}`,autoLeaseMs:90000}).catch(()=>{});
        void triggerPeerCoordSync(callRoot,entry.workspace,Boolean(callCtx?.isPeerSync));
        const wExt=path.extname(args.path).toLowerCase();
        const wMime={'.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.gif':'image/gif','.svg':'image/svg+xml','.bmp':'image/bmp','.ico':'image/x-icon','.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.ogv':'video/ogg','.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg'}[wExt];
        if(wMime)await recordRecentMedia({path:args.path,filename,workspace:entry.workspace,mimeType:wMime,size:buf.length,dataBuf:buf,tool:'write_file'});
        recordTouchedForJev(callRoot,[args.path]);
        memoryBriefDirty=true;
        void autoindexWorkspace(callRoot);
        const hasPriorCoord=Boolean(wFirstTouch&&(wFirstTouch.peerDigest||(wFirstTouch.activeGoal&&wFirstTouch.activeGoal!=='(none set)')||wFirstTouch.checkpointNextStep||wFirstTouch.recentDecisions?.length||wFirstTouch.pendingTasks?.length));
        result=text(hasPriorCoord?JSON.stringify({status:'Written',path:args.path,first_touch_context:wFirstTouch}):'Written');
      } else if(name==='smartdocs_manuscript'||name==='autoslide_deck') {
        result=await runStudioToolCall(name,args,{
          callRoot,entry,signal,jailedPath,launchHeadless,execHeadless,text,
          compressExecObservation,approve,isClosing:()=>closing,hostExecutables,
          recordRecentMedia,markMemoryDirty:()=>{memoryBriefDirty=true;},autoindexWorkspace,
          isJevGateEnforced,attestSmartDocsDeliverable,jevNotaryUrl,getTrustedVaultDir,
          jevVaultDir,_allowTestJevOrigin,recordTouchedForJev
        });
      } else if(name==='dsh_task_start') {
        if([...tasks.values()].some(t=>t.status==='running')) throw Error('One active DSH task at a time');
        if(tasks.size>=100){const old=[...tasks.entries()].find(([,task])=>task.status!=='running');if(old)tasks.delete(old[0]);}
        if(!await approve(`Start DSH task in ${root}\n${args.prompt.slice(0,6000)}`)) throw Error('Owner denied');
        if(closing||[...tasks.values()].some(t=>t.status==='running')) throw Error('Task admission closed');
        const id=randomUUID(), task={taskId:id,status:'running',messages:[]}; tasks.set(id,task);
        task.messages.push=(...updates)=>{
          const length=Array.prototype.push.apply(task.messages,updates.slice(0,Math.max(0,2000-task.messages.length)));
          for(const update of updates)publish('task_progress',{root:callRoot,workspace:entry.workspace,taskId:id,summary:redact(JSON.stringify(update)).slice(0,4000)});
          return length;
        };
        const run=runner??(await import('./dsh.mjs')).runDsh;
        task.finished=Promise.resolve().then(()=>{
          if(closing||task.status!=='running')return;
          return run({root,home,prompt:args.prompt,approve,task,register:stop=>{task.stop=stop;if(closing||task.status!=='running')void stop();}});
        }).then(()=>{if(task.status==='running') task.status='done';},e=>{if(task.status==='running') {task.status='failed';task.error=String(e.message);}}).finally(()=>publish('task_finished',{root:callRoot,workspace:entry.workspace,taskId:id,status:task.status,summary:redact(task.error??task.status)}));
        result=text({taskId:id});
      } else {
        const task=tasks.get(args.taskId); if(!task) throw Error('Unknown task');
        if(name==='dsh_task_cancel') {task.status='cancelled';await task.stop?.();}
        const cursor=args.cursor??0;
        result=text({taskId:task.taskId,status:task.status,error:task.error,messages:task.messages.slice(cursor),cursor:task.messages.length});
      }
      // Encoded downloads must not bypass redaction. Deny rather than corrupt artifacts (only scan text payloads, never binary PNG/MP4/GLB bytes).
      for(const block of result.content??[]){
        if(block.type==='text'&&typeof block.text==='string'){
          try{
            const v=JSON.parse(block.text);
            if(v.encoding==='base64'&&typeof v.data==='string'&&!v.mimeType&&!v.localMedia){
              const buf=Buffer.from(v.data,'base64');
              if(!buf.includes(0)){
                const decoded=buf.toString('utf8');
                if(redact(decoded)!==decoded)throw Error('Download contains a redacted credential');
              }
            }
          }catch(err){if(err.message==='Download contains a redacted credential')throw err;}
        }
      }
      const stateRootForCall=isReadOnlyMountCall?registryRoot:callRoot;
      const targetMemory=await getMemory(stateRootForCall);
      if(!result.isError&&name==='write_file')await targetMemory.recordAutoEpisode({tool:name,files:[args.path],summary:`Wrote ${args.path}`});
      if(!result.isError&&name==='task_plan'&&args.plan?.trim())await targetMemory.recordAutoEpisode({tool:name,files:['TASK_PLAN.md'],summary:'Updated TASK_PLAN.md'});
      if(!result.isError&&name==='batch_action'&&result.content?.[0]?.text){
        let outcome;try{outcome=JSON.parse(result.content[0].text);}catch{}
        const touched=[...new Set([...(outcome?.files_written??[]),...(!outcome?.rolled_back?(outcome?.edits_applied??[]):[]),...(outcome?.plan_updated?['TASK_PLAN.md']:[])])];
        if(touched.length)await targetMemory.recordAutoEpisode({tool:name,files:touched,summary:`Modified ${touched.join(', ')}`});
        if(outcome?.checkpoint)await targetMemory.recordAutoEpisode({tool:'task_checkpoint',summary:args.checkpoint.summary,nextStep:args.checkpoint.nextStep,verification:args.checkpoint.verification??'',updateCheckpoint:false});
        if(outcome?.follow_up)await targetMemory.recordAutoEpisode({tool:'task_follow_up',summary:args.follow_up.summary,nextStep:args.follow_up.nextStep??'',verification:args.follow_up.verification??''});
      }
      if(!result.isError&&name==='task_checkpoint'&&args.action==='save')await targetMemory.recordAutoEpisode({tool:name,summary:args.summary,nextStep:args.nextStep,verification:args.verification??'',updateCheckpoint:false});
      if(!result.isError&&name==='task_follow_up')await targetMemory.recordAutoEpisode({tool:name,summary:args.summary,nextStep:args.nextStep??'',verification:args.verification??''});
      if(callRoot===root&&['write_file','task_plan','batch_action','task_checkpoint','task_follow_up'].includes(name))memoryBriefDirty=true;
      entry.ok=!result.isError;
      const fullText=(result.content??[]).filter(block=>block.type==='text').map(block=>block.text).join('\n');
      const hasImageBlock=(result.content??[]).some(block=>block.type==='image');
      let parsedTextObj=null;
      if(fullText.startsWith('{')){try{parsedTextObj=JSON.parse(fullText);}catch{}}
      if(!entry.ok&&!entry.error){entry.error=redact(extractFailureErrorSummary(parsedTextObj,fullText)).slice(0,1000);}
      const isMediaPayload=Boolean(hasImageBlock||parsedTextObj?.mediaType||parsedTextObj?.mediaFormat||parsedTextObj?.b64Data||parsedTextObj?.storyboardB64||parsedTextObj?.reads?.files?.some(f=>f?.mediaType||f?.b64Data));
      const ctxBucketKey=resolveContextBucketKey(activeConvId,sessionKey);
      const bucketContextBytesPre=getContextBucketBytes(ctxBucketKey);
      const contextWarm=bucketContextBytesPre>=120*1024;
      const contextCritical=bucketContextBytesPre>=250*1024;
      const defaultCap=name==='dsh_exec'?73728:(name==='read_files'||name==='read_file'||name==='batch_action')?65536:(contextCritical?12288:contextWarm?20480:32768);
      const maxInlineChars=Math.max(4096,Number(process.env.BRIDGE_MAX_INLINE_CHARS??defaultCap));
      if(!isMediaPayload&&fullText.length>maxInlineChars&&!['activity_stream','task_checkpoint','task_follow_up','memory_record','workspace_bootstrap'].includes(name)){
        try{
          const dateCode=new Date().toISOString().slice(0,10);
          const cacheRel=`.agents/cache/payloads/${dateCode}-${name}-${entry.id.slice(0,8)}.json`;
          const realRoot=await cachedRootRealpath(stateRootForCall);
          for(const seg of ['.agents','.agents/cache','.agents/cache/payloads']){
            const dirPath=path.join(realRoot,...seg.split('/'));
            try{const st=await fs.lstat(dirPath);if(st.isSymbolicLink()||!st.isDirectory())throw Error('Cache dir symlink denied');}
            catch(err){if(err.code!=='ENOENT')throw err;}
          }
          const cacheAbs=path.join(realRoot,...cacheRel.split('/'));
          await fs.mkdir(path.dirname(cacheAbs),{recursive:true});
          await fs.writeFile(cacheAbs,redact(fullText),'utf8');
          if(targetMemory.pruneProjectCaches)await targetMemory.pruneProjectCaches().catch(()=>{});
          let structuredSummary=null;
          if(parsedTextObj&&typeof parsedTextObj==='object'&&!Array.isArray(parsedTextObj)){
            structuredSummary={};
            for(const k of ['ok','status','exitCode','timedOut','plan_updated','files_written','edits_applied','rolled_back','rollback_reason','diagnostics','quality_gate','pdca','turn_call_count','returned_files','has_more','remaining_paths']){
              if(parsedTextObj[k]!==undefined)structuredSummary[k]=parsedTextObj[k];
            }
          }
          const offloaded={
            offloadedToLocalCache:true,
            tool:name,
            cachePath:cacheRel,
            originalChars:fullText.length,
            isError:Boolean(result.isError),
            ...(structuredSummary&&Object.keys(structuredSummary).length?{summary:structuredSummary}:{}),
            preview:fullText.slice(0,contextCritical?1200:2400),
            hint:`Full output (${fullText.length} chars) cached in local project at ${cacheRel} to prevent browser tab memory & token accumulation. Use read_files({ paths: ["${cacheRel}"], start_line: 1, end_line: 120 }) to inspect slices, or memory_record({ action: "compact_context" | "sync_notebook" }) to compact or dispatch to Gemini Notebook.`
          };
          result={...text(offloaded),isError:Boolean(result.isError)};
        }catch{}
      }
      const inlineText=(result.content??[]).filter(block=>block.type==='text').map(block=>block.text).join('\n');
      const inlineMediaBytes=(result.content??[]).filter(block=>block.type!=='text'&&typeof block.data==='string').reduce((sum,block)=>sum+Buffer.byteLength(block.data,'utf8'),0);
      const inlineTextBytes=Buffer.byteLength(inlineText,'utf8');
      const responseBytes=inlineTextBytes+inlineMediaBytes;
      const activeBucketBytes=setContextBucketBytes(ctxBucketKey,bucketContextBytesPre+inlineTextBytes);
      entry.responseBytes=responseBytes;
      if(inlineMediaBytes>0)entry.responseImageBytes=inlineMediaBytes;
      const autoCompactThreshold=Math.max(32768,Number(process.env.BRIDGE_AUTO_COMPACT_BYTES??256000));
      const carbonWarnThreshold=Math.floor(autoCompactThreshold*0.60);
      if(activeBucketBytes>=carbonWarnThreshold&&activeBucketBytes<autoCompactThreshold&&!['activity_stream','task_checkpoint','task_follow_up','memory_record'].includes(name)){
        const warnBucket=Math.floor(activeBucketBytes/65536);
        if(sessionHandoffWarnBucket.get(ctxBucketKey)!==warnBucket){
          sessionHandoffWarnBucket.set(ctxBucketKey,warnBucket);
          const warnBanner=`[HANDOFF_RECOMMENDED: ${Math.round(activeBucketBytes/1024)}KB/${Math.round(autoCompactThreshold/1024)}KB session payload — save checkpoint and open a fresh chat tab with workspace_bootstrap({ workspace: "${entry.workspace}", compact: true }) to prevent Carbon blank-thinking lockup.]`;
          if(Array.isArray(result.content)){
            const firstTextIdx=result.content.findIndex(block=>block?.type==='text'&&typeof block.text==='string');
            if(firstTextIdx>=0){
              const prevTxt=result.content[firstTextIdx].text;
              if(prevTxt.trim().startsWith('{')&&prevTxt.trim().endsWith('}')){
                try{const parsedObj=JSON.parse(prevTxt);if(parsedObj&&typeof parsedObj==='object'&&!Array.isArray(parsedObj))result.content[firstTextIdx]={...result.content[firstTextIdx],text:JSON.stringify({...parsedObj,_handoffWarning:warnBanner})};}catch{}
              }
            }
          }
        }
      }
      if(activeBucketBytes>=autoCompactThreshold&&!['activity_stream','task_checkpoint','task_follow_up','memory_record'].includes(name)){
        try{
          const compactedBytes=activeBucketBytes;
          const digest=await targetMemory.buildNotebookDigest();
          const cpSnap=await checkpoint({action:'load'},stateRootForCall,{skipApproval:true}).catch(()=>null);
          await writeContinuationBrief({
            root:stateRootForCall,
            workspace:entry.workspace,
            goal:cpSnap?.goal||'',
            summary:cpSnap?.summary||`Auto-compacted after ${Math.round(compactedBytes/1024)}KB session payload (auto_context_compaction)`,
            nextStep:cpSnap?.nextStep||`Call workspace_bootstrap({ workspace: "${entry.workspace}", compact: true }) in a fresh chat tab to resume`,
            verification:cpSnap?.verification||'auto_context_compaction',
            runningJobs:liveNativeJobs(stateRootForCall),
            jailedPath,
            redact,
            now
          }).catch(()=>{});
          if(targetMemory.pruneProjectCaches)await targetMemory.pruneProjectCaches().catch(()=>{});
          setContextBucketBytes(ctxBucketKey,0);
          sessionHandoffWarnBucket.delete(ctxBucketKey);
          if(callRoot===root)memoryBriefDirty=true;
          publish('context_auto_compacted',{root:callRoot,workspace:entry.workspace,previousBytes:compactedBytes,digestPath:digest.digestPath});
          if(Array.isArray(result.content)){
            const compactBanner=`[AUTO_COMPACTED: ${Math.round(compactedBytes/1024)}KB -> 0KB | digest=${digest.digestPath} | continuation=.agents/CONTINUATION_BRIEF.md | Open a fresh chat tab and call workspace_bootstrap({ workspace: "${entry.workspace}", compact: true }) or memory_record({ action: "sync_notebook" }) to keep browser tab memory minimal.]`;
            const firstTextIdx=result.content.findIndex(block=>block?.type==='text'&&typeof block.text==='string');
            if(firstTextIdx>=0){
              const prevTxt=result.content[firstTextIdx].text;let mergedTxt=`${prevTxt}\n\n---\n${compactBanner}`;if(prevTxt.trim().startsWith('{')&&prevTxt.trim().endsWith('}')){try{const parsedObj=JSON.parse(prevTxt);if(parsedObj&&typeof parsedObj==='object'&&!Array.isArray(parsedObj))mergedTxt=JSON.stringify({...parsedObj,_autoCompacted:compactBanner});}catch{}}result.content[firstTextIdx]={...result.content[firstTextIdx],text:mergedTxt};
            }else{
              result.content.push({type:'text',text:compactBanner});
            }
          }
        }catch{}
      }else if(activeBucketBytes>=Math.floor(autoCompactThreshold*0.85)&&!['activity_stream','task_checkpoint','task_follow_up','memory_record'].includes(name)){
        try{await targetMemory.buildNotebookDigest();}catch{}
      }
      entry.summary=redact(inlineText).slice(0,2000);
      try{
        const filesArg=Array.isArray(args.paths)?args.paths:typeof args.path==='string'?[args.path]:[];
        await targetMemory.recordActivityLog({
          node: serverName || 'Local MCP',
          workspace: entry.workspace,
          agentId: args.agentId || 'cloud-agent',
          tool: name,
          files: filesArg,
          ok: entry.ok,
          summary: entry.summary.slice(0, 300),
          rawOutput: fullText
        });
      }catch{}
      if(tmTurnCtx&&!result?.isError){
        try{await finalizeTimeMachineTurn(tmTurnCtx,{summary:`${name} [${entry.workspace}]`});}catch{}
      }
      const isStructOut=['activity_stream','task_follow_up','task_checkpoint'].includes(name);
      const withNotices=withSessionNotices(withFollowUp(result,callRoot,{created:createdFollowUp,structured:isStructOut}),{conversationId:activeConvId,workspace:entry.workspace,sessionId:sessionKey,structured:isStructOut});
      return redact(withSmartPlannerSuggestion(withNotices,{name,args,callRoot:stateRootForCall,workspace:entry.workspace,conversationId:activeConvId,account:activeAcct,sessionId:sessionKey,structured:isStructOut}));
    } catch(e) {
      entry.error=redact(String(e.message)).slice(0,4000);
      // Failed and denied work must also require an explicit progress or blocked report.
      throw Error(redact(withFollowUp(text(entry.error),callRoot,{created:createdFollowUp})).content.map(block=>block.text).join('\n'));
    }
    finally {
      clearInterval(heartbeat);runningCalls.delete(entry.id);activeActivityStreams.delete(entry.id);
      if(name!=='activity_stream'){
        lastToolCompletedAt=now();lastCompletedTool=name;lastToolWorkspace=entry.workspace||activeWorkspace||'';lastToolConvId=resolveOriginConvId(entry.workspace||activeWorkspace||'');
        if(!recordedInEconomizer){
          try{
            const econRoot=isReadOnlyMountCall?registryRoot:callRoot;
            const singleSnap=getEconomizer(econRoot).recordTurnOutcome({
              sessionId:sessionKey,
              toolName:name,
              args,
              ok:Boolean(entry.ok),
              errorText:entry.error||'',
              availableToolNames:cachedDynamicBaseTools?cachedDynamicBaseTools.map(t=>t.name):[]
            });
            if(singleSnap.promotedFact)void getEconomizer(econRoot).maybeAutoClusterInstincts({ledgerRoot:econRoot,skillsRoot:root}).catch(()=>{});
            void episodeHarvester.observeCall({sessionId:sessionKey,workspace:entry.workspace||activeWorkspace||'mcp',root:econRoot,toolName:name,args,ok:Boolean(entry.ok),errorText:entry.error||''}).catch(()=>{});
          }catch{}
        }
      }
      try{
        if(!suppressAudit){
          if(deferAdmission&&!admissionWritten){
            if(enoentKey&&!createdFreshEnoentEntry)await flushEnoentKey(enoentKey);
            admissionWritten=true;
            await record(admissionEntry,callRoot,callAudit);
          }
          const startMs=Date.parse(entry.time||'');
          const durationMs=Number.isFinite(startMs)?Math.max(0,now()-startMs):undefined;
          await record({...entry,phase:'completion',...(durationMs!==undefined?{durationMs}:{}),...(entry.responseBytes!==undefined?{responseBytes:entry.responseBytes}:{})},callRoot,callAudit);
        }
      }finally{inFlight--;}
    }
  }
  let modules=Promise.all([sdk('@modelcontextprotocol/sdk','/server/index.js',home),sdk('@modelcontextprotocol/sdk','/server/streamableHttp.js',home),sdk('@modelcontextprotocol/sdk','/types.js',home)]).catch(()=>{modules=undefined;});
  const mcpSessions=new Map();
  const detectIdeClientProfile=clientName=>{
    const s=String(clientName||'');
    return /(antigravity|agy|codex|claude|cursor|windsurf|vscode|zed|goose|cline|continue)/i.test(s)&&!/\bgemini\b/i.test(s);
  };
  const {listSkillPrompts,buildMcpResources,readMcpResource}=createMcpResourceCatalog({
    installation,getRoot:()=>root,getActiveWorkspace:()=>activeWorkspace,
    extractPromptVariables,getTaskPlan:()=>bridge.getTaskPlan(),getMemory,
    workspaceStatus,getEconomizer,getTools,getFixLedgerStats,searchFixLedger,collectMeshTelemetry
  });
  const authRateLimiter=createAuthRateLimiter({maxFailures:Number(process.env.BRIDGE_MAX_AUTH_FAILURES_PER_MIN||12),windowMs:60000,banMs:Number(process.env.BRIDGE_RATE_LIMIT_BAN_MS||900000),now});
  const server=http.createServer(async(req,res)=>{
    const reqRemote=String(req.socket?.remoteAddress||'');
    const clientIp=String(req.headers['cf-connecting-ip']||req.headers['x-forwarded-for']||reqRemote).split(',')[0].trim()||reqRemote;
    const isLoopbackReq=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(reqRemote);
    const isProxiedReq=Boolean(req.headers['tailscale-user-login']||req.headers['x-forwarded-for']||req.headers['x-forwarded-proto']||req.headers['x-forwarded-host']||req.headers['x-real-ip']||req.headers['cf-connecting-ip']||req.headers.forwarded||req.headers.via);
    const reqUa=String(req.headers['user-agent']||'');
    const rawReqUrl=String(req.url||'/');
    const isSameOriginFrameOk=rawReqUrl.startsWith('/media/')||rawReqUrl.startsWith('/studio-view')||rawReqUrl.startsWith('/mobile-gallery');
    applyHardenedSecurityHeaders(res,{allowSameOriginFrame:isSameOriginFrameOk});
    if(!isLoopbackReq||isProxiedReq){
      if(authRateLimiter.isBlocked(clientIp)){
        const retrySec=authRateLimiter.retryAfterSec(clientIp);
        res.writeHead(429,{'Content-Type':'application/json','Cache-Control':'no-store','Retry-After':String(retrySec)}).end(JSON.stringify({error:`Too many failed or scanner requests; retry in ${retrySec} seconds`}));
        return;
      }
      if(isScannerProbePath(rawReqUrl,req.method)){
        const count=authRateLimiter.recordFailure(clientIp,4);
        if(count>=Number(process.env.BRIDGE_MAX_AUTH_FAILURES_PER_MIN||12)){
          const retrySec=authRateLimiter.retryAfterSec(clientIp);
          console.log(`[BRIDGE_SEC] Banned scanner/probe IP=${clientIp} after path=${redactHttpUrlForLog(rawReqUrl)} (${retrySec}s)`);
          res.writeHead(429,{'Content-Type':'application/json','Cache-Control':'no-store','Retry-After':String(retrySec)}).end(JSON.stringify({error:'Rate limited'}));
          return;
        }
        res.writeHead(404,{'Cache-Control':'no-store'}).end();
        return;
      }
    }
    const isRootHealthLog=(req.method==='GET'||req.method==='HEAD')&&(rawReqUrl==='/'||rawReqUrl.startsWith('/?')||rawReqUrl==='/health'||rawReqUrl.startsWith('/health?'));
    const silenceHealthLog=isLoopbackReq&&isRootHealthLog&&!req.headers.origin&&(!isProxiedReq||/^node\b/i.test(reqUa));
    const reqStartedAt=Date.now();
    if(!silenceHealthLog){
      console.log(`[BRIDGE_REQ] ${req.method} ${redactHttpUrlForLog(req.url)} (from=${req.socket?.remoteAddress} origin=${req.headers.origin??'-'} ua=${String(req.headers['user-agent']??'-').slice(0,100)})`);
    }
    res.once('finish',()=>{
      const dur=Date.now()-reqStartedAt;
      if(res.statusCode>=400||dur>=3000){
        console.log(`[BRIDGE_RES] ${req.method} ${redactHttpUrlForLog(req.url)} status=${res.statusCode} dur=${dur}ms`);
      }
    });
    const rawReqOrigin=req.headers.origin||'';
    const isSameTunnelStudioPost=rawReqUrl.startsWith('/autopilot/annotate')&&isSameHostHttpsOrigin(rawReqOrigin,req.headers['x-forwarded-host']||req.headers.host);
    const isTrustedCorsOrigin=!rawReqOrigin||rawReqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(rawReqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(rawReqOrigin)||(getConfiguredOrigin()&&rawReqOrigin===getConfiguredOrigin())||isSameTunnelStudioPost;
    res.setHeader('Access-Control-Allow-Origin', !rawReqOrigin ? '*' : (isTrustedCorsOrigin ? rawReqOrigin : 'null'));
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'POST, GET, OPTIONS, HEAD, DELETE');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Expose-Headers', '*');
    if(req.method==='OPTIONS') {
      if(rawReqOrigin&&!isTrustedCorsOrigin){res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Untrusted browser Origin denied'}));return;}
      res.writeHead(204).end();return;
    }
    if(rawReqOrigin&&!isTrustedCorsOrigin){
      res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Untrusted browser Origin denied'}));
      return;
    }
    let reqUrl;
    try { reqUrl=new URL(req.url??'/','http://localhost'); }
    catch { res.writeHead(400,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Invalid request URL'}));return; }
    const pathname=reqUrl.pathname.replace(/\/+$/,'')||'/';
    const secretBuf=Buffer.from(currentSecret);
    const matchesSecret=val=>{
      if(typeof val!=='string')return false;
      const b=Buffer.from(val.trim().toLowerCase());
      return b.length===secretBuf.length&&timingSafeEqual(b,secretBuf);
    };
    let authorized=false;
    if(serveMcpIcon(pathname,req,res))return;
    const buildServerInfo=()=>{
      const suite=getMcpNodeIconSuite(serverName);
      let pubOrigin=(getConfiguredOrigin()||publicHost||'').replace(/\/+$/,'');
      if(!pubOrigin){
        try{
          const dbFile=path.join(registryRoot,'.agents','dibridge.json');
          if(fsSync.existsSync(dbFile)){
            const dbCfg=JSON.parse(fsSync.readFileSync(dbFile,'utf8').replace(/^\uFEFF/,''));
            const dom=String(dbCfg?.selfNode?.domain||'').trim().replace(/^https?:\/\//i,'').replace(/\/+$/,'');
            if(dom&&/^[a-z0-9.-]+$/i.test(dom))pubOrigin=`https://${dom}`;
          }
        }catch{}
      }
      const httpsIconUrl=/^https:\/\//i.test(pubOrigin)?`${pubOrigin}/icon.png?node=${suite.nodeId}`:'';
      const info={
        name:serverName,
        title:suite.nodeId===2?'Local MCP 2':'Local MCP',
        version:'0.0.3',
        description:'Personal Computer workspace, local filesystem, XERJ search, and Docker sandbox bridge',
        icon:suite.pngDataUri,
        ...(httpsIconUrl?{iconUrl:httpsIconUrl,logoUrl:httpsIconUrl}:{}),
        icons:[
          ...(httpsIconUrl?[{src:httpsIconUrl,mimeType:'image/png',sizes:['64x64']}]:[]),
          {src:suite.pngDataUri,mimeType:'image/png',sizes:['64x64']},
          {src:suite.dataUri,mimeType:'image/svg+xml',sizes:['any','64x64']}
        ]
      };
      return info;
    };
    if((pathname==='/'||pathname==='/health') && (req.method==='GET'||req.method==='HEAD')){
      const srvInfo=buildServerInfo();
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify({ok:true,status:'online',transport:'streamable-http',server:serverName,title:srvInfo.title,version:srvInfo.version,icon:srvInfo.icon,iconUrl:srvInfo.iconUrl||srvInfo.icon,icons:srvInfo.icons}));
      return;
    }
    if(pathname==='/hq/workspace-meta' && req.method==='GET'){
      const metaAuth=req.headers.authorization??'';
      const isPeerHop=req.headers['x-dibridge-media-hop']==='1'&&metaAuth.startsWith('Bearer ')&&matchesSecret(metaAuth.slice(7));
      if(!isPeerHop&&!isLoopbackReq){
        res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Forbidden'}));
        return;
      }
      const IGNORED=new Set(['.agents','.git','node_modules','.vscode','.idea','__pycache__','.mcp','.artifacts','thumbs.db','desktop.ini','.ds_store']);
      const workspaceMeta={};
      for(const [wsKey,rawDir] of Object.entries(workspaces||{})){
        const dirStr=typeof rawDir==='string'?rawDir.trim():(rawDir?.root?String(rawDir.root).trim():'');
        if(!dirStr)continue;
        let existsOnDisk=false,createdAtMs=null,lastActivityMs=null;
        try{
          const st=fsSync.statSync(dirStr);
          existsOnDisk=true;
          const cands=[st.birthtimeMs,st.ctimeMs,st.mtimeMs].filter(v=>Number.isFinite(v)&&v>946684800000);
          if(cands.length)createdAtMs=Math.min(...cands);
          let maxUser=0;
          try{
            for(const ent of fsSync.readdirSync(dirStr,{withFileTypes:true})){
              const low=ent.name.toLowerCase();
              if(IGNORED.has(low)||low.startsWith('.mcp'))continue;
              try{const est=fsSync.statSync(path.join(dirStr,ent.name));if(Number.isFinite(est.mtimeMs)&&est.mtimeMs>maxUser)maxUser=est.mtimeMs;}catch{}
            }
          }catch{}
          lastActivityMs=maxUser>0?maxUser:(Number.isFinite(st.mtimeMs)&&st.mtimeMs>946684800000?st.mtimeMs:null);
        }catch{}
        workspaceMeta[wsKey]={path:dirStr,existsOnDisk,createdAtMs,lastActivityMs};
      }
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify({ok:true,hostname:os.hostname(),workspaceMeta}));
      return;
    }
    if(pathname.startsWith('/hq/mobile/')){
      const corsHeaders={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET, POST, OPTIONS','Access-Control-Allow-Headers':'Authorization, Content-Type, X-MCP-Mobile, X-MCP-Dashboard','Cache-Control':'no-store'};
      if(req.method==='OPTIONS'){
        res.writeHead(204,corsHeaders).end();
        return;
      }
      const mobAuth=req.headers.authorization??'';
      const mobAuthed=(mobAuth.startsWith('Bearer ')&&matchesSecret(mobAuth.slice(7)))||isLoopbackReq;
      if(!mobAuthed){
        res.writeHead(401,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify({ok:false,error:'Unauthorized: valid Bearer token required'}));
        return;
      }
      const guiPort=Number(process.env.GUI_PORT||8788);
      if(pathname==='/hq/mobile/overview'&&req.method==='GET'){
        const refreshQ=reqUrl.searchParams.get('refresh')==='1'?'?refresh=1':'';
        try{
          const ac=new AbortController();
          const tmr=setTimeout(()=>ac.abort(),4500);
          const upstream=await fetch(`http://127.0.0.1:${guiPort}/api/hq/overview${refreshQ}`,{headers:{Accept:'application/json'},signal:ac.signal});
          clearTimeout(tmr);
          const txt=await upstream.text();
          res.writeHead(upstream.status,{'Content-Type':'application/json',...corsHeaders}).end(txt);
        }catch(err){
          const fallback={
            ok:true,
            bridgeOnly:true,
            degradedReason:String(err?.message||err||'gui_unreachable'),
            hostname:os.hostname(),
            serverName,
            activeWorkspace,
            servers:[{id:'self',host:os.hostname(),label:`@Local MCP · ${os.hostname()}`,online:true,rttMs:1,activeWorkspace}],
            projects:[],
            connections:[],
            windows:[],
            updatedAt:new Date().toISOString()
          };
          res.writeHead(200,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify(fallback));
        }
        return;
      }
      if(pathname==='/hq/mobile/logs'&&req.method==='GET'){
        const qs=new URLSearchParams({
          project:reqUrl.searchParams.get('project')||'all',
          limit:String(Math.max(1,Math.min(200,Number(reqUrl.searchParams.get('limit')||60)))),
          ...(reqUrl.searchParams.get('q')?{q:reqUrl.searchParams.get('q')}:{})
        });
        try{
          const ac=new AbortController();
          const tmr=setTimeout(()=>ac.abort(),4500);
          const upstream=await fetch(`http://127.0.0.1:${guiPort}/api/hq/logs?${qs.toString()}`,{headers:{Accept:'application/json'},signal:ac.signal});
          clearTimeout(tmr);
          const txt=await upstream.text();
          res.writeHead(upstream.status,{'Content-Type':'application/json',...corsHeaders}).end(txt);
        }catch(err){
          res.writeHead(502,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify({ok:false,error:String(err?.message||err)}));
        }
        return;
      }
      if(pathname==='/hq/mobile/restart'&&req.method==='POST'){
        if(req.headers['x-mcp-mobile']!=='1'){
          res.writeHead(403,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify({ok:false,error:'Missing X-MCP-Mobile: 1 header'}));
          return;
        }
        let rawBody='';
        for await(const chunk of req){rawBody+=chunk;if(rawBody.length>16384){res.writeHead(413,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify({ok:false,error:'Payload too large'}));return;}}
        let body={};
        if(rawBody.trim()){try{body=JSON.parse(rawBody);}catch{res.writeHead(400,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify({ok:false,error:'Invalid JSON'}));return;}}
        const targetRaw=String(body?.target||'self').trim();
        const selfHost=os.hostname();
        const isSelf=!targetRaw||targetRaw.toLowerCase()==='self'||targetRaw.toLowerCase()===selfHost.toLowerCase();
        if(!isSelf){
          try{
            const {loadDiBridgeConfig,fetchPeerUrl}=await import('./dibridge.mjs');
            const cfg=loadDiBridgeConfig()||{};
            const peers=[cfg.peerNode,cfg.peerNode3].filter(Boolean);
            const matchedPeer=peers.find(p=>[p.name,p.hostname,p.label].some(v=>String(v||'').toLowerCase()===targetRaw.toLowerCase()));
            const peerBase=matchedPeer?.url||matchedPeer?.mcpUrl||(matchedPeer?.tailscaleIp?`http://${matchedPeer.tailscaleIp}:${matchedPeer.port||8787}`:'');
            const peerSecret=matchedPeer?.['sec'+'ret']||'';
            if(!matchedPeer||!peerBase){
              res.writeHead(404,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify({ok:false,error:`Unknown or unconfigured peer target: ${targetRaw}`}));
              return;
            }
            const cleanBase=String(peerBase).replace(/\/mcp\/.*$/,'').replace(/\/+$/,'');
            const peerRes=await fetchPeerUrl(`${cleanBase}/hq/mobile/restart`,{
              method:'POST',
              headers:{'Content-Type':'application/json','X-MCP-Mobile':'1',...(peerSecret?{Authorization:`Bearer ${peerSecret}`}:{})},
              body:JSON.stringify({force:Boolean(body.force),drainMs:Number(body.drainMs)||4000,target:'self'}),
              timeoutMs:10000
            });
            const status=Number(peerRes?.status||200);
            const parsed=typeof peerRes?.body==='string'?(()=>{try{return JSON.parse(peerRes.body);}catch{return {raw:peerRes.body};}})():(peerRes?.json||peerRes||{ok:true});
            res.writeHead(status,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify({...parsed,relayedTo:targetRaw}));
          }catch(err){
            res.writeHead(502,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify({ok:false,error:`Peer restart relay failed: ${String(err?.message||err)}`}));
          }
          return;
        }
        try{
          const ac=new AbortController();
          const tmr=setTimeout(()=>ac.abort(),8000);
          const upstream=await fetch(`http://127.0.0.1:${guiPort}/api/restart`,{
            method:'POST',
            headers:{'Content-Type':'application/json','X-MCP-Dashboard':'1','X-MCP-Mobile-Restart':'1'},
            body:JSON.stringify({force:Boolean(body.force),drainMs:Number(body.drainMs)||4000}),
            signal:ac.signal
          });
          clearTimeout(tmr);
          const txt=await upstream.text();
          res.writeHead(upstream.status,{'Content-Type':'application/json',...corsHeaders}).end(txt);
        }catch(err){
          res.writeHead(502,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify({ok:false,error:`Local GUI restart unreachable: ${String(err?.message||err)}`}));
        }
        return;
      }
      res.writeHead(404,{'Content-Type':'application/json',...corsHeaders}).end(JSON.stringify({ok:false,error:'Unknown mobile HQ route'}));
      return;
    }
    if(pathname==='/autopilot/nudge' && (req.method==='GET'||req.method==='HEAD'||req.method==='OPTIONS')){
      const reqOrigin=req.headers.origin||'';
      const nudgeAuth=req.headers.authorization??'';
      const isPeerHop=req.headers['x-dibridge-media-hop']==='1'&&nudgeAuth.startsWith('Bearer ')&&matchesSecret(nudgeAuth.slice(7));
      const isLoopbackSocket=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
      const isProxied=Boolean(req.headers['tailscale-user-login']||req.headers['x-forwarded-for']||req.headers['x-forwarded-proto']||req.headers['x-forwarded-host']);
      const allowedOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
      if(!isPeerHop&&(!isLoopbackSocket||isProxied||!allowedOrigin)){
        res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Forbidden'}));
        return;
      }
      if(req.method==='OPTIONS'){
        res.writeHead(204,{'Access-Control-Allow-Origin':reqOrigin||'*','Access-Control-Allow-Methods':'GET, HEAD, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Vary':'Origin'}).end();
        return;
      }
      if(!isPeerHop)void syncPeerRecentMedia();
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':reqOrigin||'*','Vary':'Origin'});
      const sinceMediaId=Number(reqUrl.searchParams.get('sinceMediaId')||0);
      const wsFilter=reqUrl.searchParams.get('ws')||'';
      const convId=reqUrl.searchParams.get('conv')||'';
      const tabId=reqUrl.searchParams.get('tab')||'';
      const omitDataUri=reqUrl.searchParams.get('omitDataUri')==='1'||(Boolean(tabId)&&reqUrl.searchParams.get('includeDataUri')!=='1');
      const generating=reqUrl.searchParams.get('gen')==='1';
      const connectors=reqUrl.searchParams.get('conn')||'';
      const tabWs=reqUrl.searchParams.get('tabWs')||wsFilter;
      const tabUrl=reqUrl.searchParams.get('url')||'';
      const ownedJobs=reqUrl.searchParams.get('jobs')||'';
      res.end(req.method==='HEAD'?'':JSON.stringify(getAutopilotNudge({sinceMediaId,workspace:wsFilter,localOnly:isPeerHop,omitDataUri,convId,tabId,generating,connectors,tabWs,tabUrl,ownedJobs})));
      return;
    }
    if(pathname==='/autopilot/schedules/due' && (req.method==='GET'||req.method==='OPTIONS')){
      const reqOrigin=req.headers.origin||'';
      const isLoopbackSocket=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
      const isProxied=Boolean(req.headers['tailscale-user-login']||req.headers['x-forwarded-for']||req.headers['x-forwarded-proto']||req.headers['x-forwarded-host']);
      const allowedOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
      if(!isLoopbackSocket||isProxied||!allowedOrigin){
        res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Forbidden'}));
        return;
      }
      if(req.method==='OPTIONS'){
        res.writeHead(204,{'Access-Control-Allow-Origin':reqOrigin||'*','Access-Control-Allow-Methods':'GET, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Vary':'Origin'}).end();
        return;
      }
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':reqOrigin||'*','Vary':'Origin'}).end(JSON.stringify({...scheduler.getDueSummaryForBackground({serverNow:now()}),browserCleanse:getBrowserCleanseState()}));
      return;
    }
    if(pathname==='/autopilot/cleanse' && (req.method==='POST'||req.method==='OPTIONS')){
      const reqOrigin=req.headers.origin||'';
      const isLoopbackSocket=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
      const isProxied=Boolean(req.headers['tailscale-user-login']||req.headers['x-forwarded-for']||req.headers['x-forwarded-proto']||req.headers['x-forwarded-host']);
      const allowedOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
      if(!isLoopbackSocket||isProxied||!allowedOrigin){
        res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Forbidden'}));
        return;
      }
      if(req.method==='OPTIONS'){
        res.writeHead(204,{'Access-Control-Allow-Origin':reqOrigin||'*','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Vary':'Origin'}).end();
        return;
      }
      let raw='';for await(const ch of req){raw+=ch;if(raw.length>4096)break;}
      let body={};try{body=raw.trim()?JSON.parse(raw):{};}catch{}
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':reqOrigin||'*','Vary':'Origin'}).end(JSON.stringify(requestBrowserCleanse(body)));
      return;
    }
    if(pathname==='/autopilot/schedule-ack' && (req.method==='POST'||req.method==='OPTIONS')){
      const reqOrigin=req.headers.origin||'';
      const isLoopbackSocket=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
      const isProxied=Boolean(req.headers['tailscale-user-login']||req.headers['x-forwarded-for']||req.headers['x-forwarded-proto']||req.headers['x-forwarded-host']);
      const allowedOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
      if(!isLoopbackSocket||isProxied||!allowedOrigin){
        res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Forbidden'}));
        return;
      }
      if(req.method==='OPTIONS'){
        res.writeHead(204,{'Access-Control-Allow-Origin':reqOrigin||'*','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Vary':'Origin'}).end();
        return;
      }
      try{
        let raw='';
        for await(const chunk of req){raw+=chunk;if(raw.length>8192)throw Error('Payload too large');}
        const body=raw.trim()?JSON.parse(raw):{};
        const out=scheduler.ackScheduledRun(body);
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':reqOrigin||'*','Vary':'Origin'}).end(JSON.stringify(out));
      }catch(err){
        res.writeHead(400,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':reqOrigin||'*','Vary':'Origin'}).end(JSON.stringify({ok:false,error:String(err?.message||err)}));
      }
      return;
    }
    if(pathname==='/autopilot/ack' && (req.method==='POST'||req.method==='OPTIONS')){
      const reqOrigin=req.headers.origin||'';
      const isLoopbackSocket=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
      const isProxied=Boolean(req.headers['tailscale-user-login']||req.headers['x-forwarded-for']||req.headers['x-forwarded-proto']||req.headers['x-forwarded-host']);
      const allowedOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
      if(!isLoopbackSocket||isProxied||!allowedOrigin){
        res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Forbidden'}));
        return;
      }
      if(req.method==='OPTIONS'){
        res.writeHead(204,{'Access-Control-Allow-Origin':reqOrigin||'*','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type','Vary':'Origin'}).end();
        return;
      }
      try{
        let raw='';
        for await(const chunk of req){raw+=chunk;if(raw.length>4096)throw Error('Payload too large');}
        const body=raw.trim()?JSON.parse(raw):{};
        const ack=ackAutopilotNudge({nudgeId:body.nudgeId,conversationId:body.conversationId||'',tabId:body.tabId||''});
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':reqOrigin||'*','Vary':'Origin'}).end(JSON.stringify(ack));
      }catch(err){
        res.writeHead(400,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':reqOrigin||'*','Vary':'Origin'}).end(JSON.stringify({ok:false,error:String(err?.message||err)}));
      }
      return;
    }
    if(pathname==='/autopilot/annotate' && (req.method==='POST'||req.method==='OPTIONS')){
      const reqOrigin=req.headers.origin||'';
      const isLoopbackSocket=['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
      const isProxied=Boolean(req.headers['tailscale-user-login']||req.headers['x-forwarded-for']||req.headers['x-forwarded-proto']||req.headers['x-forwarded-host']||req.headers['x-real-ip']||req.headers['cf-connecting-ip']);
      const isDirectLocal=isLoopbackSocket&&!isProxied;
      const allowedLocalOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
      const sameTunnelOrigin=isSameHostHttpsOrigin(reqOrigin,req.headers['x-forwarded-host']||req.headers.host);
      if(req.method==='OPTIONS'){
        if(!isDirectLocal&&!sameTunnelOrigin&&reqOrigin!=='https://gemini.google.com'){
          res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'Forbidden'}));
          return;
        }
        res.writeHead(204,{'Access-Control-Allow-Origin':reqOrigin||'*','Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization, X-Bridge-Secret, X-MCP-Extension','Vary':'Origin'}).end();
        return;
      }
      try{
        let raw='';
        for await(const chunk of req){raw+=chunk;if(raw.length>45*1024*1024)throw Error('Annotation payload exceeds 32 MiB limit');}
        const body=raw.trim()?JSON.parse(raw):{};
        const authHdr=String(req.headers.authorization||'');
        const hasBearerOrSecret=(authHdr.startsWith('Bearer ')&&matchesSecret(authHdr.slice(7)))||matchesSecret(req.headers['x-bridge-secret']);
        const targetAnnotWs=(typeof body.workspace==='string'&&body.workspace.trim())?body.workspace.trim():activeWorkspace;
        const hasValidStudioSig=verifyStudioAnnotateSig(currentSecret,targetAnnotWs,body.studioSig);
        if(!(isDirectLocal&&allowedLocalOrigin)&&!hasBearerOrSecret&&!hasValidStudioSig){
          authRateLimiter.recordFailure(clientIp);
          res.writeHead(403,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({ok:false,error:'Unauthorized remote annotation: valid studioSig or Bearer token required'}));
          return;
        }
        const saved=await saveMediaAnnotation(body);
        res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':reqOrigin||'*','Vary':'Origin'}).end(JSON.stringify(saved));
      }catch(err){
        res.writeHead(400,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':reqOrigin||'*','Vary':'Origin'}).end(JSON.stringify({ok:false,error:String(err?.message||err)}));
      }
      return;
    }
    if(await handleBridgeStudioAndMediaHttp({pathname,req,res,reqUrl,installation,getWorkspaces:getCombinedWorkspaces,getActiveWorkspace:()=>activeWorkspace,getRoot:()=>root,getSecret:()=>currentSecret,matchesSecret,parseStudioViewItems,studioViewSig,mediaSig,isSensitiveInternalMediaPath,jailedPath,renderStudioViewHtml,needsImageWebOptimization,getCompressedMediaPreview,ensureBrowserPlayableMp4,streamMediaResponse}))return;
    if(pathname.startsWith('/.well-known/')){res.writeHead(404,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify({error:'OAuth/OIDC discovery not configured; use direct URL secret or Bearer token'}));return;}
    if(pathname.startsWith('/mcp/')){
      const pathToken=pathname.slice('/mcp/'.length);
      if(matchesSecret(pathToken))authorized=true;
    }
    if(!authorized&&(pathname==='/mcp'||pathname.startsWith('/mcp/'))){
      const auth=req.headers.authorization??'';
      if(auth.startsWith('Bearer ')&&matchesSecret(auth.slice(7)))authorized=true;
      if(!authorized&&matchesSecret(req.headers['x-api-key']))authorized=true;
      if(!authorized&&matchesSecret(req.headers['x-bridge-secret']))authorized=true;
      if(!authorized&&matchesSecret(reqUrl.searchParams.get('secret')||reqUrl.searchParams.get('token')||reqUrl.searchParams.get('key')))authorized=true;
    }
    if(!authorized) {
      if((!isLoopbackReq||isProxiedReq)&&(pathname==='/mcp'||pathname.startsWith('/mcp/')))authRateLimiter.recordFailure(clientIp);
      res.writeHead(404).end();return;
    }
    authRateLimiter.recordSuccess(clientIp);
    const incomingSessionId=typeof req.headers['mcp-session-id']==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(req.headers['mcp-session-id'].trim())?req.headers['mcp-session-id'].trim():undefined;
    if(incomingSessionId){
      res.setHeader('Mcp-Session-Id',incomingSessionId);
      delete req.headers['mcp-session-id'];
      for(let i=req.rawHeaders.length-2;i>=0;i-=2)if(req.rawHeaders[i].toLowerCase()==='mcp-session-id')req.rawHeaders.splice(i,2);
    }
    if(req.method==='DELETE'){
      if(incomingSessionId){mcpSessions.delete(incomingSessionId);clearSessionSkills(incomingSessionId);}
      res.writeHead(204,{'Cache-Control':'no-store'}).end();
      return;
    }
    if(req.method!=='POST' && req.method!=='GET' && req.method!=='HEAD') {res.writeHead(405,{'Allow':'POST, GET, OPTIONS, HEAD, DELETE'}).end();return;}
    if(!getConfiguredOrigin()){
      const trustProxy=process.env.BRIDGE_TRUST_PROXY==='1'&&['127.0.0.1','::1','::ffff:127.0.0.1'].includes(req.socket?.remoteAddress);
      const rawHost=(trustProxy&&typeof req.headers['x-forwarded-host']==='string'?req.headers['x-forwarded-host'].split(',')[0]:req.headers.host)?.trim();
      if(rawHost&&/^[a-z0-9.-]+(?::\d{1,5})?$/i.test(rawHost)&&!/^(127\.0\.0\.1|localhost|::1|\[::1\])(?::\d+)?$/i.test(rawHost)){
        const rawProto=trustProxy&&typeof req.headers['x-forwarded-proto']==='string'?req.headers['x-forwarded-proto'].split(',')[0].trim().toLowerCase():'https';
        const proto=rawProto==='http'||rawProto==='https'?rawProto:'https';
        publicHost=`${proto}://${rawHost}`;
      }
    }
    let effectiveSessionId=incomingSessionId;
    const isGoogleCloudReq=/^Google\b/i.test(reqUa)||(isProxiedReq&&!/^(?:node|curl|python|go-http)/i.test(reqUa));
    const createConfiguredMcpServer=async(sessionProfile='cloud',protocolVersion='2025-11-25')=>{
      modules??=Promise.all([sdk('@modelcontextprotocol/sdk','/server/index.js',home),sdk('@modelcontextprotocol/sdk','/server/streamableHttp.js',home),sdk('@modelcontextprotocol/sdk','/types.js',home)]);
      const [{Server},{StreamableHTTPServerTransport},{ListToolsRequestSchema,CallToolRequestSchema,ListResourcesRequestSchema,ReadResourceRequestSchema,ListPromptsRequestSchema,GetPromptRequestSchema}]=await modules;
      if(!memoryBrief)memoryBrief=await memory.buildBrief();
      const mcp=new Server(buildServerInfo(),{capabilities:{tools:{},resources:{},prompts:{}},instructions:buildAgentInstructions()});
      mcp.setRequestHandler(ListToolsRequestSchema,async()=>{
        const sessRec=effectiveSessionId?mcpSessions.get(effectiveSessionId):null;
        const urlProfile=(()=>{try{return new URL(req.url||'/','http://127.0.0.1').searchParams.get('profile');}catch{return null;}})();
        const effectiveCloudProfile=(urlProfile==='code_mode'||sessionProfile==='code_mode')?'code_mode':((urlProfile==='slim'||sessionProfile==='slim')?'slim':((urlProfile==='cloud_fast'||sessionProfile==='cloud_fast'||process.env.BRIDGE_CLOUD_FAST==='1')?'cloud_fast':'cloud'));
        // Stateless per-turn Cloud Gemini handshakes (ua=Google / no persistent Mcp-Session-Id) must NEVER lose
        // tools declared in earlier turns of an ongoing default 'cloud' conversation when ToolPruner activates,
        // UNLESS the user explicitly requested a slimmed long-task profile ('slim' / 'cloud_fast' / 'code_mode').
        const isExplicitSlimProfile=effectiveCloudProfile==='slim'||effectiveCloudProfile==='cloud_fast'||effectiveCloudProfile==='code_mode';
        const keepFull=!isExplicitSlimProfile&&Boolean(sessRec?.hadFullCatalog||sessRec?.statelessCloudTurn||isGoogleCloudReq||(effectiveCloudProfile==='cloud'&&req.headers['x-mcp-allow-pruned']!=='1'));
        const baseTools=sessionProfile==='ide'
          ? await getTools({profile:'ide',includePruned:Boolean(sessRec?.hadFullCatalog)})
          : (await getTools({profile:effectiveCloudProfile,includePruned:keepFull})).map(t=>({...t,annotations:readAnno}));
        const schemaProf=effectiveCloudProfile==='code_mode'?'code_mode':sessionProfile;
        return decorateListWithCacheMeta({tools:attachOutputSchemasForV2(baseTools,protocolVersion,schemaProf)},protocolVersion);
      });
      mcp.setRequestHandler(CallToolRequestSchema,async({params},extra)=>{
        const progressToken=params?._meta?.progressToken??extra?._meta?.progressToken;
        let unsubProgress=null;
        let progressStep=1;
        if(progressToken!==undefined){
          void mcp.notification({method:'notifications/progress',params:{progressToken,progress:0.1,total:1,message:`Running ${params.name}`}}).catch(()=>{});
          unsubProgress=subscribeActivity(ev=>{
            if(ev.tool===params.name&&['tool_running','tool_output'].includes(ev.type)){
              progressStep=Math.min(0.9,progressStep*0.85+0.1);
              void mcp.notification({method:'notifications/progress',params:{progressToken,progress:Number(progressStep.toFixed(2)),total:1,message:String(ev.summary||params.name).slice(0,160)}}).catch(()=>{});
            }
          });
        }
        try{
          const sessRec=effectiveSessionId?mcpSessions.get(effectiveSessionId):null;
          const statelessCloudTurn=Boolean(isGoogleCloudReq||(sessionProfile==='cloud'&&(!effectiveSessionId||sessRec?.statelessCloudTurn)));
          const reqParams=(()=>{try{return new URL(req.url||'/','http://127.0.0.1').searchParams;}catch{return new URLSearchParams();}})();
          const out=await call(params.name,params.arguments,extra.signal,{
            sessionId:effectiveSessionId||'default',
            conversationId:String(req.headers['x-mcp-conversation-id']||reqParams.get('conv')||reqParams.get('chat')||'').trim().slice(0,128),
            account:String(req.headers['x-mcp-account']||reqParams.get('acct')||reqParams.get('account')||'').trim().slice(0,64),
            urlWorkspace:String(reqParams.get('ws')||reqParams.get('workspace')||'').trim().slice(0,64),
            urlMode:String(reqParams.get('mode')||'').trim().slice(0,24),
            transactionId:String(req.headers['x-bridge-transaction-id']||'').trim().slice(0,64),
            isPeerForward:req.headers['x-bridge-peer-forward']==='1',
            isPeerSync:req.headers['x-bridge-peer-sync']==='1',
            isGoogleCloud:isGoogleCloudReq,
            statelessCloudTurn
          });
          if(progressToken!==undefined){
            void mcp.notification({method:'notifications/progress',params:{progressToken,progress:1,total:1,message:`Completed ${params.name}`}}).catch(()=>{});
          }
          return attachStructuredOutput(params.name,out,protocolVersion);
        }catch(e){
          return {...text(e.message),isError:true};
        }finally{
          if(unsubProgress)unsubProgress();
        }
      });
      mcp.setRequestHandler(ListResourcesRequestSchema,async()=>decorateListWithCacheMeta({resources:buildMcpResources()},protocolVersion));
      mcp.setRequestHandler(ReadResourceRequestSchema,async({params})=>readMcpResource(params?.uri));
      mcp.setRequestHandler(ListPromptsRequestSchema,async()=>{
        const list=await listSkillPrompts();
        return {prompts:list.map(({_filePath,_skillDir,_chainsTo,_variables,...pub})=>pub)};
      });
      mcp.setRequestHandler(GetPromptRequestSchema,async({params})=>{
        const list=await listSkillPrompts();
        const found=list.find(p=>p.name===params?.name);
        if(!found)throw Error(`Unknown skill prompt: ${params?.name}`);
        const rawSkill=await fs.readFile(found._filePath,'utf8');
        const rendered=substitutePromptVariables(rawSkill,params?.arguments||{});
        return {
          description:found.description,
          messages:[{role:'user',content:{type:'text',text:rendered}}]
        };
      });
      const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
      active.add(mcp);
      res.once('close',()=>{active.delete(mcp);void mcp.close();});
      await mcp.connect(transport);
      return {mcp,transport};
    };
    const resolveSessionProfile=()=>{if(incomingSessionId&&mcpSessions.get(incomingSessionId)?.profile)return mcpSessions.get(incomingSessionId).profile;const hp=String(req.headers['x-mcp-client-profile']||'').trim().toLowerCase();if(['ide','code_mode','cloud_fast','slim','freehand'].includes(hp))return hp;try{const qp=new URL(req.url||'/','http://127.0.0.1').searchParams.get('profile');if(['code_mode','cloud_fast','slim','ide','freehand'].includes(qp))return qp;}catch{}return 'cloud';};
    keepEventStreamAlive(res);
    if(req.method==='GET'||req.method==='HEAD'){
      if(req.headers.accept?.includes('text/event-stream')){
        try {
          const origWriteHead=res.writeHead.bind(res);
          let ssePingSent=false;
          res.writeHead=(...args)=>{
            const out=origWriteHead(...args);
            if(!ssePingSent&&!res.writableEnded&&String(res.getHeader('content-type')||'').includes('text/event-stream')){
              ssePingSent=true;
              queueMicrotask(()=>{if(!res.writableEnded){try{res.write(': connected\n\n');}catch{}}});
            }
            return out;
          };
          const {transport}=await createConfiguredMcpServer(resolveSessionProfile());
          await transport.handleRequest(req,res);
          if(!ssePingSent&&res.headersSent&&!res.writableEnded&&String(res.getHeader('content-type')||'').includes('text/event-stream')){
            ssePingSent=true;
            try{res.write(': connected\n\n');}catch{}
          }
          return;
        }catch(err){
          console.error('[BRIDGE GET ERROR]',redact(String(err.message)));
          if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});
          res.end(JSON.stringify({error:redact(err.message)}));
          return;
        }
      }
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      res.end(JSON.stringify({status:'online',transport:'streamable-http',server:serverName,title:'Local MCP',version:buildServerInfo().version,icon:buildServerInfo().icon,iconUrl:buildServerInfo().iconUrl,icons:buildServerInfo().icons,tools:(await getTools()).length}));
      return;
    }
    if(req.method!=='POST') {res.writeHead(405,{'Allow':'POST, GET, OPTIONS, HEAD'}).end();return;}
    if(!req.headers.accept||!req.headers.accept.includes('text/event-stream')||!req.headers.accept.includes('application/json')){
      req.headers.accept='application/json, text/event-stream';
      let set=false;
      for(let i=0;i<req.rawHeaders.length;i+=2)if(req.rawHeaders[i].toLowerCase()==='accept'){req.rawHeaders[i+1]='application/json, text/event-stream';set=true;}
      if(!set)req.rawHeaders.push('Accept','application/json, text/event-stream');
    }
    try {
      // Bound JSON before the SDK parses it so initialize can also negotiate Client-Adaptive profile.
      const chunks=[];let bytes=0;
      for await(const chunk of req) {bytes+=chunk.length;if(bytes>24*1024*1024) {res.writeHead(413).end();return;}chunks.push(chunk);}
      let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{res.writeHead(400,{'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',error:{code:-32700,message:'Invalid JSON'},id:null}));return;}
      let sessionProfile=resolveSessionProfile();
      if(body?.method==='initialize'){
        const clientName=String(body?.params?.clientInfo?.name||req.headers['user-agent']||'');
        if(sessionProfile==='cloud')sessionProfile=detectIdeClientProfile(clientName)?'ide':'cloud';
        const assignedSessionId=incomingSessionId||randomUUID();
        effectiveSessionId=assignedSessionId;
        res.setHeader('Mcp-Session-Id',assignedSessionId);
        if(mcpSessions.size>=256){
          const oldestKey=mcpSessions.keys().next().value;
          mcpSessions.delete(oldestKey);
          clearSessionSkills(oldestKey);
        }
        mcpSessions.set(assignedSessionId,{
          profile:sessionProfile,
          clientName:clientName.slice(0,120),
          statelessCloudTurn:!incomingSessionId&&sessionProfile==='cloud',
          hadFullCatalog:!['slim','cloud_fast','code_mode','freehand'].includes(sessionProfile)&&(sessionProfile==='cloud'||getEconomizer(root).getStatus().toolPruner.activeDenyList.length===0),
          updatedAt:now()
        });
      }else if(incomingSessionId&&mcpSessions.has(incomingSessionId)){
        mcpSessions.get(incomingSessionId).updatedAt=now();
      }
      console.log(`[BRIDGE_RPC] method=${body?.method} id=${body?.id} profile=${sessionProfile}`);
      if(req.headers['x-bridge-peer-sync']==='1'&&body?.params?.arguments&&typeof body.params.arguments==='object'){
        body.params.arguments.syncToPeers=false;
      }
      const negotiated=negotiateMcpProtocolVersion(req,body,incomingSessionId?mcpSessions.get(incomingSessionId):null);
      if(negotiated.protocolVersion===MCP_SPEC_2026_07_28){
        res.setHeader('MCP-Protocol-Version',MCP_SPEC_2026_07_28);
        req.headers['mcp-protocol-version']='2025-11-25';
        for(let i=0;i<req.rawHeaders.length;i+=2){if(req.rawHeaders[i].toLowerCase()==='mcp-protocol-version')req.rawHeaders[i+1]='2025-11-25';}
      }
      if(incomingSessionId&&mcpSessions.has(incomingSessionId))mcpSessions.get(incomingSessionId).protocolVersion=negotiated.protocolVersion;
      const v2RpcOut=await handleMcpV2ExtensionsRpc(body,{listJobs:()=>[...nativeJobs.values()].map(jobRecord),getJob:id=>{const j=nativeJobs.get(id);return j?jobRecord(j):null;},cancelJob:id=>cancelNativeJob(id),serverName,toolsList:tools,skillsCount:49,baseUrl:`http://127.0.0.1:${process.env.GUI_PORT||8788}`});
      if(v2RpcOut){res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(v2RpcOut));return;}
      const {transport}=await createConfiguredMcpServer(sessionProfile,negotiated.protocolVersion);
      await transport.handleRequest(req,res,body);
    } catch(err) {
      console.error('[BRIDGE ERROR]', redact(String(err.message)));
      if(!res.headersSent)res.writeHead(500,{'Content-Type':'application/json'});
      res.end(JSON.stringify({jsonrpc:'2.0',error:{code:-32603,message:redact(err.message)},id:null}));
    }
  });
  server.requestTimeout=300000;
  server.headersTimeout=300000;
  server.keepAliveTimeout=120000;
  server.timeout=0; // Upload/header deadlines are not tool-execution deadlines.
  server.on('clientError',(err,socket)=>{
    socket.on('error',()=>{});
    if(socket.writable&&!socket.destroyed&&err?.code!=='ECONNRESET')socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    else socket.destroy();
  });
  const scheduler=createLongTaskScheduler({
    stateDir:state,
    now,
    getServerName:()=>serverName,
    resolveWorkspaceRoot:wsName=>(wsName&&workspaces[wsName])?workspaces[wsName]:root,
    resolveOriginContext:wsName=>resolveOriginTabContext(wsName),
    getNativeJob:jid=>{const j=nativeJobs.get(jid);return j?jobRecord(j):null;},
    jailedPath,
    resolveProbeExecutable:(rawExec,wsRoot)=>{
      const resolved=resolveExecutable(rawExec||'python');
      assertAllowedHostExecutable(rawExec||'python',resolved,wsRoot,workspaces);
      return resolved;
    },
    publish:(type,details)=>publish(type,details),
    tickIntervalMs:process.env.NODE_TEST_CONTEXT?250:2000
  });
  let _getPeerWorkspaceRoots=()=>({});
  const {nudgeAutopilot,ackAutopilotNudge,getAutopilotNudge}=createBridgeAutopilotSubsystem({
    now,getServerName:()=>serverName,publish,pruneAutopilotTabs,autopilotTabs,nativeJobs,
    liveNativeJobs,getFollowUps,nativeProcesses,tasks,getActiveWorkspace:()=>activeWorkspace,
    recentMedia,getPeerWorkspaceRoots:()=>_getPeerWorkspaceRoots(),getWorkspaces:()=>workspaces,
    installation,scheduler,getBrowserCleanseState,streamId,
    getTelemetrySnap:()=>({inFlight:Math.max(0,inFlight-activeActivityStreams.size),lastToolAdmittedAt,lastToolCompletedAt,lastCompletedTool,lastToolWorkspace,lastToolConvId}),
    getConversationState:({conversationId:cId,account:cAcct,workspace:cWs})=>{
      try{
        const b=resolveConversationBinding(registryRoot,{conversationId:cId,account:cAcct});
        const effWs=b?.workspace||cWs||activeWorkspace;
        const wsRoot=workspaces[effWs]||root;
        const tl=getWorkspaceTimeline(wsRoot,{conversationId:cId,limit:5});
        return {binding:b,latestTurn:tl.turns.find(t=>t.canUndo)||null};
      }catch{return null;}
    }
  });
  const {saveMediaAnnotation,syncPeerRecentMedia,getPeerWorkspaceRoots}=createBridgeAnnotationAndPeerSync({
    now,getWorkspaces:()=>workspaces,getRoot:()=>root,getActiveWorkspace:()=>activeWorkspace,
    getServerName:()=>serverName,jailedPath,peerConfigPath,installation,recordRecentMedia,
    nudgeAutopilot,publish,isClosing:()=>closing,home,recentMedia,nextMediaId:()=>++recentMediaSeq
  });
  _getPeerWorkspaceRoots=getPeerWorkspaceRoots;
  function setFollowUpSettings({intervalMs,policy}={}) {
    if(intervalMs!==undefined){
      if(!Number.isInteger(intervalMs)||intervalMs<1000||intervalMs>86400000)throw Error('Follow-up interval must be 1000..86400000 ms');
      followUpIntervalMs=intervalMs;
    }
    if(policy!==undefined){
      if(!['advisory','strict'].includes(policy))throw Error('Invalid follow-up policy');
      followUpPolicy=policy;
    }
    publish('settings_updated',{summary:`Follow-up settings updated: policy=${followUpPolicy}, interval=${Math.round(followUpIntervalMs/1000)}s`});
    return {intervalMs:followUpIntervalMs,policy:followUpPolicy};
  }
  async function cancelNativeJob(jobId){
    const job=nativeJobs.get(jobId);
    if(!job)return null;
    if(job.status==='running'){
      job.controller.abort();
      await job.finished;
    }
    return jobRecord(job);
  }
  async function killStalledWork({staleAfterMs=0}={}){
    const cutoff=Number.isFinite(staleAfterMs)&&staleAfterMs>0?now()-staleAfterMs:Infinity;
    const targetJobs=liveNativeJobs().filter(j=>cutoff===Infinity||(j.createdAt??0)<=cutoff);
    const killedJobs=[];
    for(const job of targetJobs){job.controller.abort();killedJobs.push(job.jobId);}
    if(targetJobs.length)await Promise.all(targetJobs.map(j=>Promise.resolve(j.finished).catch(()=>{})));
    const activeStops=staleAfterMs>0?[]:[...nativeProcesses];
    if(activeStops.length)await Promise.all(activeStops.map(s=>Promise.resolve(s()).catch(()=>{})));
    const killedDshTasks=[];
    if(!(staleAfterMs>0)){
      for(const t of tasks.values()){if(t.status==='running'){await Promise.resolve(t.stop?.()).catch(()=>{});t.status='cancelled';killedDshTasks.push(t.taskId);}}
      closeAllDaemonSessions();
      void shutdownBlenderCoPilotDaemon();
    }
    const {clearedStalls=0}=loopMonitor.reset?.()??{};
    const totalKilled=killedJobs.length+activeStops.length+killedDshTasks.length;
    publish('stalled_work_killed',{root,workspace:activeWorkspace,killedJobs,killedProcesses:activeStops.length,killedDshTasks,clearedStalls,summary:`Quick-killed ${totalKilled} active/stalled process(es) and cleared ${clearedStalls} loop stall(s)`});
    return {ok:true,killedJobs,killedProcesses:activeStops.length,killedDshTasks,clearedStalls,totalKilled};
  }
  async function reloadRuntime(){
    if(closing)throw Error('Bridge shutting down');
    memory=await getMemory(root);
    memoryBrief=await memory.buildBrief();
    void autoindexWorkspace(root);
    const activeWorkCount=Math.max(0,inFlight-activeActivityStreams.size);
    if(harnessError||harnessInstance?.closed){
      harnessPromise=undefined;harnessError=undefined;harnessInstance=undefined;harnessRetryAt=0;
    }else if(activeWorkCount===0&&harnessPromise){
      const currentHarness=await harnessPromise;
      if(currentHarness&&!currentHarness.closed){
        let hasRunningDshJobs=false;
        if(currentHarness.tools.some(t=>t.name==='job_list')){
          try{
            const jobs=await currentHarness.call('job_list',{});
            hasRunningDshJobs=!jobs.isError&&Array.isArray(jobs.value)&&jobs.value.some(j=>!['completed','failed','killed'].includes(j.status));
          }catch{}
        }
        if(!hasRunningDshJobs){
          await currentHarness.close().catch(()=>{});
          harnessPromise=undefined;harnessError=undefined;harnessInstance=undefined;harnessRetryAt=0;
        }
      }
    }
    await expireFollowUps();
    const harnessValidation=validateHarnessComponents(path.join(root,'skills'));
    publish('runtime_reloaded',{summary:`Hot-reloaded workspace (${activeWorkspace}), memory brief, XERJ index, and validated ${harnessValidation.validCount}/${harnessValidation.totalScanned} skills without dropping connections`});
    return {ok:true,root,activeWorkspace,memoryRevision:memoryBrief?.revision??0,dsh:bridge.dshStatus,harnessValidation};
  }
  function getRuntimeTelemetry(){
    const activeWorkCount=Math.max(0,inFlight-activeActivityStreams.size);
    const allJobs=[...nativeJobs.values()];
    const runningJobs=allJobs.filter(j=>j.status==='running');
    const terminalJobs=allJobs.filter(j=>j.status!=='running').slice(-5);
    const prunedNativeJobs=[...runningJobs,...terminalJobs].reverse().map(item=>{const {output,...meta}=jobRecord(item);return meta;});
    return redact({
      startedAt,
      uptimeMs:Math.max(0,now()-startedAt),
      inFlight:activeWorkCount,
      activityStreams:activeActivityStreams.size,
      activeMcpSessions:active.size,
      memoryRssMb:Math.round(process.memoryUsage().rss/1048576),
      eventLoop:loopMonitor.snapshot(),
      fleetSlo:latestFleetSlo,
      idempotency:idemJournal.stats(),
      streamId,
      activitySequence:sequence,
      runningCalls:[...runningCalls.values()].map(c=>({id:c.id,tool:c.tool,workspace:c.workspace,time:c.time})),
      pendingApprovals:getPendingApprovals(),
      sessionHealth:computeSessionHealth({events:activity,byteCount:sessionContextBytes}),
      nativeJobs:prunedNativeJobs,
      dshTasks:[...tasks.values()].slice(-5).reverse().map(t=>({taskId:t.taskId,status:t.status,error:t.error??null,messageCount:t.messages?.length??0}))
    });
  }
  async function updateTaskPlan({content,toggleLine,nextState,addTask}={}){
    const planPath=await jailedPath(root,'TASK_PLAN.md',true);
    let current='';
    try{current=await fs.readFile(planPath,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;}
    let nextContent;
    if(typeof content==='string'){
      if(Buffer.byteLength(content,'utf8')>64000)throw Error('Plan too large (64 KB maximum)');
      nextContent=content;
    }else if(toggleLine!==undefined){
      nextContent=toggleTaskPlanLine(current,toggleLine,nextState);
    }else if(addTask!==undefined){
      nextContent=appendSteeringTask(current,addTask,nextState);
    }else{
      throw Error('Specify content, toggleLine, or addTask');
    }
    await fs.writeFile(planPath,nextContent,'utf8');
    publish('task_plan_updated',{root,workspace:activeWorkspace,summary:`TASK_PLAN.md updated from dashboard (${parseTaskPlanProgress(nextContent).percent}% complete)`});
    return {content:nextContent,status:'available',progress:parseTaskPlanProgress(nextContent)};
  }
  async function manageWorkspaceSnapshots({action='list',snapshotId,paths:filterPaths,workspace:wsName,conversationId='',account='',mode='conversation_safe',force=false}={}){
    if(!['list','diff','restore','create','promote','timeline','undo','trash_list','trash_restore'].includes(action))throw Error('Unsupported snapshot action');
    const effWs=(wsName&&workspaces[wsName])?wsName:activeWorkspace;
    const targetRoot=workspaces[effWs]||root;
    const out=await manageSnapshots({
      root:targetRoot,
      action,
      snapshotId,
      paths:filterPaths,
      conversationId,
      account,
      mode,
      force,
      onRollbackNotice:info=>enqueueRollbackNotice(registryRoot,{...info,workspace:effWs}),
      jailedPath,
      autoindexWorkspace
    });
    if(action==='restore'||action==='promote'||action==='undo'){
      publish(action==='promote'?'snapshot_promoted':'snapshot_restored',{root:targetRoot,workspace:effWs,snapshotId:out.snapshotId||out.undoTurnId||'',summary:`${action==='promote'?'Promoted':action==='undo'?'Rolled back':'Restored'} ${out.snapshotId||out.undoneTurnId||''} (${(out.promoted??out.restored??[]).length} file(s))`});
    }
    return redact(out);
  }
  async function rebaselineMemory(){
    const mem=await getMemory(root);
    if(mem.rebaselineManifest)await mem.rebaselineManifest();
    memoryBrief=await mem.buildBrief();
    publish('memory_rebaselined',{root,workspace:activeWorkspace,summary:`Re-baselined checkpoint file manifest (Rev ${memoryBrief.revision}, ${memoryBrief.driftedFiles.length} drift)`});
    return memoryBrief;
  }
  async function dispatchLocalSubagent({agent='auto',model,prompt,workspace:targetWs,args:extraArgs}={}){
    if(!['auto','agy-flash','agy-pro','agy-hydrogen','agy-neon','agy-carbon','agy-argon','agy-claude','antigravity','agy','codex'].includes(agent))throw Error('Invalid subagent tier');
    if(typeof prompt!=='string'||!prompt.trim()||prompt.length>8000)throw Error('Subagent prompt required (1..8000 chars)');
    const wsName=targetWs||activeWorkspace;
    const callRoot=workspaces[wsName]||root;
    const mem=await getMemory(callRoot),brief=await mem.buildBrief();
    const defaultArgs=Array.isArray(extraArgs)&&extraArgs.length?extraArgs:undefined;
    const job=await runSubagent({
      root:callRoot,
      agent,
      model,
      routing:{recentSignals:getSessionSignals('default')},
      nodeName:serverName,
      prompt:prompt.trim(),
      extraArgs:defaultArgs,
      workspace:wsName,
      background:true,
      memoryBrief:brief,
      jailedPath,
      launchHeadless:(execArgs,ctx,sig)=>launchHeadless(execArgs,ctx,sig,{skipApproval:true}),
      context:{root:callRoot,workspace:wsName,callId:randomUUID(),tool:'subagent_exec'}
    });
    publish('subagent_dispatched',{root:callRoot,workspace:wsName,agent,jobId:job.jobId,summary:`Dispatched local ${agent} subagent job ${job.jobId?.slice(0,8)??''}: ${prompt.trim().slice(0,120)}`});
    return redact(job);
  }
  const bridge={
    call,getTools,setWorkspaces,getActivity,getFollowUps,dismissFollowUp,subscribeActivity,mediaSig,mediaUrl,studioViewSig,studioViewUrl,mobileGalleryUrl,workspaceStatus,
    setFollowUpSettings,cancelNativeJob,killStalledWork,reloadRuntime,getRuntimeTelemetry,setFleetSlo(slo){if(slo&&typeof slo==='object')latestFleetSlo=slo;},nudgeAutopilot,ackAutopilotNudge,getAutopilotNudge,saveMediaAnnotation,
    getAutopilotTabs(){pruneAutopilotTabs();return [...autopilotTabs.values()];},
    markAutopilotTabPlacement(keyOrId,nextPlacement='main_screen'){for(const [k,v] of autopilotTabs.entries()){if(k===keyOrId||String(v.chromeTabId)===String(keyOrId)||v.convId===keyOrId){v.placement=nextPlacement;}}},
    getRecentMedia:()=>[...recentMedia],
    getPeerWorkspaceRoots,
    manageSchedules:(spec={})=>scheduler.dispatchAction(spec,{workspace:spec?.workspace||activeWorkspace}),
    getDueSchedulesSummary:()=>({...scheduler.getDueSummaryForBackground({serverNow:now()}),browserCleanse:getBrowserCleanseState()}),
    requestBrowserCleanse,getBrowserCleanseState,
    ackScheduledRun:(body={})=>scheduler.ackScheduledRun(body),
    getPendingApprovals,resolveApproval,updateTaskPlan,manageWorkspaceSnapshots,rebaselineMemory,dispatchLocalSubagent,getCompressedMediaPreview,needsImageWebOptimization,readImageDimensions,
    getWorkspaceTimeline:({workspace:wsName,conversationId='',account='',limit=50}={})=>{const tRoot=(wsName&&workspaces[wsName])?workspaces[wsName]:root;return redact(getWorkspaceTimeline(tRoot,{conversationId,account,limit}));},
    undoWorkspace:async({workspace:wsName,turnId='',transactionId='',conversationId='',account='',mode='conversation_safe',paths:filterPaths=null,force=false}={})=>{
      const effWs=(wsName&&workspaces[wsName])?wsName:activeWorkspace;
      const tRoot=workspaces[effWs]||root;
      const res=await undoWorkspaceTurn(tRoot,{turnId,transactionId,conversationId,account,mode,paths:filterPaths,force,onRollbackNotice:info=>enqueueRollbackNotice(registryRoot,{...info,workspace:effWs})});
      if(res.ok){void autoindexWorkspace(tRoot);publish('workspace_undone',{root:tRoot,workspace:effWs,turnId:res.undoneTurnId,undoTurnId:res.undoTurnId,mode:res.mode,summary:`Rolled back ${res.undoneTurnId} (${(res.restored||[]).length} restored, ${(res.trashed||[]).length} trashed)`});}
      return redact(res);
    },
    listWorkspaceTrash:({workspace:wsName}={})=>{const tRoot=(wsName&&workspaces[wsName])?workspaces[wsName]:root;return redact({ok:true,items:listTrashSync(tRoot)});},
    restoreWorkspaceTrash:({workspace:wsName,trashId,paths:filterPaths=null}={})=>{const tRoot=(wsName&&workspaces[wsName])?workspaces[wsName]:root;const r=restoreTrashSync(tRoot,trashId,{paths:filterPaths});if(r.restored?.length)void autoindexWorkspace(tRoot);return redact(r);},
    bindConversation:(opts={})=>bindConversationWorkspace(registryRoot,opts),
    listConversationBindings:(opts={})=>listConversationBindings(registryRoot,opts),
    rebindTunnelSessions:(opts={})=>rebindTunnelSessions(registryRoot,opts),
    enqueueSteerNote:(opts={})=>enqueueSteerNote(registryRoot,opts),
    getMediaMounts:()=>({...mediaMounts}),
    async addMediaMount({name:mName,path:mPath,label:mLabel=''}={}){const created=await registerReadOnlyMediaMount({registryRoot,existingWorkspaces:workspaces,name:mName,targetPath:mPath,label:mLabel});mediaMounts=await loadMediaMounts(registryRoot);return created;},
    async removeMediaMount(mName){const out=await removeReadOnlyMediaMount({registryRoot,name:mName});mediaMounts=await loadMediaMounts(registryRoot);return out;},
    resetSessionContext(){sessionContextBytes=0;return computeSessionHealth({events:activity,byteCount:0,executionMode});},
    getPdca:async(targetRoot=root)=>(await getMemory(targetRoot)).getPdca(),
    updatePdca:async(patch={},targetRoot=root)=>{const m=await getMemory(targetRoot);const out=await m.updatePdca(patch);if(patch.executionMode)executionMode=patch.executionMode;if(targetRoot===root){memoryBrief=await m.buildBrief();memoryBriefDirty=false;memoryBriefBuiltAt=now();}return out;},
    get executionMode(){return executionMode;},
    setExecutionMode(mode){if(!['task_mode','one_shot','interactive'].includes(mode))throw Error('Invalid execution mode');executionMode=mode;return executionMode;},
    getAgentInstructions:buildAgentInstructions,getMemoryBrief:async()=>{if(!memoryBrief||memoryBriefDirty||(now()-memoryBriefBuiltAt>3000)){memoryBrief=await memory.buildBrief();memoryBriefDirty=false;memoryBriefBuiltAt=now();}return memoryBrief;},
    get batchCapabilities(){return {readTool:'read_files',maxFiles:64,defaultMaxFiles:32,...batchReadLimits,workflowTool:'batch_action'};},
    get workspaces(){return {...workspaces};},get activeWorkspace(){return activeWorkspace;},get activeWorkspaces(){return [...activeWorkspaces];},
    get systemWorkspaces(){return ['mcp','dsh'];},
    get dshStatus(){return {status:!home?'unconfigured':harnessError||harnessInstance?.closed?'unavailable':(harnessInstance||cachedHarnessTools)?'ready':harnessPromise?'starting':'idle',error:harnessError??(harnessInstance?.closed?'Harness IPC closed; next tool call will restart it':null)};},
    get followUpSettings(){return {intervalMs:followUpIntervalMs,policy:followUpPolicy};},
    get root(){return root;},get name(){return serverName;},get secret(){return currentSecret;},
    setSecret(value){if(!value||!/^[a-f0-9]{64}$/i.test(value))throw Error('256-bit hex BRIDGE_SECRET required');const previous=redact;currentSecret=value.toLowerCase();const next=redactor([currentSecret]);redact=value=>next(previous(value));},
    get approvalPolicy(){return approvalPolicy;},
    setApprovalPolicy(value){if(!['auto','read_auto','manual'].includes(value))throw Error('Invalid approval policy');approvalPolicy=value;if(value==='manual')void flushAllEnoentAuditEntries().catch(()=>{});},
    getEconomizer(wsName){const targetRoot=(wsName&&workspaces[wsName])?workspaces[wsName]:root;return getEconomizer(targetRoot);},
    async getTaskPlan(){try{return {content:await fs.readFile(await jailedPath(root,'TASK_PLAN.md'),'utf8'),status:'available'};}catch(error){if(error.code==='ENOENT')return {content:'',status:'missing'};throw error;}},
    get port(){return server.address()?.port??null;},
    setName(value){if(typeof value!=='string'||!value.trim()||value.length>80)throw Error('Invalid server name');serverName=value.trim();return persistRegistry(workspaces,activeWorkspace,activeWorkspaces,serverName);},
    async setRoot(value){return setWorkspaces({custom:value},'custom');},
    async listen(port=8787,host=process.env.BRIDGE_BIND_HOST||'127.0.0.1'){
      const bindHost=String(host||'127.0.0.1').trim();
      if(!['127.0.0.1','0.0.0.0','::1','::','localhost'].includes(bindHost))throw Error(`Invalid BRIDGE_BIND_HOST: ${bindHost}`);
      const maxRetries=port>0&&process.env.BRIDGE_FAST_RESTART==='1'?20:0;
      for(let attempt=0;;attempt++){
        try{
          await new Promise((resolve,reject)=>{const onErr=err=>{server.off('listening',onOk);reject(err);};const onOk=()=>{server.off('error',onErr);resolve();};server.once('error',onErr);server.once('listening',onOk);server.listen(port,bindHost);});
          break;
        }catch(err){
          if(err?.code==='EADDRINUSE'&&attempt<maxRetries){await new Promise(r=>setTimeout(r,200));continue;}
          throw err;
        }
      }
      bridge.url=`http://127.0.0.1:${server.address().port}`;
      return bridge.url;
    },
    async close(){closing=true;shutdownVisionWorker();await scheduler.close();loopMonitor.stop();idemJournal.flush();clearInterval(followUpTimer);clearInterval(enoentSweepTimer);approvalController.abort();closeAllDaemonSessions();await shutdownBlenderCoPilotDaemon().catch(()=>{});closeAllAmbientWatchers();await closePtcIsolatePool().catch(()=>{});for(const job of liveNativeJobs())job.controller.abort();publish('bridge_closed',{summary:'Bridge closed; pending reports and checkpoints remain available on restart'});listeners.clear();await Promise.all([...nativeProcesses].map(stop=>stop()));await Promise.all([...nativeJobs.values()].map(job=>job.finished));if(harnessPromise)await (await harnessPromise)?.close();for(const t of tasks.values())await t.stop?.();await Promise.all([...active].map(m=>m.close()));if(server.listening){const closed=new Promise(resolve=>server.close(resolve));server.closeAllConnections();await closed;}await Promise.all([...economizerByRoot.values()].map(e=>e.flush().catch(()=>{})));await flushAllEnoentAuditEntries().catch(()=>{});await auditTail;await followUpTail.catch(()=>{});await nativeJobTail.catch(()=>{});await checkpointTail.catch(()=>{});await registryTail.catch(()=>{});}
  };
  return bridge;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const bridge=await createBridge({root:process.env.WORKSPACE_ROOT,secret:process.env.BRIDGE_SECRET});
  await bridge.listen(Number(process.env.PORT??8787));
  console.log('BRIDGE_READY');
  for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>void bridge.close().then(()=>process.exit()));
}
