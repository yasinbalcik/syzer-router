// Isolated Electron acceptance: real provider/pairing UI plus extension DOM driver.
// This fixture never accesses Google or any real user profile.
const {app,BrowserWindow,ipcMain}=require('electron');
const path=require('node:path'),fs=require('node:fs/promises'),sync=require('node:fs'),os=require('node:os'),assert=require('node:assert/strict'),{pathToFileURL}=require('node:url');
const dir=sync.mkdtempSync(path.join(os.tmpdir(),'syzer-gemini-web-'));
app.setPath('userData',dir);app.setPath('sessionData',dir);
let ctx,server,ui,page,failed=false;
app.on('window-all-closed',()=>{});
app.whenReady().then(async()=>{
  const {createApp}=await import(pathToFileURL(path.join(__dirname,'../src/manager.mjs')));
  const {createServer}=await import(pathToFileURL(path.join(__dirname,'../src/gateway.mjs')));
  ctx=await createApp({dir:path.join(dir,'data'),fetch:async()=>{throw new Error('External fetch forbidden');}});
  await ctx.manager.addProvider({template:'gemini-web'});
  server=createServer(ctx);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const handle=(name,fn)=>ipcMain.handle(name,async(_event,...args)=>{try{return {ok:true,data:await fn(...args)};}catch(e){return {ok:false,error:e.message};}});
  handle('state',()=>({...ctx.manager.view(),port:server.address().port}));
  handle('geminiWeb:pair',id=>ctx.manager.pairGeminiWeb(id));handle('geminiWeb:extension',()=> '');
  handle('provider:models',id=>ctx.manager.fetchModels(id));
  ui=new BrowserWindow({show:false,width:1180,height:850,webPreferences:{preload:path.join(__dirname,'../electron/preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
  await ui.loadFile(path.join(__dirname,'../renderer/index.html'));
  const run=code=>ui.webContents.executeJavaScript(code,true);
  const until=async expr=>{for(let i=0;i<100;i++){if(await run(expr))return;await new Promise(r=>setTimeout(r,30));}throw new Error('Timeout: '+expr);};
  await until('!!S');await run("navigate('providers')");
  assert.ok(await run("document.querySelector('#view').textContent.includes('Deneysel tarayıcı köprüsü')"));
  assert.ok(!await run("document.querySelector('#view').textContent.includes('Toplu anahtar ekle')"));
  await run("[...document.querySelectorAll('#view button')].find(b=>b.textContent==='Tarayıcıyı eşleştir').click()");
  assert.ok(await run("document.querySelector('#dlg').textContent.includes('Argon')"));
  const captures=path.join(__dirname,'../docs/gemini-web-bridge/screenshots');await fs.mkdir(captures,{recursive:true});
  const capture=async name=>{await run('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');await fs.writeFile(path.join(captures,name+'.png'),(await ui.webContents.capturePage()).toPNG());};
  await capture('pairing-desktop');
  ui.setSize(390,844);await new Promise(r=>setTimeout(r,100));
  assert.ok(await run("document.querySelector('#dlg').scrollWidth<=document.querySelector('#dlg').clientWidth+1"),'Pairing dialog must not overflow horizontally');
  await capture('pairing-mobile');ui.setSize(1180,850);
  await run("[...document.querySelectorAll('#dlg button')].find(b=>b.textContent==='Eşleştirme oluştur').click()");
  await until("document.querySelector('[aria-label=\"Gemini Web eşleştirme anahtarı\"]').value.startsWith('syz_bridge_')");
  assert.equal(Object.keys(ctx.store.get().accounts).length,1);
  assert.ok(!JSON.stringify(ctx.manager.view()).includes((await ctx.store.decryptSecret(Object.values(ctx.store.get().accounts)[0].secret)).apiKey));
  await run("document.querySelector('#dlg').close();addProviderDialog();document.querySelector('[aria-label=\"Sağlayıcı\"]').value='google';document.querySelector('[aria-label=\"Sağlayıcı\"]').dispatchEvent(new Event('change'))");
  assert.ok(await run("document.querySelector('#dlg').textContent.includes('Gemini Web · Deneysel tarayıcı köprüsü')"));

  // Execute the actual content script against a controlled Gemini-shaped page.
  page=new BrowserWindow({show:false,width:900,height:700,webPreferences:{contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false}});
  await page.loadURL('data:text/html;charset=utf-8,'+encodeURIComponent(`<!doctype html><html><body>
    <button data-test-id="bard-mode-menu-button">Argon</button><div class="ql-editor" contenteditable="true"></div>
    <button class="send-button">Send</button><button class="stop-button" style="display:none">Stop</button><div id="responses"></div>
    </body></html>`));
  const evalPage=code=>page.webContents.executeJavaScript(code,true);
  await evalPage(`window.sent=0;window.mode='normal';window.chrome={runtime:{id:'fixture',sendMessage:async()=>({ok:true}),onMessage:{addListener:fn=>window.extensionListener=fn}}};
    window.dispatchExtension=(message)=>new Promise(resolve=>window.extensionListener(message,{id:'fixture'},resolve));
    document.querySelector('.send-button').onclick=()=>{window.sent++;window.promptSent=document.querySelector('.ql-editor').innerText;document.querySelector('.ql-editor').innerText='';
      document.querySelector('.stop-button').style.display='block';const response=document.createElement('model-response');response.innerHTML='<message-content>partial</message-content>';document.querySelector('#responses').append(response);
      window.responseTimer=setTimeout(()=>{if(window.mode==='hang')return;response.innerHTML='<message-content><code-block><div>JSON</div><pre><code></code></pre></code-block></message-content><button data-test-id="copy-button">Copy</button>';response.querySelector('code').textContent=JSON.stringify(window.toolPayload || {syzer_tool_calls:[{name:'read_file',arguments:{path:'a.txt'}}]});document.querySelector('.stop-button').style.display='none';},150);};
    document.querySelector('.stop-button').onclick=()=>{clearTimeout(window.responseTimer);document.querySelector('.stop-button').style.display='none';};void 0;`);
  await evalPage(await fs.readFile(path.join(__dirname,'../browser-extension/gemini-web/content.js'),'utf8'));
  const sourceCode='import json\nfrom pathlib import Path\n\nROOT = Path(__file__).parent\nif __name__ == "__main__":\n    print("Köprüyü test et")\n    print("C:\\\\test\\\\todo.json")\n';
  await evalPage(`window.toolPayload=${JSON.stringify({syzer_tool_calls:[{name:'write',arguments:{file_path:'todo.py',content:sourceCode}}]})};void 0`);
  const answer=await evalPage("dispatchExtension({type:'generate',id:'one',prompt:'fixture prompt',expectedModel:'Argon',timeoutMs:10000})");
  assert.ok(answer.text.includes('syzer_tool_calls'));assert.ok(answer.text.includes('```'));assert.equal(answer.modelLabel,'Argon');
  const {webReply}=await import(pathToFileURL(path.join(__dirname,'../src/adapters/gemini-web.mjs')));
  const toolEvents=webReply(answer.text,{tools:[{type:'function',function:{name:'write'}}]});
  assert.equal(toolEvents[0].name,'write');assert.equal(JSON.parse(toolEvents[1].v).content,sourceCode);
  assert.equal(toolEvents.at(-1).finish,'tool_calls');
  assert.equal(await evalPage('window.promptSent'),'fixture prompt');assert.equal(await evalPage('window.sent'),1);
  await evalPage("document.querySelector('#responses').replaceChildren()");
  const mismatch=await evalPage("dispatchExtension({type:'generate',id:'mismatch',prompt:'do not submit',expectedModel:'Other model',timeoutMs:1000})");
  assert.equal(mismatch.errorCode,'model_mismatch');assert.equal(await evalPage('window.sent'),1);
  await evalPage("window.mode='hang';window.cancelledResult=dispatchExtension({type:'generate',id:'cancel',prompt:'cancel this',expectedModel:'Argon',timeoutMs:10000});void 0");
  await new Promise(r=>setTimeout(r,100));await evalPage("dispatchExtension({type:'cancel',id:'cancel'})");
  assert.equal((await evalPage('window.cancelledResult')).errorCode,'cancelled');
  await evalPage("document.querySelector('#responses').replaceChildren();document.querySelector('.ql-editor').innerText=''");
  assert.equal((await evalPage("dispatchExtension({type:'generate',id:'timeout',prompt:'unfinished',timeoutMs:1000})")).errorCode,'timeout');
  console.log('Gemini Web smoke passed: provider discovery, pairing UI/IPC, hidden extension DOM prompt submission, code/tool JSON preservation, model mismatch, cancellation and unfinished-response timeout. Live Google session not tested.');
}).catch(error=>{console.error(error);failed=true;}).finally(async()=>{
  ui?.destroy();page?.destroy();ctx?.pool.webBridge?.close();
  if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
  await fs.rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:50}).catch(()=>{});app.exit(failed?1:0);
});
