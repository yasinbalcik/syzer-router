const path = require('node:path');
const { copyFile, rename } = require('node:fs/promises');
const { randomBytes, randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');

// A corrupt profile must never be silently replaced by an empty one.
module.exports = async function startupRecovery({app,dialog,shell,dir}) {
  for (;;) {
    const {response}=await dialog.showMessageBox({type:'error',title:'Syzer Router · Kayıt kurtarma',
      message:'Ayar dosyası okunamıyor; sağlam bir otomatik yedek bulunamadı.',
      detail:`Kayıt dosyası bozulmuş veya şifresi çözülemiyor. Mevcut hesaplar otomatik olarak sıfırlanmadı.\n\n${path.join(dir,'config.json')}\n\nBir yedeğiniz varsa önce kayıt klasörünü açıp dosyaları koruyun. Yeni boş profil oluşturursanız hesapları, bağlantıları ve cihazları yeniden eklemeniz gerekir; bozuk dosyanın kopyası saklanır.`,
      buttons:['Kapat','Kayıt klasörünü aç','Yeni boş profil oluştur'],defaultId:0,cancelId:0,noLink:true});
    if(response===1){await shell.openPath(dir);continue;}
    if(response!==2)return false;
    const {Store}=await import(pathToFileURL(path.join(__dirname,'../src/storage.mjs')).href);
    const file=path.join(dir,'config.json'),suffix=`.corrupt-${Date.now()}-${randomUUID().slice(0,8)}`;
    for(const original of [file,file+'.bak',file+'.tmp',file+'.bak.tmp']){
      try {await copyFile(original,original+suffix);}catch(error){if(error.code!=='ENOENT')throw error;}
    }
    // Keep the old history for manual recovery, but never resurrect a reset profile automatically.
    const history=path.resolve(dir,'backups'),archived=path.resolve(dir,'backups.before-reset-'+Date.now()+'-'+randomUUID().slice(0,8));
    if(path.dirname(history)!==path.resolve(dir) || path.dirname(archived)!==path.resolve(dir))throw new Error('Invalid recovery directory');
    try{await rename(history,archived);}catch(error){if(error.code!=='ENOENT')throw error;}
    const store=new Store(dir);
    await store._write({...Store.defaults(),webKey:'syz_web_'+randomBytes(24).toString('hex')});
    app.relaunch();app.exit(0);return true;
  }
};
