// Exercise the actual desktop entry point with an isolated profile and no user secrets.
const {app,BrowserWindow,dialog}=require('electron');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'syzer-startup-test-'));
app.setPath('userData',profile);app.setPath('sessionData',profile);
process.env.SYZER_DATA_DIR=path.join(profile,'data');process.env.SYZER_PORT='0';
const corrupt=process.argv.includes('--corrupt'),recover=process.argv.includes('--recover');let recoveryDialog=false;
if(corrupt || recover){
  fs.mkdirSync(process.env.SYZER_DATA_DIR,{recursive:true});fs.writeFileSync(path.join(process.env.SYZER_DATA_DIR,'config.json'),Buffer.alloc(1000));
  if(recover)fs.writeFileSync(path.join(process.env.SYZER_DATA_DIR,'config.json.bak'),JSON.stringify({format:'plain',payload:{version:1,gatewayKey:'synthetic-gateway',webKey:'synthetic-web',providers:[],accounts:{},connections:[],combos:[]}}));
}
dialog.showErrorBox=(_title,message)=>{console.error('Unexpected startup failure:',message);app.exit(1);};
const timeout=setTimeout(()=>{console.error('Startup timed out');app.exit(1);},10000);
dialog.showMessageBox=async(...args)=>{const options=args.at(-1);recoveryDialog=true;assert.equal(options.type,corrupt?'error':'warning');return {response:0};};
const nativeExit=app.exit.bind(app);
app.exit=code=>{
  if(corrupt){try{assert.equal(code,1);assert.equal(recoveryDialog,true);assert.ok(fs.readFileSync(path.join(process.env.SYZER_DATA_DIR,'config.json')).every(byte=>byte===0));clearTimeout(timeout);console.log('Corrupt desktop startup passed: recovery dialog, no raw parse error and no silent reset.');return nativeExit(0);}catch(error){console.error(error);return nativeExit(1);}}
  return nativeExit(code);
};
app.on('browser-window-created',(_event,win)=>{
  win.hide();
  win.webContents.once('did-finish-load',async()=>{
    try{
      const access=await win.webContents.executeJavaScript("window.api.saveUpdateAccess('synthetic-update-access')");
      assert.equal(access.authorized,true);assert.equal(JSON.stringify(access).includes('synthetic-update-access'),false);
      assert.equal(fs.readFileSync(path.join(profile,'update-access.bin')).includes('synthetic-update-access'),false);
      await win.webContents.executeJavaScript("window.api.saveUpdateAccess('')");
      assert.equal((await win.webContents.executeJavaScript('window.api.updateState()')).authorized,false);
      const state=await win.webContents.executeJavaScript('window.api.state()');assert.equal(state.providers.length,0);assert.ok(fs.existsSync(path.join(profile,'data/config.json.bak')));if(recover){assert.equal(recoveryDialog,true);assert.ok(fs.readdirSync(process.env.SYZER_DATA_DIR).some(name=>name.startsWith('config.json.corrupt-')));}clearTimeout(timeout);console.log('Actual desktop startup passed: real boot, gateway, preload/IPC, encrypted update access and renderer'+(recover?' after automatic snapshot recovery.':'.'));app.exit(0);
    }
    catch(error){console.error(error);app.exit(1);}
  });
});
process.on('exit',()=>{if(path.dirname(profile)===os.tmpdir()&&path.basename(profile).startsWith('syzer-startup-test-'))try{fs.rmSync(profile,{recursive:true,force:true,maxRetries:2});}catch{}});
require('../electron/main.cjs');
