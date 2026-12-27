import http from 'node:http';
import path from 'node:path';
import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { sdk } from '../infra/dependencies.mjs';
import { jailedPath } from '../../bridge.mjs';
import { redactor } from '../security/redact.mjs';
import {
  runRustInspectArtifact,
  prewarmRustMediaGlbDaemon,
  shutdownRustMediaGlbDaemon
} from './rust-media-glb.mjs';
export { isAllowedPerfTarget, compactResponseForDisk, measureHttpRequestPhases, runHttpLoadPerf } from '../infra/http-load-perf.mjs';
export { prewarmRustMediaGlbDaemon, shutdownRustMediaGlbDaemon };

const RUST_INSPECT_FORMATS = new Set(['png', 'jpg', 'jpeg', 'webp', 'glb']);

export async function inspectArtifact({root,path:relative,minBytes=1}) {
  const filename=await jailedPath(root,relative),stat=await fs.stat(filename);
  if(!stat.isFile())throw Error('Artifact must be a regular file');
  const result={path:relative,format:path.extname(filename).slice(1).toLowerCase(),size:stat.size,ok:false,checks:{},diagnostics:[]};
  if(RUST_INSPECT_FORMATS.has(result.format)){
    const rustRes=await runRustInspectArtifact(filename,result.format,minBytes);
    if(rustRes){
      if(rustRes.ok){
        result.checks=rustRes.checks||{};
        result.ok=true;
      }else{
        result.diagnostics.push({severity:'error',message:rustRes.error||'Artifact inspection failed'});
      }
      return result;
    }
  }
  const ensure=(condition,message)=>{if(!condition)throw Error(message);};
  const handle=await fs.open(filename,'r');
  try{
    ensure(stat.size>=minBytes,'Artifact is smaller than minBytes');
    const header=Buffer.alloc(Math.min(stat.size,64));await handle.read(header,0,header.length,0);
    if(result.format==='exe'){
      ensure(header.length===64&&header.toString('ascii',0,2)==='MZ','Invalid DOS MZ header');
      const offset=header.readUInt32LE(60),pe=Buffer.alloc(24);
      ensure(offset>=64&&offset+24<=stat.size,'Invalid PE header offset');
      await handle.read(pe,0,24,offset);
      ensure(pe.readUInt32LE(0)===0x00004550,'Invalid PE signature');
      const sections=pe.readUInt16LE(6),optionalSize=pe.readUInt16LE(20),optional=Buffer.alloc(optionalSize);
      ensure(sections>0&&sections<=96&&optionalSize>=96&&offset+24+optionalSize+sections*40<=stat.size,'Truncated PE headers or section table');
      await handle.read(optional,0,optionalSize,offset+24);
      const magic=optional.readUInt16LE(0);
      ensure(magic===0x10b||magic===0x20b,'Invalid PE optional header');
      ensure((pe.readUInt16LE(22)&2)!==0,'PE is not an executable image');
      const table=Buffer.alloc(sections*40);await handle.read(table,0,table.length,offset+24+optionalSize);
      for(let i=0;i<sections;i++)ensure(table.readUInt32LE(i*40+20)+table.readUInt32LE(i*40+16)<=stat.size,'PE section exceeds file size');
      result.checks.pe={mz:true,signature:true,machine:pe.readUInt16LE(4),sections,bits:magic===0x20b?64:32};
    }else{
      ensure(stat.size<=64*1024*1024,'Web/3D artifact exceeds 64 MiB inspection limit');
      const data=await handle.readFile();
      if(result.format==='glb'){
        ensure(data.length>=20&&data.toString('ascii',0,4)==='glTF'&&data.readUInt32LE(4)===2,'Invalid GLB v2 header');
        ensure(data.readUInt32LE(8)===data.length,'GLB declared length does not match file size');
        const chunks=[];let offset=12;
        while(offset<data.length){
          ensure(offset+8<=data.length,'Truncated GLB chunk header');
          const length=data.readUInt32LE(offset),type=data.readUInt32LE(offset+4);
          ensure(length%4===0&&offset+8+length<=data.length,'Invalid GLB chunk length');
          chunks.push({type,data:data.subarray(offset+8,offset+8+length)});offset+=8+length;
        }
        ensure(chunks[0]?.type===0x4e4f534a&&chunks.filter(c=>c.type===0x4e4f534a).length===1,'GLB requires one leading JSON chunk');
        const document=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(chunks[0].data));
        ensure(document.asset?.version==='2.0','GLB JSON requires asset.version 2.0');
        const bins=chunks.filter(c=>c.type===0x004e4942);
        ensure(bins.length<=1&&(!bins.length||chunks[1]===bins[0]),'Invalid GLB BIN chunk ordering');
        for(const [i,buffer] of (document.buffers??[]).entries()){
          ensure(i===0&&!buffer.uri&&Number.isSafeInteger(buffer.byteLength)&&buffer.byteLength>=1&&bins[0]?.data.length>=buffer.byteLength&&bins[0].data.length-buffer.byteLength<=3,'GLB verification requires a valid embedded buffer');
        }
        for(const view of document.bufferViews??[]){
          const size=document.buffers?.[view.buffer]?.byteLength,start=view.byteOffset??0;
          ensure(Number.isSafeInteger(start)&&start>=0&&Number.isSafeInteger(view.byteLength)&&view.byteLength>0&&start+view.byteLength<=size,'GLB bufferView exceeds embedded data');
        }
        for(const image of document.images??[])ensure(!image.uri&&document.bufferViews?.[image.bufferView]&&['image/png','image/jpeg'].includes(image.mimeType),'GLB verification requires embedded PNG/JPEG textures');
        result.checks.glb={version:2,chunks:chunks.length,meshes:document.meshes?.length??0,scenes:document.scenes?.length??0,validation:'container and embedded buffer bounds; viewer assertions required for rendering'};
      }else if(result.format==='png'){
        ensure(data.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')),'Invalid PNG signature');
        let offset=8,width,height,idat=false,ended=false,count=0;
        while(offset<data.length){
          ensure(offset+12<=data.length,'Truncated PNG chunk');
          const length=data.readUInt32BE(offset),type=data.toString('ascii',offset+4,offset+8),end=offset+12+length;
          ensure(end<=data.length,'PNG chunk exceeds file size');
          let crc=0xffffffff;
          for(const value of data.subarray(offset+4,end-4)){crc^=value;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
          ensure(((crc^0xffffffff)>>>0)===data.readUInt32BE(end-4),'PNG chunk CRC mismatch');
          if(count++===0){ensure(type==='IHDR'&&length===13,'PNG requires leading IHDR');width=data.readUInt32BE(offset+8);height=data.readUInt32BE(offset+12);ensure(width>0&&height>0,'Invalid PNG dimensions');}
          if(type==='IDAT')idat=true;
          if(type==='IEND'){ensure(length===0&&end===data.length,'Invalid PNG IEND');ended=true;}
          offset=end;
        }
        ensure(idat&&ended,'PNG requires IDAT and IEND');
        result.checks.png={width,height,crc:true};
      }else if(['jpg','jpeg'].includes(result.format)){
        ensure(data.length>=24&&data[0]===0xff&&data[1]===0xd8,'Invalid JPEG SOI header');
        let idx=2,width=0,height=0;
        while(idx+9<data.length){
          if(data[idx]!==0xff){idx++;continue;}
          const marker=data[idx+1];
          if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xc8,0xcc].includes(marker)){
            height=data.readUInt16BE(idx+5);
            width=data.readUInt16BE(idx+7);
            break;
          }
          const segLen=data.readUInt16BE(idx+2);
          if(segLen<2)break;
          idx+=2+segLen;
        }
        ensure(width>0&&height>0,'Invalid JPEG SOF dimensions');
        result.checks.jpeg={width,height,soi:true};
      }else if(result.format==='webp'){
        ensure(data.length>=30&&data.toString('ascii',0,4)==='RIFF'&&data.toString('ascii',8,12)==='WEBP','Invalid WebP RIFF header');
        result.checks.webp={riff:true,webp:true};
      }else if(result.format==='svg'){
        const svg=new TextDecoder('utf-8',{fatal:true}).decode(data);
        ensure(!svg.includes('\0')&&/<svg[\s>]/i.test(svg),'Artifact is not recognizable UTF-8 SVG');
        result.checks.svg={utf8:true,markup:true};
      }else if(['html','htm'].includes(result.format)){
        const html=new TextDecoder('utf-8',{fatal:true}).decode(data);
        ensure(!html.includes('\0')&&/<(?:!doctype\s+html|html|head|body|script|div|canvas|p|h1)\b/i.test(html),'Artifact is not recognizable UTF-8 HTML');
        result.checks.html={utf8:true,markup:true};
      }else throw Error('Unsupported artifact format');
    }
    result.ok=true;
  }catch(error){result.diagnostics.push({severity:'error',message:error.message});}
  finally{await handle.close();}
  return result;
}

