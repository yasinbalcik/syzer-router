const $ = id => document.getElementById(id);
async function refresh() {
  const s = await chrome.storage.local.get(['origin','token','expectedModel','tabId','enabled','status']);
  $('origin').value = s.origin || 'http://127.0.0.1:20138'; $('token').value = s.token || ''; $('model').value = s.expectedModel || '';
  $('tab').textContent = s.tabId ? `Köprüye ayrılmış sekme: ${s.tabId}` : 'Önce ayrı Gemini sekmesi açın.';
  $('status').textContent = s.status || (s.enabled ? 'Bağlanıyor…' : 'Bağlantı kapalı.');
}
$('open').onclick = async () => {
  const tab = await chrome.tabs.create({url:'https://gemini.google.com/app',active:true});
  await chrome.storage.local.set({tabId:tab.id,enabled:false,status:'Gemini sekmesinde giriş yapıp model seçin, sonra eklentiden Bağlan düğmesine basın.'}); await refresh();
};
$('form').onsubmit = async e => {
  e.preventDefault();
  try {
    const url = new URL($('origin').value.trim());
    if (url.protocol !== 'http:' || !['127.0.0.1','localhost'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('Yalnız http://127.0.0.1:PORT veya http://localhost:PORT adresi kullanın.');
    const token=$('token').value.trim(); if(!/^syz_bridge_[a-f0-9]{64}$/.test(token))throw new Error('Syzer Router’dan oluşturduğunuz eşleştirme anahtarını girin.');
    const {tabId}=await chrome.storage.local.get('tabId');const tab=tabId ? await chrome.tabs.get(tabId).catch(()=>null) : null;
    if(!tab?.url?.startsWith('https://gemini.google.com/'))throw new Error('Önce eklentiden ayrı Gemini sekmesi açın ve giriş yapın.');
    await chrome.storage.local.set({origin:url.origin,token,expectedModel:$('model').value.trim().slice(0,100),enabled:true,status:'Bağlanıyor…'});
    await chrome.runtime.sendMessage({type:'start'}); await refresh();
  } catch(error) { $('status').textContent=error.message; }
};
$('stop').onclick=async()=>{await chrome.storage.local.set({enabled:false,status:'Bağlantı kapalı.'});await chrome.runtime.sendMessage({type:'stop'});await refresh();};
chrome.storage.onChanged.addListener(changes=>{if(changes.status)$('status').textContent=changes.status.newValue;});
refresh();
