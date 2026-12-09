// 通常ビルドを一時ディレクトリに生成し、ローカル合成フィードだけで計測する。
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir, arch, platform } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from '@playwright/test';
import { build } from 'vite';

const output = process.argv[2];
assert(output, 'npm run perf:tabs -- 出力先.json');
const root = await mkdtemp(join(tmpdir(), 'bfeed-tabs-'));
const dist = join(root, 'dist');
const rows = [];
let imageRequests = 0;
let completedImageRequests = 0;
let activeImageRequests = 0;
let maxConcurrentImageRequests = 0;
let imageGate;
function entry(i) {
  return { id: String(i), title: 'Fixture ' + i, url: 'https://example.invalid/' + i,
    summary: '', publishedAt: '2026-01-01', status: 'unread', starred: false,
    tags: [], feedId: 1, feedTitle: 'Test', channelId: 1, channelTitle: 'Test',
    kind: ['ARTICLE','IMAGE','VIDEO','AUDIO'][i % 4], enclosures: [], thumbnail: '/img/' + i };
}
const server = createServer(async (req, res) => {
  const {pathname, searchParams} = new URL(req.url, 'http://localhost');
  function send(type, body) { res.setHeader('Content-Type', type); res.end(body); }
  if (pathname.startsWith('/img/')) {
    imageRequests++; activeImageRequests++; maxConcurrentImageRequests=Math.max(maxConcurrentImageRequests,activeImageRequests);
    try {
      await imageGate;
      await delay(30);
      completedImageRequests++;
      return send('image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="160" height="120" fill="#7284bb"/></svg>');
    } finally { activeImageRequests--; }
  }
  if (pathname.startsWith('/api/')) {
    let data;
    if (pathname.endsWith('/status')) data = {connected:true,username:'fixture'};
    else if (pathname.endsWith('/channels')) data = {channels:[]};
    else if (pathname.endsWith('/feeds')) data = [{id:1,title:'Test',feedUrl:'https://example.invalid/feed.xml',siteUrl:'https://example.invalid/',disabled:false,category:null}];
    else if (pathname.endsWith('/entries')) {
      const offset = Number(searchParams.get('offset')), limit = Number(searchParams.get('limit'));
      const items = Array.from({length: Math.min(limit, 500-offset)}, (_, j) => entry(offset+j));
      data = {offset, limit, items, total:500, hasMore:offset+items.length<500};
    } else if (pathname.endsWith('/read')) data = {ok:true};
    else { res.writeHead(404).end(); return; }
    return send('application/json', JSON.stringify(data));
  }
  if (pathname === '/probe') return send('text/html','<!doctype html><title>Probe</title><canvas width="320" height="180"></canvas>');
  if (pathname !== '/' && !/^\/assets\/[\w.-]+$/.test(pathname)) return res.writeHead(404).end();
  try { send(pathname==='/'?'text/html':pathname.endsWith('.css')?'text/css':'text/javascript',
    await readFile(join(dist, pathname==='/'?'index.html':pathname))); }
  catch { res.writeHead(404).end(); }
});
let proc, browser;
try {
  // perf mode alone exposes the measurement harness; normal production builds omit it.
  await build({ mode:'perf', logLevel:'error', build:{outDir:dist} });
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const base = 'http://127.0.0.1:'+server.address().port;
  const software = process.env.BFEED_GPU !== 'auto';
  proc = spawn(chromium.executablePath(), ['--headless=new','--no-first-run','--no-sandbox',
    '--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+join(root,'profile'),
    ...(software?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[]),'about:blank'], {stdio:['ignore','ignore','pipe']});
  const endpoint = await new Promise((resolve,reject) => {
    let log='';
    const timer=setTimeout(()=>reject(Error('Chromium起動タイムアウト')),15000);
    proc.stderr.on('data', data=>{log=(log+data).slice(-4096); const url=log.match(/DevTools listening on (ws:\/\/[^\s]+)\s/);
      if(url){clearTimeout(timer);resolve(url[1]);}});
    proc.once('exit',()=>{clearTimeout(timer);reject(Error('Chromium起動終了'));});
    proc.once('error', reject);
  });
  browser=await chromium.connectOverCDP(endpoint,{noDefaults:true});
  const cdp=await browser.newBrowserCDPSession(), ctx=browser.contexts()[0], app=ctx.pages()[0];
  ctx.setDefaultTimeout(15000);
  async function newTab(newWindow) {
    const [page]=await Promise.all([ctx.waitForEvent('page'),cdp.send('Target.createTarget',{url:'about:blank',newWindow})]);
    return page;
  }
  const cover=await newTab(false), probe=await newTab(true);
  await app.setViewportSize({width:1280,height:720}); await probe.goto(base+'/probe');
  const session=await ctx.newCDPSession(app);
  await app.addInitScript(()=>{
    performance.setResourceTimingBufferSize(2048);
    // 計測ページ内だけでB-feedのRAFに上限を設ける。製品側の変更は不要。
    const raf=window.requestAnimationFrame.bind(window);
    let last=0;
    window.requestAnimationFrame=callback=>raf(function tick(t){
      if(window.trialCap && t-last<1000/30-1) return raf(tick);
      last=t; callback(t);
    });
    const rect=HTMLCanvasElement.prototype.getBoundingClientRect;
    window.rectReads=0;
    HTMLCanvasElement.prototype.getBoundingClientRect=function(){window.rectReads++;return rect.call(this);};
  });
  const errors=[]; app.on('pageerror',e=>errors.push(e.message));
  const stats=()=>app.evaluate(()=>{const h=window.__BFEED__;return {visible:!document.hidden, frames:h?.getFrameCount()??0,
    frameStats:h?.getFrameStats(),rectReads:window.rectReads||0,gpu:h?.getRendererMemory(),calls:h?.getDrawCalls()};});
  async function sample(label,count) {
    const start=await stats(), requested=imageRequests;
    const before=await cdp.send('SystemInfo.getProcessInfo'), t=performance.now();
    const probeResult=await probe.evaluate(async()=>{
      if(document.hidden) throw Error('計測タブが非表示');
      const g=document.querySelector('canvas').getContext('2d'), intervals=[];
      await new Promise((resolve,reject)=>{let first,last;
        const timeout=setTimeout(()=>reject(Error('計測タブのRAFが停止')),10000); function tick(now){
        first??=now; if(last!==undefined)intervals.push(now-last);last=now;
        g.clearRect(0,0,320,180);g.fillRect(Math.floor(now/5)%300,20,20,20);
        if(now-first>=2000){clearTimeout(timeout);resolve();}else requestAnimationFrame(tick);
      } requestAnimationFrame(tick);});
      return {probeFrames:intervals.length,probeP95ms:+intervals.sort((a,b)=>a-b)[Math.ceil(intervals.length*.95)-1].toFixed(1)};
    });
    const after=await cdp.send('SystemInfo.getProcessInfo'), seconds=(performance.now()-t)/1000;
    const cpu={}; for(const p of after.processInfo){const old=before.processInfo.find(v=>v.id===p.id);
      if(old)cpu[p.type]=(cpu[p.type]||0)+(p.cpuTime-old.cpuTime)/seconds*100;}
    const end=await stats(), heap=await session.send('Runtime.getHeapUsage');
    const row={label,count,...probeResult,visible:start.visible,appFrames:end.frames-start.frames,
      rectReads:end.rectReads-start.rectReads,appFrameStats:end.frameStats,seconds:+seconds.toFixed(2),cpu:Object.fromEntries(Object.entries(cpu).map(([k,v])=>[k,Math.round(v)])),
      appFps:+((end.frames-start.frames)/seconds).toFixed(1),heapMB:+(heap.usedSize/1e6).toFixed(1),gpu:end.gpu,drawCalls:end.calls,imageRequests:imageRequests-requested};
    rows.push(row);
    if(label==='hidden'){assert.equal(end.visible,false);assert.equal(row.appFrames,0);}
    if(['visible','trial30','hover'].includes(label)){assert(start.visible && end.visible);assert(row.appFrames>0);}
  }
  let renderer, interactions=[];
  const resourceCycles=[];
  for(const count of [100,500]){
    await app.bringToFront(); await app.goto('about:blank'); await sample('blank',count);
    const imagesBeforeLoad=completedImageRequests, requestsBeforeLoad=imageRequests;
    maxConcurrentImageRequests=0;
    let releaseImages;
    imageGate=new Promise(resolve=>{releaseImages=resolve;});
    await app.bringToFront(); const startupStarted=performance.now();
    await app.goto(base+'/?count='+count,{waitUntil:'domcontentloaded'});
    await app.waitForFunction(n=>window.__BFEED__?.getItems().length===n&&window.__BFEED__?.getFrameCount()>0,count);
    const firstFrameStartupMs=Math.round(performance.now()-startupStarted);
    await cover.bringToFront(); await app.waitForFunction(()=>document.hidden,null,{polling:50});
    releaseImages(); await sample('hidden',count);
    await app.bringToFront(); await app.waitForFunction(()=>!document.hidden);
    const requestsAtReady = imageRequests - requestsBeforeLoad;
    await sample('loading',count);
    const loadDeadline=Date.now()+30000;
    while(completedImageRequests-imagesBeforeLoad<count && Date.now()<loadDeadline) await delay(100);
    assert(completedImageRequests-imagesBeforeLoad>=count,'合成画像の読込完了 '+count);
    await delay(500);
    renderer=await app.evaluate(()=>{const gl=document.querySelector('#scene canvas').getContext('webgl2');
      const ext=gl.getExtension('WEBGL_debug_renderer_info');return ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);});
    await sample('visible',count);
    const visibleRow=rows.at(-1);
    await probe.bringToFront(); await delay(150);
    const focusState=await app.evaluate(()=>({hidden:document.hidden,focused:document.hasFocus()}));
    rows.push({label:'focus-state',count,...focusState});
    if(!focusState.hidden&&!focusState.focused){await sample('unfocused',count);assert.equal(rows.at(-1).appFrames,0,'非フォーカス時の描画停止');}
    await app.bringToFront(); await app.waitForFunction(()=>document.hasFocus());
    visibleRow.completedImages=completedImageRequests-imagesBeforeLoad;
    visibleRow.firstFrameStartupMs=firstFrameStartupMs;
    visibleRow.requestsAtResume=requestsAtReady;
    visibleRow.maxConcurrentImages=maxConcurrentImageRequests;
    visibleRow.imageLoadSeconds=+((Date.now()-(loadDeadline-30000))/1000).toFixed(2);
    await app.evaluate(()=>{window.__BFEED__.settings.fpsCap=15;}); await delay(250); await sample('fps15',count);
    await app.evaluate(()=>{window.__BFEED__.settings.fpsCap=60;}); await delay(250); await sample('fps60',count);
    await app.evaluate(()=>{window.__BFEED__.settings.fpsCap=30;}); await delay(250);
    if(count===500){
      await app.evaluate(()=>{window.__BFEED__.settings.fpsCap=15;window.__BFEED__.settings.renderScale=.55;window.dispatchEvent(new Event('resize'));});
      await delay(250);await sample('lowPower',count);
      await app.evaluate(()=>{window.__BFEED__.settings.renderScale=.35;window.dispatchEvent(new Event('resize'));});
      await delay(250);await sample('veryLowPower',count);
      await app.evaluate(()=>{window.__BFEED__.settings.fpsCap=10;window.__BFEED__.settings.renderScale=.35;window.dispatchEvent(new Event('resize'));});
      await delay(250);await sample('minimalLoad',count);
      await app.evaluate(()=>{window.__BFEED__.settings.renderScale=.75;window.dispatchEvent(new Event('resize'));});
    }
    await app.evaluate(()=>{let x=20;window.moveTimer=setInterval(()=>document.querySelector('#scene canvas').dispatchEvent(
      new PointerEvent('pointermove',{clientX:100+(x++%500),clientY:320})),32);});
    await sample('hover',count);
    const click=await app.evaluate(async()=>{clearInterval(window.moveTimer);const h=window.__BFEED__,times=[];
      for(let i=0;i<20;i++){const p=h.getItemScreenPoint(i),before=h.getWindowIds(),t=performance.now();
        document.querySelector('#scene canvas').dispatchEvent(new MouseEvent('click',{clientX:p.x,clientY:p.y}));
        const opened=h.getWindowIds().find(id=>!before.includes(id));
        if(opened){times.push(performance.now()-t);h.closeMedia(opened);await new Promise(resolve=>setTimeout(resolve,100));}}
      return times.sort((a,b)=>a-b);});
    assert(click.length>=18);interactions.push({count,opened:click.length,clickHandlerP95ms:click[Math.ceil(click.length*.95)-1]});
  }
  for (let cycle=0; cycle<4; cycle++) {
    await app.evaluate(async()=>{const h=window.__BFEED__; await h.setCount(100); await h.setCount(500);});
    const previousFrame=(await stats()).frames;
    await app.waitForFunction(f=>window.__BFEED__.getFrameCount()>=f+2,previousFrame);
    await session.send('HeapProfiler.collectGarbage');
    resourceCycles.push({gpu:(await stats()).gpu, heapBytes:(await session.send('Runtime.getHeapUsage')).usedSize});
  }
  assert.deepEqual(resourceCycles.at(-1).gpu, resourceCycles[0].gpu);
  assert(resourceCycles.at(-1).heapBytes<=resourceCycles[0].heapBytes+10_000_000,'リソース再生成後のJSヒープ増加');
  const detachedImages = await app.evaluate(async()=>{
    async function load(mode){const img=new Image();img.loading=mode;
      const loaded=new Promise(resolve=>{img.onload=()=>resolve(true);img.onerror=()=>resolve(false);});
      img.src='/img/control-'+mode;return Promise.race([loaded,new Promise(resolve=>setTimeout(()=>resolve(false),1000))]);}
    return {lazy:await load('lazy'),eager:await load('eager')};
  });
  assert.deepEqual(errors,[]);
  await writeFile(output,JSON.stringify({commit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),workingTree:'改修コードを含む場合は未コミット差分あり',
    chromium:browser.version(),platform:platform()+' '+arch(), renderer, viewport:[1280,720],rows,interactions,resourceCycles,detachedImages},null,2)+'\n');
} finally {
  await browser?.close(); if(proc && proc.exitCode===null){const ended=once(proc,'exit');proc.kill();await ended;}
  server.closeAllConnections(); server.close(); await rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
}
