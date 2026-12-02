'use strict';
const $ = s => document.querySelector(s), slug = location.pathname.split('/').pop();
const base = `/c/${encodeURIComponent(slug)}/v1`;
let key = new URLSearchParams(location.hash.slice(1)).get('key') || '', messages = [], controller, connected = false, streaming = true;
history.replaceState(null, '', location.pathname);
$('#key').value = key;
const status = message => { $('#status').textContent = message; };
function bubble(role, text) {
  const node = document.createElement('div'), label = document.createElement('b'), content = document.createElement('span');
  node.className = `message ${role}`; label.textContent = role === 'user' ? 'Siz' : 'Model'; content.textContent = text;
  node.append(label, content); $('#messages').append(node); return content;
}
async function request(path, options = {}) {
  const r = await fetch(`${base}/${path}`, { ...options, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' } });
  if (!r.ok) { const e = await r.json().catch(() => null); throw new Error(e?.error?.message || `Bağlantı hatası (HTTP ${r.status}).`); }
  return r;
}
async function connect() {
  key = $('#key').value.trim(); $('#send').disabled = true;
  try {
    const info = await fetch('/api/public-info').then(r => r.ok ? r.json() : null).catch(() => null);
    streaming = info?.streaming !== false;
    const r = await request('models'), list = await r.json();
    $('#model').replaceChildren(...list.data.map(m => { const option = document.createElement('option'); option.value = m.id; option.textContent = m.id; return option; }));
    connected = !!list.data.length; $('#model').disabled = !connected; $('#send').disabled = !connected; $('#access').hidden = connected;
    status(connected ? 'Bağlandı · Mesaj gönderebilirsiniz.' : 'Bu bağlantıda model yok. Masaüstünde bir model seçin.');
  } catch (e) { connected = false; $('#access').hidden = false; status(e.message); }
}
$('#connect').addEventListener('submit', e => { e.preventDefault(); void connect(); });
$('#stop').onclick = () => controller?.abort();
$('#clear').onclick = () => { controller?.abort(); messages = []; $('#messages').replaceChildren(); $('#prompt').value = ''; status('Yeni sohbet.'); };
$('#model').onchange = () => { messages = []; $('#messages').replaceChildren(); status('Model değişti · Yeni sohbet.'); };
$('#compose').addEventListener('submit', async e => {
  e.preventDefault(); const text = $('#prompt').value.trim(); if (!connected || controller || !text) return;
  const pending = [...messages, { role: 'user', content: text }];
  bubble('user', text); const answer = bubble('assistant', ''); $('#prompt').value = '';
  const abort = new AbortController(); controller = abort;
  $('#send').disabled = true; $('#model').disabled = true; $('#clear').disabled = true; $('#stop').hidden = false; status('Yanıt alınıyor…');
  let reply = '';
  try {
    const r = await request('chat/completions', { method: 'POST', signal: abort.signal, body: JSON.stringify({ model: $('#model').value, messages: pending, stream: streaming }) });
    if (!streaming) {
      const payload = await r.json(); reply = payload.choices?.[0]?.message?.content || '';
      if (!reply) throw new Error('Model metin yanıtı döndürmedi.');
      answer.textContent = reply; messages = [...pending, { role: 'assistant', content: reply }]; status('Yanıt tamamlandı.'); return;
    }
    const reader = r.body.getReader(), decoder = new TextDecoder(); let buffer = '', reasoning = '', complete = false;
    const line = value => {
      if (!value.startsWith('data:')) return;
      const data = value.slice(5).trim(); if (data === '[DONE]') { complete = true; return; } if (!data) return;
      const chunk = JSON.parse(data); if (chunk.error) throw new Error(chunk.error.message || 'Model yanıtı tamamlanamadı.');
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) reply += delta.content;
      if (delta?.reasoning_content) reasoning += delta.reasoning_content;
      answer.textContent = reply || (reasoning ? `Düşünüyor…\n${reasoning}` : '');
    };
    while (true) {
      const { value, done } = await reader.read(); buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split(/\r?\n/); buffer = lines.pop(); lines.forEach(line);
      if (done) { if (buffer) line(buffer); break; }
    }
    if (!complete) throw new Error('Model bağlantısı yanıt tamamlanmadan kesildi. Tekrar deneyin.');
    if (!reply) throw new Error('Model metin yanıtı döndürmedi.');
    messages = [...pending, { role: 'assistant', content: reply }]; status('Yanıt tamamlandı.');
  } catch (err) { answer.textContent = reply || (abort.signal.aborted ? 'Yanıt durduruldu.' : err.message); status(abort.signal.aborted ? 'Durduruldu.' : err.message); }
  finally { controller = null; $('#send').disabled = !connected; $('#model').disabled = !connected; $('#clear').disabled = false; $('#stop').hidden = true; }
});
if (key) void connect();
