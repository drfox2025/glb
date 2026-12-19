import http from 'node:http';
import {networkInterfaces} from 'node:os';
import path from 'node:path';
import childProcess from 'node:child_process';
import {readFile, writeFile, realpath, lstat, open} from 'node:fs/promises';
import {createReadStream, existsSync} from 'node:fs';
import {createInterface} from 'node:readline';
import {pipeline} from 'node:stream/promises';
import {fileURLToPath} from 'node:url';
import {jailedPath, isSensitiveInternalMediaPath, parseHttpRange, ensureBrowserPlayableMp4} from './bridge.mjs';

const SAFE_AUTOPILOT_UPLOAD_EXTS = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.bmp', '.ico',
  '.mp4', '.webm', '.mov', '.ogv', '.mp3', '.wav', '.ogg', '.m4a', '.flac', '.aac', '.opus',
  '.glb', '.gltf', '.stl', '.obj', '.pdf', '.txt', '.md', '.csv', '.json',
  '.docx', '.xlsx', '.pptx', '.ai', '.eps', '.vectorcraft'
]);
const DANGEROUS_OPEN_EXTS = /\.(?:exe|bat|cmd|ps1|ps2|psm1|psd1|vbs|vbe|js|jse|mjs|cjs|msi|msp|scr|com|hta|wsf|wsh|ws|reg|dll|cpl|lnk|url|scf|inf|chm|jar|py|pyw|rb|pl|sh|appref-ms|msix|application|gadget)$/i;
function cleanProtoObj(val, depth = 0) {
  if (!val || typeof val !== 'object' || depth > 10) return val;
  if (Array.isArray(val)) return val.map((x) => cleanProtoObj(x, depth + 1));
  const out = {};
  for (const [k, v] of Object.entries(val)) {
    if (k.startsWith('__') || k === 'constructor' || k === 'prototype') continue;
    out[k] = cleanProtoObj(v, depth + 1);
  }
  return out;
}
import {parseTaskPlanProgress, toggleTaskPlanLine, appendSteeringTask} from './src/eval/engagement-metrics.mjs';
import { serveMcpIcon } from './src/infra/mcp-icon.mjs';
import { probePublicFunnel } from './src/infra/funnel-probe.mjs';
import {fetchPeerUrl} from './dibridge.mjs';
import {scanInstalledIdes, configureInstalledIdes} from './src/ide/ide-mcp-setup.mjs';
import {diagnoseHttpFailure} from './src/infra/http-diagnose.mjs';
import {discoverWorkspaceAudioCatalog, AUDIO_EXTENSIONS} from './src/platform/audio-review-studio.mjs';
import {runAudacityCliCommand, SOUND_PRESETS} from './audacity-cli.mjs';
import {handleSwarmSandboxHttp} from './src/mesh/cloud-swarm-sandbox.mjs';
import {
  buildHqOverview,
  buildProjectCodenameRegistry,
  collectCrossAccountProjectLogs,
  evaluateProjectLogs,
  formatLogsAsMarkdown,
  discoverHqGalleryMedia,
  executeHqWindowAction,
  popExtensionWindowCommand
} from './src/mesh/hq-controller.mjs';