export async function runPerf({root=process.env.WORKSPACE_ROOT,url,port,path:targetPath,sample=false,signal,timeoutMs=30000,expectedAsset,requireReady=false}={}) {
  if(!root)throw Error('WORKSPACE_ROOT required');
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw Error('Render timeout must be 1..30000 ms');
  root=await fs.realpath(root);
  const expectedPath=expectedAsset?'/'+path.relative(root,await jailedPath(root,expectedAsset)).split(path.sep).join('/'):undefined;
  let server,browser,context;
  const abort=()=>{void browser?.close().catch(()=>{});};
  signal?.addEventListener('abort',abort,{once:true});
  try {
    if(signal?.aborted)throw Error('Cancelled');
    if(port!==undefined){
      if(!Number.isInteger(port)||port<1||port>65535)throw Error('Port must be an integer from 1 to 65535');
      const target=new URL(targetPath??'/','http://127.0.0.1');
      if(target.origin!=='http://127.0.0.1')throw Error('Path must be a loopback URL path');
      url=`http://127.0.0.1:${port}${target.pathname}${target.search}${target.hash}`;
    }else if(targetPath!==undefined)throw Error('Path requires a port');
    if(sample) {
      server=http.createServer((req,res)=>res.writeHead(200,{'Content-Type':'text/html'}).end('<!doctype html><html lang="en"><title>Bridge performance sample</title><body><h1>Local performance sample</h1><button style="color:black;background:white" onclick="this.textContent=\'Clicked\'">Measure interaction</button></body></html>'));
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
      url=`http://127.0.0.1:${server.address().port}`;
    } else if(!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
      const targetFile = url || 'index.html';
      await jailedPath(root, targetFile);
      const mimeTypes = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.mjs': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.svg': 'image/svg+xml',
        '.glb': 'model/gltf-binary',
        '.wasm': 'application/wasm'
      };
      server=http.createServer(async(req,res)=>{
        try {
          const reqPath=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
          const filePath=await jailedPath(root,reqPath==='/'?targetFile:reqPath.slice(1));
          const data=await fs.readFile(filePath);
          const ext=path.extname(filePath).toLowerCase();
          res.writeHead(200,{'Content-Type':mimeTypes[ext]||'application/octet-stream'});
          res.end(data);
        } catch {
          res.writeHead(404).end('Not Found');
        }
      });
      await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
      url=`http://127.0.0.1:${server.address().port}/`+targetFile.replaceAll('\\','/').split('/').map(encodeURIComponent).join('/');
    }
    const allowed=value=>{try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&['127.0.0.1','[::1]','localhost'].includes(u.hostname);}catch{return false;}};
    if(!allowed(url))throw Error('Only loopback HTTP apps are allowed');
    const playwright=await sdk('playwright'); const {chromium}=playwright.default??playwright;
    try {
      browser=await chromium.launch({headless:true});
    } catch (launchErr) {
      const candidates=[
        process.env.CHROME_PATH,
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
      ].filter(Boolean);
      let launched=false;
      for (const exe of candidates) {
        try {
          await fs.access(exe);
          browser=await chromium.launch({headless:true,executablePath:exe});
          launched=true;
          break;
        } catch {}
      }
      if (!launched) throw launchErr;
    }
    const relative='.artifacts/perf-'+new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID();
    const output=await jailedPath(root,relative,true);await fs.mkdir(output,{recursive:true});
    const diagnostics=[],requests=[];let errorCount=0,assetLoaded=false;
    const diagnostic=(message)=>{errorCount++;if(diagnostics.length<100)diagnostics.push({severity:'error',message:String(message).slice(0,2000)});};
    const setupContext=async(withVideo)=>{
      const ctx=await browser.newContext({...(withVideo?{recordVideo:{dir:path.join(output,'video')}}:{}),serviceWorkers:'block'});
      // HTTP routing does not intercept WebSocket handshakes. Deny sockets before page creation.
      await ctx.routeWebSocket('**/*',socket=>socket.close());
      await ctx.route('**/*',route=>{if(allowed(route.request().url()))return route.continue();diagnostic('Blocked non-loopback request: '+route.request().url());return route.abort();});
      await ctx.addInitScript(()=>{
        window.__bridgeVitals={LCP:null,CLS:0,INP:null,interactions:[],supported:PerformanceObserver.supportedEntryTypes};
        const observe=(type,callback,extra={})=>{try{new PerformanceObserver(list=>list.getEntries().forEach(callback)).observe({type,buffered:true,...extra});}catch{}};
        observe('largest-contentful-paint',e=>{window.__bridgeVitals.LCP=e.startTime;});
        let sessionStart=0,sessionLast=0,sessionValue=0;
        observe('layout-shift',e=>{if(!e.hadRecentInput){if(e.startTime-sessionLast>1000||e.startTime-sessionStart>5000){sessionStart=e.startTime;sessionValue=0;}sessionLast=e.startTime;sessionValue+=e.value;window.__bridgeVitals.CLS=Math.max(window.__bridgeVitals.CLS,sessionValue);}});
        observe('event',e=>{if(e.interactionId){window.__bridgeVitals.interactions.push({id:e.interactionId,duration:e.duration,name:e.name});window.__bridgeVitals.INP=Math.max(window.__bridgeVitals.INP??0,e.duration);}},{durationThreshold:16});
      });
      await ctx.tracing.start({screenshots:true,snapshots:true,sources:true});
      try{return {ctx,page:await ctx.newPage()};}catch(err){await ctx.close().catch(()=>{});throw err;}
    };
    let page;
    try{({ctx:context,page}=await setupContext(true));}
    catch(videoErr){if(!/ffmpeg/i.test(String(videoErr?.message||videoErr)))throw videoErr;({ctx:context,page}=await setupContext(false));}
    page.on('pageerror',error=>diagnostic(error.message));
    page.on('console',message=>{if(message.type()==='error')diagnostic(message.text());});
    page.on('requestfailed',request=>diagnostic('Request failed: '+request.url()+' '+request.failure()?.errorText));
    page.on('response',response=>{
      if(requests.length<200)requests.push({url:response.url(),status:response.status()});
      if(response.status()>=400)diagnostic('HTTP '+response.status()+': '+response.url());
      if(expectedPath)try{if(decodeURIComponent(new URL(response.url()).pathname)===expectedPath&&response.ok())assetLoaded=true;}catch{diagnostic('Invalid encoded response URL: '+response.url());}
    });
    page.on('dialog',dialog=>{diagnostic('Unexpected browser dialog: '+dialog.message());void dialog.dismiss();});
    const cdp=await context.newCDPSession(page);await cdp.send('Performance.enable');
    await page.goto(url,{waitUntil:'load',timeout:timeoutMs});
    if(requireReady)try{await page.waitForFunction(()=>window.__bridgeVerification?.ok===true,undefined,{timeout:timeoutMs});}catch{diagnostic('Viewer did not confirm window.__bridgeVerification.ok after rendering');}
    if(sample)await page.getByRole('button').click();
    await page.waitForTimeout(1500);
    await page.screenshot({path:path.join(output,'screenshot.png'),fullPage:true});
    const rendering=await page.evaluate(()=>{
      const images=[...document.images].slice(0,1000).map(image=>({src:image.getAttribute('src'),ok:image.complete&&image.naturalWidth>0,width:image.naturalWidth,height:image.naturalHeight}));
      const buttons=[...document.querySelectorAll('button,[role="button"],input[type="button"],input[type="submit"]')].slice(0,1000).filter(button=>button.getClientRects().length).map(button=>{
        const css=getComputedStyle(button),fg=css.color,bg=css.backgroundColor;
        return {text:(button.textContent||button.value||'').slice(0,100),fg,bg,ok:(fg==='rgb(0, 0, 0)'&&bg==='rgb(255, 255, 255)')||(fg==='rgb(255, 255, 255)'&&bg==='rgb(0, 0, 0)')};
      });
      return {title:document.title,images,buttons,canvases:document.querySelectorAll('canvas').length,ready:window.__bridgeVerification?.ok===true};
    });
    for(const image of rendering.images)if(!image.ok)diagnostic('Image did not decode: '+image.src);
    for(const button of rendering.buttons)if(!button.ok)diagnostic('Button must use #000 on #fff or #fff on #000: '+button.text);
    if(expectedAsset&&!assetLoaded)diagnostic('Viewer did not successfully load expected asset: '+expectedAsset);
    const verification=redactor()({ok:errorCount===0,diagnostics,errorCount,requests,rendering});
    await fs.writeFile(path.join(output,'verification.json'),JSON.stringify(verification,null,2));
    const vitals=await page.evaluate(()=>({...window.__bridgeVitals,navigation:performance.getEntriesByType('navigation').map(e=>e.toJSON())}));
    vitals.url=url;vitals.measuredAt=new Date().toISOString();vitals.mode='lab';
    vitals.INPNote=vitals.INP===null?'No eligible interaction observed':'Maximum observed interaction latency in this short lab run; not field INP';
    await fs.writeFile(path.join(output,'web-vitals.json'),JSON.stringify(vitals,null,2));
    await fs.writeFile(path.join(output,'cdp-metrics.json'),JSON.stringify(await cdp.send('Performance.getMetrics'),null,2));
    await context.tracing.stop({path:path.join(output,'trace.zip')});
    await context.close();context=undefined;
    return {output,files:await fs.readdir(output),vitals,verification};
  } finally {signal?.removeEventListener('abort',abort);await Promise.allSettled([context?.close(),browser?.close()]);if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))console.log(JSON.stringify(await runPerf({url:process.argv[2],sample:process.argv.includes('--sample')}),null,2));

