// Arayüzsüz çalıştırma (sunucu/test için): node src/headless.mjs
import { createApp } from './manager.mjs';
import { createServer } from './gateway.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const dir = process.env.SYZER_DATA_DIR || join(homedir(), '.syzer-router');
const port = Number(process.env.SYZER_PORT || 20138);
const ctx = await createApp({ dir });
import { networkView } from './network.mjs';
createServer(ctx).listen(port, '0.0.0.0', () => {
  console.log(`Syzer Router web ve geçit: http://127.0.0.1:${port}  (veri: ${dir})\nAPI anahtarı: ${ctx.store.get().gatewayKey}\nWeb yönetim anahtarı: ${ctx.store.get().webKey}`);
  console.log(ctx.store.get().allowLan ? `LAN: ${networkView(port).urls.join(', ')}` : 'LAN kapalı. Yerel web arayüzünde Ayarlar bölümünden açabilirsiniz.');
});
