import * as childProcessNs from 'node:child_process';
import { spawn, execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { createBridge } from './bridge.mjs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import { killTree } from './dsh.mjs';
import { resolveDshSourceHome } from './src/infra/dependencies.mjs';
import {dockerReady} from './src/platform/docker-readiness.mjs';
import { startXerjDaemon, autoindexWorkspace } from './src/ide/xerj-provider.mjs';
import { startGui } from './gui-server.mjs';
import { persistUserSecret } from './src/security/approval.mjs';
import { rehydrateWatchdogs, stopAllWatchdogs } from './src/mesh/watchdog.mjs';
import {
  getQuickTunnelBackoffStatus,
  inspectTunnelOutputFor429,
  recordQuickTunnel429,
  clearQuickTunnelBackoff,
  rebindTunnelSessions
} from './src/mesh/session-hub.mjs';
import {
  loadDotEnv,
  queryUserEnvWin32,
  ensureBridgeSecret,
  ensureWorkspaceRoot,
  detectCloudflaredBin,
  openDefaultBrowser
} from './src/infra/bootstrap-env.mjs';

const REPO_ROOT = fileURLToPath(new URL('.', import.meta.url));
loadDotEnv(REPO_ROOT);

if (Array.isArray(process.argv) && process.argv.includes('--setup-ides')) {
  const { configureInstalledIdes } = await import('./src/ide/ide-mcp-setup.mjs');
  const res = configureInstalledIdes({
    entryPath: fileURLToPath(new URL('./acp-entry.mjs', import.meta.url)),
    dryRun: process.argv.includes('--dry-run')
  });
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  process.exit(0);
}
if (Array.isArray(process.argv) && !process.env.NODE_TEST_CONTEXT) {
  import('./src/security/dpapi-vault.mjs').then((m) => m.warmVaultCache()).catch(() => {});
}

const execFileAsync = (bin, args, timeoutMs = 8000) => {
  if (typeof childProcessNs.execFile !== 'function') {
    return Promise.resolve({ ok: false, stdout: '', stderr: '' });
  }
  return new Promise((resolve) => {
    childProcessNs.execFile(
      bin,
      args,
      { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, env: { ...process.env, BRIDGE_SECRET: undefined } },
      (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
      }
    );
  });
};

let tunnelProvider = (process.env.NGROK_DOMAIN && !process.env.TAILSCALE_BIN && !process.env.TUNNEL_PROVIDER)
  ? 'ngrok'
  : String(process.env.TUNNEL_PROVIDER || (process.env.NGROK_DOMAIN ? 'ngrok' : 'auto')).trim().toLowerCase();

let domain = '';
let tailscaleBin = '';
let cloudflaredBin = '';

const detectSignedInTailscale = () => {
  const bin = process.env.TAILSCALE_BIN ?? (process.platform === 'win32'
    ? path.join(process.env.ProgramFiles ?? 'C:\\Program Files', 'Tailscale', 'tailscale.exe')
    : 'tailscale');
  if (process.env.TAILSCALE_DOMAIN) {
    return { bin, domain: process.env.TAILSCALE_DOMAIN.trim() };
  }
  try {
    const out = JSON.parse(execFileSync(bin, ['status', '--json'], { encoding: 'utf8', windowsHide: true, timeout: 15000 }));
    const dns = (out.Self?.DNSName ?? '').replace(/\.$/, '');
    if (dns) return { bin, domain: dns };
  } catch {}
  if (!process.env.TAILSCALE_BIN) {
    const regDns = queryUserEnvWin32('TAILSCALE_DOMAIN');
    if (regDns && !/example\.ts\.net$/i.test(regDns)) return { bin, domain: regDns };
  }
  return { bin, domain: '' };
};

if (tunnelProvider === 'auto') {
  if (process.env.NGROK_DOMAIN) {
    tunnelProvider = 'ngrok';
  } else {
    const ts = detectSignedInTailscale();
    if (ts.domain) {
      tunnelProvider = 'tailscale';
      tailscaleBin = ts.bin;
      domain = ts.domain;
      process.env.TAILSCALE_DOMAIN = domain;
    } else {
      cloudflaredBin = detectCloudflaredBin();
      if (cloudflaredBin) {
        tunnelProvider = 'cloudflare';
      } else {
        tunnelProvider = 'local';
        domain = process.env.LOCAL_DOMAIN || '127.0.0.1';
      }
    }
  }
}

if (tunnelProvider === 'ngrok') {
  domain = (process.env.NGROK_DOMAIN || '').trim();
  if (domain && !/^([a-z0-9-]+\.)+ngrok(-free)?\.(app|dev)$/i.test(domain)) {
    throw Error('NGROK_DOMAIN must be the assigned ngrok hostname, without https:// or a path');
  }
} else if (tunnelProvider === 'cloudflare') {
  cloudflaredBin = cloudflaredBin || detectCloudflaredBin();
  if (!cloudflaredBin) {
    console.warn('[GLB] cloudflared not found in PATH; falling back to TUNNEL_PROVIDER=local (127.0.0.1).');
    tunnelProvider = 'local';
    domain = process.env.LOCAL_DOMAIN || '127.0.0.1';
  }
} else if (tunnelProvider === 'tailscale') {
  if (!domain) {
    const ts = detectSignedInTailscale();
    tailscaleBin = ts.bin;
    domain = ts.domain;
  }
  if (!domain) {
    cloudflaredBin = detectCloudflaredBin();
    if (cloudflaredBin) {
      console.warn('[GLB] Tailscale not signed in; switching automatically to Cloudflare Quick Tunnel (zero-account HTTPS).');
      tunnelProvider = 'cloudflare';
    } else {
      console.warn('[GLB] Tailscale not detected or not signed in; falling back to TUNNEL_PROVIDER=local (127.0.0.1). Install Tailscale or cloudflared for Cloud Gemini HTTPS.');
      tunnelProvider = 'local';
      domain = process.env.LOCAL_DOMAIN || '127.0.0.1';
    }
  } else {
    process.env.TAILSCALE_DOMAIN = domain;
  }
} else if (tunnelProvider === 'local' || tunnelProvider === 'none') {
  domain = process.env.LOCAL_DOMAIN || '127.0.0.1';
} else {
  throw Error(`Unsupported TUNNEL_PROVIDER: ${tunnelProvider}`);
}

if (!process.env.DSH_HOME) {
  const userDsh = queryUserEnvWin32('DSH_HOME');
  if (userDsh) process.env.DSH_HOME = userDsh;
}
ensureWorkspaceRoot(REPO_ROOT);

if (!process.env.DSH_HOME) {
  process.env.DSH_HOME = resolveDshSourceHome() ?? REPO_ROOT;
} else {
  const upgradedDsh = resolveDshSourceHome();
  if (upgradedDsh && /Deepseek[_-]harness$/i.test(process.env.DSH_HOME)) {
    process.env.DSH_HOME = upgradedDsh;
  }
}
process.env.BRIDGE_APPROVAL_POLICY ??= 'auto';
const secret = ensureBridgeSecret(REPO_ROOT);
const isFastRestart=process.env.BRIDGE_FAST_RESTART==='1';
const ready=process.env.BRIDGE_DOCKER_DISABLED==='1'?false:await dockerReady(isFastRestart?{waitMs:4000,autoStart:false}:{waitMs:15000,autoStart:true});
process.env.BRIDGE_DOCKER_DISABLED=ready?'0':'1';
if(!ready)console.error('[GLB] Docker not running — running in Host-Lite mode (workspace file/search/edit/exec tools active; container bash disabled).');
// Lazy XERJ startup: defer until the first code_search/code_def tool call arrives.
// This avoids spawning a ~1.5GB process on every cold boot and speeds up startup by ~2.5s.
let xerj = null;
let xerjStartPromise = null;
async function ensureXerjReady() {
  if (xerj) return xerj;
  if (xerjStartPromise) return xerjStartPromise;
  xerjStartPromise = startXerjDaemon().catch(() => null);
  xerj = await xerjStartPromise;
  if (!xerj?.ready) {
    console.error('XERJ unavailable; code_search/code_def will report fallback guidance.');
  } else {
    void autoindexWorkspace(bridge?.root).catch(error => console.error('Workspace indexing failed:', error.message));
  }
  return xerj;
}
// Expose lazy starter so bridge tool handlers can call it on demand
process.env._BRIDGE_XERJ_LAZY = '1';
const bridge=await createBridge({root:process.env.WORKSPACE_ROOT,secret,onXerjRequest:ensureXerjReady});
async function writeStartupStatus(status,details={}){
  const wsRoot=process.env.WORKSPACE_ROOT;
  if(!wsRoot)return;
  try{
    const dir=path.join(wsRoot,'.agents');
    await fs.mkdir(dir,{recursive:true});
    const record={status,pid:process.pid,time:new Date().toISOString(),...details};
    if(typeof record.error==='string'&&bridge?.secret)record.error=record.error.split(bridge.secret).join('[REDACTED]');
    await fs.writeFile(path.join(dir,'launcher-startup.json'),JSON.stringify(record,null,2)+'\n','utf8');
  }catch{}
}
// autoindexWorkspace is called lazily inside ensureXerjReady() on first code_search/code_def invocation
let tunnel,gui,stopping=false,tailscaleActivePort=null,keepAliveTimer,keepAliveController;async function stop(code=0, {restarting=false}={}) {
  if(stopping)return;stopping=true;
  stopAllWatchdogs();
  clearInterval(keepAliveTimer);
  keepAliveController?.abort();
  if (xerj?.spawned && xerj.child) {
    try { xerj.child.kill(); } catch {}
  }
  if(tunnelProvider==='tailscale'&&tailscaleBin&&!restarting) {
    if(process.env.TAILSCALE_RESET_ALL==='1'){
      try { execFileSync(tailscaleBin, ['funnel', 'reset'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch {}
      try { execFileSync(tailscaleBin, ['serve', 'reset'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch {}
    }else if(tailscaleActivePort){
      try { execFileSync(tailscaleBin, ['funnel', '--https=443', 'off'], { windowsHide: true, stdio: 'ignore', timeout: 5000 }); } catch {}
    }
  }
  await killTree(tunnel);await Promise.race([Promise.all([gui?.close(),bridge.close()]),new Promise(r=>setTimeout(r,3000))]);process.exitCode=code;
}
let runtimeGuardsArmed = false;
const redactLauncherErr = (val) => {
  let out = String(val?.stack || val?.message || val || '');
  if (bridge?.secret) out = out.split(bridge.secret).join('[REDACTED]');
  if (secret) out = out.split(secret).join('[REDACTED]');
  return out;
};
process.on('unhandledRejection', (reason) => {
  if (!runtimeGuardsArmed || stopping) return;
  console.error('[Launcher] Recovered unhandledRejection:', redactLauncherErr(reason));
});
process.on('uncaughtException', (err) => {
  const msg = redactLauncherErr(err);
  if (!runtimeGuardsArmed || stopping || /ERR_OUT_OF_MEMORY|FATAL ERROR/i.test(msg)) {
    console.error('[Launcher] Fatal uncaughtException:', msg);
    void stop(1);
    return;
  }
  console.error('[Launcher] Recovered uncaughtException:', msg);
});
for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>void stop());
try {
  await writeStartupStatus('starting');
  const listenPort = Number(process.env.PORT??8787);
  await bridge.listen(listenPort);
  const defaultGuiPort = process.env.PORT === '0' ? 0 : 8788;
  const onRestart = async () => {
    console.log('[Launcher] Restarting MCP server process via dashboard request...');
    await new Promise(r => setTimeout(r, 300));
    // Keep the original registry root: it stores the selected workspace across restarts.
    const restartEnv={...process.env,BRIDGE_SECRET:bridge.secret,BRIDGE_APPROVAL_POLICY:bridge.approvalPolicy};
    restartEnv.BRIDGE_SERVER_NAME=bridge.name;
    restartEnv.BRIDGE_FAST_RESTART='1';
    await writeStartupStatus('restarting',{previousPid:process.pid});
    await stop(0, {restarting:true});
    if (process.env.BRIDGE_SUPERVISED === '1') {
      const supPid = Number(process.env.BRIDGE_SUPERVISOR_PID || 0);
      let supervisorAlive = !supPid;
      if (supPid > 0) {
        try { process.kill(supPid, 0); supervisorAlive = true; } catch { supervisorAlive = false; }
      }
      if (supervisorAlive) {
        process.exit(75);
      }
    }
    delete restartEnv.BRIDGE_SUPERVISED;
    delete restartEnv.BRIDGE_SUPERVISOR_PID;
    const rootDir = fileURLToPath(new URL('.', import.meta.url));
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url)], {
      cwd: rootDir,env: restartEnv,detached: true,stdio: 'ignore',windowsHide: true
    });
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
    child.unref();
    const readyTimeoutMs=Number(process.env.BRIDGE_RESTART_READY_TIMEOUT_MS??45000);
    const statusFile=process.env.WORKSPACE_ROOT?path.join(process.env.WORKSPACE_ROOT,'.agents','launcher-startup.json'):null;
    try {
      await new Promise((resolve,reject)=>{
        let settled=false,pollTimer;
        const finish=err=>{
          if(settled)return;
          settled=true;
          clearTimeout(timer);
          clearInterval(pollTimer);
          err?reject(err):resolve();
        };
        const timer=setTimeout(()=>finish(Error('Replacement launcher readiness timed out')),readyTimeoutMs);
        child.once('error',finish);
        child.once('exit',code=>{
          if(code===0)finish();
          else finish(Error(`Replacement launcher exited with code ${code}`));
        });
        pollTimer=setInterval(async()=>{
          try{
            if(statusFile){
              const info=JSON.parse(await fs.readFile(statusFile,'utf8'));
              if(info.pid===child.pid){
                if(info.status==='ready')return finish();
                if(info.status==='failed')return finish(Error(info.error||'Replacement launcher startup failed'));
              }
            }
            if(listenPort>0){
              const res=await fetch(`http://127.0.0.1:${listenPort}/`);
              if(res.ok)return finish();
            }
          }catch{}
        },50);
      });
    } finally {
      process.exit(0);
    }
  };
  const isLocalOnly = () => tunnelProvider === 'local' || tunnelProvider === 'none' || !domain;
  gui=await startGui({bridge,getUrl:()=>isLocalOnly()?`http://${domain||'127.0.0.1'}:${new URL(bridge.url).port||String(listenPort)}/mcp/${bridge.secret}`:`https://${domain}/mcp/${bridge.secret}`,persistSecret:persistUserSecret,port:Number(process.env.GUI_PORT ?? defaultGuiPort),onRestart});
  console.log(`Dashboard: ${gui.url}`);
  const actualPort = new URL(bridge.url).port || String(listenPort);
  const shouldAutoOpen = (Array.isArray(process.argv) && process.argv.includes('--open')) || process.env.AUTO_OPEN_DASHBOARD === '1';
  const announceTunnelReady = async () => {
    await writeStartupStatus('ready', { port: Number(actualPort), guiPort: Number(new URL(gui.url).port), tunnelProvider, domain });
    const redactedEndpoint = isLocalOnly() ? `http://${domain||'127.0.0.1'}:${actualPort}/mcp/[redacted]` : `https://${domain}/mcp/[redacted]`;
    console.log(`Gemini MCP endpoint ready: ${redactedEndpoint} (copy full connector URL from ${gui.url})`);
    if (isLocalOnly()) {
      console.log('[Tip] Local mode works immediately with local IDEs (`npm run setup:ides`). For Cloud Gemini (gemini.google.com), install Tailscale (permanent HTTPS) or Cloudflare `cloudflared` (zero-account instant HTTPS) and restart.');
    }
    console.log('Agent instructions are embedded in MCP tool descriptions; Gemini Web needs no prompt copy-pasting.\nCtrl+C stops bridge, tunnel, and tasks cleanly.');
    if (shouldAutoOpen) openDefaultBrowser(gui.url);
  };

  if (tunnelProvider === 'ngrok') {
    const ngrokArgs = ['http', bridge.url, ...(domain ? ['--url', 'https://' + domain] : []), '--inspect=false', '--log', 'stdout', '--log-format', 'json'];
    tunnel=spawn(process.env.NGROK_BIN??'ngrok',ngrokArgs,{cwd:REPO_ROOT,windowsHide:true,stdio:['ignore','pipe','pipe'],env:{...process.env,BRIDGE_SECRET:undefined}});
    const ngrokReady=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('ngrok startup timeout')),45000);
      const fail=message=>{clearTimeout(timer);reject(Error(message));};
      tunnel.once('error',e=>fail(e.message));
      tunnel.once('exit',code=>{if(!stopping)fail('ngrok exited '+code);else{clearTimeout(timer);resolve(false);}});
      let buffer='';
      tunnel.stdout.on('data',chunk=>{
        buffer+=chunk;
        const lines=buffer.split('\n');buffer=lines.pop().slice(-16000);
        for(const line of lines)try {
          const record=JSON.parse(line);
          if(typeof record.url==='string' && /^https:\/\/[a-z0-9.-]+$/i.test(record.url)) {
            if (!domain || record.url === 'https://' + domain) {
              domain = new URL(record.url).hostname;
              process.env.NGROK_DOMAIN = domain;
              clearTimeout(timer);
              resolve(true);
            }
          }
          if(record.lvl==='eror'||record.lvl==='error')fail('ngrok refused endpoint; check owner login and assigned domain');
        }catch{}
      });
      tunnel.stderr.on('data',()=>{});
    });
    if(ngrokReady&&!stopping){
      await announceTunnelReady();
    }
    tunnel.once('exit',()=>{if(!stopping)void stop(1);});
  } else if (tunnelProvider === 'cloudflare') {
    const backoffRoot = process.env.WORKSPACE_ROOT || REPO_ROOT;
    const backoff = getQuickTunnelBackoffStatus(backoffRoot);
    if (backoff.skip) {
      console.warn(`[GLB] Cloudflare Quick Tunnel 429 cooldown active (${backoff.remainingSec}s remaining until ${backoff.nextRetryAt}, attempt #${backoff.attempts}); falling back to local mode (127.0.0.1).`);
      tunnelProvider = 'local';
      domain = process.env.LOCAL_DOMAIN || '127.0.0.1';
      if (!stopping) await announceTunnelReady();
    } else {
      let saw429 = null;
      tunnel = spawn(cloudflaredBin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${actualPort}`], {
        cwd: REPO_ROOT,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, BRIDGE_SECRET: undefined }
      });
      const cfReady = await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(false), 25000);
        const onChunk = (chunk) => {
          const text = String(chunk || '');
          const rl = inspectTunnelOutputFor429(text);
          if (rl.rateLimited && !saw429) {
            saw429 = recordQuickTunnel429(backoffRoot, { retryAfterSec: rl.retryAfterSec, reason: text.trim().slice(0, 180) });
            clearTimeout(timer);
            resolve(false);
            return;
          }
          const m = text.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)\b/i);
          if (m) {
            domain = m[1];
            process.env.TAILSCALE_DOMAIN ||= domain;
            clearQuickTunnelBackoff(backoffRoot);
            try { rebindTunnelSessions(backoffRoot, { newOrigin: `https://${domain}` }); } catch {}
            clearTimeout(timer);
            resolve(true);
          }
        };
        tunnel.stdout.on('data', onChunk);
        tunnel.stderr.on('data', onChunk);
        tunnel.once('error', () => { clearTimeout(timer); resolve(false); });
        tunnel.once('exit', () => { clearTimeout(timer); resolve(false); });
      });
      if (!cfReady && !stopping) {
        if (saw429) {
          console.warn(`[GLB] Cloudflare Quick Tunnel hit HTTP 429 rate limit; persisted ${saw429.waitSec}s exponential backoff (attempt #${saw429.attempts}, retry after ${saw429.nextRetryAt}). Falling back to local mode.`);
        } else {
          console.warn('[Computer MCP] Cloudflare Quick Tunnel did not assign a URL in time; falling back to local mode (127.0.0.1).');
        }
        await killTree(tunnel);
        tunnel = undefined;
        tunnelProvider = 'local';
        domain = process.env.LOCAL_DOMAIN || '127.0.0.1';
      } else if (cfReady && !stopping && tunnel) {
        const armCfRecovery = (activeChild) => {
          activeChild.once('exit', () => {
            if (stopping || tunnelProvider !== 'cloudflare') return;
            const prevOrigin = domain ? `https://${domain}` : '';
            setTimeout(() => {
              if (stopping || tunnelProvider !== 'cloudflare') return;
              const cd = getQuickTunnelBackoffStatus(backoffRoot);
              if (cd.skip) {
                console.warn(`[GLB] Cloudflare Quick Tunnel exited during 429 cooldown (${cd.remainingSec}s left); skipping auto-respawn.`);
                return;
              }
              const nextChild = spawn(cloudflaredBin, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${actualPort}`], {
                cwd: REPO_ROOT,
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe'],
                env: { ...process.env, BRIDGE_SECRET: undefined }
              });
              tunnel = nextChild;
              const onReChunk = (chunk) => {
                const txt = String(chunk || '');
                const rl = inspectTunnelOutputFor429(txt);
                if (rl.rateLimited) {
                  recordQuickTunnel429(backoffRoot, { retryAfterSec: rl.retryAfterSec, reason: txt.trim().slice(0, 180) });
                  void killTree(nextChild);
                  return;
                }
                const m = txt.match(/https:\/\/([a-z0-9-]+\.trycloudflare\.com)\b/i);
                if (m && m[1] !== domain) {
                  domain = m[1];
                  clearQuickTunnelBackoff(backoffRoot);
                  try { rebindTunnelSessions(backoffRoot, { oldOrigin: prevOrigin, newOrigin: `https://${domain}` }); } catch {}
                  void writeStartupStatus('ready', { port: Number(actualPort), guiPort: Number(new URL(gui.url).port), tunnelProvider, domain });
                  console.log(`[GLB] Quick Tunnel auto-recovered on https://${domain} (sessions rebound).`);
                }
              };
              nextChild.stdout.on('data', onReChunk);
              nextChild.stderr.on('data', onReChunk);
              armCfRecovery(nextChild);
            }, 5000).unref?.();
          });
        };
        armCfRecovery(tunnel);
      }
      if (!stopping) {
        await announceTunnelReady();
      }
    }
  } else if (tunnelProvider === 'tailscale') {
    if(process.env.TAILSCALE_RESET_ALL==='1'){
      try { execFileSync(tailscaleBin, ['serve', 'reset'], { windowsHide: true, timeout: 5000 }); } catch {}
      try { execFileSync(tailscaleBin, ['funnel', 'reset'], { windowsHide: true, timeout: 5000 }); } catch {}
    }
    try {
      execFileSync(tailscaleBin, ['funnel', '--bg', '--yes', actualPort], {
        windowsHide: true,
        encoding: 'utf8',
        timeout: 15000,
        env: { ...process.env, BRIDGE_SECRET: undefined }
      });
    } catch (err) {
      if (err?.code === 'ENOENT') throw err;
      const msg = String(err?.stderr || err?.stdout || err?.message || '');
      if (!/listener already exists/i.test(msg)) {
        console.error(`[Launcher] Wi-Fi/Tailscale not ready yet; Funnel will attach automatically on reconnect (${msg.trim().slice(0, 120)})`);
      }
    }
    tailscaleActivePort=actualPort;
    if(!stopping){
      await announceTunnelReady();
    }
  } else if (isLocalOnly()) {
    if (!stopping) {
      await announceTunnelReady();
    }
  }
  if(!stopping){
    const watchdogRoots = [...new Set([bridge.root, process.env.WORKSPACE_ROOT, ...Object.values(bridge.workspaces || {})].filter(Boolean))];
    await rehydrateWatchdogs({ roots: watchdogRoots }).catch((err) => {
      console.error('[Launcher] Watchdog rehydration failed:', err?.message || err);
    });
    if(stopping){
      stopAllWatchdogs();
    }else{
      runtimeGuardsArmed = true;
      if(ready)void bridge.getTools().catch(()=>{});
      if(!isLocalOnly()){
      keepAliveTimer=setInterval(async()=>{
        if(stopping||keepAliveController)return;
        const controller=new AbortController();keepAliveController=controller;
        let needsFunnelReassert=false;
        try{
          const response=await fetch(`https://${domain}/`,{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
          await response.body?.cancel();
        }catch{
          needsFunnelReassert=true;
        }
        if(!needsFunnelReassert&&tunnelProvider==='tailscale'&&tailscaleBin&&tailscaleActivePort){
          try{
            const fnRes=await execFileAsync(tailscaleBin,['funnel','status','--json'],5000);
            if(fnRes.ok&&fnRes.stdout){
              const parsed=JSON.parse(fnRes.stdout);
              const af=parsed?.AllowFunnel||{};
              if(!af[`${domain}:443`]&&!af[domain]){
                needsFunnelReassert=true;
              }
            }
          }catch{}
        }
        if(needsFunnelReassert&&tunnelProvider==='tailscale'&&tailscaleBin&&tailscaleActivePort){
          try{await execFileAsync(tailscaleBin,['funnel','--bg','--yes',String(tailscaleActivePort)],10000);}catch{}
        }
        if(keepAliveController===controller)keepAliveController=undefined;
      },25000);
      keepAliveTimer.unref();
      }
      if (process.env.BRIDGE_AUTOSTART_DAEMON === '1' && process.env.PORT !== '0' && typeof fs.access === 'function') {
        const autostartScript = path.join(REPO_ROOT, 'mcp-autostart-daemon.mjs');
        fs.access(autostartScript).then(() => {
          const sup = spawn(process.execPath, [autostartScript, '--daemon'], {
            cwd: REPO_ROOT,
            detached: true,
            stdio: 'ignore',
            windowsHide: true
          });
          sup.unref();
        }).catch(() => {});
      }
    }
  }
} catch(e) {await writeStartupStatus('failed',{error:e.message});console.error(e.message);await stop(1);}
