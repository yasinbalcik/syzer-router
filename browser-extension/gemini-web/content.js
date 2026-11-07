(() => {
  let active;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const visible=node=>!!node && !!(node.offsetWidth || node.offsetHeight || node.getClientRects().length);
  const first=selectors=>[...document.querySelectorAll(selectors)].find(visible);
  const editor=()=>first('rich-textarea [contenteditable="true"],.ql-editor[contenteditable="true"],textarea[aria-label]');
  const send=()=>first('button.send-button,button[aria-label*="Send" i],button[aria-label*="Gönder" i]');
  const stopButton=()=>first('button.stop-button,button[aria-label*="Stop response" i],button[aria-label*="Stop generating" i],button[aria-label*="Yanıtı durdur" i],button[aria-label*="Durdur" i]');
  const responses=()=>[...document.querySelectorAll('model-response')];
  const modelLabel=()=>first('[data-test-id="bard-mode-menu-button"],button[aria-label*="model" i],.input-area-switch')?.innerText?.trim() || '';
  const responseText=node=>{
    const root=node.querySelector('message-content,.model-response-text,.markdown') || node;
    const copy=root.cloneNode(true);copy.querySelectorAll('button,mat-icon,.thoughts-container,[data-test-id="thoughts-container"]').forEach(n=>n.remove());
    // Keep code fences/language so code and the experimental tool JSON survive UI formatting.
    copy.querySelectorAll('code-block').forEach(block=>{const code=block.querySelector('code,pre');if(code){const pre=document.createElement('pre');pre.textContent=code.textContent;block.replaceWith(pre);}});
    copy.querySelectorAll('pre').forEach(pre=>{pre.textContent='\n```\n'+(pre.querySelector('code')?.textContent || pre.textContent)+'\n```\n';});
    copy.querySelectorAll('p,div,h1,h2,h3,h4,li,blockquote,br').forEach(node=>node.append(document.createTextNode('\n')));
    return (copy.innerText || copy.textContent || '').trim();
  };
  async function generate(message){
    if(active)return {errorCode:'busy'};
    const state={id:message.id,cancelled:false};active=state;
    const heartbeat=setInterval(()=>chrome.runtime.sendMessage({type:'heartbeat'}).catch(()=>{}),10000);
    const deadline=Date.now()+Math.min(180000,Math.max(1000,message.timeoutMs||175000));
    try{
      if(typeof message.prompt!=='string' || !message.prompt || message.prompt.length>250000)return {errorCode:'page_changed'};
      const editorDeadline=Math.min(deadline,Date.now()+15000);
      while(!editor() && Date.now()<editorDeadline){if(state.cancelled)return {errorCode:'cancelled'};await sleep(300);}
      const input=editor();if(!input)return {errorCode:'login_required'};
      if(stopButton() || responses().length || (input.innerText || input.value || '').trim())return {errorCode:'busy'};
      const label=modelLabel();if(message.expectedModel && !label.toLocaleLowerCase().includes(message.expectedModel.toLocaleLowerCase()))return {errorCode:'model_mismatch'};
      input.focus();
      if(input.tagName==='TEXTAREA'){
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,message.prompt);
        input.dispatchEvent(new Event('input',{bubbles:true}));
      }else{
        const selection=getSelection(),range=document.createRange();range.selectNodeContents(input);selection.removeAllRanges();selection.addRange(range);
        if(!document.execCommand('insertText',false,message.prompt))return {errorCode:'page_changed'};
        input.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:message.prompt}));
      }
      let button;
      for(let i=0;i<30;i++){if(state.cancelled)return {errorCode:'cancelled'};button=send();if(button&&!button.disabled&&button.getAttribute('aria-disabled')!=='true')break;await sleep(100);}
      if(!button || button.disabled || button.getAttribute('aria-disabled')==='true')return {errorCode:'page_changed'};
      button.click();
      let previous='',stableAt=Date.now();
      while(Date.now()<deadline){
        if(state.cancelled){stopButton()?.click();return {errorCode:'cancelled'};}
        const generating=!!stopButton();
        const last=responses().at(-1),text=last?responseText(last):'';
        if(text!==previous){previous=text;stableAt=Date.now();}
        const complete=last && !!last.querySelector('button[data-test-id="copy-button"],button[data-test-id="copy-response-button"],button.copy-button,button[aria-label*="Copy" i],button[aria-label*="Kopyala" i],.response-footer');
        if(text && !generating && complete && Date.now()-stableAt>2000)return {text,modelLabel:label};
        if(first('[data-test-id="error-message"],.error-message'))return {errorCode:'generation_failed'};
        await sleep(250);
      }
      stopButton()?.click();return {errorCode:'timeout'};
    }catch{return {errorCode:'page_changed'};}
    finally{clearInterval(heartbeat);if(active===state)active=null;}
  }
  chrome.runtime.onMessage.addListener((message,sender,reply)=>{
    if(sender.id!==chrome.runtime.id)return;
    if(message.type==='ping'){reply({ready:document.readyState==='complete'});return;}
    if(message.type==='cancel'){if(active?.id===message.id){active.cancelled=true;stopButton()?.click();}reply({ok:true});return;}
    if(message.type==='generate'){generate(message).then(reply);return true;}
  });
})();