const peerMediaCache=new Map();
const peerMissingMediaCache=new Map();
const deadPeerOriginUntil=new Map();
function isCompleteImageBuf(buf,mime){if(!buf||buf.length===0)return false;const m=String(mime||'').toLowerCase();if(m.includes('png')){if(buf.length<24||buf[0]!==0x89||buf[1]!==0x50)return false;return buf[buf.length-8]===0x49&&buf[buf.length-7]===0x45&&buf[buf.length-6]===0x4e&&buf[buf.length-5]===0x44;}if(m.includes('jpeg')||m.includes('jpg')){return buf.length>=4&&buf[0]===0xff&&buf[1]===0xd8&&buf[buf.length-2]===0xff&&buf[buf.length-1]===0xd9;}if(m.includes('webp')){if(buf.length<12)return false;const riffSz=buf.readUInt32LE(4)+8;return buf.length>=riffSz;}return true;}
const page=fileURLToPath(new URL('./public/index.html',import.meta.url));
const audioStudioPage=fileURLToPath(new URL('./public/audio-studio.html',import.meta.url));
const swarmSandboxPage=fileURLToPath(new URL('./public/swarm-sandbox.html',import.meta.url));
export function parseTailscaleFunnelAllow(jsonText,hostname=''){
  try{
    const parsed=typeof jsonText==='string'?JSON.parse(jsonText):jsonText;
    const af=parsed?.AllowFunnel;
    if(!af||typeof af!=='object')return false;
    const cleanHost=String(hostname||'').trim().replace(/\.$/,'').toLowerCase();
    const entries=Object.entries(af);
    if(!cleanHost)return entries.some(([,v])=>Boolean(v));
    return entries.some(([k,v])=>Boolean(v)&&(k.toLowerCase()===cleanHost||k.toLowerCase()===`${cleanHost}:443`));
  }catch{
    return false;
  }
}
export async function startGui({bridge,getUrl,port=8788,host=process.env.GUI_BIND_HOST||process.env.BRIDGE_BIND_HOST||'127.0.0.1',persistSecret=async()=>{},onRestart=null}) {
  const bindHost=String(host||'127.0.0.1').trim();
  if(!['127.0.0.1','0.0.0.0','::1','::','localhost'].includes(bindHost))throw Error(`Invalid GUI_BIND_HOST: ${bindHost}`);
  let restarting=false;
  const streams=new Set();
  const baseInstallDir=fileURLToPath(new URL('.',import.meta.url));
  const tailscaleBin=process.env.TAILSCALE_BIN||(process.platform==='win32'?path.join(process.env.ProgramFiles??'C:\\Program Files','Tailscale','tailscale.exe'):'tailscale');
  let fleetSloCache={sampledAt:0,refreshing:false,data:{funnel:{allowFunnel:false,state:'checking'},peer:{hostname:'peer',online:false,rttMs:null},phones:{s22:{online:false},note:{online:false}}}};
  let publicFunnelCache={sampledAt:0,result:null};
  const probeLocalJson=(portNum,pathname,timeoutMs=1200)=>new Promise(resolve=>{
    const req=http.get({hostname:'127.0.0.1',port:portNum,path:pathname,timeout:timeoutMs},r=>{
      const ch=[];r.on('data',c=>ch.push(c));
      r.on('end',()=>{try{resolve({ok:r.statusCode>=200&&r.statusCode<300,data:JSON.parse(Buffer.concat(ch).toString('utf8'))});}catch{resolve({ok:false});}});
    });
    req.on('timeout',()=>{req.destroy();resolve({ok:false});});
    req.on('error',()=>resolve({ok:false}));
  });
  const refreshFleetSlo=()=>{
    if(fleetSloCache.refreshing||process.env.NODE_TEST_CONTEXT)return;
    if(Date.now()-fleetSloCache.sampledAt<10000)return;
    fleetSloCache.refreshing=true;
    (async()=>{
      const pubUrl=String(getUrl()||'');
      let funnelHost='';
      try{funnelHost=new URL(pubUrl).hostname;}catch{}
      let allowFunnel=/^https:\/\/[^/]+\.ts\.net\b/i.test(pubUrl);
      let funnelVerified=false;
      if(funnelHost.endsWith('.ts.net')&&tailscaleBin&&existsSync(tailscaleBin)){
        const fnJson=await new Promise(resolve=>{
          childProcess.execFile(tailscaleBin,['funnel','status','--json'],{encoding:'utf8',windowsHide:true,timeout:3500},(err,stdout)=>resolve(err?'':String(stdout||'')));
        });
        if(fnJson){
          allowFunnel=parseTailscaleFunnelAllow(fnJson,funnelHost);
          funnelVerified=true;
        }
      }
      let pub=publicFunnelCache.result;
      const hasVpn=Object.keys(networkInterfaces()).some(n=>/proton|wireguard|nord|mullvad|warp|vpn/i.test(n));
      if(allowFunnel&&funnelHost.endsWith('.ts.net')&&(Date.now()-publicFunnelCache.sampledAt>=30000||!pub)){
        const probed=await probePublicFunnel(funnelHost,{timeoutMs:hasVpn?8000:4500,slowThresholdMs:hasVpn?7500:3500}).catch(()=>null);
        if(probed){
          pub=probed;
          publicFunnelCache={sampledAt:Date.now(),result:probed};
        }
      }
      let funnelState=!allowFunnel
        ?(funnelVerified?'Tailnet Only (Funnel OFF)':(pubUrl?'configured':'offline'))
        :(pub&&!pub.ok
          ?'Funnel UNREACHABLE (Public)'
          :(pub&&pub.degraded
            ?`Public Degraded (${pub.maxRttMs??'timeout'}ms)`
            :(pub&&pub.ok
              ?`Public OK · ${pub.minRttMs}ms`
              :'AllowFunnel ON')));
      let peer={hostname:'peer',online:false,rttMs:null};
      try{
        const cfgFile=path.join(baseInstallDir,'.agents','dibridge.json');
        if(existsSync(cfgFile)){
          const cfg=JSON.parse((await readFile(cfgFile,'utf8')).replace(/^\uFEFF/,''));
          const p=cfg?.peerNode;
          if(p?.mcpUrl){
            peer.hostname=p.hostname||'peer';
            const t0=Date.now();
            let pRes=await fetchPeerUrl(new URL('/health',p.mcpUrl).toString(),{method:'GET',timeoutMs:2500}).catch(()=>null);
            if(!pRes||pRes.status<200||pRes.status>=300){
              const rootRes=await fetchPeerUrl(new URL('/',p.mcpUrl).toString(),{method:'GET',timeoutMs:2500}).catch(()=>null);
              if(rootRes&&rootRes.status>=200&&rootRes.status<300)pRes=rootRes;
            }
            if(pRes&&pRes.status>=200&&pRes.status<300){peer.online=true;peer.rttMs=Date.now()-t0;}
            else{peer.diagnosis=diagnoseHttpFailure({url:p.mcpUrl,status:pRes?.status||0,errorCode:pRes?'':'ETIMEDOUT'}).summary;}
          }
        }
      }catch{}
      const [s22,note]=await Promise.all([probeLocalJson(8808,'/api/status'),probeLocalJson(8798,'/api/status')]);
      fleetSloCache.data={
        sampledAt:new Date().toISOString(),
        funnel:{
          allowFunnel,
          state:funnelState,
          publicReachable:pub?pub.ok:null,
          publicDegraded:pub?pub.degraded:false,
          publicRttMs:pub?pub.minRttMs:null,
          publicMaxRttMs:pub?pub.maxRttMs:null,
          publicIps:pub?pub.results:[],
          ...(funnelVerified?{verified:true}:{})
        },
        peer,
        phones:{
          s22:{present:Boolean(s22.ok),online:Boolean(s22.data?.deviceOnline),beacon:Boolean(s22.data?.wifiStandbyReady)},
          note:{present:Boolean(note.ok),online:Boolean(note.data?.deviceOnline),beacon:Boolean(note.data?.wifiStandbyReady)}
        }
      };
      fleetSloCache.sampledAt=Date.now();
      bridge.setFleetSlo?.(fleetSloCache.data);
    })().catch(()=>{}).finally(()=>{fleetSloCache.refreshing=false;});
  };
  const getFleetSlo=()=>{
    refreshFleetSlo();
    const pubUrl=String(getUrl()||'');
    if(fleetSloCache.data?.funnel?.verified)return fleetSloCache.data;
    const allowFunnel=/^https:\/\/[^/]+\.ts\.net\b/i.test(pubUrl);
    return {...fleetSloCache.data,funnel:{allowFunnel,state:allowFunnel?'AllowFunnel ON':(pubUrl?'configured':'offline')}};
  };
  const status=()=>({url:getUrl(),status:'online',name:bridge.name,root:bridge.root,workspaces:bridge.workspaces??{},activeWorkspace:bridge.activeWorkspace??'custom',activeWorkspaces:bridge.activeWorkspaces??[bridge.activeWorkspace??'custom'],systemWorkspaces:bridge.systemWorkspaces??['mcp','dsh'],dsh:bridge.dshStatus??{status:'unconfigured',error:null},approvalPolicy:bridge.approvalPolicy??'manual',port:bridge.port??null,guiPort:server.address()?.port??null,tunnel:{url:getUrl(),status:getUrl()?'configured':'offline'},fleetSlo:getFleetSlo(),secret:bridge.secret,followUps:bridge.getFollowUps?.()??[],followUpSettings:bridge.followUpSettings??{intervalMs:300000,policy:'advisory'}});
  const server=http.createServer(async(req,res)=>{
    const send=(status,data,type='application/json')=>{if(!res.getHeader('Cross-Origin-Resource-Policy'))res.setHeader('Cross-Origin-Resource-Policy','same-origin');res.setHeader('Referrer-Policy','no-referrer');res.writeHead(status,{'Content-Type':type,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(type==='application/json'?JSON.stringify(data):data);};
    try {
      const host=req.headers.host?new URL('http://'+req.headers.host).hostname.toLowerCase():undefined;
      if(host&&!['127.0.0.1','localhost','::1','[::1]'].includes(host))return send(403,{error:'Host denied'});
      const url=new URL(req.url,'http://localhost'),route=url.pathname;
      if(serveMcpIcon(route,req,res))return;
      res.setHeader('X-Frame-Options','DENY');
      res.setHeader('Content-Security-Policy',"frame-ancestors 'none'");
      if(route==='/api/autopilot/nudge'&&(req.method==='GET'||req.method==='OPTIONS')){
        const reqOrigin=req.headers.origin||'';
        const allowedNudgeOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
        if(!allowedNudgeOrigin)return send(403,{error:'Origin denied for autopilot nudge'});
        res.setHeader('Access-Control-Allow-Origin',reqOrigin||'*');
        res.setHeader('Vary','Origin');
        res.setHeader('Access-Control-Allow-Methods','GET, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','Content-Type');
        if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
        const sinceMediaId=Number(url.searchParams.get('sinceMediaId')||0);
        const wsFilter=url.searchParams.get('ws')||'';
        const convId=url.searchParams.get('conv')||'';
        const tabId=url.searchParams.get('tab')||'';
        const omitDataUri=url.searchParams.get('omitDataUri')==='1'||(Boolean(tabId)&&url.searchParams.get('includeDataUri')!=='1');
        const generating=url.searchParams.get('gen')==='1';
        const connectors=url.searchParams.get('conn')||'';
        const tabWs=url.searchParams.get('tabWs')||wsFilter;
        const tabUrl=url.searchParams.get('url')||'';
        const ownedJobs=url.searchParams.get('jobs')||'';
        const account=url.searchParams.get('acct')||'';
        const title=url.searchParams.get('title')||'';
        const allowWait=url.searchParams.get('allowWait')==='1';
        const allowClicks=Number(url.searchParams.get('allowClicks')||0);
        const chromeTabId=Number(url.searchParams.get('chromeTabId')||0)||null;
        const chromeWinId=Number(url.searchParams.get('chromeWinId')||0)||null;
        const placement=url.searchParams.get('place')||'';
        const baseNudge=bridge.getAutopilotNudge?bridge.getAutopilotNudge({sinceMediaId,workspace:wsFilter,omitDataUri,convId,tabId,generating,connectors,tabWs,tabUrl,ownedJobs,account,title,allowWait,allowClicks,chromeTabId,chromeWinId,placement}):{seq:0,requestedAt:0,reason:''};
        const hqWindowCommand=popExtensionWindowCommand({tabId,chromeTabId,convId});
        return send(200,hqWindowCommand?{...baseNudge,hqWindowCommand}:baseNudge);
      }
      if(route==='/api/autopilot/schedules/due'&&(req.method==='GET'||req.method==='OPTIONS')){
        const reqOrigin=req.headers.origin||'';
        const allowedOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
        if(!allowedOrigin)return send(403,{error:'Origin denied for autopilot schedules'});
        res.setHeader('Access-Control-Allow-Origin',reqOrigin||'*');
        res.setHeader('Vary','Origin');
        res.setHeader('Access-Control-Allow-Methods','GET, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','Content-Type');
        if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
        return send(200,bridge.getDueSchedulesSummary?bridge.getDueSchedulesSummary():{ok:true,dueCount:0,dueRuns:[],activeSchedules:[]});
      }
      if(route==='/api/autopilot/cleanse'&&(req.method==='POST'||req.method==='OPTIONS')){
        const reqOrigin=req.headers.origin||'';
        if(reqOrigin==='null')return send(403,{error:'Null origin denied'});
        const allowedOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
        if(!allowedOrigin)return send(403,{error:'Origin denied for autopilot cleanse'});
        res.setHeader('Access-Control-Allow-Origin',reqOrigin||'*');
        res.setHeader('Vary','Origin');
        res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','Content-Type');
        if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>4096)break;}
        const body=raw.trim()?JSON.parse(raw):{};
        return send(200,bridge.requestBrowserCleanse?bridge.requestBrowserCleanse(body):{ok:false,error:'cleanse_unavailable'});
      }
      if(route==='/api/autopilot/schedule-ack'&&(req.method==='POST'||req.method==='OPTIONS')){
        const reqOrigin=req.headers.origin||'';
        if(reqOrigin==='null')return send(403,{error:'Null origin denied'});
        const allowedOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
        if(!allowedOrigin)return send(403,{error:'Origin denied for autopilot schedule ack'});
        res.setHeader('Access-Control-Allow-Origin',reqOrigin||'*');
        res.setHeader('Vary','Origin');
        res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','Content-Type');
        if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>8192)throw Error('Request too large');}
        const body=raw.trim()?JSON.parse(raw):{};
        if(!bridge.ackScheduledRun)return send(200,{ok:false,error:'scheduler_unavailable'});
        return send(200,bridge.ackScheduledRun(body));
      }
      if(route==='/api/autopilot/ack'&&(req.method==='POST'||req.method==='OPTIONS')){
        const reqOrigin=req.headers.origin||'';
        if(reqOrigin==='null')return send(403,{error:'Null origin denied'});
        const allowedAckOrigin=!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin);
        if(!allowedAckOrigin)return send(403,{error:'Origin denied for autopilot ack'});
        res.setHeader('Access-Control-Allow-Origin',reqOrigin||'*');
        res.setHeader('Vary','Origin');
        res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','Content-Type');
        if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>4096)throw Error('Request too large');}
        const body=raw.trim()?JSON.parse(raw):{};
        if(!bridge.ackAutopilotNudge)return send(200,{ok:true,claimed:true});
        return send(200,bridge.ackAutopilotNudge({nudgeId:body.nudgeId,conversationId:body.conversationId||'',tabId:body.tabId||''}));
      }
      if((route==='/api/autopilot/bind'||route==='/api/autopilot/rebind'||route==='/api/autopilot/steer'||route==='/api/autopilot/undo'||route==='/api/autopilot/timeline')&&(req.method==='GET'||req.method==='POST'||req.method==='OPTIONS')){
        const reqOrigin=req.headers.origin||'';
        const secFetchSite=String(req.headers['sec-fetch-site']||'').toLowerCase();
        const isTrustedExtOrGemini=reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin);
        const allowedPillOrigin=reqOrigin!=='null'&&(isTrustedExtOrGemini||(!reqOrigin&&secFetchSite!=='cross-site')||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin));
        if(!allowedPillOrigin)return send(403,{error:'Origin denied'});
        res.setHeader('Access-Control-Allow-Origin',reqOrigin||'*');
        res.setHeader('Vary','Origin');
        res.setHeader('Access-Control-Allow-Private-Network','true');
        res.setHeader('Access-Control-Allow-Methods','GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','Content-Type, X-MCP-Extension, X-MCP-Dashboard');
        if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
        if(req.method==='POST'&&!/^application\/json\b/i.test(req.headers['content-type']||''))return send(415,{error:'application/json required'});
        if(req.method==='GET'&&route==='/api/autopilot/timeline'){
          const ws=url.searchParams.get('workspace')||url.searchParams.get('ws')||'';
          const convId=url.searchParams.get('convId')||url.searchParams.get('conversationId')||'';
          const acct=url.searchParams.get('account')||'';
          const limit=Number(url.searchParams.get('limit')||30);
          const tl=bridge.getWorkspaceTimeline?bridge.getWorkspaceTimeline({workspace:ws,conversationId:convId,account:acct,limit}):{ok:false,turns:[]};
          const bindings=bridge.listConversationBindings?bridge.listConversationBindings({workspace:ws}):{bindings:[]};
          return send(200,{...tl,bindings:bindings.bindings||[]});
        }
        if(req.method==='GET'&&route==='/api/autopilot/bind'){
          const ws=url.searchParams.get('workspace')||'';
          return send(200,bridge.listConversationBindings?bridge.listConversationBindings({workspace:ws}):{ok:true,bindings:[]});
        }
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>32768)throw Error('Request too large');}
        const body=cleanProtoObj(raw.trim()?JSON.parse(raw):{});
        if(route==='/api/autopilot/bind'){
          if(!bridge.bindConversation)return send(501,{error:'Conversation binding unavailable'});
          return send(200,bridge.bindConversation(body));
        }
        if(route==='/api/autopilot/rebind'){
          if(!bridge.rebindTunnelSessions)return send(501,{error:'Tunnel session rebinding unavailable'});
          const activeMcpUrl=typeof getUrl==='function'?getUrl():'';
          let detectedOrigin=body.newOrigin||'';
          if(!detectedOrigin&&activeMcpUrl){try{detectedOrigin=new URL(activeMcpUrl).origin;}catch{}}
          return send(200,bridge.rebindTunnelSessions({...body,newOrigin:detectedOrigin}));
        }
        if(route==='/api/autopilot/steer'){
          if(!bridge.enqueueSteerNote)return send(501,{error:'Steer queue unavailable'});
          return send(200,bridge.enqueueSteerNote(body));
        }
        if(route==='/api/autopilot/undo'){
          if(!bridge.undoWorkspace)return send(501,{error:'Time-Machine undo unavailable'});
          const out=await bridge.undoWorkspace(body);
          return send(out.ok?200:(out.conflict?409:400),out);
        }
      }
      if(route.startsWith('/api/')&&route!=='/api/media'&&route!=='/api/public-url'&&route!=='/api/autopilot.js'&&route!=='/api/handbrake'&&!route.startsWith('/api/autopilot/')){
        if(req.headers['sec-fetch-site']==='cross-site'||req.headers.origin==='null')return send(403,{error:'Cross-site request denied'});
        if(req.headers.origin){
          const parsedOrigin=new URL(req.headers.origin);
          if(parsedOrigin.protocol!=='http:'||parsedOrigin.host!==req.headers.host)return send(403,{error:'Origin denied'});
        }
        if(req.method==='POST'&&req.headers['content-type']&&!/^application\/json\b/i.test(req.headers['content-type']))return send(415,{error:'application/json required'});
      }
      if(req.method==='GET'&&route==='/api/mobile-gallery-url'){
        const ws=url.searchParams.get('ws')||bridge.activeWorkspace||'mcp';
        const rawLink=bridge.mobileGalleryUrl?bridge.mobileGalleryUrl(ws):`/mobile-gallery?ws=${encodeURIComponent(ws)}`;
        const link=rawLink.startsWith('/')?`http://${host||'127.0.0.1'}:${bridge.port||8787}${rawLink}`:rawLink;
        return send(200,{ok:true,workspace:ws,url:link});
      }
      if(req.method==='GET'&&route==='/')return send(200,await readFile(page),'text/html; charset=utf-8');
      if(req.method==='GET'&&route==='/swarm-sandbox'){
        const html=await readFile(swarmSandboxPage,'utf8');
        res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
        return send(200,html,'text/html; charset=utf-8');
      }
      if(route.startsWith('/api/swarm-sandbox/')){
        return await handleSwarmSandboxHttp({req,res,url,route,send,cleanProtoObj,baseInstallDir,bridge});
      }
      if(req.method==='GET'&&route==='/audio-studio'){
        const html=await readFile(audioStudioPage,'utf8');
        res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob:; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
        return send(200,html,'text/html; charset=utf-8');
      }
      if(req.method==='GET'&&route==='/api/audio-files'){
        const wsMap=bridge.workspaces||{};
        const resolveWsRoot=w=>typeof w==='string'?w:(w&&typeof w.root==='string'?w.root:'');
        const reqWs=url.searchParams.get('ws')||bridge.activeWorkspace||'mcp';
        const wsRoot=resolveWsRoot(wsMap[reqWs])||(reqWs===bridge.activeWorkspace?bridge.root:'');
        if(!wsRoot)return send(404,{error:`Unknown workspace: ${reqWs}`});
        const catalog=await discoverWorkspaceAudioCatalog({root:wsRoot,jailedPath});
        return send(200,{ok:true,workspace:reqWs,serverName:bridge.name||'Local MCP',...catalog});
      }
      if(req.method==='GET'&&route==='/dashboard-enhancements.js')return send(200,await readFile(fileURLToPath(new URL('./public/dashboard-enhancements.js',import.meta.url))),'application/javascript; charset=utf-8');
      if(req.method==='GET'&&route==='/hq-dashboard.css')return send(200,await readFile(fileURLToPath(new URL('./public/hq-dashboard.css',import.meta.url))),'text/css; charset=utf-8');
      if(req.method==='GET'&&route==='/hq-dashboard.js')return send(200,await readFile(fileURLToPath(new URL('./public/hq-dashboard.js',import.meta.url))),'application/javascript; charset=utf-8');
      if(req.method==='GET'&&route==='/api/hq/overview'){
        const force=url.searchParams.get('refresh')==='1';
        const overview=await buildHqOverview({bridge,fleetSlo:getFleetSlo(),getUrl,forceRefresh:force});
        return send(200,overview);
      }
      if(req.method==='GET'&&route==='/api/hq/timeline'){
        const ws=url.searchParams.get('project')||url.searchParams.get('workspace')||'';
        const convId=url.searchParams.get('conv')||url.searchParams.get('conversationId')||'';
        const acct=url.searchParams.get('account')||'';
        const limit=Number(url.searchParams.get('limit')||50);
        const tl=bridge.getWorkspaceTimeline?bridge.getWorkspaceTimeline({workspace:ws,conversationId:convId,account:acct,limit}):{ok:false,turns:[]};
        const bindings=bridge.listConversationBindings?bridge.listConversationBindings({workspace:ws}):{bindings:[]};
        return send(200,{...tl,bindings:bindings.bindings||[]});
      }
      if(req.method==='POST'&&route==='/api/hq/undo'){
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>32768)throw Error('Request too large');}
        const body=cleanProtoObj(raw.trim()?JSON.parse(raw):{});
        if(!bridge.undoWorkspace)return send(501,{error:'Time-Machine undo unavailable'});
        const out=await bridge.undoWorkspace(body);
        return send(out.ok?200:(out.conflict?409:400),out);
      }
      if(req.method==='GET'&&route==='/api/hq/trash'){
        const ws=url.searchParams.get('project')||url.searchParams.get('workspace')||'';
        return send(200,bridge.listWorkspaceTrash?bridge.listWorkspaceTrash({workspace:ws}):{ok:true,items:[]});
      }
      if(req.method==='POST'&&route==='/api/hq/trash/restore'){
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>16384)throw Error('Request too large');}
        const body=cleanProtoObj(raw.trim()?JSON.parse(raw):{});
        if(!bridge.restoreWorkspaceTrash)return send(501,{error:'Trash restore unavailable'});
        return send(200,bridge.restoreWorkspaceTrash(body));
      }
      if(req.method==='GET'&&(route==='/api/hq/logs'||route==='/api/hq/evaluate')){
        const projParam=url.searchParams.get('project')||'all';
        const limitParam=Number(url.searchParams.get('limit')||300);
        const searchParam=url.searchParams.get('q')||'';
        const fmt=(url.searchParams.get('format')||'json').toLowerCase();
        const wantDownload=url.searchParams.get('download')==='1';
        const peerWs=bridge.getPeerWorkspaceRoots?bridge.getPeerWorkspaceRoots():{};
        const registry=buildProjectCodenameRegistry({selfWorkspaces:bridge.workspaces||{},peerWorkspaces:peerWs,selfRoot:bridge.root||''});
        const entries=await collectCrossAccountProjectLogs({bridge,registry,projectCode:projParam,limit:limitParam,search:searchParam});
        const matchedProj=projParam==='all'?null:(registry.allNodes.find(p=>p.codeName.toLowerCase()===projParam.toLowerCase()||p.name.toLowerCase()===projParam.toLowerCase())||null);
        const evaluation=evaluateProjectLogs({project:matchedProj,entries});
        if(route==='/api/hq/evaluate'){
          return send(200,evaluation);
        }
        const safeCode=(matchedProj?.codeName||projParam||'all').replace(/[^a-zA-Z0-9_-]/g,'_');
        if(fmt==='jsonl'){
          const bodyText=entries.map(e=>JSON.stringify(e)).join('\n')+(entries.length?'\n':'');
          if(wantDownload)res.setHeader('Content-Disposition',`attachment; filename="hq-logs-${safeCode}.jsonl"`);
          return send(200,bodyText,'application/x-ndjson; charset=utf-8');
        }
        if(fmt==='md'||fmt==='markdown'){
          const mdText=formatLogsAsMarkdown({project:matchedProj,evaluation,entries});
          if(wantDownload)res.setHeader('Content-Disposition',`attachment; filename="hq-eval-${safeCode}.md"`);
          return send(200,mdText,'text/markdown; charset=utf-8');
        }
        if(wantDownload)res.setHeader('Content-Disposition',`attachment; filename="hq-logs-${safeCode}.json"`);
        return send(200,{ok:true,project:matchedProj,evaluation,count:entries.length,entries});
      }
      if(req.method==='GET'&&route==='/api/hq/gallery'){
        const projParam=url.searchParams.get('project')||'all';
        const limitParam=Number(url.searchParams.get('limit')||48);
        const peerWs=bridge.getPeerWorkspaceRoots?bridge.getPeerWorkspaceRoots():{};
        const registry=buildProjectCodenameRegistry({selfWorkspaces:bridge.workspaces||{},peerWorkspaces:peerWs,selfRoot:bridge.root||''});
        const gallery=await discoverHqGalleryMedia({bridge,registry,projectCode:projParam,limit:limitParam});
        return send(200,gallery);
      }
      if(req.method==='POST'&&route==='/api/hq/windows/action'){
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>32768)throw Error('Request too large');}
        const body=cleanProtoObj(raw.trim()?JSON.parse(raw):{});
        const out=await executeHqWindowAction({body,bridge});
        return send(200,out);
      }
      if((req.method==='GET'||req.method==='HEAD')&&/^\/vendor\/(?:three-studio\.bundle|audacity-waveform-math|audacity-canvas-painter|audacity-selector-bar|audacity-edit-widget)\.js$/.test(route)){
        res.setHeader('Access-Control-Allow-Origin','*');
        res.setHeader('Cross-Origin-Resource-Policy','cross-origin');
        return send(200,await readFile(path.join(baseInstallDir,'public',route.slice(1))),'application/javascript; charset=utf-8');
      }
      if(req.method==='GET'&&route==='/api/status')return send(200,{...status(),batching:bridge.batchCapabilities??null,telemetry:bridge.getRuntimeTelemetry?bridge.getRuntimeTelemetry():null});
      if(req.method==='GET'&&route==='/api/agent-instructions')return bridge.getAgentInstructions?send(200,{instructions:bridge.getAgentInstructions(),batching:bridge.batchCapabilities??null}):send(503,{error:'Agent instructions unavailable'});
      if(req.method==='GET'&&route==='/api/memory')return bridge.getMemoryBrief?send(200,await bridge.getMemoryBrief()):send(503,{error:'Project memory unavailable'});
      if(req.method==='GET'&&route==='/api/pdca')return bridge.getPdca?send(200,await bridge.getPdca()):send(503,{error:'PDCA engine unavailable'});
      if(req.method==='POST'&&route==='/api/pdca'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>65536)throw Error('Request too large');}
        const body=cleanProtoObj(raw.trim()?JSON.parse(raw):{});
        if(!bridge.updatePdca)return send(503,{error:'PDCA engine unavailable'});
        const updated=await bridge.updatePdca(body);
        return send(200,{ok:true,pdca:updated});
      }
      if((req.method==='GET'||req.method==='OPTIONS')&&route==='/api/autopilot.js'){
        res.setHeader('Access-Control-Allow-Origin','*');
        res.setHeader('Access-Control-Allow-Private-Network','true');
        res.setHeader('Access-Control-Allow-Methods','GET, OPTIONS');
        if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
        try{
          const scriptPath=path.join(fileURLToPath(new URL('.',import.meta.url)),'gemini_autopilot.js');
          const code=await readFile(scriptPath,'utf8');
          return send(200,code,'application/javascript; charset=utf-8');
        }catch{
          return send(500,'// Auto-Pilot script unavailable','application/javascript; charset=utf-8');
        }
      }
      if(req.method==='GET'&&route==='/api/bookmarklet'){
        try{
          const bookmarkletPath=path.join(fileURLToPath(new URL('.',import.meta.url)),'gemini_autopilot.bookmarklet.txt');
          const code=await readFile(bookmarkletPath,'utf8');
          return send(200,{bookmarklet:code.trim()});
        }catch{
          return send(500,{error:'Bookmarklet not available'});
        }
      }
      if(req.method==='GET'&&(route==='/api/activity'||route==='/api/activity/stream')){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        if(!bridge.getActivity||!bridge.subscribeActivity)return send(503,{error:'Activity unavailable'});
        let cursor=Number(url.searchParams.get('cursor')??0),streamId=url.searchParams.get('streamId')??undefined;
        const lastId=req.headers['last-event-id'];
        if(lastId){const split=lastId.lastIndexOf(':');if(split<1)throw Error('Invalid Last-Event-ID');streamId=lastId.slice(0,split);cursor=Number(lastId.slice(split+1));}
        const initial=bridge.getActivity({cursor,streamId});
        if(route==='/api/activity')return send(200,initial);
        res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Accel-Buffering':'no'});
        res.flushHeaders();
        let heartbeat,drainTimeout,scheduled,unsubscribe=()=>{},closed=false,paused=false,dirty=false;
        const cleanup=()=>{if(closed)return;closed=true;clearInterval(heartbeat);clearTimeout(drainTimeout);clearImmediate(scheduled);res.off('drain',resume);unsubscribe();streams.delete(stop);};
        const stop=()=>{cleanup();res.end();};
        const resume=()=>{paused=false;clearTimeout(drainTimeout);if(dirty){dirty=false;flush();}};
        const write=data=>{
          if(closed||paused)return false;
          if(!res.write(data)){
            // One bounded frame may be buffered; resume from its cursor after drain.
            paused=true;res.once('drain',resume);
            drainTimeout=setTimeout(()=>{cleanup();res.destroy();},30000);drainTimeout.unref();
            return false;
          }
          return true;
        };
        const flush=initialBatch=>{
          if(closed)return;
          if(paused){dirty=true;return;}
          let batch=initialBatch??bridge.getActivity({cursor,streamId});
          do{
            cursor=batch.cursor;streamId=batch.streamId;
            if(!write(`id: ${streamId}:${cursor}\nevent: activity\ndata: ${JSON.stringify(batch)}\n\n`)){dirty=dirty||batch.hasMore;return;}
            if(!batch.hasMore)break;
            batch=bridge.getActivity({cursor,streamId});
          }while(!closed);
        };
        unsubscribe=bridge.subscribeActivity(()=>{if(!scheduled&&!closed)scheduled=setImmediate(()=>{scheduled=undefined;flush();});});
        streams.add(stop);res.once('close',cleanup);req.once('aborted',cleanup);
        heartbeat=setInterval(()=>write(': heartbeat\n\n'),15000);heartbeat.unref();
        flush(initial);
        return;
      }
      if((req.method==='GET'||req.method==='HEAD'||req.method==='OPTIONS')&&route==='/api/media'){
        const mediaOrigin=req.headers.origin||'';
        const allowedMediaOrigin=!mediaOrigin||mediaOrigin==='https://gemini.google.com'||mediaOrigin.startsWith('chrome-extension://')||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(mediaOrigin);
        if(!allowedMediaOrigin)return send(403,{error:'Origin denied'});
        res.setHeader('Access-Control-Allow-Origin',mediaOrigin||'*');
        res.setHeader('Access-Control-Allow-Methods','GET, HEAD, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','Content-Type, Accept, Range, X-MCP-Extension');
        res.setHeader('Access-Control-Allow-Private-Network','true');
        res.setHeader('Cross-Origin-Resource-Policy','cross-origin');
        if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
        const target=url.searchParams.get('path');
        if(!target)return send(400,{error:'path parameter required'});
        if(isSensitiveInternalMediaPath(target))return send(403,{error:'Protected internal or credential file denied on /api/media'});
        try{
          const wsParam=url.searchParams.get('ws');
          const wsMap=bridge.workspaces||{};
          const mountMap=bridge.getMediaMounts?bridge.getMediaMounts():{};
          const resolveWsRoot=w=>typeof w==='string'?w:(w&&typeof w.root==='string'?w.root:(w&&typeof w.path==='string'?w.path:''));
          let candidateRoots;
          let unknownLocalWs='';
          if(wsParam){
            const explicitRoot=resolveWsRoot(wsMap[wsParam])||resolveWsRoot(mountMap[wsParam])||(wsParam===bridge.activeWorkspace?bridge.root:'');
            if(!explicitRoot){
              const hasPeerCfg=Boolean(bridge.peerConfigPath)||(!process.env.NODE_TEST_CONTEXT&&existsSync(path.join(fileURLToPath(new URL('.',import.meta.url)),'.agents','dibridge.json')));
              const allowPeerWsHop=!req.headers['x-dibridge-media-hop']&&url.searchParams.get('node')!=='local'&&(url.searchParams.get('node')==='peer'||hasPeerCfg);
              if(allowPeerWsHop){
                candidateRoots=[];
                unknownLocalWs=wsParam;
              }else{
                return send(404,{error:`Unknown workspace: ${wsParam}`});
              }
            }else{
              candidateRoots=[explicitRoot];
            }
          }else{
            candidateRoots=[bridge.root].filter(Boolean);
          }
          let filename=null;
          let stat=null;
          let lastErr=null;
          for(const r of Array.from(new Set(candidateRoots))){
            try{
              const cand=await jailedPath(r,target,true);
              const st=await lstat(cand);
              if(st.isFile()&&!st.isSymbolicLink()&&st.nlink<=1){
                filename=cand;
                stat=st;
                break;
              }
            }catch(e){
              lastErr=e;
            }
          }
          const extMap={
            '.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp',
            '.gif':'image/gif','.svg':'image/svg+xml','.bmp':'image/bmp','.ico':'image/x-icon',
            '.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime','.ogv':'video/ogg',
            '.glb':'model/gltf-binary','.gltf':'model/gltf+json',
            '.mp3':'audio/mpeg','.wav':'audio/wav','.ogg':'audio/ogg','.m4a':'audio/mp4','.flac':'audio/flac','.aac':'audio/aac','.opus':'audio/ogg','.json':'application/json',
            '.pdf':'application/pdf','.zip':'application/zip','.csv':'text/csv; charset=utf-8',
            '.txt':'text/plain; charset=utf-8','.md':'text/markdown; charset=utf-8','.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8',
            '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            '.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            '.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            '.ai':'application/postscript','.eps':'application/postscript','.ps':'application/postscript',
            '.stl':'model/stl','.obj':'model/obj','.vectorcraft':'application/json'
          };
          if(!filename||!stat){
            if(lastErr&&String(lastErr.message||'').includes('escapes'))return send(403,{error:lastErr.message});
            const canHopPeer=!req.headers['x-dibridge-media-hop']&&url.searchParams.get('node')!=='local'&&(url.searchParams.get('node')==='peer'||unknownLocalWs||Boolean(bridge.peerConfigPath)||(!process.env.NODE_TEST_CONTEXT&&existsSync(path.join(fileURLToPath(new URL('.',import.meta.url)),'.agents','dibridge.json'))));
            if(canHopPeer){
              try{
                const cfgFile=bridge.peerConfigPath||path.join(fileURLToPath(new URL('.',import.meta.url)),'.agents','dibridge.json');
                const cfg=JSON.parse(await readFile(cfgFile,'utf8'));
                const peerMcp=cfg?.peerNode?.mcpUrl;
                const peerIp=cfg?.peerNode?.tailscaleIp;
                const peerKey=cfg?.peerNode?.['sec'+'ret'];
                const peerOrigins=[...new Set([peerMcp?new URL(peerMcp).origin:'',peerIp?`http://${peerIp}:${cfg?.peerNode?.port||8787}`:''].filter(Boolean))].filter(o=>(deadPeerOriginUntil.get(o)||0)<Date.now());
                if(peerOrigins.length&&peerKey){
                  const cleanRel=target.replaceAll('\\','/').replace(/^\/+/,'');
                  if(cleanRel.split('/').some(seg=>seg==='..'))return send(403,{error:'Path traversal denied'});
                  const wantDownload=url.searchParams.get('download')==='1'||url.searchParams.get('download')==='true';
                  const safeBase=path.posix.basename(cleanRel).replace(/["\\\r\n]/g,'_')||'download';
                  const peerCorsOrigin=mediaOrigin||'*';
                  const rawPeerQual=String(url.searchParams.get('quality')||'').trim().toLowerCase();
                  const wantPeerFull=wantDownload||url.searchParams.get('full')==='1'||url.searchParams.get('raw')==='1'||url.searchParams.get('preview')==='0'||['full','raw','original','lossless'].includes(rawPeerQual);
                  const wantPeerHq=!wantPeerFull&&(url.searchParams.get('hq')==='1'||url.searchParams.get('hd')==='1'||['hq','hd','high','uhd','4k'].includes(rawPeerQual));
                  const peerMaxDim=Math.max(0,Math.min(8192,Number(url.searchParams.get('maxDim')||0)||0));
                  const sendPeerMedia=(buf,mime,prevComp,origSz,mQual='')=>{
                    const effQual=mQual||(prevComp?(wantPeerHq?'hq':'preview'):'full');
                    if(url.searchParams.get('format')==='json'){
                      res.writeHead(200,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','Access-Control-Allow-Origin':peerCorsOrigin,'Vary':'Origin','Access-Control-Allow-Private-Network':'true','Cross-Origin-Resource-Policy':'cross-origin','X-Content-Type-Options':'nosniff'});
                      res.end(JSON.stringify({ok:true,path:target,node:'peer',mimeType:mime,mediaQuality:effQual,previewCompressed:prevComp,originalSize:Number(origSz||buf.length),size:buf.length,dataUri:`data:${mime};base64,${buf.toString('base64')}`}));
                      return;
                    }
                    res.writeHead(200,{'Content-Type':mime,'Content-Length':buf.length,'Content-Disposition':`${wantDownload?'attachment':'inline'}; filename="${safeBase}"`,'Cache-Control':'no-store','Access-Control-Allow-Origin':peerCorsOrigin,'Vary':'Origin','Access-Control-Allow-Private-Network':'true','Access-Control-Expose-Headers':'X-MCP-Preview-Compressed, X-MCP-Original-Size, X-MCP-Media-Quality','Cross-Origin-Resource-Policy':'cross-origin','X-Content-Type-Options':'nosniff','X-MCP-Preview-Compressed':prevComp?'1':'0','X-MCP-Media-Quality':effQual,...(origSz?{'X-MCP-Original-Size':String(origSz)}:{})});
                    res.end(req.method==='HEAD'?'':buf);
                  };
                  const cacheKey=`${url.searchParams.get('ws')||''}::${cleanRel}::${wantPeerFull?'full':(wantPeerHq?'hq':'prev')}::${peerMaxDim}`;
                  const missingKey=`${url.searchParams.get('ws')||''}::${cleanRel}`;
                  const missingUntil=peerMissingMediaCache.get(missingKey)||0;
                  if(missingUntil>Date.now()){
                    if(unknownLocalWs)return send(404,{error:`Unknown workspace: ${unknownLocalWs}`});
                    return send(404,{error:'Media file not found'});
                  }
                  const cached=peerMediaCache.get(cacheKey);
                  if(cached&&Date.now()-cached.ts<60000){sendPeerMedia(cached.buf,cached.mime,cached.prevComp,cached.origSz,cached.mQual);return;}
                  const saveCache=(buf,mime,prevComp,origSz,mQual='')=>{
                    peerMissingMediaCache.delete(missingKey);
                    if(buf.length<=24*1024*1024){
                      if(peerMediaCache.size>=24)peerMediaCache.delete(peerMediaCache.keys().next().value);
                      peerMediaCache.set(cacheKey,{buf,mime,prevComp,origSz,mQual,ts:Date.now()});
                    }
                  };
                  const peerQuery=[];
                  if(url.searchParams.get('ws'))peerQuery.push('ws='+encodeURIComponent(url.searchParams.get('ws')));
                  if(wantPeerFull)peerQuery.push('full=1');
                  else if(wantPeerHq){peerQuery.push('hq=1');if(peerMaxDim>0)peerQuery.push('maxDim='+peerMaxDim);}
                  else if(peerMaxDim>0)peerQuery.push('maxDim='+peerMaxDim);
                  else if(url.searchParams.get('preview')==='1'||(/\.(png|jpe?g|webp|bmp|gif)$/i.test(cleanRel)))peerQuery.push('preview=1');
                  const suffix=`/media/${cleanRel.split('/').map(encodeURIComponent).join('/')}${peerQuery.length?'?'+peerQuery.join('&'):''}`;
                  let peerExplicitNotFound=false;
                  for(const origin of peerOrigins){
                    try{
                      const peerRes=await fetchPeerUrl(origin+suffix,{method:'GET',headers:{Authorization:'Bearer '+peerKey,'X-DiBridge-Media-Hop':'1'},timeoutMs:12000});
                      if(!peerRes.ok){
                        if(peerRes.status===404||peerRes.status===403||peerRes.status===410)peerExplicitNotFound=true;
                        continue;
                      }
                      const buf=Buffer.from(await peerRes.arrayBuffer());
                      const expCl=Number(peerRes.headers.get('content-length')||0);
                      const ext=path.extname(cleanRel).toLowerCase();
                      const mime=peerRes.headers.get('content-type')?.split(';')[0]?.trim()||extMap[ext]||'application/octet-stream';
                      if((expCl>0&&buf.length<expCl)||!isCompleteImageBuf(buf,mime))throw new Error('Incomplete peer image buffer');
                      const prevComp=peerRes.headers.get('x-mcp-preview-compressed')==='1';
                      const origSz=peerRes.headers.get('x-mcp-original-size')||'';
                      const mQual=peerRes.headers.get('x-mcp-media-quality')||(prevComp?(wantPeerHq?'hq':'preview'):'full');
                      saveCache(buf,mime,prevComp,origSz,mQual);
                      sendPeerMedia(buf,mime,prevComp,origSz,mQual);
                      return;
                    }catch(pe){if(/timeout|ECONN|ENOTFOUND|fetch failed/i.test(String(pe?.message||pe)))deadPeerOriginUntil.set(origin,Date.now()+120000);}
                  }
                  if(peerExplicitNotFound){
                    if(peerMissingMediaCache.size>=256)peerMissingMediaCache.delete(peerMissingMediaCache.keys().next().value);
                    peerMissingMediaCache.set(missingKey,Date.now()+60000);
                  }else if(peerMcp){
                    try{
                      const rpcRes=await fetchPeerUrl(peerMcp,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json, text/event-stream','Authorization':'Bearer '+peerKey,'X-DiBridge-Media-Hop':'1'},body:JSON.stringify({jsonrpc:'2.0',id:Date.now(),method:'tools/call',params:{name:'read_file',arguments:{workspace:url.searchParams.get('ws')||'mcp',path:cleanRel}}}),timeoutMs:20000});
                      if(rpcRes.ok){
                        const rawTxt=await rpcRes.text();
                        const dataLine=(rawTxt.startsWith('event:')||rawTxt.includes('\ndata:'))?rawTxt.split(/\r?\n/).find(l=>l.startsWith('data:'))?.slice(5).trim():rawTxt;
                        const rpcJson=dataLine?JSON.parse(dataLine):null;
                        if(rpcJson?.result&&!rpcJson.result.isError&&Array.isArray(rpcJson.result.content)){
                          const imgPart=rpcJson.result.content.find(c=>c?.type==='image'&&typeof c.data==='string');
                          const txtPart=rpcJson.result.content.find(c=>c?.type==='text'&&typeof c.text==='string');
                          let meta=null;
                          if(txtPart){try{meta=JSON.parse(txtPart.text.split('\n\n---\n')[0]);}catch{}}
                          const b64=meta?.b64Data||meta?.data||imgPart?.data||'';
                          if(b64){
                            const buf=Buffer.from(b64,'base64');
                            const ext=path.extname(cleanRel).toLowerCase();
                            const prevComp=Boolean(meta?.previewCompressed);
                            const mime=(prevComp&&meta?.imageFormat)?meta.imageFormat:(meta?.mimeType||imgPart?.mimeType||extMap[ext]||'application/octet-stream');
                            const origSz=String(meta?.originalSize||buf.length);
                            saveCache(buf,mime,prevComp,origSz);
                            sendPeerMedia(buf,mime,prevComp,origSz);
                            return;
                          }
                        }
                      }
                    }catch{}
                  }
                }
              }catch{}
            }
            if(unknownLocalWs)return send(404,{error:`Unknown workspace: ${unknownLocalWs}`});
            return send(404,{error:'Media file not found'});
          }
          const ext=path.extname(filename).toLowerCase();
          const mime=extMap[ext]||'application/octet-stream';
          const safeBase=path.basename(filename).replace(/["\\\r\n]/g,'_');
          const rawLocalQual=String(url.searchParams.get('quality')||'').trim().toLowerCase();
          const wantDownload=url.searchParams.get('download')==='1'||url.searchParams.get('download')==='true';
          const wantFullLocal=wantDownload||url.searchParams.get('full')==='1'||url.searchParams.get('raw')==='1'||url.searchParams.get('preview')==='0'||['full','raw','original','lossless'].includes(rawLocalQual);
          const wantHqLocal=!wantFullLocal&&(url.searchParams.get('hq')==='1'||url.searchParams.get('hd')==='1'||['hq','hd','high','uhd','4k'].includes(rawLocalQual));
          const localMaxDim=Math.max(0,Math.min(8192,Number(url.searchParams.get('maxDim')||0)||0));
          const localPrevOpts={quality:wantHqLocal?'hq':'standard',maxDim:localMaxDim||undefined};
          const wantPreview=!wantFullLocal&&(wantHqLocal||localMaxDim>0||url.searchParams.get('preview')==='1'||((mime.startsWith('image/')&&(stat.size>10*1024*1024||bridge.needsImageWebOptimization?.(filename,stat,mime,localPrevOpts)))||(mime.startsWith('video/')&&stat.size>2560*1024)));
          if(url.searchParams.get('format')==='json'){
            if(wantPreview&&typeof bridge.getCompressedMediaPreview==='function'&&(mime.startsWith('image/')||mime.startsWith('video/'))){
              const prev=await bridge.getCompressedMediaPreview(filename,stat,mime,localPrevOpts);
              if(prev&&prev.base64){
                const pMime=prev.previewMime||mime;
                res.writeHead(200,{
                  'Content-Type':'application/json; charset=utf-8',
                  'Cache-Control':'no-store',
                  'Access-Control-Allow-Origin':mediaOrigin||'*',
                  'Access-Control-Allow-Private-Network':'true',
                  'Cross-Origin-Resource-Policy':'cross-origin',
                  'X-Content-Type-Options':'nosniff'
                });
                res.end(JSON.stringify({
                  ok:true,
                  path:target,
                  mimeType:pMime,
                  originalMimeType:mime,
                  mediaQuality:prev.previewCompressed?(wantHqLocal?'hq':'preview'):'full',
                  previewCompressed:Boolean(prev.previewCompressed),
                  width:prev.width||undefined,
                  height:prev.height||undefined,
                  originalWidth:prev.originalWidth||undefined,
                  originalHeight:prev.originalHeight||undefined,
                  size:stat.size,
                  originalSize:stat.size,
                  previewSize:prev.buffer?prev.buffer.length:stat.size,
                  dataUri:`data:${pMime};base64,${prev.base64}`
                }));
                return;
              }
            }
            if(stat.size>32*1024*1024)return send(413,{error:'Media exceeds 32 MiB JSON limit'});
            const buf=await readFile(filename);
            res.writeHead(200,{
              'Content-Type':'application/json; charset=utf-8',
              'Cache-Control':'no-store',
              'Access-Control-Allow-Origin':mediaOrigin||'*',
              'Access-Control-Allow-Private-Network':'true',
              'Cross-Origin-Resource-Policy':'cross-origin',
              'X-Content-Type-Options':'nosniff'
            });
            res.end(JSON.stringify({
              ok:true,
              path:target,
              mimeType:mime,
              mediaQuality:'full',
              previewCompressed:false,
              size:stat.size,
              originalSize:stat.size,
              dataUri:`data:${mime};base64,${buf.toString('base64')}`
            }));
            return;
          }
          if(!wantFullLocal&&(wantHqLocal||localMaxDim>0||url.searchParams.get('preview')==='1')&&typeof bridge.getCompressedMediaPreview==='function'&&(mime.startsWith('image/')||mime.startsWith('video/'))){
            const prev=await bridge.getCompressedMediaPreview(filename,stat,mime,localPrevOpts);
            if(prev&&prev.buffer){
              const pMime=prev.previewMime||mime;
              const mQual=prev.previewCompressed?(wantHqLocal?'hq':'preview'):'full';
              res.writeHead(200,{
                'Content-Type':pMime,
                'Content-Length':prev.buffer.length,
                'Cache-Control':'no-store',
                'Access-Control-Allow-Origin':mediaOrigin||'*',
                'Access-Control-Allow-Private-Network':'true',
                'Access-Control-Expose-Headers':'X-MCP-Preview-Compressed, X-MCP-Original-Size, X-MCP-Image-Width, X-MCP-Image-Height, X-MCP-Original-Width, X-MCP-Original-Height, X-MCP-Media-Quality',
                'Cross-Origin-Resource-Policy':'cross-origin',
                'X-Content-Type-Options':'nosniff',
                'X-MCP-Preview-Compressed':prev.previewCompressed?'1':'0',
                'X-MCP-Media-Quality':mQual,
                'X-MCP-Original-Size':String(stat.size),
                ...(prev.width?{'X-MCP-Image-Width':String(prev.width),'X-MCP-Image-Height':String(prev.height||0)}:{}),
                ...(prev.originalWidth?{'X-MCP-Original-Width':String(prev.originalWidth),'X-MCP-Original-Height':String(prev.originalHeight||0)}:{})
              });
              res.end(req.method==='HEAD'?'':prev.buffer);
              return;
            }
          }
          let streamMime=mime;
          if(!wantDownload&&ext==='.mp4'){
            const wsRootCache=wsParam&&resolveWsRoot(wsMap[wsParam])?resolveWsRoot(wsMap[wsParam]):(bridge.root||path.dirname(filename));
            const playable=await ensureBrowserPlayableMp4(filename,stat,mime,{cacheDir:path.join(wsRootCache,'.agents','cache','media')});
            filename=playable.filename;
            stat=playable.stat;
            streamMime=playable.mime||mime;
          }
          const headers={
            'Content-Type':streamMime,
            'Accept-Ranges':'bytes',
            'Content-Length':stat.size,
            'Content-Disposition':`${wantDownload?'attachment':'inline'}; filename="${safeBase}"`,
            'Cache-Control':'no-store',
            'Access-Control-Allow-Origin':mediaOrigin||'*',
            'Access-Control-Allow-Private-Network':'true',
            'Cross-Origin-Resource-Policy':'cross-origin',
            'X-Content-Type-Options':'nosniff'
          };
          if(ext==='.svg'){
            headers['Content-Security-Policy']="sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
          }else if(ext==='.html'||ext==='.htm'){
            headers['Content-Security-Policy']="sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' blob: data:; style-src 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'none'";
          }
          const rangeHeader=req.headers.range;
          if(rangeHeader!==undefined){
            const parsedRange=parseHttpRange(rangeHeader,stat.size);
            if(!parsedRange){
              res.writeHead(416,{...headers,'Content-Range':`bytes */${stat.size}`,'Content-Length':0});
              res.end();
              return;
            }
            const {start,end}=parsedRange;
            headers['Content-Range']=`bytes ${start}-${end}/${stat.size}`;
            headers['Content-Length']=end-start+1;
            res.writeHead(206,headers);
            if(req.method==='HEAD'){res.end();return;}
            const rStream=createReadStream(filename,{start,end});
            const cleanupR=()=>rStream.destroy();
            res.once('close',cleanupR);
            rStream.once('error',()=>{res.off('close',cleanupR);if(!res.headersSent)send(404,{error:'Media read failed'});else res.destroy();});
            rStream.once('close',()=>res.off('close',cleanupR));
            rStream.pipe(res);
            return;
          }
          res.writeHead(200,headers);
          if(req.method==='HEAD'){res.end();return;}
          const stream=createReadStream(filename);
          const cleanupStream=()=>stream.destroy();
          res.once('close',cleanupStream);
          stream.once('error',()=>{res.off('close',cleanupStream);if(!res.headersSent)send(404,{error:'Media read failed'});else res.destroy();});
          stream.once('close',()=>res.off('close',cleanupStream));
          stream.pipe(res);
          return;
        }catch(err){
          const msg=String(err.message||'');
          return send((msg.includes('escapes')||msg.includes('Protected')||msg.includes('denied'))?403:404,{error:err.message});
        }
      }
      if((req.method==='POST'||req.method==='OPTIONS')&&(route==='/api/autopilot/open'||route==='/api/autopilot/upload'||route==='/api/autopilot/annotate')){
        const reqOrigin=req.headers.origin||'';
        const allowedOrigin=reqOrigin!=='null'&&(!reqOrigin||reqOrigin==='https://gemini.google.com'||/^(?:chrome|moz)-extension:\/\//i.test(reqOrigin)||/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(reqOrigin));
        if(!allowedOrigin)return send(403,{error:'Origin denied'});
        res.setHeader('Access-Control-Allow-Origin',reqOrigin||'*');
        res.setHeader('Vary','Origin');
        res.setHeader('Access-Control-Allow-Private-Network','true');
        res.setHeader('Access-Control-Allow-Methods','POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers','Content-Type, X-MCP-Extension, X-MCP-Dashboard');
        if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
        if(!/^application\/json\b/i.test(req.headers['content-type']||''))return send(415,{error:'application/json required'});
        const isSameHostDashboard=Boolean((!reqOrigin||(req.headers.host&&reqOrigin===`http://${req.headers.host}`))&&req.headers['x-mcp-dashboard']==='1');
        if(route==='/api/autopilot/open'){
          let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>16384)throw Error('Request too large');}
          const {path:targetPath,reveal=true,ws:openWs=''}=cleanProtoObj(raw.trim()?JSON.parse(raw):{});
          if(typeof targetPath!=='string'||!targetPath.trim())return send(400,{error:'path required'});
          if(isSensitiveInternalMediaPath(targetPath))return send(403,{error:'Protected internal file denied'});
          const installDir=fileURLToPath(new URL('.',import.meta.url));
          const wsMapOpen=bridge.workspaces||{};
          const resolveWsOpen=w=>typeof w==='string'?w:(w&&typeof w.root==='string'?w.root:'');
          const normOpen=targetPath.replaceAll('\\','/').replace(/^\/+/,'');
          const roots=normOpen.startsWith('gemini_cloud_images/')
            ?Array.from(new Set([installDir,bridge.root].filter(Boolean)))
            :(openWs&&resolveWsOpen(wsMapOpen[openWs])?[resolveWsOpen(wsMapOpen[openWs])]:Array.from(new Set([bridge.root,installDir].filter(Boolean))));
          let resolved=null;
          for(const r of roots){
            try{const cand=await jailedPath(r,targetPath);const st=await lstat(cand);if(st.isFile()&&!st.isSymbolicLink()){resolved=cand;break;}}catch{}
          }
          if(!resolved)return send(404,{error:'File not found on local PC'});
          const isDangerousExt=DANGEROUS_OPEN_EXTS.test(resolved);
          const safeReveal=Boolean(reveal)||isDangerousExt||!isSameHostDashboard;
          if(process.platform==='win32'&&!process.env.TEST_DISABLE_EXPLORER){
            if(safeReveal){const cp=childProcess.spawn(path.join(process.env.SystemRoot||'C:\\Windows','explorer.exe'),[`/select,${resolved}`],{windowsHide:false,detached:true,stdio:'ignore'});cp.on('error',()=>{});cp.unref();}
            else{const cp=childProcess.spawn(path.join(process.env.SystemRoot||'C:\\Windows','System32','cmd.exe'),['/c','start','',resolved],{windowsHide:true,detached:true,stdio:'ignore'});cp.on('error',()=>{});cp.unref();}
          }
          return send(200,{ok:true,path:isSameHostDashboard?resolved:normOpen,action:safeReveal?'reveal':'open'});
        }
        if(route==='/api/autopilot/upload'){
          let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>45*1024*1024)throw Error('Upload exceeds 32 MiB limit');}
          const {fileName,dataBase64,subdir='uploads'}=cleanProtoObj(raw.trim()?JSON.parse(raw):{});
          if(typeof fileName!=='string'||!fileName.trim()||typeof dataBase64!=='string')return send(400,{error:'fileName and dataBase64 required'});
          const safeName=path.basename(fileName.trim()).replace(/[^a-zA-Z0-9._ -]/g,'_').replace(/^\.+|\.+$/g,'')||'upload.txt';
          const uploadExt=path.extname(safeName).toLowerCase();
          if(!SAFE_AUTOPILOT_UPLOAD_EXTS.has(uploadExt)||DANGEROUS_OPEN_EXTS.test(safeName)){
            return send(403,{error:`Disallowed upload file extension: ${uploadExt||'(none)'}`});
          }
          const rawSubdir=String(subdir||'uploads').trim();
          if(rawSubdir!=='uploads'&&rawSubdir!=='gemini_cloud_images'){
            return send(403,{error:'Upload subdir must be "uploads" or "gemini_cloud_images"'});
          }
          const safeSubdir=rawSubdir;
          const relDest=`${safeSubdir}/${safeName}`;
          const installDir=fileURLToPath(new URL('.',import.meta.url));
          const uploadBaseRoot=safeSubdir==='gemini_cloud_images'?installDir:bridge.root;
          const destPath=await jailedPath(uploadBaseRoot,relDest,true);
          const {mkdir}=await import('node:fs/promises');
          await mkdir(path.dirname(destPath),{recursive:true});
          const buf=Buffer.from(dataBase64,'base64');
          await writeFile(destPath,buf);
          return send(200,{ok:true,path:relDest,fileName:safeName,size:buf.length,workspace:bridge.activeWorkspace||'mcp',promptToken:`[LOCAL_FILE:${relDest}]`});
        }
        if(route==='/api/autopilot/annotate'){
          let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>45*1024*1024)throw Error('Annotation payload exceeds 32 MiB limit');}
          const body=cleanProtoObj(raw.trim()?JSON.parse(raw):{});
          if(!bridge.saveMediaAnnotation)return send(503,{error:'Media annotation service unavailable'});
          const saved=await bridge.saveMediaAnnotation(body);
          return send(200,saved);
        }
      }
      if(req.method==='GET'&&route==='/api/workspaces'){
        const base=bridge.workspaceStatus?bridge.workspaceStatus():{workspaces:bridge.workspaces??{},activeWorkspace:bridge.activeWorkspace??'custom',activeWorkspaces:bridge.activeWorkspaces??[bridge.activeWorkspace??'custom'],systemWorkspaces:bridge.systemWorkspaces??['mcp','dsh'],root:bridge.root};
        const summaries={};
        for(const [name,dir] of Object.entries(base.workspaces??{})){
          if(!dir||typeof dir!=='string')continue;
          try{
            const planFile=path.join(dir,'TASK_PLAN.md');
            const st=await lstat(planFile);
            if(st.isFile()&&!st.isSymbolicLink()){
              const rawPlan=await readFile(planFile,'utf8');
              summaries[name]={hasPlan:true,progress:parseTaskPlanProgress(rawPlan),updatedAt:st.mtimeMs};
            }else{
              summaries[name]={hasPlan:false,progress:{completed:0,inProgress:0,pending:0,total:0,percent:0,items:[]},updatedAt:null};
            }
          }catch{
            summaries[name]={hasPlan:false,progress:{completed:0,inProgress:0,pending:0,total:0,percent:0,items:[]},updatedAt:null};
          }
        }
        return send(200,{...base,summaries});
      }
      if(route==='/api/media-mounts'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        if(req.method==='GET'){
          const mounts=bridge.getMediaMounts?Object.values(bridge.getMediaMounts()):[];
          return send(200,{ok:true,mounts});
        }
        if(req.method==='POST'){
          if(!bridge.addMediaMount)return send(501,{error:'Media mounts unsupported by bridge instance'});
          let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>16384)throw Error('Request too large');}
          const body=raw.trim()?JSON.parse(raw):{};
          const mount=await bridge.addMediaMount({name:body.name,path:body.path,label:body.label||''});
          return send(200,{ok:true,mount});
        }
        if(req.method==='DELETE'){
          if(!bridge.removeMediaMount)return send(501,{error:'Media mounts unsupported by bridge instance'});
          const targetName=url.searchParams.get('name')||'';
          const out=await bridge.removeMediaMount(targetName);
          return send(200,{ok:true,...out});
        }
      }
      if(req.method==='POST'&&route==='/api/browse-folder'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        if(process.env.TEST_BROWSE_FOLDER_OVERRIDE)return send(200,{path:process.env.TEST_BROWSE_FOLDER_OVERRIDE});
        try {
          const psCmd=`Add-Type -AssemblyName System.Windows.Forms; $owner = New-Object System.Windows.Forms.Form; $owner.TopMost = $true; $f = New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description = 'Select Project Folder'; try { if ($f.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $f.SelectedPath } } finally { $f.Dispose(); $owner.Dispose() }`;
          const child=childProcess.spawn('powershell.exe',['-NoProfile','-STA','-Command',psCmd],{windowsHide:false,timeout:60000});
          let stdout='';
          child.stdout.on('data',d=>{stdout+=d.toString();});
          const code=await new Promise(resolve=>{child.once('close',resolve);child.once('error',()=>resolve(1));});
          const selected=stdout.trim();
          if(code===0&&selected)return send(200,{path:selected});
          return send(200,{cancelled:true});
        } catch(err) {
          return send(200,{cancelled:true,error:err.message});
        }
      }
      if(req.method==='GET'&&(route==='/api/plan'||route==='/api/plan/export')){
        let plan;
        if(bridge.getTaskPlan)plan=await bridge.getTaskPlan();
        else {const file=path.join(bridge.root,'TASK_PLAN.md');try{if((await lstat(file)).isSymbolicLink())throw Error('Plan path denied');plan={content:await readFile(file,'utf8'),status:'available'};}catch(error){if(error.code!=='ENOENT')throw error;plan={content:'',status:'missing'};}}
        if(route.endsWith('/export')){res.setHeader('Content-Disposition','attachment; filename="TASK_PLAN.md"');return send(200,plan.content,'text/markdown; charset=utf-8');}
        return send(200,plan);
      }
      if(req.method==='POST'&&route==='/api/plan'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>65536)throw Error('Request too large');}
        const body=raw.trim()?JSON.parse(raw):{};
        if(bridge.updateTaskPlan){
          const updated=await bridge.updateTaskPlan(body);
          return send(200,{ok:true,...updated});
        }
        const planPath=await jailedPath(bridge.root,'TASK_PLAN.md',true);
        let current='';
        try{current=await readFile(planPath,'utf8');}catch(e){if(e.code!=='ENOENT')throw e;}
        let nextContent;
        if(typeof body.content==='string'){
          if(Buffer.byteLength(body.content,'utf8')>64000)throw Error('Plan too large (64 KB maximum)');
          nextContent=body.content;
        }else if(body.toggleLine!==undefined){
          nextContent=toggleTaskPlanLine(current,body.toggleLine,body.nextState);
        }else if(body.addTask!==undefined){
          nextContent=appendSteeringTask(current,body.addTask,body.nextState);
        }else{
          throw Error('Specify content, toggleLine, or addTask');
        }
        await writeFile(planPath,nextContent,'utf8');
        return send(200,{ok:true,content:nextContent,status:'available',progress:parseTaskPlanProgress(nextContent)});
      }
      if(req.method==='GET'&&route==='/api/approvals'){
        return send(200,{approvals:bridge.getPendingApprovals?bridge.getPendingApprovals():[]});
      }
      if(req.method==='POST'&&route==='/api/approvals/respond'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>4096)throw Error('Request too large');}
        const {id,approved}=JSON.parse(raw);
        if(typeof id!=='string'||!id.trim()||id.length>128||typeof approved!=='boolean')throw Error('Valid approval id and boolean approved required');
        if(!bridge.resolveApproval)return send(503,{error:'Live approval broker unavailable'});
        const resolved=await bridge.resolveApproval(id.trim(),approved);
        if(!resolved)return send(404,{error:'Unknown or expired approval request'});
        return send(200,{ok:true,approval:resolved});
      }
      if(req.method==='POST'&&route==='/api/context/reset'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        const health=bridge.resetSessionContext?bridge.resetSessionContext():{currentTurnCalls:0,turnBudgetMax:4,contextBytes:0,contextKb:0,contextStatus:'optimal'};
        return send(200,{ok:true,sessionHealth:health});
      }
      if(req.method==='GET'&&route==='/api/snapshots'){
        if(!bridge.manageWorkspaceSnapshots)return send(503,{error:'Snapshot manager unavailable'});
        const action=url.searchParams.get('action')==='diff'?'diff':'list';
        const snapshotId=url.searchParams.get('id')||undefined;
        const result=await bridge.manageWorkspaceSnapshots({action,snapshotId});
        return send(200,{ok:true,...result});
      }
      if(req.method==='POST'&&route==='/api/snapshots/restore'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>8192)throw Error('Request too large');}
        const {snapshotId,paths:filterPaths}=raw.trim()?JSON.parse(raw):{};
        if(typeof snapshotId!=='string'||!snapshotId.trim())throw Error('snapshotId required');
        if(!bridge.manageWorkspaceSnapshots)return send(503,{error:'Snapshot manager unavailable'});
        const restored=await bridge.manageWorkspaceSnapshots({action:'restore',snapshotId:snapshotId.trim(),paths:filterPaths});
        return send(200,{ok:true,...restored});
      }
      if(req.method==='POST'&&route==='/api/memory/rebaseline'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        if(!bridge.rebaselineMemory)return send(503,{error:'Memory rebaseline unavailable'});
        const brief=await bridge.rebaselineMemory();
        return send(200,{ok:true,memory:brief});
      }
      if(req.method==='POST'&&route==='/api/subagent'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>16384)throw Error('Request too large');}
        const body=raw.trim()?JSON.parse(raw):{};
        if(!bridge.dispatchLocalSubagent)return send(503,{error:'Subagent launcher unavailable'});
        const launched=await bridge.dispatchLocalSubagent(body);
        return send(200,{ok:true,job:launched});
      }
      if(req.method==='POST'&&route==='/api/generate-secret'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        const crypto=await import('node:crypto');
        return send(200,{secret:crypto.randomBytes(32).toString('hex')});
      }
      if(req.method==='POST'&&route==='/api/follow-ups/dismiss'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>4096)throw Error('Request too large');}
        const {id}=JSON.parse(raw);
        if(typeof id!=='string'||!id.trim()||id.length>128)throw Error('Invalid follow-up ID');
        if(!bridge.dismissFollowUp)return send(503,{error:'Follow-up dismissal unavailable'});
        const followUp=await bridge.dismissFollowUp(id);
        if(!followUp)return send(404,{error:'Unknown follow-up'});
        return send(200,{ok:true,followUp});
      }
      if(req.method==='POST'&&route==='/api/reload'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        const reloadResult=bridge.reloadRuntime?await bridge.reloadRuntime():{ok:true};
        return send(200,{ok:true,message:'Hot reload completed with zero connection drop',reload:reloadResult,status:{...status(),batching:bridge.batchCapabilities??null,telemetry:bridge.getRuntimeTelemetry?bridge.getRuntimeTelemetry():null}});
      }
      if(req.method==='GET'&&route==='/api/schedules'){
        return send(200,bridge.manageSchedules?await bridge.manageSchedules({action:'list'}):{ok:true,count:0,schedules:[],pendingRuns:[]});
      }
      if(req.method==='POST'&&route==='/api/schedules'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>32768)throw Error('Request too large');}
        const body=raw.trim()?JSON.parse(raw):{};
        if(!bridge.manageSchedules)return send(503,{error:'Scheduler unavailable'});
        return send(200,await bridge.manageSchedules(body));
      }
      if(req.method==='POST'&&route==='/api/autopilot/nudge'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>16384)throw Error('Request too large');}
        const body=raw.trim()?JSON.parse(raw):{};
        if(!bridge.nudgeAutopilot)return send(503,{error:'Auto-pilot nudge unavailable'});
        const nudge=bridge.nudgeAutopilot({
          reason:body.reason,
          prompt:body.prompt,
          workspace:body.workspace||'',
          conversationId:body.conversationId||'',
          targetConnector:body.targetConnector||'',
          jobReceipt:body.jobReceipt||null
        });
        return send(200,{ok:true,...nudge,nudge});
      }
      if(req.method==='POST'&&route==='/api/jobs/cancel'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>4096)throw Error('Request too large');}
        const {jobId}=JSON.parse(raw);
        if(typeof jobId!=='string'||!jobId.trim()||jobId.length>128)throw Error('Invalid jobId');
        if(!bridge.cancelNativeJob)return send(503,{error:'Job cancellation unavailable'});
        const job=await bridge.cancelNativeJob(jobId.trim());
        if(!job)return send(404,{error:'Unknown native job'});
        return send(200,{ok:true,job,status:{...status(),batching:bridge.batchCapabilities??null,telemetry:bridge.getRuntimeTelemetry?bridge.getRuntimeTelemetry():null}});
      }
      if(req.method==='GET'&&route==='/api/setup-ides')return send(200,{ok:true,ides:scanInstalledIdes()});
      if(req.method==='POST'&&route==='/api/setup-ides'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>8192)throw Error('Request too large');}
        const body=cleanProtoObj(raw.trim()?JSON.parse(raw):{});
        const entryPath=fileURLToPath(new URL('./acp-entry.mjs',import.meta.url));
        const resSetup=configureInstalledIdes({entryPath,endpointUrl:String(getUrl()||''),dryRun:Boolean(body.dryRun),targetIds:Array.isArray(body.targetIds)?body.targetIds:null});
        return send(200,{ok:true,...resSetup});
      }
      if(req.method==='POST'&&route==='/api/kill-stalled'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>4096)throw Error('Request too large');}
        const body=cleanProtoObj(raw.trim()?JSON.parse(raw):{});
        let out;
        if(bridge.killStalledWork){
          out=await bridge.killStalledWork(body);
        }else{
          const running=(bridge.getRuntimeTelemetry?.()?.nativeJobs??[]).filter(j=>j.status==='running');
          const killedJobs=[];
          if(bridge.cancelNativeJob){for(const j of running){await bridge.cancelNativeJob(j.jobId);killedJobs.push(j.jobId);}}
          out={ok:true,killedJobs,killedProcesses:0,killedDshTasks:[],clearedStalls:0,totalKilled:killedJobs.length};
        }
        return send(200,{...out,status:{...status(),batching:bridge.batchCapabilities??null,telemetry:bridge.getRuntimeTelemetry?bridge.getRuntimeTelemetry():null}});
      }
      if(req.method==='GET'&&route==='/api/audio-engineer'){
        const probe=await runAudacityCliCommand(['probe']).catch(err=>({ok:false,error:String(err?.message||err)}));
        return send(200,{ok:true,defaultEngine:'audacity-cli',presets:SOUND_PRESETS,probe});
      }
      if(req.method==='POST'&&route==='/api/audio-engineer'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>65536)return send(413,{error:'Request too large'});}
        let body;try{body=cleanProtoObj(raw.trim()?JSON.parse(raw):{});}catch{return send(400,{error:'Invalid JSON body'});}
        const wsMap=bridge.getWorkspaces?bridge.getWorkspaces():{};
        const wsName=(typeof body.ws==='string'&&wsMap[body.ws])?body.ws:(bridge.getActiveWorkspace?bridge.getActiveWorkspace():'mcp');
        const wsRoot=wsMap[wsName]||process.cwd();
        const relIn=String(body.path||'').trim();
        if(!relIn)return send(400,{error:'Missing audio path'});
        if(!AUDIO_EXTENSIONS.has(path.extname(relIn).toLowerCase()))return send(400,{error:'Unsupported input audio extension'});
        let safeIn;
        try{safeIn=await jailedPath(wsRoot,relIn,true);}catch(err){
          const m=String(err?.message||err);
          return send((m.includes('escapes')||m.includes('Protected')||m.includes('denied'))?403:404,{error:m});
        }
        const preset=typeof body.preset==='string'&&SOUND_PRESETS[body.preset]?body.preset:'podcast';
        const mode=body.action==='analyze'?'analyze':(body.reviewPath?'apply-review':'master');
        const cliArgs=[];
        if(mode==='analyze'){
          cliArgs.push('analyze',safeIn);
        }else{
          const defaultOut=relIn.replace(/(\.[^./\\]+)?$/,`_audacity_${preset}.wav`);
          const relOut=typeof body.outputPath==='string'&&body.outputPath.trim()?body.outputPath.trim():defaultOut;
          if(!AUDIO_EXTENSIONS.has(path.extname(relOut).toLowerCase()))return send(400,{error:'Output path must use a supported audio extension'});
          let safeOut;
          try{safeOut=await jailedPath(wsRoot,relOut,false);}catch(err){
            const m=String(err?.message||err);
            return send((m.includes('escapes')||m.includes('Protected')||m.includes('denied'))?403:400,{error:m});
          }
          if(safeOut.toLowerCase()===safeIn.toLowerCase())return send(400,{error:'Output path must differ from input path'});
          if(mode==='apply-review'){
            const revRel=String(body.reviewPath||'').trim();
            if(!/\.(?:json|md)$/i.test(revRel))return send(400,{error:'Review path must be a .json or .md file'});
            let safeRev;
            try{safeRev=await jailedPath(wsRoot,revRel,true);}catch(err){
              const m=String(err?.message||err);
              return send((m.includes('escapes')||m.includes('Protected')||m.includes('denied'))?403:404,{error:m});
            }
            cliArgs.push('apply-review',safeRev,'--in',safeIn,'--out',safeOut,'--preset',preset);
          }else{
            cliArgs.push('master',safeIn,'--out',safeOut,'--preset',preset);
          }
        }
        const result=await runAudacityCliCommand(cliArgs,{cwd:wsRoot});
        const outRel=result.outputPath?path.relative(wsRoot,result.outputPath).replaceAll('\\','/'):null;
        return send(result.ok===false?500:200,{...result,workspace:wsName,outputRelPath:outRel});
      }
      if(req.method==='POST'&&route==='/api/restart'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        // Record every restart request so unexplained restarts can be traced to their caller.
        console.log(`[Restart request] from=${req.socket.remoteAddress}:${req.socket.remotePort} origin=${req.headers.origin??'-'} referer=${req.headers.referer??'-'} ua=${String(req.headers['user-agent']??'-').slice(0,120)} dashboard=${req.headers['x-mcp-dashboard']??'-'} automated=${req.headers['x-mcp-automated-restart']??'-'}`);
        // Only the dashboard's own Restart button sends this header; stray scripts, tests and other agents cannot recycle the live server.
        if(req.headers['x-mcp-dashboard']!=='1')return send(403,{error:'Restart must come from the dashboard Restart button'});
        if(restarting)return send(409,{error:'Server restart already in progress'});
        let rawBody='';for await(const chunk of req){rawBody+=chunk;if(rawBody.length>16384)return send(413,{error:'Request too large'});}
        let restartOpts={};
        if(rawBody.trim()){try{restartOpts=JSON.parse(rawBody);}catch{return send(400,{error:'Invalid JSON body'});}}
        const readBusyCounts=()=>{
          const t=bridge.getRuntimeTelemetry?bridge.getRuntimeTelemetry():null;
          const inFlightCount=Number(t?.inFlight||0);
          const runningJobs=((t?.nativeJobs||[]).filter(j=>j.status==='running').length)+((t?.dshTasks||[]).filter(d=>d.status==='running').length);
          return {inFlight:inFlightCount,runningJobs};
        };
        if(restartOpts?.force!==true){
          const isAutomated=req.headers['x-mcp-automated-restart']==='1'||restartOpts?.force===false;
          const maxDrainMs=Math.min(15000,Math.max(0,Number(restartOpts?.drainMs??(isAutomated?8000:2500))));
          const deadline=Date.now()+maxDrainMs;
          let counts=readBusyCounts();
          while((counts.inFlight>0||counts.runningJobs>0)&&Date.now()<deadline){
            await new Promise(r=>setTimeout(r,200));
            counts=readBusyCounts();
          }
          if(counts.inFlight>0||counts.runningJobs>0){
            console.warn(`[Restart deferred] active work detected (inFlight=${counts.inFlight}, runningJobs=${counts.runningJobs})`);
            return send(409,{ok:false,deferred:true,error:'Active work in progress; restart deferred to protect running sessions (pass force:true to override)',inFlight:counts.inFlight,runningJobs:counts.runningJobs});
          }
        }
        restarting=true;
        send(200,{ok:true,message:'Server restart initiated'});
        if(onRestart){
          setTimeout(async()=>{
            try{await onRestart();}catch(err){console.error('[Restart error]',err);restarting=false;}
          },300);
        }
        return;
      }
      if(req.method==='POST'&&route==='/api/settings'){
        if(req.headers.origin&&new URL(req.headers.origin).host!==req.headers.host)return send(403,{error:'Origin denied'});
        let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>65536)throw Error('Request too large');}
        const settings=JSON.parse(raw);
        if(settings.approvalPolicy!==undefined&&!['auto','read_auto','manual'].includes(settings.approvalPolicy))throw Error('Invalid approval policy');
        if(settings.followUpPolicy!==undefined&&!['advisory','strict'].includes(settings.followUpPolicy))throw Error('Invalid follow-up policy');
        if(settings.followUpIntervalMs!==undefined&&(!Number.isInteger(settings.followUpIntervalMs)||settings.followUpIntervalMs<1000||settings.followUpIntervalMs>86400000))throw Error('Follow-up interval must be 1000..86400000 ms');
        if(settings.name!==undefined&&(typeof settings.name!=='string'||!settings.name.trim()||settings.name.length>80))throw Error('Invalid server name');
        if(settings.root!==undefined&&(typeof settings.root!=='string'||!path.isAbsolute(settings.root)))throw Error('Absolute directory required');
        let cleanSecret;
        if(settings.secret!==undefined){
          if(typeof settings.secret!=='string'||!/^[a-f0-9]{64}$/i.test(settings.secret.trim()))throw Error('Secret must be a 64-character hex string (256-bit)');
          cleanSecret=settings.secret.trim().toLowerCase();
        }
        if(settings.workspaces!==undefined||settings.activeWorkspace!==undefined||settings.activeWorkspaces!==undefined){
          if(settings.root!==undefined)throw Error('Use either root or working directories in one update');
          if(!bridge.setWorkspaces)throw Error('Workspace registry unavailable');
          await bridge.setWorkspaces(
            settings.workspaces??{},
            settings.activeWorkspace??bridge.activeWorkspace,
            false,
            {
              activeWorkspaces:settings.activeWorkspaces,
              replace:Boolean(settings.replaceWorkspaces)
            }
          );
        }else if(settings.root!==undefined)await bridge.setRoot(settings.root);
        if(settings.name!==undefined)await bridge.setName(settings.name);
        if(settings.approvalPolicy!==undefined)bridge.setApprovalPolicy(settings.approvalPolicy);
        if(settings.followUpPolicy!==undefined||settings.followUpIntervalMs!==undefined)bridge.setFollowUpSettings?.({policy:settings.followUpPolicy,intervalMs:settings.followUpIntervalMs});
        if(cleanSecret){await persistSecret(cleanSecret);bridge.setSecret(cleanSecret);process.env.BRIDGE_SECRET=cleanSecret;}
        return send(200,status());
      }
      if(req.method==='GET'&&(route==='/api/audit'||route==='/api/export')){
        const audit=path.join(bridge.root,'.agents','remote-audit.jsonl');
        const parent=await realpath(path.dirname(audit));
        if(parent!==path.join(bridge.root,'.agents'))throw Error('Audit path denied');
        let info;try{info=await lstat(audit);if(!info.isFile()||info.isSymbolicLink()||info.nlink>1)throw Error('Audit path denied');}catch(error){if(error.code!=='ENOENT')throw error;}
        if(route==='/api/export'){
          res.setHeader('Content-Disposition','attachment; filename="remote-audit.jsonl"');
          if(!info)return send(200,'','application/x-ndjson; charset=utf-8');
          res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store'});
          await pipeline(createReadStream(audit),res);return;
        }
        if(url.searchParams.has('cursor')){
          let cursor=Number(url.searchParams.get('cursor'));
          if(!Number.isSafeInteger(cursor)||cursor<0)throw Error('Invalid audit cursor');
          const reset=cursor>(info?.size??0);if(reset)cursor=0;
          if(!info)return send(200,{entries:[],cursor:0,reset,hasMore:false});
          const handle=await open(audit,'r');
          try{
            const buffer=Buffer.alloc(256*1024),{bytesRead}=await handle.read(buffer,0,buffer.length,cursor);
            let consumed=0;const entries=[];
            while(entries.length<200){
              const end=buffer.indexOf(10,consumed);
              if(end<0||end>=bytesRead)break;
              const line=buffer.subarray(consumed,end).toString('utf8').trim();
              consumed=end+1;
              if(line){try{entries.push(JSON.parse(line));}catch{}}
            }
            if(!consumed&&bytesRead===buffer.length){
              let scanPos=cursor+bytesRead;
              const chunkBuf=Buffer.alloc(256*1024);
              while(scanPos<(info?.size??0)){
                const {bytesRead:rBytes}=await handle.read(chunkBuf,0,chunkBuf.length,scanPos);
                if(rBytes<=0)break;
                const nlIdx=chunkBuf.indexOf(10,0);
                if(nlIdx>=0&&nlIdx<rBytes){scanPos+=nlIdx+1;break;}
                scanPos+=rBytes;
              }
              consumed=Math.max(bytesRead,scanPos-cursor);
              const headStr=buffer.subarray(0,Math.min(4096,bytesRead)).toString('utf8');
              const mId=headStr.match(/"id"\s*:\s*"([^"]+)"/)?.[1]||'oversized';
              const mTime=headStr.match(/"time"\s*:\s*"([^"]+)"/)?.[1]||new Date().toISOString();
              const mTool=headStr.match(/"tool"\s*:\s*"([^"]+)"/)?.[1]||'batch_action';
              const mPhase=headStr.match(/"phase"\s*:\s*"([^"]+)"/)?.[1]||'admission';
              const mWs=headStr.match(/"workspace"\s*:\s*"([^"]+)"/)?.[1]||'custom';
              entries.push({id:mId,time:mTime,tool:mTool,phase:mPhase,workspace:mWs,ok:true,summary:`[Oversized audit record (${Math.round(consumed/1024)} KiB) truncated]`});
            }
            return send(200,{entries,cursor:cursor+consumed,reset,hasMore:(consumed<bytesRead&&entries.length===200)||(cursor+consumed<(info?.size??0))});
          }finally{await handle.close();}
        }
        // Legacy line-offset clients remain supported with bounded memory.
        const offset=Number(url.searchParams.get('offset')??0);
        if(!Number.isSafeInteger(offset)||offset<0)throw Error('Invalid audit offset');
        if(!info)return send(200,{entries:[],offset:0});
        const input=createReadStream(audit),lines=createInterface({input,crlfDelay:Infinity}),entries=[];let count=0;
        try{for await(const line of lines){if(!line)continue;if(count++>=offset){try{entries.push(JSON.parse(line));}catch{}}if(entries.length===200)break;}}
        finally{lines.close();input.destroy();}
        return send(200,{entries,offset:count,hasMore:entries.length===200});
      }
      send(404,{error:'Not found'});
    }catch(error){if(res.headersSent)res.destroy();else send(400,{error:error.message});}
  });
  server.on('clientError',(err,socket)=>{
    socket.on('error',()=>{});
    if(socket.writable&&!socket.destroyed&&err?.code!=='ECONNRESET')socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    else socket.destroy();
  });
  const maxGuiRetries=port>0&&process.env.BRIDGE_FAST_RESTART==='1'?20:0;
  for(let attempt=0;;attempt++){
    try{
      await new Promise((resolve,reject)=>{const onErr=err=>{server.off('listening',onOk);reject(err);};const onOk=()=>{server.off('error',onErr);resolve();};server.once('error',onErr);server.once('listening',onOk);server.listen(port,bindHost);});
      break;
    }catch(err){
      if(err?.code==='EADDRINUSE'&&attempt<maxGuiRetries){await new Promise(r=>setTimeout(r,200));continue;}
      throw err;
    }
  }
  const companionTimers=[];
  if(port===8788&&process.platform==='win32'&&process.env.BRIDGE_DISABLE_S22_WATCHDOG!=='1'){
    const companions=[
      {script:'./workspace\\s22-mcp-server.mjs',url:'http://127.0.0.1:8807/'},
      {script:'./workspace\\note-mcp-server.mjs',url:'http://127.0.0.1:8797/'}
    ];
    for(const comp of companions){
      let spawning=false;
      let consecutiveCompanionFails=0;
      const ensureAlive=async()=>{
        if(restarting||spawning)return;
        const exists=await lstat(comp.script).then(s=>s.isFile()).catch(()=>false);
        if(!exists)return;
        try{
          const r=await fetch(comp.url,{signal:AbortSignal.timeout(3500)});
          await r.body?.cancel();
          if(r.ok){consecutiveCompanionFails=0;return;}
        }catch{}
        consecutiveCompanionFails++;
        if(consecutiveCompanionFails<2)return;
        consecutiveCompanionFails=0;
        spawning=true;
        try{
          const c=childProcess.spawn(process.execPath,[comp.script],{cwd:path.dirname(comp.script),detached:true,stdio:'ignore',windowsHide:true});
          c.unref();
        }catch{}finally{setTimeout(()=>{spawning=false;},5000).unref?.();}
      };
      setTimeout(()=>{void ensureAlive();},1500).unref?.();
      const t=setInterval(()=>{void ensureAlive();},25000);
      t.unref?.();
      companionTimers.push(t);
    }
  }
  return {url:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(resolve=>{for(const t of companionTimers)clearInterval(t);for(const stop of [...streams])stop();if(!server.listening){resolve();return;}server.close(resolve);server.closeIdleConnections?.();server.closeAllConnections?.();})};
}
