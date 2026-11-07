let running=false, controller, activeJob, activeTab;
chrome.storage.local.setAccessLevel?.({accessLevel:'TRUSTED_CONTEXTS'});
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const api=(s,path,options={})=>fetch(s.origin+path,{...options,headers:{authorization:'Bearer '+s.token,'content-type':'application/json'},signal:AbortSignal.any([controller.signal,AbortSignal.timeout(25000)]),cache:'no-store',redirect:'error'});
async function settings(){
  const s=await chrome.storage.local.get(['enabled','origin','token','tabId','expectedModel']);
  try{const u=new URL(s.origin);if(u.protocol!=='http:' || !['localhost','127.0.0.1'].includes(u.hostname) || u.origin!==s.origin || !/^syz_bridge_[a-f0-9]{64}$/.test(s.token))return null;}catch{return null;}
  return s.enabled&&s.tabId?s:null;
}
function stop(){controller?.abort();if(activeJob&&activeTab)chrome.tabs.sendMessage(activeTab,{type:'cancel',id:activeJob}).catch(()=>{});}
async function ready(tabId){
  for(let i=0;i<60;i++){
    controller.signal.throwIfAborted();const tab=await chrome.tabs.get(tabId).catch(()=>null);
    if(!tab)throw new Error('tab_closed');
    if(tab.status==='complete' && tab.url?.startsWith('https://gemini.google.com/')){
      const reply=await chrome.tabs.sendMessage(tabId,{type:'ping'}).catch(()=>null);if(reply?.ready)return;
    }
    await pause(500);
  }
  throw new Error('login_required');
}
async function run(){
  if(running)return;running=true;controller=new AbortController();
  try{
    while(!controller.signal.aborted){
      const s=await settings();if(!s)break;
      try{
        const response=await api(s,'/api/gemini-web/poll');
        if(response.status===401){await chrome.storage.local.set({enabled:false,status:'Eşleştirme anahtarı geçersiz veya hesap kapalı. Syzer Router’dan yeni eşleştirme oluşturun.'});break;}
        if(!response.ok)throw new Error('offline');
        await chrome.storage.local.set({status:'Yerel köprü bağlı · istek bekleniyor.'});
        const job=await response.json();if(!job)continue;
        activeJob=job.id;activeTab=s.tabId;
        let result,watch;
        try{
          await chrome.tabs.update(s.tabId,{url:'https://gemini.google.com/app'}).catch(()=>{throw new Error('tab_closed');});
          await ready(s.tabId);controller.signal.throwIfAborted();
          watch=setInterval(()=>{
            api(s,'/api/gemini-web/job?id='+encodeURIComponent(job.id)).then(async r=>{
              const body=r.ok?await r.json():null;
              if(activeJob===job.id && !body?.active)chrome.tabs.sendMessage(s.tabId,{type:'cancel',id:job.id}).catch(()=>{});
            }).catch(()=>{});
          },2000);
          await chrome.storage.local.set({status:'Gemini Web yanıtı bekleniyor…'});
          result=await chrome.tabs.sendMessage(s.tabId,{type:'generate',id:job.id,prompt:job.prompt,expectedModel:s.expectedModel||'',timeoutMs:Math.max(1000,job.timeoutMs-5000)});
        }catch(error){result={errorCode:['tab_closed','login_required'].includes(error.message)?error.message:controller.signal.aborted?'cancelled':'page_changed'};}
        finally{clearInterval(watch);activeJob=null;activeTab=null;}
        if(controller.signal.aborted)break;
        // No retry: a lost acknowledgement must not produce a second prompt.
        await api(s,'/api/gemini-web/result',{method:'POST',body:JSON.stringify({id:job.id,...result})});
      }catch{
        if(controller.signal.aborted)break;
        await chrome.storage.local.set({status:'Syzer Router’a erişilemiyor. Programı ve köprü adresini kontrol edin.'});await pause(2000);
      }
    }
  }finally{running=false;}
}
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(message.type==='heartbeat'){reply({ok:true});return;}
  if(sender.tab)return;
  if(message.type==='stop'){stop();reply({ok:true});}
  if(message.type==='start'){if(!running)run();reply({ok:true});}
});
chrome.storage.onChanged.addListener((changes,area)=>{if(area==='local' && changes.enabled?.newValue===false)stop();});
chrome.alarms.create('resume-bridge',{periodInMinutes:0.5});
chrome.alarms.onAlarm.addListener(()=>run());
chrome.runtime.onStartup.addListener(()=>run());
run();
