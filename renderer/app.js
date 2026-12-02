'use strict';
const $ = s => document.querySelector(s);
let S = null, tab = 'overview', toastTimer, activityFilter = '', notificationDraft = null;
let analyticsPeriod = 7, analyticsGroup = 'providerId', analyticsConnection = '', analyticsDay = '', diagnosticsMode = 'open', diagnosticsConnection = '';
const providerPages = new Map(), providerPageSize = 5;

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => t.hidden = true, 4500); }
async function act(fn, ok) { try { const r = await fn(); if (ok) toast(ok); await load(); return r; } catch (e) { toast(e.message || 'İşlem başarısız.'); } }
const fmt = t => t ? new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(t)) : '-';
const num = n => new Intl.NumberFormat('tr-TR').format(n || 0);
const networkLabel = url => S.network?.addresses?.find(a => url === a.url || url.startsWith(a.url + '/'))?.label || 'Yerel ağ';
const googleProvider = p => ['gemini-oauth', 'antigravity'].includes(p.oauth?.mode);
const oauthLabel = p => googleProvider(p) ? 'Google ile giriş' : ['chatgpt', 'codex'].includes(p.oauth?.mode) ? 'Continue with ChatGPT' : 'OAuth ile giriş';

function dialog(title, body, actions) {
  const d = $('#dlg'); d.replaceChildren(h('h2', {}, title), body, h('div', { class: 'actions' }, actions(d)));
  if (!d.open) d.showModal(); return d;
}
const closeBtn = d => h('button', { class: 'b', type: 'button', onclick: () => d.close() }, 'Kapat');

async function load() { S = await window.api.state(); $('#gate-url').textContent = window.api.browser ? location.host : `127.0.0.1:${S.port}`; render(); }
function render() {
  const scrollTop = $('#view').parentElement.scrollTop;
  $('#view').replaceChildren(({ capacity: capacityPage, sharing: publicSharesPage, setup: setupPage, devices: devicesPage, requests: requestsPage, backup: backupPage, overview, providers, connections, combos, activity: activityPage, analytics: analyticsPage, diagnostics: diagnosticsPage, settings })[tab]());
  document.querySelectorAll('#nav button').forEach(b => { b.classList.toggle('on', b.dataset.tab === tab); b.setAttribute('aria-current', b.dataset.tab === tab ? 'page' : 'false'); });
  $('#page-title').textContent = ({ capacity: 'Hesap kapasitesi', sharing: 'İnternetten paylaş', setup:'Kurulum sihirbazı', devices: 'Cihazlar', requests: 'Canlı istekler', backup: 'Yedekleme', overview: 'Çalışma alanı', providers: 'Sağlayıcılar', connections: 'Bağlantılar', combos: 'Yedek zincirleri', activity: 'Etkinlik', analytics: 'Kullanım analizi', diagnostics: 'Teşhis', settings: 'Ayarlar' })[tab];
  $('#view').parentElement.scrollTop = scrollTop;
}
function navigate(next) { tab = next; $('#view').parentElement.scrollTop = 0; render(); }
const ago = time => !time ? 'Henüz kullanılmadı' : Date.now() - time < 60000 ? 'Az önce' : Date.now() - time < 3600000 ? `${Math.floor((Date.now() - time) / 60000)} dk önce` : fmt(time);
const waitText = ms => ms < 60000 ? `${Math.ceil(ms / 1000)} sn` : `${Math.ceil(ms / 60000)} dk`;
function pageHead(kicker, title, description, actions) { return h('div', { class: 'page-head' }, h('div', {}, h('div', { class: 'eyebrow' }, kicker), h('h1', {}, title), h('p', { class: 'sub' }, description)), h('div', { class: 'row' }, actions)); }
function eventText(e) {
  if (e.type === 'request_error') return e.diagnosis || 'İstek tamamlanamadı';
  if (e.type === 'account_limited') return `${e.accountLabel} · ${e.reason === 'model_capacity' ? e.diagnosis || 'Model kapasitesi geçici olarak dolu' : e.reason === 'quota' ? 'Kota veya bakiye doldu' : e.reason === 'auth' ? 'Anahtar / hesap doğrulaması reddedildi' : e.reason==='model_access' ? 'Yalnız bu modele erişim reddedildi' : 'Kullanım limiti'}${e.until ? e.until > Date.now() ? ` · ${waitText(e.until - Date.now())} bekleme` : ' · Bekleme süresi doldu' : ''}`;
  if (e.type === 'route_changed') return `${[e.previousProviderName, e.previousAccountLabel || 'Önceki hesap'].filter(Boolean).join(' · ')} → ${[e.providerName, e.accountLabel].filter(Boolean).join(' · ')}`;
  if (e.type === 'route_started') return `${e.accountLabel} ile yönlendirme başladı`;
  if (e.type === 'quota_low') return `${e.accountLabel} · Kalan kota %${Math.round(e.remainingPercent)}`;
  if (e.type === 'connection_test') return e.ok ? 'Bağlantı testi başarılı' : 'Bağlantı testi tamamlanamadı';
  if (e.type === 'launched') return `${S.cliTargets.find(t => t.id === e.target)?.name || e.target} başlatıldı`;
  return 'Bağlantı durumu güncellendi';
}
function eventList(events) {
  return events.length ? h('div', { class: 'event-list' }, events.map(e => h('div', { class: 'event-row' }, h('span', { class: `event-dot ${['account_limited', 'quota_low'].includes(e.type) || e.ok === false ? 'warning' : ''}` }, e.type === 'route_changed' ? '⇄' : e.type === 'launched' ? '↗' : e.type === 'quota_low' ? '!' : '✓'), h('div', { class: 'grow' }, h('b', {}, eventText(e)), h('div', { class: 'small mut' }, e.connectionId ? e.connectionName : e.providerName || 'Kota bildirimi', e.model ? ` · ${e.model}` : '')), h('time', { class: 'small mut', title: fmt(e.at) }, ago(e.at))))) : h('div', { class: 'empty compact' }, h('span', { class: 'empty-symbol' }, '◷'), h('h2', {}, 'Henüz bir etkinlik yok'), h('p', {}, 'Bağlantıları kullandıkça geçişler ve test sonuçları burada görünür.'));
}
function overview() {
  return workspacePage();
}
function activityPage() {
  const filter = h('select', { 'aria-label': 'Etkinlik bağlantı filtresi', onchange: e => { activityFilter = e.target.value; render(); } }, h('option', { value: '' }, 'Tüm bağlantılar'), S.connections.map(c => h('option', { value: c.id }, c.name)));
  filter.value = activityFilter;
  const events = (S.activity || []).filter(e => !activityFilter || e.connectionId === activityFilter);
  return h('div', {}, pageHead('İŞLEYİŞ', 'Etkinlik', 'Hangi hesap kullanıldı, ne zaman ve neden değişti? Son 200 olay burada.', filter), h('div', { class: 'card activity-card' }, eventList(events)));
}

function insightsDay(time) { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(time).map(p => [p.type, p.value])); return `${p.year}-${p.month}-${p.day}`; }
function sumUsage(rows) {
  const total = { requests: 0, successes: 0, failures: 0, cancelled: 0, inputTokens: 0, outputTokens: 0, usageKnown: 0, latencyTotalMs: 0, latencyCount: 0,cacheReadTokens:0,cacheReadKnown:0,cacheWriteTokens:0,cacheWriteKnown:0,reasoningTokens:0,reasoningKnown:0,reportedCostUSD:0,reportedCostKnown:0,estimatedCostUSD:0,estimatedCostKnown:0 };
  for (const row of rows) for (const key of Object.keys(total)) total[key] += Number(row[key]) || 0;
  return total;
}
function analyticsPage() {
  const days = Array.from({ length: analyticsPeriod }, (_, i) => insightsDay(Date.now() - (analyticsPeriod - i - 1) * 86400000));
  const rows = (S.analytics?.daily || []).filter(r => r.day >= days[0] && r.day <= days.at(-1) && (!analyticsConnection || r.connectionId === analyticsConnection));
  const selected = analyticsDay ? rows.filter(r => r.day === analyticsDay) : rows, total = sumUsage(selected), completed = total.requests - total.cancelled;
  const period = h('select', { 'aria-label': 'Analiz dönemi', onchange: e => { analyticsPeriod = Number(e.target.value); analyticsDay = ''; render(); } }, h('option', { value: '7' }, 'Son 7 gün'), h('option', { value: '30' }, 'Son 30 gün')); period.value = String(analyticsPeriod);
  const group = h('select', { 'aria-label': 'Analiz gruplaması', onchange: e => { analyticsGroup = e.target.value; render(); } }, h('option', { value: 'providerId' }, 'Sağlayıcı bazında'), h('option', { value: 'model' }, 'Model bazında'), h('option', { value: 'accountId' }, 'Hesap bazında')); group.value = analyticsGroup;
  const connection = h('select', { 'aria-label': 'Analiz bağlantı filtresi', onchange: e => { analyticsConnection = e.target.value; analyticsDay = ''; render(); } }, h('option', { value: '' }, 'Tüm bağlantılar'), S.connections.map(c => h('option', { value: c.id }, c.name))); connection.value = analyticsConnection;
  const wrap = h('div', {}, pageHead('KAYNAKLARINIZ NEREYE GİDİYOR?', 'Kullanım analizi', 'Gerçek isteklerden ölçülen kullanım. İstanbul saatine göre günlük görünüm.', h('div', { class: 'analytics-filters' }, period, group, connection)));
  const values = [[num(total.requests), 'İstek', `${num(total.successes)} başarılı · ${num(total.cancelled)} iptal`], [total.usageKnown ? num(total.inputTokens + total.outputTokens) : '—', 'Bildirilen token', `${num(total.usageKnown)} / ${num(total.requests)} istekte veri var`], [total.latencyCount ? `${num(Math.round(total.latencyTotalMs / total.latencyCount))} ms` : '—', 'Ort. yanıt süresi', 'Başarılı isteğin tamamlanma süresi'], [completed ? `%${num(Math.round(total.failures / completed * 1000) / 10)}` : '—', 'Hata oranı', `${num(total.failures)} hata · iptaller hariç`]];
  wrap.append(h('div', { class: 'metrics analytics-metrics' }, values.map(([value, label, detail]) => h('div', { class: 'metric' }, h('span', { class: 'mut' }, label), h('strong', {}, value), h('div', { class: 'small mut' }, detail)))));
  const dollars=value=>new Intl.NumberFormat('tr-TR',{style:'currency',currency:'USD',maximumFractionDigits:6}).format(value);
  const details=[['Girdi',total.inputTokens,total.usageKnown,false],['Çıktı',total.outputTokens,total.usageKnown,false],['Cache okuma',total.cacheReadTokens,total.cacheReadKnown,false],['Cache yazma',total.cacheWriteTokens,total.cacheWriteKnown,false],['Düşünme tokenı',total.reasoningTokens,total.reasoningKnown,false],['Bildirilen API ücreti',total.reportedCostUSD,total.reportedCostKnown,true],['Tahmini API ücreti',total.estimatedCostUSD,total.estimatedCostKnown,true]];
  wrap.append(h('div',{class:'metrics usage-detail-metrics'},details.map(([label,value,known,money])=>h('div',{class:'metric'},h('span',{class:'mut'},label),h('strong',{},known?(money?dollars(value):num(value)):'—'),h('div',{class:'small mut'},`${num(known)} / ${num(total.requests)} istekte ${money?'ücret':'ölçüm'} var`)))));
  wrap.append(h('p',{class:'small mut'},'Cache okuma/yazma girişin, düşünme tokenları çıktının alt kümesidir; toplama tekrar eklenmez. Eksik ölçümler — görünür. Tahmin yalnız API ayarlarındaki model fiyatlarıyla hesaplanır; bildirilmeyen cache için standart giriş fiyatı kullanılır. Abonelik kullanımı API faturası değildir.'));
  const daily = days.map(day => ({ day, ...sumUsage(rows.filter(r => r.day === day)) })), max = Math.max(1, ...daily.map(r => r.requests));
  const chart = h('div', { class: 'usage-chart', 'aria-label': 'Günlük istek grafiği' });
  for (const d of daily) chart.append(h('button', { class: `day-bar${analyticsDay === d.day ? ' selected' : ''}`, title: `${d.day}: ${d.requests} istek · ${d.successes} başarılı · ${d.failures} hata · ${d.cancelled} iptal`, 'aria-label': `${d.day}: ${d.requests} istek`, 'aria-pressed': analyticsDay === d.day, onclick: () => { analyticsDay = analyticsDay === d.day ? '' : d.day; render(); } }, h('span', { class: 'bar-stack' }, h('span', { class: 'bar-cancelled', 'data-height': d.cancelled / max }), h('span', { class: 'bar-failure', 'data-height': d.failures / max }), h('span', { class: 'bar-success', 'data-height': d.successes / max })), h('span', { class: 'bar-date' }, analyticsPeriod === 7 || days.indexOf(d.day) % 5 === 0 ? d.day.slice(8) + '/' + d.day.slice(5, 7) : '')));
  // CSP permits stylesheet rules, not inline style attributes.
  const heights = Array.from(chart.querySelectorAll('[data-height]')); heights.forEach(el => el.classList.add(`bar-h-${Math.round(Number(el.dataset.height) * 100)}`));
  wrap.append(h('div', { class: 'card chart-card' }, h('header', {}, h('div', {}, h('h2', {}, analyticsDay ? `${analyticsDay} seçildi` : 'Günlük istekler'), h('div', { class: 'small mut' }, 'Bir günü seçerek aşağıdaki ölçümleri filtreleyin.')), h('div', { class: 'chart-legend' }, h('span', { class: 'legend-success' }, 'Başarılı'), h('span', { class: 'legend-failure' }, 'Hata'), h('span', { class: 'legend-cancelled' }, 'İptal'))), chart));
  const groups = new Map();
  for (const r of selected) { const key = analyticsGroup === 'model' ? JSON.stringify([r.providerId, r.model]) : r[analyticsGroup] || 'unknown'; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(r); }
  const names = { providerId: 'Sağlayıcı', model: 'Model', accountId: 'Hesap' };
  const table = h('table', { class: 'analytics-table' }, h('thead', {}, h('tr', {}, [names[analyticsGroup], 'İstek', 'Başarı', 'Girdi', 'Çıktı', 'Cache oku / yaz', 'Ücret · USD', 'Ort. süre', 'Hata'].map(t => h('th', {}, t)))));
  const body = h('tbody', {});
  for (const items of [...groups.values()].sort((a, b) => sumUsage(b).requests - sumUsage(a).requests)) {
    const v = sumUsage(items), r = items[0], denominator = v.requests - v.cancelled;
    const label = analyticsGroup === 'providerId' ? r.providerName : analyticsGroup === 'accountId' ? r.accountLabel : r.model || 'Model seçilmedi';
    body.append(h('tr', {}, h('td', {}, h('b', {}, label), analyticsGroup !== 'providerId' ? h('div', { class: 'small mut' }, r.providerName) : null), h('td', {}, num(v.requests)), h('td', {}, denominator ? `%${num(Math.round(v.successes / denominator * 1000) / 10)}` : '—'),h('td',{},v.usageKnown?num(v.inputTokens):'—'),h('td',{},v.usageKnown?num(v.outputTokens):'—'),h('td',{},`${v.cacheReadKnown?num(v.cacheReadTokens):'—'} / ${v.cacheWriteKnown?num(v.cacheWriteTokens):'—'}`),h('td',{},v.reportedCostKnown?h('div',{},`${dollars(v.reportedCostUSD)} bildirilen`):null,v.estimatedCostKnown?h('div',{class:'small mut'},`${dollars(v.estimatedCostUSD)} tahmini`):null,!v.reportedCostKnown&&!v.estimatedCostKnown?'—':null), h('td', {}, v.latencyCount ? `${num(Math.round(v.latencyTotalMs / v.latencyCount))} ms` : '—'), h('td', { class: v.failures ? 'danger-text' : '' }, num(v.failures))));
  }
  table.append(body);
  wrap.append(h('div', { class: 'card' }, h('header', {}, h('h2', {}, `${names[analyticsGroup]} karşılaştırması`), h('button', { class: 'text-button', onclick: () => navigate('diagnostics') }, 'Hataları incele →')), groups.size ? h('div', { class: 'table-scroll' }, table) : h('div', { class: 'empty compact' }, h('span', { class: 'empty-symbol' }, '▥'), h('h2', {}, 'Bu dönem için ölçüm yok'), h('p', {}, 'Model istekleri tamamlandıkça gerçek kullanım burada görünür. Önceki dönemler için veri üretilmez.'))));
  wrap.append(h('p', { class: 'small mut analytics-footnote' }, 'Tokenlar yalnızca sağlayıcının bildirdiği tam ölçümlerden toplanır. Yeniden denemeler tek isteği çoğaltmaz. Hesap/model satırları son hedefi gösterir; süre yedek denemelerini de kapsar. İptaller hata oranına dahil değildir. Son 90 gün / en fazla 5.000 günlük yönlendirme özeti tutulur.', S.analytics?.startedAt ? ` Ölçüm başlangıcı: ${fmt(S.analytics.startedAt)}.` : ' Ölçüm ilk istekle başlar.'));
  return wrap;
}
function diagnosticsPage() {
  const mode = h('select', { 'aria-label': 'Teşhis durumu', onchange: e => { diagnosticsMode = e.target.value; render(); } }, h('option', { value: 'open' }, 'Açık sorunlar'), h('option', { value: 'resolved' }, 'Düzelenler'), h('option', { value: 'all' }, 'Tüm teşhisler')); mode.value = diagnosticsMode;
  const connection = h('select', { 'aria-label': 'Teşhis bağlantı filtresi', onchange: e => { diagnosticsConnection = e.target.value; render(); } }, h('option', { value: '' }, 'Tüm bağlantılar'), S.connections.map(c => h('option', { value: c.id }, c.name))); connection.value = diagnosticsConnection;
  const rows = (S.diagnostics || []).filter(r => (!diagnosticsConnection || r.connectionId === diagnosticsConnection) && (diagnosticsMode === 'all' || diagnosticsMode === 'resolved' ? diagnosticsMode === 'all' || !!r.resolvedAt : !r.resolvedAt));
  const wrap = h('div', {}, pageHead('NEDENİNİ ANLAYIN, SONRA ÇÖZÜN', 'Teşhis', 'Otomatik hata sınıflandırması ve uygulanabilir çözüm adımları.', h('div', { class: 'analytics-filters' }, mode, connection)));
  if (!rows.length) wrap.append(h('div', { class: 'card empty' }, h('span', { class: 'empty-symbol' }, '✓'), h('h2', {}, diagnosticsMode === 'open' ? 'Açık sorun görünmüyor' : 'Bu filtrede teşhis yok'), h('p', {}, 'Gerçek bir istekte sorun olduğunda nedeni ve sonraki adım burada görünür.')));
  for (const r of rows) wrap.append(h('article', { class: 'card diagnosis-card', 'data-diagnosis-code': r.code }, h('header', {}, h('div', { class: 'row' }, h('span', { class: `event-dot ${r.resolvedAt ? '' : 'warning'}` }, r.resolvedAt ? '✓' : '!'), h('div', {}, h('h2', {}, r.title), h('div', { class: 'small mut' }, [r.connectionName, r.providerName, r.accountLabel, r.model].filter(Boolean).join(' · ')))), h('span', { class: `status-pill ${r.resolvedAt ? 'ready' : ''}` }, r.resolvedAt ? 'Düzeldi' : 'İşlem gerekli')),
    h('p', { class: 'diagnosis-advice' }, r.detail), h('div', { class: 'row between diagnosis-footer' }, h('div', { class: 'small mut' }, `${r.occurrences} kez görüldü · Son: ${ago(r.lastAt)}${r.resolvedAt ? ` · Başarılı istekle düzeldi: ${ago(r.resolvedAt)}` : ''}`), h('button', { class: 'b', onclick: () => { if (r.action === 'providers') { navigate('providers'); } else { const c = S.connections.find(c => c.id === r.connectionId); if (c) connDialog(c); else toast('Bu bağlantı artık mevcut değil.'); } } }, r.action === 'providers' ? 'Hesapları aç' : 'Bağlantıyı düzenle'))));
  return wrap;
}

// ------------------------------------------------------------------ Sağlayıcılar
function quotaText(a) {
  if (a.webBridge) return h('span', { class: `badge ${a.webBridge.connected ? 'ok' : 'warn'}`, title: a.webBridge.modelLabel || 'Gerçek modeli Gemini sekmesinde seçin' }, !a.enabled ? 'Kapalı' : a.webBridge.connected ? 'Tarayıcı bağlı' : 'Tarayıcı bağlı değil');
  const q = a.quota;
  if (a.apiKeyVerification?.status === 'invalid') return h('span', { class: 'badge bad', title: a.apiKeyVerification.reason }, 'Anahtar reddedildi');
  if(a.modelVerification?.status==='denied')return h('span',{class:'badge warn',title:`${a.modelVerification.model}: HTTP ${a.modelVerification.httpStatus} · ${fmt(a.modelVerification.checkedAt)}`},'Son model isteği reddedildi');
  if(a.modelVerification?.status==='error')return h('span',{class:'badge warn',title:`${a.modelVerification.model || ''}: ${a.modelVerification.reason || 'İstek tamamlanamadı'} · ${fmt(a.modelVerification.checkedAt)}`},'Son model isteği başarısız');
  if (a.blocked) return h('span', { class: 'badge warn' }, (a.blocked.reason === 'quota' ? 'Kota/bakiye bitti' : 'Bekliyor') + ' · ' + fmt(a.blocked.until));
  if (!a.enabled) return h('span', { class: 'badge' }, 'Kapalı');
  if (a.apiKeyVerification?.status === 'invalid') return h('span', { class: 'badge bad', title: a.apiKeyVerification.reason }, 'Anahtar reddedildi');
  if (q?.error) return h('span', { class: 'badge bad', title: q.error }, 'Sorgu hatası');
  if (q?.balance) return h('span', { class: `badge ${q.balance.amount > 0 ? 'ok' : 'warn'}` }, `Bakiye ${num(q.balance.amount)} ${q.balance.currency || ''}`);
  if(q?.keyLimit)return h('span',{class:'badge',title:q.note},`Anahtar limiti ${num(q.keyLimit.amount)} ${q.keyLimit.currency}`);
  const remainingWindows = (q?.windows || []).map(w => w.remainingPercent).filter(Number.isFinite);
  if (remainingWindows.length) {
    const remaining = Math.min(...remainingWindows);
    return h('span', { class: `badge ${remaining > 10 ? 'ok' : 'warn'}`, title: 'Bildirilen dönemlerdeki en düşük kalan oran' }, `Kalan %${num(Math.round(remaining * 10) / 10)}`);
  }
  const fractions = (q?.buckets || []).map(b => b.remainingFraction).filter(n => typeof n === 'number' && Number.isFinite(n));
  if (fractions.length) { const remaining = Math.round(Math.max(0, Math.min(1, Math.min(...fractions))) * 100); return h('span', { class: `badge ${remaining ? 'ok' : 'warn'}`, title: 'Sorgulanan model kotalarındaki en düşük kalan oran' }, `Kalan %${remaining}`); }
  if (a.apiKeyVerification?.status === 'authenticated') return h('span', { class: 'badge', title: `Kontrol: ${fmt(a.apiKeyVerification.checkedAt)}. ${a.apiKeyVerification.modelTested ? "Gerçek model yanıtı doğrulandı." : "Model isteği denenmedi."}` }, a.apiKeyVerification.modelTested ? 'Model yanıtı doğrulandı' : 'Kimlik doğrulandı');
  if (a.apiKeyVerification?.status === 'unverified') return h('span', { class: 'badge warn', title: a.apiKeyVerification.reason }, 'Doğrulanamadı');
  return h('span', { class: 'badge' }, a.authType === 'oauth' ? 'Kullanım bilinmiyor' : 'Kontrol edilmedi');
}

function providers() {
  const wrap = h('div', {}, pageHead('TÜM HESAPLARINIZ, TEK YERDE', 'Sağlayıcılar', 'Abonelik ve API hesaplarınızı bağlayın. Kullanımı ve hesap önceliklerini yönetin.', h('button', { class: 'b p', onclick: addProviderDialog }, '+ Sağlayıcı ekle')));
  if (!S.providers.length) wrap.append(h('div', { class: 'card empty' }, 'Henüz sağlayıcı yok. DeepSeek, OpenRouter, NVIDIA, xAI, Anthropic, Gemini veya özel bir uç nokta ekleyin.'));
  for (const p of S.providers) {
    const pages = Math.max(1, Math.ceil(p.accounts.length / providerPageSize));
    const page = Math.max(0, Math.min(providerPages.get(p.id) || 0, pages - 1));
    providerPages.set(p.id, page);
    const offset = page * providerPageSize, visible = p.accounts.slice(offset, offset + providerPageSize);
    const changePage = next => { providerPages.set(p.id, next); render(); };
    const pager = () => h('nav', {class:'row between account-pagination','aria-label':`${p.name}: hesap sayfaları`},
      h('span',{class:'small mut'},`${num(offset+1)}–${num(offset+visible.length)} / ${num(p.accounts.length)} hesap`),
      h('div',{class:'row'},
        h('button',{class:'b',disabled:page===0,'aria-label':`${p.name}: önceki sayfa`,onclick:()=>changePage(page-1)},'← Önceki'),
        h('select',{'aria-label':`${p.name}: sayfa seç`,onchange:e=>changePage(Number(e.target.value))},Array.from({length:pages},(_,i)=>h('option',{value:i,selected:i===page},`${i+1} / ${pages}`))),
        h('button',{class:'b',disabled:page===pages-1,'aria-label':`${p.name}: sonraki sayfa`,onclick:()=>changePage(page+1)},'Sonraki →')));
    const card = h('div', { class: 'card', 'data-provider-id':p.id },
      h('header', {class:'provider-header'}, h('div', {}, h('h2', { title: p.baseUrl }, p.name), h('div', { class: 'mut small' }, `${p.accounts.length} hesap · ${p.type==='gemini-web' ? 'Deneysel tarayıcı köprüsü' : p.oauth ? 'Abonelik / OAuth' : 'API anahtarı'}`), h('div', { class: 'mut small mono' }, p.baseUrl)),
        h('div', { class: 'row' },
          h('button', { class: 'b', onclick: () => modelsDialog(p) }, 'Modeller'),
          !p.oauth && p.type!=='gemini-web' ? h('button',{class:'b',onclick:()=>providerSettingsDialog(p)},'API ayarları') : null,
          h('button', { class: 'b', onclick: () => p.type==='gemini-web' ? geminiWebDialog(p) : p.oauth ? oauthDialog(p) : keyDialog(p) }, p.type==='gemini-web' ? 'Tarayıcıyı eşleştir' : googleProvider(p) ? 'Yeni Google hesabı ekle' : p.oauth ? oauthLabel(p) : '+ API anahtarı'),
          !p.oauth && p.type!=='gemini-web' ? h('button', {class:'b',onclick:()=>bulkKeyDialog(p)},'Toplu anahtar ekle') : null,
          h('button', { class: 'b d', onclick: () => confirm(`"${p.name}" ve anahtarları silinsin mi?`) && act(() => window.api.removeProvider(p.id), 'Silindi') }, 'Sil'))));
    if (!p.accounts.length) card.append(h('div', { class: 'mut small' }, 'Henüz hesap yok.'));
    if (!p.oauth && p.type!=='gemini-web' && p.accounts.length) card.append(h('div',{class:'row between account-pagination'},h('span',{class:'small mut'},openRouterValidation(p) ? 'OpenRouter kabulü için kimlik kontrolü ve ücretsiz gerçek model testi gerekir.' : 'Kimlik kontrolü, model yanıtını veya kullanılabilir bakiyeyi garanti etmez.'),S.capabilities?.savedKeyValidation ? h('div',{class:'row'},h('button',{class:'b',onclick:()=>bulkKeyDialog(p,{accountIds:visible.filter(a=>a.authType!=='oauth').map(a=>a.id)})},'Bu sayfayı kontrol et'),h('button',{class:'b',onclick:()=>bulkKeyDialog(p,{accountIds:p.accounts.filter(a=>a.authType!=='oauth').map(a=>a.id)})},`Tümünü kontrol et (${num(p.accounts.length)})`)) : null));
    if (p.accounts.length > providerPageSize) card.append(pager());
    visible.forEach((a, index) => {const i=offset+index;card.append(h('div', { class: 'acct', 'data-account-id':a.id },
      h('span', { class: 'n' }, String(i + 1).padStart(2, '0')),
      h('div', {}, h('div', {}, h('b', {}, a.label), a.authType === 'oauth' ? h('span', { class: 'badge' }, 'OAuth') : null), h('div', { class: 'mut small' }, `${num(a.stats.requests)} başarılı istek · ${num(a.stats.input + a.stats.output)} token · son: ${fmt(a.lastUsed)}`), a.authType!=='oauth' && p.type!=='gemini-web' ? h('div',{class:'mut small',title:a.apiKeyVerification?.endpoint},a.apiKeyVerification?.checkedAt ? `Kimlik kontrolü: ${fmt(a.apiKeyVerification.checkedAt)}${a.apiKeyVerification.httpStatus ? ' · HTTP '+a.apiKeyVerification.httpStatus : ''} · ${a.apiKeyVerification.modelTested ? 'Gerçek model testi yapıldı' : 'Model testi içermez'}` : 'Kaydedilmiş kimlik kontrolü yok') : null),
      h('button', { class: `account-note${a.hint ? '' : ' mut'}`, title: a.hint || 'Bu hesaba not ekle', 'aria-label': `${a.label}: notu düzenle`, onclick: () => accountNoteDialog(a) },
        h('span', { class: 'small' }, a.hint || '+ Not ekle…')),
      quotaText(a),
      h('div', { class: 'row acct-actions' },
        h('button', { class: 'b', onclick: () => accountPlanDialog(a) }, `Tür: ${a.plan || 'unknown'}`),
        h('button', { class: 'b', title: 'Öncelik: yukarı', onclick: () => act(() => window.api.updateKey(a.id, { priority: (a.priority || 0) + 1 })) }, '↑'),
        h('button', { class: 'b', title: 'Öncelik: aşağı', onclick: () => act(() => window.api.updateKey(a.id, { priority: (a.priority || 0) - 1 })) }, '↓'),
        h('button', { class: 'b', onclick: () => quotaDialog(a.id) }, 'Kullanım'),
        h('button', { class: 'b', onclick: () => act(() => window.api.updateKey(a.id, { enabled: !a.enabled })) }, a.enabled ? 'Kapat' : 'Aç'),
        p.type!=='gemini-web' ? h('button', { class: 'b', onclick: () => a.authType === 'oauth' ? oauthDialog(p, a) : rotateDialog(a) }, a.authType === 'oauth' ? 'Yeniden giriş' : 'Anahtarı değiştir') : null,
        h('button', { class: 'b d', onclick: () => confirm('Anahtar silinsin mi?') && act(() => window.api.removeKey(a.id)) }, 'Sil')),
      quotaPanel(a)));});
    if (p.accounts.length > providerPageSize) card.append(pager());
    wrap.append(card);
  }
  return wrap;
}

function resetText(time) {
  if (!time) return 'Reset zamanı paylaşılmadı';
  const delta = time - Date.now();
  if (delta <= 0) return 'Reset zamanı geçti · güncel veri bekleniyor';
  const minutes = Math.ceil(delta / 60000), days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60), mins = minutes % 60;
  return `${[days ? `${days} gün` : '', hours ? `${hours} sa` : '', mins || (!days && !hours) ? `${mins} dk` : ''].filter(Boolean).slice(0, 2).join(' ')} sonra sıfırlanır`;
}
function usageWindow(w) {
  const known = Number.isFinite(w.usedPercent);
  return h('div', { class: 'usage-window' },
    h('div', { class: 'row between small' }, h('b', {}, [w.group, w.label].filter(Boolean).join(' · ')), h('span', { class: 'mut' }, w.unlimited ? 'Sınırsız' : known ? `Kalan %${num(Math.round(w.remainingPercent * 10) / 10)}` : 'Oran paylaşılmadı')),
    known ? h('progress', { class: w.usedPercent >= 90 ? 'high' : w.usedPercent >= 65 ? 'medium' : '', max: 100, value: w.usedPercent, 'aria-label': `${[w.group, w.label].filter(Boolean).join(' · ')} kullanılan yüzde` }) : null,
    h('div', { class: 'row between small mut usage-meta' }, h('span', {}, known ? `%${num(Math.round(w.usedPercent * 10) / 10)} kullanıldı` : '', Number.isFinite(w.used) && Number.isFinite(w.limit) ? ` · ${num(w.used)} / ${num(w.limit)}` : ''),
      h('span', { title: w.resetAt ? fmt(w.resetAt) : undefined, 'data-reset-at': w.resetAt }, resetText(w.resetAt))),
    w.resetAt ? h('div', { class: 'small mut' }, `Reset: ${fmt(w.resetAt)}`) : null);
}
function quotaPanel(a) {
  const q = a.quota;
  if (!q?.windows?.length) return null;
  return h('div', { class: 'account-usage' }, q.error ? h('p', { class: 'bad small' }, 'Son sorgu başarısız; son alınan kullanım gösteriliyor.') : null,
    h('div', { class: 'usage-grid' }, q.windows.map(usageWindow)),
    h('div', { class: 'mut small' }, `Son güncelleme: ${fmt(q.updatedAt || q.checkedAt)}`));
}
async function quotaDialog(accountId, autoFetch = true) {
  const a = S.providers.flatMap(p => p.accounts).find(a => a.id === accountId);
  if (!a) return;
  const q = a.quota;
  const body = h('div', { class: 'quota-details' });
  if (q?.error) body.append(h('p', { class: 'bad small', role: 'alert' }, q.error, q.updatedAt ? ' Son başarılı sorgunun verileri gösteriliyor.' : '', q.retryAt ? ` Yeniden sorgu: ${fmt(q.retryAt)}` : ''));
  if (q?.plan) body.append(h('p', { class: 'mut small' }, `Plan: ${q.plan}`));
  const windows = q?.windows || (q?.buckets || []).map((b, i) => ({ id: String(i), label: b.modelId || 'Model kotası', ...(Number.isFinite(b.remainingFraction) ? { usedPercent: 100 - b.remainingFraction * 100, remainingPercent: b.remainingFraction * 100 } : {}), resetAt: b.resetTime ? Date.parse(b.resetTime) : undefined }));
  body.append(...windows.map(usageWindow));
  if (q?.balance) body.append(h('p', {}, `Bakiye: ${num(q.balance.amount)} ${q.balance.currency || ''}`));
  if(q?.keyLimit)body.append(h('p',{},`Anahtar harcama limiti: ${num(q.keyLimit.amount)} ${q.keyLimit.currency} (hesap bakiyesi değil)`));
  if(q?.note)body.append(h('p',{class:'small mut'},q.note));
  if(q?.supported===false)body.append(h('p',{class:'small mut'},'Bu sağlayıcı kullanım/bakiye sorgusunu desteklemiyor. Özel sağlayıcı için API ayarlarından sorgu adresi ekleyebilirsiniz.'));
  if (q?.credits?.unlimited || Number.isFinite(q?.credits?.balance)) body.append(h('p', {}, `Ek kredi: ${q.credits.unlimited ? 'Sınırsız' : num(q.credits.balance)}`));
  if (q?.extraUsage) body.append(h('p', {}, `Ek kullanım: ${Number.isFinite(q.extraUsage.used) ? num(q.extraUsage.used) : '?'} / ${Number.isFinite(q.extraUsage.limit) ? num(q.extraUsage.limit) : '?'} ${q.extraUsage.currency || 'kredi'}`));
  if (!windows.length && !q?.balance && !q?.error) body.append(h('p', { class: 'mut small' }, q?.checkedAt ? 'Sağlayıcı bu hesap için dönem ve reset bilgisi paylaşmıyor.' : 'Kullanım bilgisi henüz sorgulanmadı.'));
  body.append(h('p', { class: 'mut small' }, `Son başarılı güncelleme: ${fmt(q?.updatedAt)} · Son sorgu: ${fmt(q?.checkedAt)}`),
    h('p', { class: 'mut small' }, 'Açılışta ve 5 dakikada bir otomatik güncellenir. Reset zamanları yerel saatinize göredir.'));
  const d = dialog(`${a.label}: kullanım ve kotalar`, body, d => [closeBtn(d), h('button', { class: 'b p', onclick: async e => {
    e.target.disabled = true; e.target.textContent = 'Sorgulanıyor…';
    try {
      await window.api.checkKey(a.id); await load();
      if (d.open && d.querySelector('.quota-details') === body) quotaDialog(a.id, false);
    } catch (err) { toast(err.message); } finally { e.target.disabled = false; e.target.textContent = 'Kullanımı sorgula'; }
  } }, 'Kullanımı sorgula')]);
  if (autoFetch && !q?.checkedAt) d.querySelector('.actions .p').click();
}

setInterval(() => document.querySelectorAll('[data-reset-at]').forEach(el => { el.textContent = resetText(Number(el.getAttribute('data-reset-at'))); }), 30000);

function accountNoteDialog(account) {
  const note = h('textarea', { rows: 5, maxlength: 2000, placeholder: 'Örn. kişisel hesap, yenileme tarihi veya kullanım amacı' }, account.hint || '');
  const error = h('p', { class: 'bad small', role: 'alert' });
  dialog(`${account.label}: hesap notu`, h('div', {}, h('label', {}, 'Not', note), h('p', { class: 'mut small' }, 'Not bu hesaba özel kaydedilir. Silmek için alanı boş bırakıp kaydedin.'), error),
    d => [closeBtn(d), h('button', { class: 'b p', onclick: async e => {
      e.target.disabled = true; error.textContent = '';
      try { await window.api.updateKey(account.id, { hint: note.value.trim() }); d.close(); toast('Not kaydedildi'); await load(); }
      catch (err) { error.textContent = err.message || 'Not kaydedilemedi.'; }
      finally { e.target.disabled = false; }
    } }, 'Kaydet')]);
  note.focus();
}

function providerConfigFields(provider={}) {
  const q=provider.quotaQuery || {};
  const url=h('input',{value:q.url || '',placeholder:'/v1/balance veya https://api.ornek.com/balance','aria-label':'Bakiye sorgu adresi'});
  const path=h('input',{value:q.balancePath || 'data.balance','aria-label':'Bakiye JSON alanı'}),currency=h('input',{value:q.currency || 'USD','aria-label':'Bakiye birimi'}),multiplier=h('input',{type:'number',step:'any',value:q.multiplier??1,'aria-label':'Bakiye çarpanı'}),cross=h('input',{type:'checkbox',checked:q.allowCrossOrigin,'aria-label':'Farklı sunucuya anahtar gönderme izni'});
  const prices=h('div'),entries=[];
  const addPrice=(model='',rate={})=>{
    const name=h('input',{value:model,placeholder:'Sağlayıcıdaki tam model adı','aria-label':'Fiyat modeli'});
    const fields=Object.fromEntries([['input','Giriş'],['output','Çıkış'],['cacheRead','Cache okuma'],['cacheWrite','Cache yazma']].map(([key,label])=>[key,{label,input:h('input',{type:'number',min:0,step:'any',value:rate[key]??'',placeholder:'Bilinmiyor','aria-label':`${label} USD / milyon`})}]));
    const entry={name,fields};entries.push(entry);
    const row=h('div',{class:'price-row'},h('label',{},'Model',name),h('div',{class:'grid2'},Object.values(fields).map(f=>h('label',{},`${f.label} · USD / 1 milyon token`,f.input))),h('button',{class:'b d',onclick:()=>{entries.splice(entries.indexOf(entry),1);row.remove();}},'Model fiyatını kaldır'));prices.append(row);
  };
  for(const [model,rates]of Object.entries(provider.pricing || {}))addPrice(model,rates);
  if(!entries.length)addPrice();
  const node=h('div',{},h('h3',{},'İsteğe bağlı bakiye sorgusu'),h('p',{class:'small mut'},'Sağlayıcının salt okunur GET/JSON bakiye adresini girin. Anahtar, mevcut sağlayıcının kimlik doğrulama yöntemiyle gönderilir. Boş bırakırsanız standart sorgu kullanılır.'),h('label',{},'Sorgu adresi',url),h('div',{class:'grid2'},h('label',{},'Bakiyenin JSON yolu · ör. data.balance veya balance',path),h('label',{},'Birim · USD, EUR veya kredi',currency)),h('label',{},'Tutar çarpanı · kuruş ise 0.01',multiplier),h('label',{class:'row'},cross,'Farklı bir HTTPS sunucusuna bu sağlayıcının anahtarını göndermeye izin ver'),h('h3',{},'İsteğe bağlı model fiyatları'),h('p',{class:'small mut'},'Tahmini harcama için kullandığınız modelin USD / 1 milyon token fiyatlarını girin. Otomatik fiyat varsayılmaz. Sağlayıcı gerçek ücreti bildirirse o kullanılır; abonelik hesapları API faturası gibi hesaplanmaz.'),prices,h('button',{class:'b',onclick:()=>addPrice()},'+ Model fiyatı'));
  const read=()=>{
    const pricing={};
    for(const e of entries){const model=e.name.value.trim();if(!model && Object.values(e.fields).every(f=>!f.input.value))continue;if(!model || Object.hasOwn(pricing,model))throw new Error('Model adı gerekli ve benzersiz olmalı.');const rates={};for(const [key,f]of Object.entries(e.fields)){if(f.input.value!=='')rates[key]=Number(f.input.value);}pricing[model]=rates;}
    return {quotaQuery:url.value.trim()?{url:url.value.trim(),balancePath:path.value.trim(),currency:currency.value.trim(),multiplier:Number(multiplier.value),allowCrossOrigin:cross.checked}:null,pricing};
  };
  return {node,read};
}
function providerSettingsDialog(p) {
  const config=providerConfigFields(p),status=h('p',{class:'small bad',role:'status'});
  dialog(`${p.name}: API ayarları`,h('div',{},config.node,status),d=>[closeBtn(d),h('button',{class:'b p',onclick:async e=>{const button=e.currentTarget;button.disabled=true;try{await window.api.updateProvider(p.id,config.read());d.close();await load();toast('API ayarları kaydedildi');}catch(err){status.textContent=err.message;button.disabled=false;}}},'Kaydet')]);
}
function addProviderDialog() {
  const definitions = [
    ['openai', 'ChatGPT / OpenAI', ['codex-oauth', 'openai', 'codex']],
    ['claude', 'Claude', ['claude-oauth', 'claude']],
    ['grok', 'Grok', ['grok-oauth', 'xai']],
    ['google', 'Google / Gemini', ['antigravity', 'gemini-web', 'gemini']],
    ['deepseek', 'DeepSeek', ['deepseek-oauth', 'deepseek']],
    ['kimi', 'Kimi', ['kimi']], ['github', 'GitHub Copilot', ['github-copilot']],
    ['zcode', 'ZCode / Z.AI', ['zcode']], ['opencode-go', 'OpenCode Go', ['opencode-go']],
    ['openrouter', 'OpenRouter', ['openrouter']], ['nvidia', 'NVIDIA NIM', ['nvidia']],
    ['groq', 'Groq', ['groq']], ['mistral', 'Mistral', ['mistral']],
    ['custom', 'Özel sağlayıcı', ['custom-openai', 'custom-anthropic']],
  ];
  const known = new Set(definitions.flatMap(g => g[2]));
  const groups = [...definitions, ...S.templates.filter(t => !known.has(t.id)).map(t => [t.id, t.name, [t.id]])]
    .map(([id, label, ids]) => ({ id, label, templates: ids.map(id => S.templates.find(t => t.id === id)).filter(Boolean) })).filter(g => g.templates.length);
  const labels = { 'codex-oauth': 'Codex · OAuth', openai: 'API · Sohbet modelleri', codex: 'API · Codex / Responses',
    'claude-oauth': 'Claude · OAuth', claude: 'Anthropic API', 'grok-oauth': 'Grok · OAuth', xai: 'xAI API',
    'gemini-web': 'Gemini Web · Deneysel tarayıcı köprüsü', antigravity: 'Antigravity · Google OAuth', gemini: 'Gemini API', 'deepseek-oauth': 'Hesap girişi · OAuth',
    'custom-openai': 'OpenAI uyumlu API', 'custom-anthropic': 'Anthropic uyumlu API' };
  const brand = h('select', { 'aria-label': 'Sağlayıcı' }, groups.map(g => h('option', { value: g.id, 'data-templates': g.templates.map(t => t.id).join(' ') }, g.label)));
  const methods = h('fieldset', { class: 'provider-methods' });
  let templateId;
  const name = h('input', { placeholder: 'Görünen ad' }), url = h('input', { class: 'mono', placeholder: 'https://…/v1' });
  const authUrl = h('input', { class: 'mono', placeholder: 'https://servis/authorize' });
  const tokenUrl = h('input', { class: 'mono', placeholder: 'https://servis/token' });
  const clientId = h('input', { class: 'mono', placeholder: 'Kayıtlı public Client ID' });
  const scope = h('input', { class: 'mono', placeholder: 'Servisin istediği scope değerleri' });
  const port = h('input', { type: 'number', min: '0', max: '65535', value: '0' });
  const note = h('p', { class: 'mut small' });
  const config=providerConfigFields();
  const oauthFields = h('div', {}, h('label', {}, 'Yetkilendirme URL', authUrl), h('label', {}, 'Token URL', tokenUrl), h('label', {}, 'Client ID', clientId), h('label', {}, 'Scope', scope), h('label', {}, 'Callback portu (0 = otomatik)', port),
    h('p', { class: 'mut small' }, 'Public client / PKCE S256 akışı kullanılır. Callback: http://127.0.0.1:PORT/auth/callback. Client secret gerekmez. API adresi, tokenı kabul eden servis olmalıdır.'));
  const advanced = h('details', { class: 'provider-advanced' }, h('summary', {}, 'Bağlantı ayarları'), h('div', {}, h('label', {}, 'API adresi', url), oauthFields,config.node));
  const fill = t => {
    templateId = t.id; name.value = t.name; url.value = t.baseUrl;
    url.readOnly = t.type === 'gemini-web' || !!t.oauthMode && t.oauthMode !== 'pkce'; oauthFields.hidden = t.oauthMode !== 'pkce';
    config.node.hidden=!!t.oauthMode || t.type === 'gemini-web';
    advanced.open = t.id.startsWith('custom');
    note.textContent = t.oauthNote || (t.oauthMode ? 'Hesabınızı tarayıcıdan bağlayın. Sağlayıcıyı ekledikten sonra giriş yapabilirsiniz.' : 'Sağlayıcıyı ekledikten sonra API anahtarınızı bağlayabilirsiniz.');
  };
  const chooseBrand = () => {
    const group = groups.find(g => g.id === brand.value);
    methods.replaceChildren(h('legend', {}, 'Bağlantı yöntemi'), ...group.templates.map((t, index) => {
      const radio = h('input', { type: 'radio', name: 'provider-method', value: t.id, checked: index === 0, onchange: () => fill(t) });
      return h('label', { class: 'provider-method' }, radio, h('span', {}, h('b', {}, labels[t.id] || (t.oauthMode ? 'OAuth ile giriş' : 'API anahtarı')),
        h('span', { class: 'mut small' }, t.id.startsWith('custom') ? 'Kendi servis adresinizle bağlanın' : t.type === 'gemini-web' ? 'Mevcut Gemini web oturumuyla bağlanın' : t.oauthMode ? 'Hesabınızla giriş yapın' : 'API anahtarınızla bağlanın')));
    }));
    fill(group.templates[0]);
  };
  brand.addEventListener('change', chooseBrand); chooseBrand();
  dialog('Sağlayıcı ekle', h('div', {}, h('p', { class: 'mut small' }, 'Önce sağlayıcıyı, ardından bağlantı yöntemini seçin.'), h('label', {}, 'Sağlayıcı', brand), methods,
    note, h('label', {}, 'Görünen ad', name), advanced),
    d => [closeBtn(d), h('button', { class: 'b p', onclick: async e => {
      e.target.disabled = true;
      try { await window.api.addProvider({ template: templateId, name: name.value, baseUrl: url.value, ...(!config.node.hidden?config.read():{}), oauth: { authorizationUrl: authUrl.value, tokenUrl: tokenUrl.value, clientId: clientId.value, scope: scope.value, callbackPort: port.value } }); d.close(); toast('Sağlayıcı eklendi'); await load(); }
      catch (err) { toast(err.message); } finally { e.target.disabled = false; }
    } }, 'Ekle')]);
}

function oauthDialog(p, account) {
  const label = h('input', { value: account?.label || '', placeholder: 'Hesap adı (isteğe bağlı)' });
  const project = h('input', { value: account?.projectId || '', class: 'mono', placeholder: 'Google Cloud Proje ID (isteğe bağlı)' });
  const region = h('select', { 'aria-label': 'Kimi bölgesi' }, h('option', { value: 'global' }, 'Global · kimi.ai'), h('option', { value: 'mainland-cn' }, 'Çin · kimi.com')); region.value = account?.region || 'global';
  const userCode = h('input', { readonly: true, class: 'mono', 'aria-label': 'Cihaz onay kodu' });
  const device = h('div', { hidden: true }, h('label', {}, 'Tarayıcıda onaylanacak cihaz kodu', h('div', { class: 'row' }, userCode,
    h('button', { class: 'b', onclick: () => { window.api.copy(userCode.value); toast('Cihaz kodu kopyalandı'); } }, 'Kodu kopyala'))));
  const status = h('p', { class: 'mut small' }, p.oauth.mode === 'deepseek'
    ? 'DeepSeek Platform girişi sistem tarayıcısında açılır. Hesap oturumu bu bilgisayarda şifreli saklanır; oturum sona ererse yeniden giriş yapabilirsiniz.'
    : 'Giriş, sistem tarayıcısında açılır. Tokenlar bu bilgisayarda şifreli saklanır ve süresi dolmadan yenilenir.');
  const code = h('input', { type: 'password', autocomplete: 'off', placeholder: 'Tarayıcıdaki giriş kodu veya dönüş adresi' });
  const submit = h('button', { class: 'b p', disabled: true, onclick: async () => {
    submit.disabled = true;
    try {
      const result = await window.api.submitOAuth(transaction, code.value); code.value = '';
      if (stopped) return;
      if (result.status === 'complete') { d.close(); toast('OAuth hesabı bağlandı'); await load(); }
      else { status.textContent = result.error || 'Giriş tamamlanamadı.'; startButton.disabled = false; busy = false; }
    } catch (err) { status.textContent = err.message; submit.disabled = false; }
  } }, 'Girişi tamamla');
  const manual = h('div', { hidden: true }, h('label', {}, 'Giriş kodu', code), submit);
  let transaction, timer, stopped = false, busy = false;
  let startButton;
  const d = dialog(`${p.name}: OAuth girişi`, h('div', {}, h('label', {}, 'Hesap adı', label), p.oauth.mode === 'kimi' ? h('label', {}, 'Kimi hesap bölgesi', region) : null, googleProvider(p) ? h('label', {}, 'Google Cloud Proje ID (kurumsal hesaplarda gerekebilir)', project) : null, status, device, manual), d => [closeBtn(d), startButton = h('button', { class: 'b p', onclick: async e => {
    const button = e.target; button.disabled = true; busy = true;
    try {
      const r = await window.api.startOAuth(p.id, { label: label.value, accountId: account?.id, retryId: transaction, projectId: project.value.trim(), ...(p.oauth.mode === 'kimi' ? { region: region.value } : {}) });
      transaction = r.id;
      if (stopped) { await window.api.cancelOAuth(transaction); return; }
      manual.hidden = !r.manual; submit.disabled = !r.manual;
      device.hidden = !r.userCode; userCode.value = r.userCode || '';
      status.textContent = r.userCode ? 'Tarayıcıda hesabınızı açıp aşağıdaki cihaz kodunu onaylayın. Giriş tamamlanınca bu pencere otomatik kapanır.' : r.manual ? 'Tarayıcıda girişi onaylayın. Gösterilen kodu buraya yapıştırıp Girişi tamamla düğmesine basın.' : 'Tarayıcıda girişi tamamlayın. Bu pencereyi kapatmak girişi iptal eder.';
      const poll = async () => {
        try {
          const result = await window.api.oauthStatus(transaction);
          if (stopped) return;
          if (result.status === 'complete') { d.close(); toast('OAuth hesabı bağlandı'); await load(); return; }
          if (result.status !== 'pending') { status.textContent = result.error || 'Giriş iptal edildi.'; submit.disabled = true; button.disabled = false; busy = false; return; }
          timer = setTimeout(poll, 1000);
        } catch (err) { status.textContent = err.message; button.disabled = false; busy = false; }
      };
      timer = setTimeout(poll, 500);
    } catch (err) { status.textContent = err.message; button.disabled = false; busy = false; }
  } }, oauthLabel(p))]);
  const onClose = () => {
    // A close event from the preceding dialog can arrive after this dialog opens.
    if (d.open) return;
    d.removeEventListener('close', onClose);
    stopped = true; clearTimeout(timer);
    if (transaction && busy) window.api.cancelOAuth(transaction).catch(() => {});
  };
  d.addEventListener('close', onClose);
}

function geminiWebDialog(p) {
  const token=h('input',{type:'password',readonly:true,class:'mono','aria-label':'Gemini Web eşleştirme anahtarı'});
  const address=h('input',{readonly:true,value:`http://127.0.0.1:${S.port || 20138}`,class:'mono','aria-label':'Gemini Web köprü adresi'});
  const status=h('p',{class:'small mut',role:'status'},'Yeni eşleştirme ayrı bir tarayıcı hesabı kaydı oluşturur. Anahtar yalnız bu köprüye erişir; Google parolanız ve çerezleriniz tarayıcıda kalır.');
  const d=dialog('Gemini Web köprüsünü bağla',h('div',{},
    h('p',{},'Chrome/Edge → Uzantılar → Geliştirici modu → Paketlenmemiş öğe yükle ile gemini-web eklenti klasörünü seçin.'),
    h('p',{},'Eklentiden ayrı bir Gemini sekmesi açın, hesabınızla giriş yapıp Argon veya kullanmak istediğiniz modeli seçin. Eşleştirme anahtarını ve adresi eklentiye girip Bağlan düğmesine basın.'),
    h('p',{class:'small mut'},'Bu sekme yalnız köprüye ait olmalı: her istek yeni sohbet açar. Yanıtlar Gemini web geçmişinde kalabilir. API modeli gemini-web/browser-selected olur. Araç çağrıları metin üzerinden deneysel olarak çevrilir; resim/dosya ve gerçek token ölçümü desteklenmez.'),
    h('label',{},'Köprü adresi',address),h('label',{},'Eşleştirme anahtarı (yalnız oluşturulduğunda gösterilir)',token),status),dialogNode=>[
      closeBtn(dialogNode),
      window.api.openGeminiWebExtension ? h('button',{class:'b',onclick:()=>act(()=>window.api.openGeminiWebExtension())},'Eklenti klasörünü aç') : null,
      h('button',{class:'b',onclick:()=>token.value ? act(()=>window.api.copy(token.value),'Eşleştirme anahtarı kopyalandı') : toast('Önce eşleştirme oluşturun.')},'Anahtarı kopyala'),
      h('button',{class:'b p',onclick:async e=>{const button=e.currentTarget;button.disabled=true;try{const pair=await window.api.pairGeminiWeb(p.id);token.value=pair.token;status.textContent='Anahtar oluşturuldu. Eklentiye kopyalayın; eski bir eşleştirmeyi kaldırmak için ilgili tarayıcı hesabını silin.';await load();}catch(error){status.textContent=error.message;button.disabled=false;}}},'Eşleştirme oluştur'),
    ]);
  d.querySelector('.actions').classList.add('gemini-web-actions');
}

function openRouterValidation(p) {
  try { return p.balance === 'openrouter' || new URL(p.baseUrl).hostname === 'openrouter.ai'; }
  catch { return p.balance === 'openrouter'; }
}
function keyDialog(p) {
  const label = h('input', { placeholder: `${p.name} #${p.accounts.length + 1}` }), key = h('input', { type: 'password', class: 'mono', autocomplete: 'off', placeholder: 'API anahtarı' });
  dialog(`${p.name}: API anahtarı ekle`, h('div', {}, h('label', {}, 'Ad', label), h('label', {}, 'API anahtarı', key), h('p', { class: 'mut small' }, 'Anahtar bu bilgisayarda şifreli saklanır ve arayüzde bir daha gösterilmez.' + (openRouterValidation(p) ? ' Kaydedilmeden önce ücretsiz bir gerçek model isteğiyle test edilir; test ücretsiz istek kotasından kullanır.' : ''))),
    d => [closeBtn(d), h('button', { class: 'b p', onclick: async e => { const button = e.currentTarget; button.disabled = true; try { await window.api.addKey(p.id, { label: label.value, apiKey: key.value }); d.close(); await load(); toast('Anahtar eklendi'); } catch (err) { toast(err.message); } finally { button.disabled = false; } } }, 'Ekle')]);
}
function bulkKeyDialog(p, {accountIds} = {}) {
  if (!S.capabilities?.bulkKeyValidation || !window.api.startKeyImport) { toast('Toplu anahtar kontrolü için programı tepsiden Çık ile kapatıp yeniden açın.'); return; }
  const prefix=h('input',{placeholder:p.name,'aria-label':'Toplu anahtar ad öneki'});
  const text=h('textarea',{rows:10,class:'mono',autocomplete:'off',spellcheck:'false','aria-label':'Toplu API anahtarları',placeholder:'sk-birinci-anahtar\nsk-ikinci-anahtar\nİş hesabı | sk-ucuncu-anahtar'});
  const existing=Array.isArray(accountIds), modelCheck=openRouterValidation(p);
  const status=h('p',{class:'small mut',role:'status','aria-live':'polite'}), progress=h('progress',{class:'bulk-key-progress',max:1,value:0,'aria-label':'Anahtar kontrol ilerlemesi'});
  const rows=h('div',{class:'small mut bulk-key-results'}), details=h('details',{},h('summary',{},'Hatalı ve doğrulanamayan satırlar'),rows);
  let jobId=null,timer,closed=false,busy=false,saving=false,saved=false,version=0,cancelling;
  const cancelJob = () => { const id=jobId; jobId=null; clearTimeout(timer); if(id)cancelling=window.api.cancelKeyImport(id).catch(()=>{});return cancelling; };
  const updateCount = () => { if(busy || saving) return; version++;cancelJob();save.disabled=true;rows.replaceChildren();progress.value=0;status.textContent=`${text.value.split(/\r?\n/).filter(s=>s.trim()).length} dolu satır · en fazla ${num(S.limits?.bulkKeys || 1000)}`; };
  const paint = result => {
    busy=result.state==='checking';start.disabled=busy || saved;stop.disabled=!busy;
    text.disabled=busy || saved;prefix.disabled=busy || saved;
    save.disabled=busy || result.state!=='ready' || (!existing && !result.valid) || saved;
    save.textContent=existing ? 'Kontrol sonuçlarını kaydet' : result.valid ? `${num(result.valid)} doğrulanan anahtarı ekle` : 'Doğrulanan anahtarları ekle';
    start.textContent='Yeniden kontrol et';progress.max=result.total || 1;progress.value=result.processed;
    status.textContent=`${busy?'Kontrol ediliyor':result.modelCheckRequired?'Model kontrolü tamamlandı':'Kimlik kontrolü tamamlandı'}: ${num(result.processed)}/${num(result.total)} · ${num(result.valid)} ${result.modelCheckRequired?'model yanıtı doğrulandı':'kimlik doğrulandı'} · ${num(result.invalid)} hatalı · ${num(result.unverified)} doğrulanamadı · ${num(result.duplicates)} tekrar. ${result.modelCheckRequired?'Kabul için ücretsiz gerçek model testi gerekir.':'Model yanıtı test edilmedi.'} İstek zaman aşımı ${result.timeoutMs/1000} sn, istek aralığı ${result.intervalMs/1000} sn.`;
    const issues=result.results.filter(r=>r.status==='invalid' || r.status==='unverified');
    rows.replaceChildren(...issues.slice(0,50).map(r=>h('p',{},`${r.line}. satır: ${r.reason}`)));
    if(issues.length>50) rows.append(h('p',{},`İlk 50 satır gösteriliyor; toplam ${num(issues.length)} sorunlu satır.`));
  };
  const poll = async current => {
    try {
      const result=await window.api.keyImportStatus(jobId);
      if(closed || current!==version) return;
      paint(result);if(result.state==='checking')timer=setTimeout(()=>poll(current),500);
    } catch(err) { if(!closed && current===version){busy=false;cancelJob();start.disabled=false;stop.disabled=true;text.disabled=false;prefix.disabled=false;save.disabled=true;status.textContent=err.message;} }
  };
  const start=h('button',{class:'b',onclick:async()=>{
    const current=++version;const previous=cancelJob();busy=true;start.disabled=true;save.disabled=true;stop.disabled=true;text.disabled=true;prefix.disabled=true;status.textContent='Hatalı satırlar ayrılıyor, sağlayıcı kontrolü başlatılıyor…';
    try {
      await previous;if(closed || current!==version)return;
      const result=await window.api.startKeyImport(p.id,existing?{accountIds}:{text:text.value,labelPrefix:prefix.value});
      if(closed || current!==version){window.api.cancelKeyImport(result.id).catch(()=>{});return;}
      jobId=result.id;paint(result);if(result.state==='checking')timer=setTimeout(()=>poll(current),500);
    } catch(err) { if(!closed && current===version){busy=false;start.disabled=false;text.disabled=false;prefix.disabled=false;status.textContent=err.message;} }
  }},'Anahtarları kontrol et');
  const stop=h('button',{class:'b',disabled:true,onclick:async()=>{
    const id=jobId;if(!id)return;version++;clearTimeout(timer);stop.disabled=true;
    try { const result=await window.api.cancelKeyImport(id);jobId=null;paint(result);status.textContent+= ' Yeniden kontrol ederek devam edebilirsiniz.'; }
    catch(err){status.textContent=err.message;if(!closed)timer=setTimeout(()=>poll(version),500);}
  }},'Kontrolü durdur');
  const save=h('button',{class:'b p',disabled:true,onclick:async()=>{
    if(!jobId || busy || saving)return;saving=true;save.disabled=true;start.disabled=true;close.disabled=true;text.disabled=true;prefix.disabled=true;status.textContent='Doğrulanan anahtarlar şifreli kaydediliyor…';
    try {
      const result=await window.api.addKeys(p.id,{validationId:jobId});jobId=null;saved=true;text.value='';
      save.textContent=existing?'Sonuçlar kaydedildi':'Anahtarlar eklendi';
      status.textContent=`${existing?num(result.updated)+' hesabın kontrol sonucu kaydedildi':num(result.added)+' anahtar eklendi'} · ${num(result.invalid)} hatalı · ${num(result.unverified)} doğrulanamadı · ${num(result.duplicates)} tekrar atlandı. ${modelCheck?'Yalnızca gerçek model testi başarılı anahtarlar kabul edildi.':'Model yanıtı test edilmedi.'}`;
      await load();toast(existing?'Anahtar kontrol sonuçları kaydedildi.':`${result.added} doğrulanan anahtar eklendi.`);
    } catch(err){status.textContent=err.message;if(!saved){save.disabled=false;start.disabled=false;text.disabled=false;prefix.disabled=false;}}
    finally{saving=false;close.disabled=false;}
  }},existing?'Kontrol sonuçlarını kaydet':'Doğrulanan anahtarları ekle');
  const close=h('button',{class:'b',onclick:()=>d.close()},'Kapat');
  text.addEventListener('input',updateCount);prefix.addEventListener('input',updateCount);updateCount();
  const d=dialog(`${p.name}: ${existing?'kayıtlı anahtar kontrolü':'toplu API anahtarı'}`,h('div',{},h('p',{class:'small mut'},existing?`Bu sayfadaki ${accountIds.length} kayıtlı anahtar sağlayıcıdan yeniden sorgulanacak. Anahtarlar gösterilmez; kontrol sonucu kaydedildiğinde hesaplar silinmez. Reddedilen anahtarlar yönlendirmede kullanılmaz.`:'Her satıra bir anahtar veya Ad | anahtar yapıştırın. Hatalı satırlar ve tekrarlar otomatik atlanır. Önce sağlayıcıdan kontrol edin, sonra doğrulanan anahtarları ekleyin.'),!existing?h('label',{},'Ad öneki (isteğe bağlı)',prefix):null,!existing?h('label',{},'Anahtarlar',text):null,h('p',{class:'small mut'},modelCheck ? 'Anahtar kimliği sorgulanır, ardından openrouter/free ile 8 token sınırında gerçek model isteği gönderilir. Bu test ücretsiz model istek kotasından kullanır. Engellenmiş hesaplar reddedilir; geçici hatalar doğrulanamadı sayılır. Yalnızca model testi başarılı anahtarlar eklenir. Bu sonuç diğer modellere erişim veya bakiye garantisi değildir.' : 'Anahtar kimliği sağlayıcıdan sorgulanır; model üretim isteği gönderilmez. Başarılı kimlik kontrolü, bakiye veya model erişimi garantisi değildir. Gerçek model yanıtını denemek için bağlantıda yalnızca bu anahtarı seçip bağlantı testini çalıştırın.'),progress,status,details),()=>[close,stop,start,save]);
  d.querySelector('.actions').classList.add('bulk-key-actions');
  const onCancel=e=>{if(saving)e.preventDefault();};d.addEventListener('cancel',onCancel);
  const onClose=()=>{if(d.open)return;closed=true;version++;cancelJob();text.value='';d.removeEventListener('close',onClose);d.removeEventListener('cancel',onCancel);};d.addEventListener('close',onClose);
  if(existing)start.click();
}

function rotateDialog(a) {
  const key = h('input', { type: 'password', class: 'mono', autocomplete: 'off', placeholder: 'Yeni API anahtarı' });
  dialog(`${a.label}: anahtarı değiştir`, h('div', {}, h('label', {}, 'Yeni anahtar', key)),
    d => [closeBtn(d), h('button', { class: 'b p', onclick: async e => { const button = e.currentTarget; button.disabled = true; try { await window.api.rotateKey(a.id, key.value); d.close(); await load(); toast('Anahtar güncellendi'); } catch (err) { toast(err.message); } finally { button.disabled = false; } } }, 'Kaydet')]);
}

async function modelsDialog(p, { prefix = '' } = {}) {
  const body = h('div', {}, h('p', { class: 'mut small' }, 'Yükleniyor…'));
  dialog(`${p.name}: modeller`, body, d => [closeBtn(d)]);
  const show = models => { const list = prefix ? models.filter(m => m.toLowerCase().startsWith(prefix)) : models;
    body.replaceChildren(h('div', { class: 'chips' }, list.length ? list.map(m => h('button', { class: 'chip', title: 'Kopyala', onclick: () => { window.api.copy(`${p.id}/${m}`); toast('Kopyalandı: ' + p.id + '/' + m); } }, m)) : h('span', { class: 'mut' }, 'Liste boş.')),
    h('p', { class: 'mut small' }, `Bir modele tıklayınca "${p.id}/model" biçiminde kopyalanır; bağlantı ve combo ekranlarında bu biçim kullanılır.`)); };
  if (p.catalog) show(p.catalog);
  try { show(await window.api.fetchModels(p.id)); await load(); } catch (e) { body.prepend(h('p', { class: 'bad small' }, e.message)); }
}

// ------------------------------------------------------------------ Bağlantılar
function connections() {
  const wrap = h('div', {}, pageHead('UYGULAMALARINIZA AÇILAN KAPI', 'Bağlantılar', 'Modeli seçin. Hesap geçişlerini ve son durumu buradan takip edin.', h('button', { class: 'b p', onclick: () => connDialog() }, '+ Bağlantı ekle')));
  if (!S.connections.length) wrap.append(h('div', { class: 'card empty' }, h('span', { class: 'empty-symbol' }, '⌘'), h('h2', {}, 'Henüz bağlantı yok'), h('p', {}, 'Örneğin Claude Code’u, Codex hesabınızdaki GPT-6 Luna ile kullanabilirsiniz.')));
  else wrap.append(h('div', { class: 'connection-grid' }, S.connections.map(connectionCard)));
  return wrap;
}

async function quickLaunch(c, button) {
  if (!c.lastProjectDir || !['codex', 'claude', 'opencode'].includes(c.lastCli || c.cli)) { cliDialog(c); return; }
  button.disabled = true;
  try { await window.api.launchCli(c.id, c.lastCli || c.cli, c.lastProjectDir); toast('Uygulama son projenizde açıldı'); await load(); }
  catch (e) { toast(e.message); cliDialog(c); }
  finally { button.disabled = false; }
}
function connectionCard(c) {
  const r = c.runtime || {}, q = r.quota || r.next?.quota;
  const diagnosis = (S.diagnostics || []).find(d => d.connectionId === c.id && !d.resolvedAt);
  const failedTest = c.test?.ok === false && (!r.at || c.test.checkedAt >= r.at);
  const windows = (q?.windows || []).filter(w => Number.isFinite(w.remainingPercent) && (!w.resetAt || w.resetAt > Date.now()));
  const remaining = windows.length ? Math.min(...windows.map(w => w.remainingPercent)) : null;
  const stale = q?.error || q?.updatedAt && Date.now() - q.updatedAt > 15 * 60000;
  const app = S.cliTargets.find(t => t.id === (c.cli?.startsWith('gateway-') ? c.cli : c.lastCli || c.cli));
  const chain = c.accountIds || (c.pinnedAccountId ? [c.pinnedAccountId] : null);
  const names = chain?.map(id => S.providers.flatMap(p => p.accounts).find(a => a.id === id)?.label || 'Silinmiş hesap').join(' → ');
  return h('article', { class: 'card connection-card', 'data-connection-id': c.id },
    h('header', {}, h('div', { class: 'row grow' }, h('span', { class: `app-mark ${c.lastCli || c.cli || 'custom'}` }, (app?.name || c.name).slice(0, 1)), h('div', { class: 'grow' }, h('h2', {}, c.name), h('div', { class: 'mut small' }, app?.name || 'Özel uygulama'))), h('span', { class: `status-pill ${failedTest ? 'error' : r.ready ? 'ready' : ''}` }, failedTest ? 'Test başarısız' : r.ready ? 'Hazır' : r.cooldowns?.length ? 'Bekliyor' : 'Kontrol gerekli')),
    h('div', { class: 'connection-detail' }, h('span', { class: 'mut small' }, 'MODEL'), h('b', { class: 'model-name' }, r.model || c.defaultModel || 'Model seçilmedi')),
    h('div', { class: 'connection-detail row between' }, h('div', {}, h('span', { class: 'mut small' }, r.accountLabel ? 'SON KULLANILAN HESAP' : 'SIRADAKİ HESAP'), h('b', {}, r.accountLabel || r.next?.accountLabel || 'Henüz kullanılmadı')), h('span', { class: 'small mut' }, r.providerName || r.next?.providerName || '')),
    h('div', { class: 'quota-summary' }, h('div', { class: 'row between small' }, h('span', { class: 'mut' }, stale ? 'Son alınan kota · güncel değil' : 'Bildirilen en düşük kota'), h('b', {}, remaining === null ? 'Paylaşılmadı' : `%${num(Math.round(remaining * 10) / 10)} kaldı`)), remaining !== null ? h('progress', { class: remaining <= 20 ? 'low' : '', max: 100, value: remaining, 'aria-label': `${c.name} kalan kota` }) : h('div', { class: 'unknown-quota' }), h('div', { class: 'small mut' }, q?.updatedAt ? `Güncelleme: ${ago(q.updatedAt)}` : 'Sağlayıcı kota bilgisi paylaştığında burada görünür.')),
    r.cooldowns?.length ? h('div', { class: 'cooldown-note' }, r.cooldowns.map(a => `${a.label}: ${a.until > Date.now() ? `${waitText(a.until - Date.now())} sonra yeniden denenecek` : 'erişim bekleniyor'}`).join(' · ')) : null,
    diagnosis ? h('button', { class: 'diagnosis-link', onclick: () => { diagnosticsConnection = c.id; diagnosticsMode = 'open'; navigate('diagnostics'); } }, `${diagnosis.accountLabel ? diagnosis.accountLabel + ' · ' : ''}${diagnosis.title} →`) : null,
    h('div', { class: 'small mut pool-caption' }, names ? `Hesap sırası: ${names}` : 'Otomatik geçiş · tüm etkin hesaplar'),
    h('div', { class: 'connection-meta small mut' }, h('span', {}, ago(r.at)), h('span', { class: c.test?.ok ? 'ok-text' : '' }, c.test ? `Test ${c.test.ok ? 'başarılı' : 'başarısız'} · ${ago(c.test.checkedAt)}` : 'Henüz test edilmedi')),
    h('div', { class: 'connection-primary' }, h('button', { class: 'b p', onclick: app?.gateway ? () => cliDialog(c) : window.api.browser ? () => shareDialog(c) : e => quickLaunch(c, e.currentTarget) }, app?.gateway ? 'Gateway bilgileri' : window.api.browser ? 'Sohbet' : '↗ Başlat'), h('button', { class: 'b', onclick: () => testDialog(c) }, 'Bağlantıyı test et'), h('button', { class: 'b', onclick: () => shareDialog(c) }, 'Web / LAN paylaş')),
    c.lastProjectDir ? h('div', { class: 'project-caption small mut', title: c.lastProjectDir }, `Son proje · ${c.lastProjectDir}`) : null,
    h('div', { class: 'connection-tools' }, h('button', { class: 'text-button', onclick: () => cliDialog(c) }, 'Kurulum'), h('button', { class: 'text-button', onclick: () => connDialog(c) }, 'Düzenle'), h('button', { class: 'text-button', onclick: () => { activityFilter = c.id; navigate('activity'); } }, 'Geçmiş'), h('button', { class: 'text-button', title: 'Geçit adresini kopyala', onclick: () => { window.api.copy(`http://127.0.0.1:${S.port}/c/${c.slug}/v1`); toast('Adres kopyalandı'); } }, 'Adresi kopyala'), h('button', { class: 'text-button danger-text', onclick: () => confirm('Bağlantı silinsin mi?') && act(() => window.api.removeConnection(c.id)) }, 'Sil')));
}
async function shareDialog(c) {
  try {
    const share = await window.api.shareConnection(c.id);
    await load();
    const linkField = (label, value, open = false) => h('label', {}, label, h('div', { class: 'row share-row' }, h('input', { class: 'mono', readonly: true, value, onclick: e => e.target.select() }), h('button', { class: 'b', onclick: () => act(() => window.api.copy(value), 'Kopyalandı') }, 'Kopyala'), open && window.api.browser ? h('a', { class: 'b', href: value, target: '_blank', rel: 'noreferrer' }, 'Sohbeti aç') : null));
    dialog(`${c.name} · Web / LAN paylaş`, h('div', {},
      S.capabilities?.publicSharing ? h('button', { class: 'b p', onclick: () => publicShareDialog(c) }, 'İnternetten paylaş · süre ve limit seç') : null,
      h('p', { class: 'mut small' }, S.allowLan ? 'Diğer cihaz aynı ağa bağlı olmalı; Syzer Router açık kalmalıdır. Bağlantı anahtarı linke dahildir. Linke sahip kişiler bu bağlantıyı kullanabilir.' : 'Diğer cihazların bağlanması için önce Ayarlar → Yerel ağ erişimini açın.'),
      ...share.urls.map(url => linkField(`${networkLabel(url)} · sohbet bağlantısı`, url, true)),
      !share.urls.length ? h('p', { class: 'mut' }, 'Yerel ağ adresi bulunamadı. Wi-Fi veya Ethernet bağlantısını kontrol edin.') : null,
      linkField('Bu cihazda sohbet', window.api.browser ? `${location.origin}/chat/${c.slug}#key=${encodeURIComponent(share.apiKey)}` : share.localUrl, true),
      ...(S.network?.urls || []).map(base => linkField('Diğer uygulamalar için API adresi', `${base}/c/${c.slug}/v1`)),
      linkField('Bağlantı API anahtarı', share.apiKey),
      h('p', { class: 'small mut' }, 'Paylaşımı iptal etmek için bağlantıyı düzenleyip API anahtarını değiştirin.')), d => [closeBtn(d)]);
  } catch (e) { toast(e.message); }
}
function testDialog(c) {
  const body = h('div', {}), result = h('div', { class: 'test-steps' });
  const show = test => {
    result.replaceChildren(...[['gateway', 'Yerel geçit'], ['routing', 'Model ve hesaplar'], ['model', 'Model yanıtı']].map(([id, label], index) => {
      const step = test?.steps?.find(s => s.id === id);
      return h('div', { class: 'test-step' }, h('span', { class: `step-number ${step ? step.ok ? 'passed' : 'failed' : ''}` }, step ? step.ok ? '✓' : '!' : index + 1), h('div', {}, h('b', {}, label), h('p', { class: 'small mut' }, step?.detail || 'Kontrol bekliyor')));
    }));
    if (test) result.append(h('p', { class: 'mut small' }, `${fmt(test.checkedAt)} · ${num(test.latencyMs)} ms`));
  };
  show(c.test);
  body.append(h('p', { class: 'sub' }, 'Geçidi ve hesap yönlendirmesini kontrol eder, ardından küçük bir gerçek model isteği gönderir.'), result);
  dialog(`${c.name}: Bağlantı testi`, body, d => [closeBtn(d), h('button', { class: 'b p', onclick: async e => {
    if (!S.capabilities?.routerExperience) { toast('Yeni özellikler için uygulamayı tamamen kapatıp yeniden açın.'); return; }
    const button = e.currentTarget; button.disabled = true; button.textContent = 'Test ediliyor…';
    try { const tested = await window.api.testConnection(c.id); show(tested); await load(); }
    catch (error) { result.append(h('p', { class: 'bad small' }, error.message)); }
    finally { button.disabled = false; button.textContent = 'Yeniden test et'; }
  } }, c.test ? 'Yeniden test et' : 'Testi başlat')]);
}

function targetsDatalist() {
  const dl = h('datalist', { id: 'targets' });
  for (const p of S.providers) for (const m of (p.catalog || [])) dl.append(h('option', { value: `${p.id}/${m}` }));
  for (const c of S.combos) dl.append(h('option', { value: c.name }));
  return dl;
}

function connDialog(c = {}) {
  const name = h('input', { value: c.name || '', placeholder: 'Örn. Claude Code · Luna' });
  const def = h('input', { value: c.defaultModel || '', list: 'targets', class: 'mono', placeholder: 'deepseek/deepseek-chat veya combo adı' });
  const map = h('textarea', { rows: 3, class: 'mono', placeholder: 'gelen-model = hedef\nclaude-sonnet-4-5 = openrouter/anthropic/claude-sonnet-4.5' }, Object.entries(c.models || {}).map(([a, b]) => `${a} = ${b}`).join('\n'));
  const accounts = S.providers.flatMap(p => p.accounts.map(a => ({ ...a, provider: p })));
  let selectedIds = [...(c.accountIds || (c.pinnedAccountId ? [c.pinnedAccountId] : []))];
  const source = h('select', { 'aria-label': 'Kaynak sağlayıcı' }, h('option', { value: '' }, 'Elle yönlendirme'), h('option', { value: '__combo__' }, 'Yedek zinciri (Combo)'), S.providers.map(p => h('option', { value: p.id }, `${p.name} · ${p.accounts.length} hesap`)));
  source.value = accounts.find(a => a.id === selectedIds[0])?.provider.id || S.providers.find(p => c.defaultModel?.startsWith(`${p.id}/`))?.id || (S.combos.some(x => x.name === c.defaultModel || `combo:${x.name}` === c.defaultModel) ? '__combo__' : '');
  if (!c.id) source.value = S.providers.find(p => p.type === 'codex-responses' && p.accounts.some(a => a.enabled))?.id || accounts.find(a => a.enabled)?.provider.id || '';
  const accountMode = h('select', { 'aria-label': 'Hesap kullanımı' }, h('option', { value: 'all' }, 'Tüm etkin hesaplar · otomatik geçiş'), h('option', { value: 'selected' }, 'Hesapları ben seçip sıralayayım'));
  accountMode.value = Array.isArray(c.accountIds) || c.pinnedAccountId ? 'selected' : 'all';
  if (!selectedIds.length && accountMode.value === 'all') selectedIds = (S.providers.find(p => p.id === source.value)?.accounts || []).filter(a => a.enabled).map(a => a.id);
  const accountList = h('div', { class: 'connection-accounts', 'aria-label': 'Hesap sırası' });
  const accountHelp = h('p', { class: 'mut small' });
  const accountSection = h('div', {}, h('label', {}, 'Hesap kullanımı', accountMode), accountList, accountHelp);
  const cli = h('select', { 'aria-label': 'Hedef uygulama' }, S.cliTargets.map(t => h('option', { value: t.id }, t.name)));
  cli.value = c.cli || 'claude';
  const model = h('select', { 'aria-label': 'Kullanılacak model' });
  const status = h('p', { class: 'mut small', role: 'status' });
  const summary = h('div', { class: 'connection-summary' });
  let generation = 0;
  let pickedModel = '';
  const selectedAccountIds = p => selectedIds.filter(id => p.accounts.some(a => a.id === id && a.enabled));
  const updateSummary = () => {
    const p = S.providers.find(p => p.id === source.value);
    const ids = accountMode.value === 'selected' ? selectedIds : (p?.accounts || []).filter(a => a.enabled).map(a => a.id);
    summary.textContent = `${S.cliTargets.find(t => t.id === cli.value)?.name || 'Uygulama'} ← ${def.value || 'Model seçin'}${p ? ' · ' + ids.map(id => accounts.find(a => a.id === id)?.label || 'Silinmiş hesap').join(' → ') : ''}`;
  };
  const drawAccounts = () => {
    const p = S.providers.find(p => p.id === source.value);
    accountSection.hidden = !p;
    const manual = accountMode.value === 'selected';
    const ordered = manual ? [...selectedIds, ...(p?.accounts || []).filter(a => !selectedIds.includes(a.id)).map(a => a.id)] : (p?.accounts || []).map(a => a.id);
    let activeRank = 0;
    accountList.replaceChildren(...ordered.map(id => {
      const a = accounts.find(a => a.id === id);
      const index = selectedIds.indexOf(id);
      const active = manual ? index >= 0 : a?.enabled;
      if (active) activeRank++;
      const check = manual ? h('input', { type: 'checkbox', name: 'connection-account', value: id, checked: active, disabled: !a?.enabled && !active, 'aria-label': a?.label || 'Silinmiş hesap', onchange: e => {
        selectedIds = e.target.checked ? [...selectedIds, id] : selectedIds.filter(i => i !== id);
        drawAccounts();
        loadModelScope();
      } }) : null;
      const move = step => { const other = index + step; [selectedIds[index], selectedIds[other]] = [selectedIds[other], selectedIds[index]]; drawAccounts(); };
      return h('div', { class: 'connection-account', 'data-account-id': id }, check, h('span', { class: 'grow' }, `${active ? activeRank + '. ' : ''}${a?.label || 'Silinmiş hesap'}${a?.enabled ? '' : ' (kapalı / kullanılamıyor)'}`),
        manual && active ? h('div', { class: 'row' }, h('button', { class: 'b', type: 'button', disabled: index === 0, 'aria-label': `${a?.label || id} yukarı taşı`, onclick: () => move(-1) }, '↑'), h('button', { class: 'b', type: 'button', disabled: index === selectedIds.length - 1, 'aria-label': `${a?.label || id} aşağı taşı`, onclick: () => move(1) }, '↓')) : null);
    }));
    accountHelp.textContent = !p?.accounts.length ? 'Bu sağlayıcıya önce hesap ekleyin.' : manual ? 'Seçili hesaplar yukarıdaki sırayla denenir. Tek hesap seçerseniz yalnızca o hesap kullanılır.' : 'Öncelik sırasına göre kullanılır. Yeni eklenen hesaplar da havuza katılır.';
    accountHelp.textContent += ' Kota veya limit hatasında sıradakine geçilir; kapalı ve bekleme süresindeki hesaplar atlanır.';
    updateSummary();
  };
  const fillModels = (list, scoped = false) => {
    if (source.value === '__combo__') {
      model.replaceChildren(h('option', { value: '' }, 'Yedek zinciri seçin'), ...S.combos.map(c => h('option', { value: c.name }, c.name)));
      model.value = def.value.replace(/^combo:/, ''); updateSummary(); return;
    }
    const p = S.providers.find(p => p.id === source.value);
    if (scoped && pickedModel && def.value === pickedModel && !list.includes(pickedModel.slice(p.id.length + 1))) {
      def.value = pickedModel = '';
    }
    model.replaceChildren(h('option', { value: '' }, list.length ? 'Model seçin' : 'Model listesi alınmalı'), ...list.map(m => h('option', { value: `${p.id}/${m}` }, m)));
    if (p && def.value.startsWith(`${p.id}/`) && !list.includes(def.value.slice(p.id.length + 1))) model.append(h('option', { value: def.value }, `${def.value.slice(p.id.length + 1)} (kayıtlı, doğrulanmadı)`));
    model.value = def.value;
    if (!def.value && list.length === 1) { model.value = `${p.id}/${list[0]}`; def.value = pickedModel = model.value; }
    updateSummary();
  };
  const refresh = h('button', { class: 'b', type: 'button', onclick: async () => {
    const p = S.providers.find(p => p.id === source.value);
    if (!p) return;
    const ids = accountMode.value === 'selected' ? selectedAccountIds(p) : null;
    if (ids && !ids.length) return;
    const version = ++generation;
    refresh.disabled = true;
    if (ids) model.disabled = true;
    status.textContent = ids ? 'Seçili hesapların model listesi alınıyor…' : 'Sağlayıcının model listesi alınıyor…';
    try {
      const list = ids ? await window.api.fetchModels(p.id, ids) : await window.api.fetchModels(p.id);
      if (!ids) p.catalog = list;
      if (version !== generation) return;
      fillModels(list, !!ids);
      status.textContent = list.length
        ? ids ? 'Seçili hesaplardan alınan modeller.' : 'Sağlayıcının model listesi. Hesap erişimi istek sırasında doğrulanır.'
        : 'Model listesi boş. Gelişmiş ayarlardan model adresi girebilirsiniz.';
    } catch (e) {
      if (version !== generation) return;
      if (ids) fillModels([], true);
      status.textContent = e.message;
    } finally {
      if (version === generation) model.disabled = refresh.disabled = false;
    }
  } }, 'Modelleri getir');
  const loadModelScope = () => {
    generation++;
    const p = S.providers.find(p => p.id === source.value);
    const scoped = p && accountMode.value === 'selected';
    const hasAccounts = p?.accounts.some(a => a.enabled);
    const canQuery = scoped ? selectedAccountIds(p).length > 0 : hasAccounts;
    model.disabled = !p && source.value !== '__combo__'; refresh.hidden = !p;
    refresh.disabled = !canQuery;
    fillModels(scoped ? [] : p?.catalog || [], scoped && !canQuery);
    if (scoped) {
      if (canQuery) refresh.click();
      else status.textContent = 'Model listesini almak için en az bir etkin hesap seçin.';
      return;
    }
    status.textContent = p ? 'Modeli listeden seçin. Model erişimi, kullanılan hesabın izinlerine bağlıdır.' : source.value === '__combo__' ? 'İlk hedefin uygun hesapları kullanılamadığında sonraki model denenir. Her hedef kendi hesap havuzunu kullanır.' : 'Gelişmiş ayarlarda model / combo adresi girin. Hedef sağlayıcıların tüm etkin hesapları kullanılır.';
    if (canQuery && !p.catalog?.length) refresh.click();
  };
  const chooseProvider = (initial = false) => {
    const p = S.providers.find(p => p.id === source.value);
    if (!initial) { if (source.value === '__combo__' || p && !def.value.startsWith(`${p.id}/`)) def.value = pickedModel = ''; selectedIds = (p?.accounts || []).filter(a => a.enabled).map(a => a.id); }
    drawAccounts();
    loadModelScope();
  };
  source.addEventListener('change', () => chooseProvider());
  accountMode.addEventListener('change', () => { drawAccounts(); loadModelScope(); });
  model.addEventListener('change', () => { def.value = pickedModel = model.value; updateSummary(); });
  def.addEventListener('input', updateSummary); cli.addEventListener('change', updateSummary);
  const strategy = h('select', { 'aria-label': 'Yönlendirme stratejisi' }, ...[['ordered','Öncelik sırası'],['fastest','En hızlı yanıt'],['quota','Kotası en yüksek hesap'],['balanced','Hesaplara dengeli dağıt']].map(([value,label])=>h('option',{value},label)));
  strategy.value = c.routingStrategy || 'ordered';
  accountSection.append(h('label', {}, 'Yönlendirme stratejisi', strategy), h('p', {class:'small mut'}, 'Hız geçmiş başarılı isteklerden, kota sağlayıcının bildirdiği güncel yüzdelerden hesaplanır. Seçili hesap havuzu korunur.'));
  const key = h('input', { class: 'mono', value: c.apiKey || '', placeholder: 'Boş bırakılırsa genel geçit anahtarı kullanılır' });
  const advanced = h('details', { class: 'provider-advanced', open: !!c.id && !source.value }, h('summary', {}, 'Gelişmiş ayarlar'), h('div', {}, h('label', {}, 'Bağlantı adı (isteğe bağlı)', name), h('label', {}, 'Model / combo adresi', def), h('label', {}, 'İsteğe bağlı model eşlemeleri (varsayılan modelden önceliklidir)', map), h('label', {}, 'Bu bağlantıya özel API anahtarı', key)));
  dialog(c.id ? 'Bağlantıyı düzenle' : 'Yeni bağlantı', h('div', {}, targetsDatalist(), h('p', { class: 'mut small' }, 'Uygulama veya Gateway çıktı biçimini seçin; sağlayıcı ve hesap geçişlerini ayarlayın.'), h('label', {}, '1. Uygulama / Gateway çıktı biçimi', cli), h('label', {}, '2. Hangi sağlayıcıdan?', source), accountSection, h('label', {}, '3. Hangi model?', model), refresh, status, summary, advanced),
    d => [closeBtn(d), h('button', { class: 'b p', onclick: async () => {
      if (!S.capabilities?.orderedAccountPools) { status.textContent = 'Hesap havuzu ayarını kaydetmek için Syzer Router’ı sistem tepsisinden Çık ile tamamen kapatıp yeniden açın. Arka plan eski sürümle çalışıyor.'; return; }
      const p = S.providers.find(p => p.id === source.value);
      if (p && accountMode.value === 'selected' && !selectedAccountIds(p).length) { status.textContent = 'En az bir etkin hesap seçin.'; return; }
      if (p && accountMode.value === 'selected' && refresh.disabled) return;
      if (p && accountMode.value === 'all' && !p.accounts.some(a => a.enabled)) { status.textContent = 'Bu sağlayıcıya etkin bir hesap ekleyin.'; return; }
      if (!def.value.trim()) { status.textContent = 'Devam etmek için bir model seçin.'; model.focus(); return; }
      if (p && !def.value.startsWith(`${p.id}/`)) { status.textContent = 'Model adresi seçilen sağlayıcıya ait olmalı. Combo için elle yönlendirmeyi seçin.'; return; }
      const models = {}; for (const line of map.value.split('\n')) { const [a, ...b] = line.split('='); if (a?.trim() && b.join('=').trim()) models[a.trim()] = b.join('=').trim(); }
      const button = d.querySelector('.actions .p'); button.disabled = true;
      try {
        const id = await window.api.saveConnection({ id: c.id, slug: c.slug, name: name.value.trim() || `${S.cliTargets.find(t => t.id === cli.value)?.name || 'Bağlantı'} · ${def.value.split('/').slice(1).join('/') || def.value}`, defaultModel: def.value.trim(), models, routingStrategy: strategy.value, accountIds: p && accountMode.value === 'selected' ? selectedIds : null, apiKey: key.value.trim() || null, cli: cli.value });
        workspaceSelection = id; sessionStorage.setItem('syzer-workspace', id);
        await load();
        cliDialog(S.connections.find(conn => conn.id === id));
      } catch (e) { status.textContent = e.message; button.disabled = false; }
    } }, 'Kaydet ve kuruluma geç')]);
  chooseProvider(true);
}

async function gatewayPanel(c, target) {
  const share = await window.api.shareConnection(c.id);
  if (tab === 'setup') S = await window.api.state(); else await load();
  if (!share.gateways?.length) throw new Error('Gateway çıktılarını almak için programı tepsiden Çık ile kapatıp yeniden açın.');
  const protocol = target.slice('gateway-'.length);
  if (!share.gateways[0].profiles[protocol]) throw new Error('Bu Gateway çıkışı için Syzer Router’ı tepsiden kapatıp yeniden açın.');
  const name = S.cliTargets.find(t => t.id === target)?.name;
  const baseLabel = { anthropic: 'Anthropic Base URL · /v1 otomatik eklenir', gemini: 'Gemini Base URL · /v1beta dahil', openai: 'OpenAI Base URL' }[protocol];
  const authHelp = {
    anthropic: 'Kimlik doğrulama x-api-key başlığıyla yapılır. anthropic-version başlığı 2023-06-01 olmalıdır.',
    gemini: 'DeepSeek Harness içinde API protokolü olarak Gemini API’yi seçin. Bu çıkış Gemini API ve Google OAuth modellerini destekler. Anahtar x-goog-api-key başlığıyla gönderilir.',
    openai: 'Kimlik doğrulama Authorization: Bearer <bağlantı anahtarı> başlığıyla yapılır. İstemcinize uygun Chat Completions veya Responses adresini kullanın.',
  }[protocol];
  const address = h('select', { 'aria-label': 'Gateway ağ adresi' }, share.gateways.map((g, i) => h('option', { value: g.origin }, `${g.label || (i === 0 ? 'Bu bilgisayar' : 'Yerel ağ')} · ${g.origin}`)));
  address.value = window.api.browser && share.gateways.some(g => g.origin === location.origin) ? location.origin : S.allowLan && share.gateways.length > 1 ? share.gateways[1].origin : share.gateways[0].origin;
  const detail = h('div', { class: 'gateway-details' });
  const copy = value => act(() => window.api.copy(value), 'Kopyalandı');
  const field = (label, value, secret = false) => h('label', {}, label, h('div', { class: 'row share-row' }, h('input', { class: 'mono', readonly: true, type: secret ? 'password' : 'text', value, onclick: e => e.target.select() }), h('button', { class: 'b', type: 'button', onclick: () => copy(value) }, 'Kopyala')));
  const draw = () => {
    const g = share.gateways.find(g => g.origin === address.value).profiles[protocol];
    const vpn = share.gateways.find(g => g.origin === address.value).kind === 'vpn';
    const config = { protocol: g.protocol, baseURL: g.baseUrl, apiKey: g.apiKey, model: g.model, endpoints: Object.fromEntries(g.requests.map(r => [r.name, r.url])) };
    detail.replaceChildren(
      h('p', { class: 'small mut' }, address.value === share.gateways[0].origin ? 'Bu adres yalnız Syzer Router’ın çalıştığı bilgisayar içindir.' : !S.allowLan ? 'Bu adres için Ayarlar → Yerel ağ erişimini açın.' : vpn ? 'Bu adres sanal ağ içindir. Diğer cihaz da aynı VPN / Hamachi ağına bağlı olmalı. Aynı modem ağı için Yerel ağ adresini seçin.' : 'Bu adresi aynı modem / Wi-Fi ağındaki diğer cihazlarda kullanabilirsiniz.'),
      field(baseLabel, g.baseUrl),
      field('Bağlantı API anahtarı', g.apiKey, true), field('Model', g.model),
      ...g.requests.map(r => field(`${r.name} · POST`, r.url)), field('Model listesi · GET', g.modelsUrl),
      h('p', { class: 'small mut' }, authHelp),
      h('button', { class: 'b', type: 'button', onclick: () => copy(JSON.stringify(config, null, 2)) }, 'Bağlantı JSON’unu kopyala'),
      ...g.requests.map(r => h('details', { class: 'provider-advanced' }, h('summary', {}, `${r.name} · örnek HTTP isteği`), h('div', {},
        h('pre', { class: 'mono' }, `${r.method} ${r.url}\n${Object.entries(r.headers).map(([key, value]) => `${key}: ${key === 'authorization' ? 'Bearer <bağlantı API anahtarı>' : ['x-api-key', 'x-goog-api-key'].includes(key) ? '<bağlantı API anahtarı>' : value}`).join('\n')}\n\n${JSON.stringify(r.body, null, 2)}`),
        h('button', { class: 'b', type: 'button', onclick: () => copy(JSON.stringify(r, null, 2)) }, 'HTTP isteğini JSON olarak kopyala')))),
      h('p', { class: 'small mut' }, protocol === 'gemini' ? 'Kopyalanan JSON bağlantı anahtarını içerir. Akış için Stream Generate Content adresini kullanın.' : 'Kopyalanan JSON bağlantı anahtarını içerir. Akış için stream: true kullanabilirsiniz.'));
  };
  address.addEventListener('change', draw); draw();
  const key = h('input',{type:'password',value:share.apiKey,'aria-label':'Kontrol edilecek API anahtarı'}), result=h('div',{role:'status'});
  const check=h('button',{class:'b p',onclick:async()=>{check.disabled=true;result.textContent='Ağ, anahtar ve model kontrol ediliyor…';try{const r=await window.api.checkSetup({connectionId:c.id,origin:address.value,apiKey:key.value.trim(),protocol}); result.replaceChildren(...r.steps.map(s=>h('p',{class:s.ok?'ok-text':'bad'},`${s.ok?'✓':'!'} ${s.label} · ${s.detail}`)));}catch(e){result.textContent=e.message;}finally{check.disabled=false;}}},'Bağlantıyı kontrol et');
  return h('div', { class: 'gateway-output' }, h('h2', {}, name), h('label', {}, 'Kullanılacak ağ adresi', address), detail,h('h3',{},'Kurulum kontrolü'),h('label',{},'Bu bağlantının veya cihazın API anahtarı',key),h('p',{class:'small mut'},'Kontrol küçük bir gerçek model isteği gönderir. Diğer cihazın ağ erişimi o cihazdan ayrıca doğrulanmalıdır.'),check,result);
}
function cliDialog(c) {
  const out = h('div', {});
  let projectDir = c.lastProjectDir || '', generation = 0, launching = false;
  const btns = S.cliTargets.map(t => h('button', { class: 'b', title: t.note, onclick: async () => {
    const version = ++generation;
    btns.forEach((b, i) => b.classList.toggle('p', S.cliTargets[i].id === t.id));
    out.replaceChildren(h('p', { class: 'mut small', role: 'status' }, 'Bağlantı profili hazırlanıyor…'));
    try {
      if (t.gateway) {
        const panel = await gatewayPanel(c, t.id);
        if (version === generation) out.replaceChildren(panel);
        return;
      }
      const r = await window.api.applyCli(c.id, t.id);
      if (version !== generation) return;
      if (['codex', 'claude', 'opencode'].includes(t.id) && !r.launch) {
        out.replaceChildren(h('p', { class: 'warn', role: 'alert' }, 'Uygulamanın arka planı eski sürümle çalışıyor. Başlatma düğmelerini yüklemek için Syzer Router’ı sistem tepsisinden Çık ile tamamen kapatıp yeniden açın.'), h('p', { class: 'small mut' }, 'Pencereyi kapatmak veya sayfayı yenilemek arka planı güncellemez.'));
        return;
      }
      const status = h('p', { class: 'mut small', role: 'status' });
      const folder = h('input', { readonly: true, 'aria-label': 'Proje klasörü', placeholder: 'Çalışacağınız proje klasörünü seçin', value: projectDir });
      const launch = h('button', { class: 'b p', disabled: !projectDir || launching, onclick: async () => {
        if (launching || !projectDir) return;
        launching = true; launch.disabled = true; choose.disabled = true; btns.forEach(b => b.disabled = true);
        status.textContent = `${t.name} açılıyor…`;
        try {
          await window.api.launchCli(c.id, t.id, projectDir);
          await load();
          status.textContent = `${t.name} için terminal açıldı. Açılan pencereden devam edin; Syzer Router açık kalsın.`;
        } catch (e) { status.textContent = e.message; }
        finally { launching = false; launch.disabled = false; choose.disabled = false; btns.forEach(b => b.disabled = false); }
      } }, `${t.name}’u başlat`);
      const choose = h('button', { class: 'b', onclick: async () => {
        choose.disabled = true;
        try {
          const selected = await window.api.chooseProject();
          if (selected) { projectDir = selected; folder.value = selected; launch.disabled = false; status.textContent = ''; }
        } catch (e) { status.textContent = e.message; }
        finally { choose.disabled = false; }
      } }, 'Proje klasörü seç');
      const technical = h('details', { class: 'provider-advanced' }, h('summary', {}, 'Profil dosyaları ve elle kurulum'), h('div', {}, h('p', { class: 'small mut' }, r.instructions), ...r.files.map(f => h('div', {}, h('div', { class: 'mono mut small' }, f.path), h('pre', { class: 'mono' }, f.content))), h('button', { class: 'b', onclick: async () => { try { await window.api.openFolder(c.id, t.id); } catch (e) { status.textContent = e.message; } } }, 'Profil klasörünü aç')));
      out.replaceChildren(...(r.launch ? [h('p', {}, `${t.name} seçtiğiniz projede, bu bağlantının modeliyle açılır.`), h('label', {}, 'Proje klasörü', folder), h('div', { class: 'row' }, choose, launch)] : [h('p', {}, r.instructions)]), status, technical);
    } catch (e) { if (version === generation) out.replaceChildren(h('p', { class: 'bad small', role: 'status' }, e.message)); }
  } }, t.name));
  dialog(`${c.name}: Kurulum`, h('div', {}, h('p', { class: 'mut small' }, 'Uygulama kurulumu veya OpenAI / Anthropic Gateway çıktısını seçin. Gateway adresini ve anahtarını diğer cihazdaki uygulamanıza girebilirsiniz.'),
    h('div', { class: 'chips' }, btns), out), d => [closeBtn(d)]);
  const selected = S.cliTargets.findIndex(t => t.id === (c.cli?.startsWith('gateway-') ? c.cli : c.lastCli || c.cli));
  if (btns.length) btns[selected >= 0 ? selected : 0].click();
}

// ------------------------------------------------------------------ Combo'lar
function combos() {
  const wrap = h('div', {}, pageHead('KESİNTİYE KARŞI BİR SONRAKİ ADIM', 'Yedek zincirleri', 'Önce hesaplar, sonra modeller. Bir hedef kullanılamadığında sıradaki devralır.', h('button', { class: 'b p', onclick: () => comboDialog() }, '+ Yedek zinciri ekle')));
  if (!S.combos.length) wrap.append(h('div', { class: 'card empty' }, h('span', { class: 'empty-symbol' }, '⇄'), h('h2', {}, 'Bir sonraki modeliniz hazır olsun'), h('p', {}, 'Grok hesapları tükenirse başka bir sağlayıcıya geçecek bir zincir oluşturun.')));
  for (const c of S.combos) wrap.append(h('div', { class: 'card' }, h('header', {}, h('h2', {}, c.name), h('div', { class: 'row' },
    h('button', { class: 'b', onclick: () => comboDialog(c) }, 'Düzenle'), h('button', { class: 'b d', onclick: () => act(() => window.api.removeCombo(c.name)) }, 'Sil'))),
    h('div', { class: 'chain-preview' }, c.targets.map((t, i) => h('div', { class: 'chain-node' }, h('span', { class: 'step-number' }, i + 1), h('div', {}, h('b', {}, S.providers.find(p => p.id === t.split('/')[0])?.name || t.split('/')[0]), h('div', { class: 'small mut' }, t.split('/').slice(1).join('/'))), i < c.targets.length - 1 ? h('span', { class: 'chain-arrow' }, '→') : null)))));
  return wrap;
}
function comboDialog(c = {}) {
  const name = h('input', { value: c.name || '', placeholder: 'kodlama', disabled: !!c.name });
  let targets = (c.targets || []).map(t => ({ providerId: t.split('/')[0], model: t.split('/').slice(1).join('/') }));
  const freshTarget = () => ({ providerId: S.providers[0]?.id || '', model: S.providers[0]?.catalog?.[0] || '' });
  if (!targets.length) targets.push(freshTarget());
  const list = h('div', { class: 'chain-editor' }), status = h('p', { class: 'small mut', role: 'status' });
  const draw = () => list.replaceChildren(...targets.map((target, i) => {
    const provider = h('select', { 'aria-label': `Hedef ${i + 1} sağlayıcı`, onchange: e => { target.providerId = e.target.value; target.model = S.providers.find(p => p.id === target.providerId)?.catalog?.[0] || ''; draw(); } }, S.providers.map(p => h('option', { value: p.id }, p.name)));
    if (!S.providers.some(p => p.id === target.providerId) && target.providerId) provider.append(h('option', { value: target.providerId }, `${target.providerId} (mevcut değil)`));
    provider.value = target.providerId;
    const model = h('input', { value: target.model, 'aria-label': `Hedef ${i + 1} model`, list: `chain-models-${i}`, placeholder: 'Model seçin veya adını yazın', oninput: e => target.model = e.target.value });
    const models = h('datalist', { id: `chain-models-${i}` }, (S.providers.find(p => p.id === target.providerId)?.catalog || []).map(m => h('option', { value: m })));
    const move = step => { const index = i + step; [targets[i], targets[index]] = [targets[index], targets[i]]; draw(); };
    return h('div', { class: 'chain-editor-row' }, h('span', { class: 'step-number' }, i + 1), h('div', { class: 'grow' }, h('label', {}, i ? 'Yedek sağlayıcı' : 'Öncelikli sağlayıcı', provider), h('label', {}, 'Model', model), models), h('div', { class: 'chain-row-actions' }, h('button', { class: 'b', disabled: i === 0, 'aria-label': `Hedef ${i + 1} yukarı`, onclick: () => move(-1) }, '↑'), h('button', { class: 'b', disabled: i === targets.length - 1, 'aria-label': `Hedef ${i + 1} aşağı`, onclick: () => move(1) }, '↓'), h('button', { class: 'b d', 'aria-label': `Hedef ${i + 1} kaldır`, onclick: () => { targets.splice(i, 1); draw(); } }, '×')));
  }));
  draw();
  dialog(c.name ? 'Yedek zincirini düzenle' : 'Yeni yedek zinciri', h('div', {}, h('p', { class: 'sub' }, 'Hedefleri sıraya koyun. Her model önce kendi sağlayıcısının uygun hesaplarını dener.'), h('label', {}, 'Zincir adı', name), list, h('button', { class: 'b', onclick: () => { targets.push(freshTarget()); draw(); } }, '+ Model ekle'), status),
    d => [closeBtn(d), h('button', { class: 'b p', onclick: async e => {
      if (!targets.length || targets.some(t => !t.providerId || !t.model.trim())) { status.textContent = 'Her hedef için bir sağlayıcı ve model seçin.'; return; }
      const button = e.currentTarget; button.disabled = true;
      try { await window.api.saveCombo({ name: name.value.trim(), targets: targets.map(t => `${t.providerId}/${t.model.trim()}`) }); await load(); d.close(); toast('Yedek zinciri kaydedildi'); }
      catch (error) { status.textContent = error.message; button.disabled = false; }
    } }, 'Kaydet')]);
}

// ------------------------------------------------------------------ Ayarlar
function updateSettingsCard() {
  if (!window.api.updateState || window.api.browser) return null;
  const status = h('p', { class: 'small mut', role: 'status' }, 'Güncelleme bilgisi yükleniyor…');
  const token = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'GitHub güncelleme erişim anahtarı', placeholder: 'GitHub erişim anahtarı' });
  const refresh = async () => { const state = await window.api.updateState(); status.textContent = `Sürüm ${state.version} · ${state.authorized ? 'Özel erişim anahtarı kayıtlı' : 'Standart GitHub erişimi'} · ${state.status}`; };
  const run = async (button, fn) => { button.disabled = true; try { await fn(); await refresh(); } catch (error) { status.textContent = error.message; } finally { button.disabled = false; } };
  void refresh().catch(() => { status.textContent = 'Güncelleme bilgisi alınamadı.'; });
  return h('div', { class: 'card settings-card' }, h('h2', {}, 'Uygulama güncellemeleri'),
    h('p', { class: 'small mut' }, 'Her açılışta Syzer Router GitHub deposundaki yayımlanmış sürümler kontrol edilir. Yeni sürüm için indirme ve kurulum seçiminiz sorulur.'), status,
    h('p', { class: 'small mut' }, 'Herkese açık sürümler için GitHub hesabı veya anahtar gerekmez. Özel test döneminde, depoya erişimi olan hesabınızla yalnız bu depo için Contents: Read-only izinli fine-grained anahtar kullanabilirsiniz. Anahtar bu bilgisayarda Windows hesabınıza bağlı şifrelenir; yedeklere eklenmez.'),
    h('label', {}, 'Özel test dönemi için GitHub erişim anahtarı (isteğe bağlı)', token),
    h('div', { class: 'row' },
      h('button', { class: 'b', onclick: e => run(e.currentTarget, async () => { if (!token.value.trim()) throw new Error('Önce erişim anahtarı girin.'); await window.api.saveUpdateAccess(token.value); token.value = ''; }) }, 'Erişimi kaydet'),
      h('button', { class: 'b', onclick: e => run(e.currentTarget, () => window.api.checkUpdates()) }, 'Şimdi kontrol et'),
      h('button', { class: 'b', onclick: e => run(e.currentTarget, () => window.api.saveUpdateAccess('')) }, 'Erişimi kaldır')));
}

function settings() {
  const lan = h('input', { type: 'checkbox', onchange: e => act(() => window.api.setLan(e.target.checked)) }); lan.checked = S.allowLan;
  const notificationSettings = notificationDraft || S.notificationSettings || { enabled: true, threshold: 20 };
  const update = patch => { notificationDraft = { ...notificationSettings, ...notificationDraft, ...patch }; };
  const enabled = h('input', { type: 'checkbox', 'aria-label': 'Kota bildirimleri', checked: notificationSettings.enabled, onchange: e => update({ enabled: e.target.checked }) });
  const threshold = h('input', { type: 'number', min: 1, max: 99, value: notificationSettings.threshold, 'aria-label': 'Kalan kota bildirim eşiği', oninput: e => update({ threshold: Number(e.target.value) }) });
  return h('div', {}, pageHead('SİZE GÖRE', 'Ayarlar', 'Bildirimleri, yerel geçidi ve çalışma alanınızı yönetin.'),
    updateSettingsCard(),
    h('div', { class: 'card settings-card' }, h('h2', {}, 'Yerel ağ ve web erişimi'),
      h('div', { class: 'setting-row' }, h('div', {}, h('b', {}, 'Yerel ağ erişimi'), h('p', { class: 'small mut' }, 'Aynı Wi-Fi veya Ethernet ağındaki cihazlar web arayüzüne ve model API adreslerine bağlanabilir. Değişiklik hemen uygulanır.')), h('label', { class: 'switch' }, lan, h('span', {}))),
      h('p', { class: 'small mut' }, S.allowLan ? 'Yerel ağ erişimi açık. Aşağıdaki adresi diğer cihazın tarayıcısında açın.' : 'Yerel ağ erişimi kapalı. Web arayüzü bu bilgisayarda kullanılabilir.'),
      ...(S.network?.urls || []).map(url => h('label', {}, `${networkLabel(url)} · web adresi`, h('div', { class: 'row share-row' }, h('input', { class: 'mono', readonly: true, value: url }), h('button', { class: 'b', onclick: () => act(() => window.api.copy(url), 'Adres kopyalandı') }, 'Kopyala')))),
      S.network?.addresses?.some(a => a.kind === 'vpn') ? h('p', { class: 'small mut' }, 'Aynı modem / Wi-Fi ağındaki cihazlarda Yerel ağ adresini kullanın. Sanal ağ / VPN adresleri yalnız aynı VPN ağına katılan cihazlar içindir.') : null,
      !(S.network?.urls || []).length ? h('p', { class: 'small mut' }, 'Wi-Fi veya Ethernet adresi bulunamadı.') : null,
      h('label', {}, 'Web yönetim anahtarı', h('div', { class: 'row share-row' }, h('input', { class: 'mono', type: 'password', readonly: true, value: S.webKey || '' }), h('button', { class: 'b', onclick: () => act(() => window.api.copy(S.webKey), 'Yönetim anahtarı kopyalandı') }, 'Kopyala'))),
      h('p', { class: 'small mut' }, 'Yalnız model kullandırmak için Bağlantılar → Web / LAN paylaş düğmesini kullanın. Yönetim anahtarı hesap ve bağlantı ayarlarına erişim verir.'),
      h('p', { class: 'small mut' }, 'Program tepside açık kalabilir. Erişim olmazsa Windows Güvenlik Duvarı’nda özel ağ için TCP ' + S.port + ' portuna izin verin. HTTP bağlantısını güvendiğiniz yerel ağda kullanın. OAuth girişleri ve terminal başlatma masaüstünden yapılır.')),
    h('div', { class: 'card settings-card' }, h('h2', {}, 'Kota bildirimleri'), h('p', { class: 'mut small' }, 'Kota azaldığında işletim sistemi bildirimi ve etkinlik kaydı alın. Aynı eşik için tekrar bildirim gönderilmez.'),
      h('div', { class: 'setting-row' }, h('div', {}, h('b', {}, 'Kota azaldığında haber ver'), h('div', { class: 'small mut' }, 'Yalnızca sağlayıcının güncel olarak bildirdiği yüzdeler kullanılır.')), h('label', { class: 'switch' }, enabled, h('span', {}))),
      h('div', { class: 'setting-row' }, h('div', {}, h('b', {}, 'Kalan kota eşiği'), h('div', { class: 'small mut' }, 'Herhangi bir bildirilen dönem bu seviyeye indiğinde.')), h('div', { class: 'threshold-input row' }, threshold, h('span', { class: 'mut' }, '%'))),
      h('button', { class: 'b', onclick: async e => { const button = e.currentTarget; button.disabled = true; try { await window.api.setNotifications(notificationDraft || notificationSettings); notificationDraft = null; await load(); toast('Bildirim ayarları kaydedildi'); } catch (error) { toast(error.message); } finally { button.disabled = false; } } }, 'Bildirim ayarlarını kaydet')),
    h('div', { class: 'card' }, h('h2', {}, 'Genel geçit'), h('p', { class: 'mono' }, `http://127.0.0.1:${S.port}/c/{bağlantı}/v1`),
      h('label', {}, 'Genel API anahtarı', h('div', { class: 'row' }, h('input', { class: 'mono', readonly: true, type: 'password', value: S.gatewayKey }),
        h('button', { class: 'b', onclick: () => { window.api.copy(S.gatewayKey); toast('Kopyalandı'); } }, 'Kopyala'))),
      h('div', { class: 'mut small' }, 'Uç noktalar: /v1/chat/completions (Hermes, OpenCode, Cursor…), /v1/responses (Codex CLI), /v1/messages (Claude Code).')),
    h('div', { class: 'card' }, h('h2', {}, 'Kimlik bilgileri'), h('p', { class: 'mut small' }, 'API anahtarları Windows’ta kullanıcı hesabınıza bağlı DPAPI ile, diğer sistemlerde makineye özel AES-256-GCM anahtarıyla şifrelenir.'),
      h('div', { class: 'row' }, h('button', { class: 'b', onclick: e => { e.target.disabled = true; act(() => window.api.checkAll(), 'Tüm anahtarlar sorgulandı'); } }, 'Tüm bakiyeleri şimdi sorgula'),
        h('button', { class: 'b', onclick: () => window.api.openFolder() }, 'CLI profil klasörünü aç'))));
}

document.querySelectorAll('#nav button').forEach(b => b.addEventListener('click', () => navigate(b.dataset.tab)));
function devicesPage() {
  if (!S.capabilities?.gatewayExpansion) return expansionRestartNotice();
  const wrap = h('div', {}, pageHead('ERİŞİM VE SINIRLAR', 'Cihazlar', 'Her cihaza ayrı anahtar ve bağlantı izinleri verin.', h('button',{class:'b p',onclick:()=>deviceDialog()},'+ Cihaz ekle')));
  for (const device of S.devices || []) wrap.append(h('div',{class:'card'}, h('header',{},h('h2',{},device.name),h('span',{class:'badge'},device.enabled?'Etkin':'Kapalı')),
    h('p', {class:'small mut'}, `Bugün ${num(device.usage?.tokens)} token · ${num(device.usage?.requests)} istek · ${num(device.usage?.unknownUsage)} ölçülemeyen kullanım`),
    h('p',{},(device.connectionIds || []).map(id=>S.connections.find(c=>c.id===id)?.name || 'Silinmiş bağlantı').join(' · ')),
    h('p',{class:'small mut'},`Günlük token: ${device.limits?.dailyTokens || 'Sınırsız'} · İstek/dk: ${device.limits?.rpm || 'Sınırsız'} · Eşzamanlı: ${device.limits?.concurrency} · Kuyruk: ${device.limits?.queueSize}`),
    h('div',{class:'row'},h('button',{class:'b',onclick:()=>deviceEndpointsDialog(device)},'Endpointleri göster'),h('button',{class:'b',onclick:()=>deviceDialog(device)},'Düzenle'),h('button',{class:'b',onclick:()=>act(()=>window.api.saveDevice({...device,enabled:!device.enabled}))},device.enabled?'Erişimi kapat':'Erişimi aç'),h('button',{class:'b d',onclick:()=>confirm('Bu cihazın anahtarı kalıcı olarak iptal edilsin mi?')&&act(()=>window.api.removeDevice(device.id),'Erişim iptal edildi')},'Anahtarı iptal et'))));
  if (!(S.devices || []).length) wrap.append(h('div',{class:'card empty'},'Henüz cihaz eklenmedi. Her bilgisayar veya uygulama için ayrı cihaz oluşturabilirsiniz.'));
  wrap.append(h('p',{class:'small mut'},'Cihaz sınırları yalnız cihaz anahtarına uygulanır. Genel veya bağlantı anahtarını cihazla paylaşmayın. Günlük bütçe, sağlayıcının bildirdiği tokenlarla ölçülür; devam eden istekler bütçeyi aşabilir.'));
  return wrap;
}
function deviceEndpointsDialog(device) {
  const origins=[...new Set([...(window.api.browser?[location.origin]:[]),S.network?.localUrl || `http://127.0.0.1:${S.port}`,...(S.network?.urls || [])])];
  const address=h('select',{'aria-label':'Cihaz endpoint ağ adresi'},origins.map(url=>h('option',{value:url},`${url===S.network?.localUrl?'Bu bilgisayar':networkLabel(url)} · ${url}`))),body=h('div');
  const field=(label,value)=>h('label',{},label,h('div',{class:'row share-row'},h('input',{readonly:true,class:'mono',value,'aria-label':label,onclick:e=>e.target.select()}),h('button',{class:'b',onclick:async()=>{try{await window.api.copy(value);toast('Kopyalandı');}catch(err){toast(err.message);}}},'Kopyala')));
  const renderEndpoints=()=>{
    const connections=S.connections.filter(c=>device.connectionIds.includes(c.id));body.replaceChildren();
    if(!connections.length)body.append(h('p',{},'Bu cihazın mevcut bir bağlantıya izni yok.'));
    for(const c of connections){const root=`${address.value}/c/${c.slug}`;body.append(h('section',{class:'device-endpoint-group'},h('h3',{},c.name),field('Model',c.defaultModel || Object.keys(c.models || {})[0] || ''),field('OpenAI Base URL',root+'/v1'),field('Anthropic Base URL',root),field('Chat Completions',root+'/v1/chat/completions'),field('Responses',root+'/v1/responses'),field('Messages',root+'/v1/messages'),field('Models',root+'/v1/models')));}
  };
  address.addEventListener('change',renderEndpoints);renderEndpoints();
  dialog(`${device.name}: izinli endpointler`,h('div',{},h('p',{class:'small mut'},'Bu adreslerle API anahtarı olarak cihaz için oluşturduğunuz anahtarı kullanın. Cihaz anahtarı yalnız oluşturulurken gösterilir. Genel veya bağlantı anahtarı kopyalanmaz.'),!device.enabled?h('p',{class:'bad small'},'Cihaz erişimi şu anda kapalı.'):null,!S.allowLan?h('p',{class:'small mut'},'Diğer cihazlardan erişmek için Ayarlar bölümünden yerel ağ erişimini açın.'):null,h('label',{},'Ağ adresi',address),body),d=>[closeBtn(d)]);
}
function deviceDialog(device = {}) {
  if (!S.capabilities?.gatewayExpansion) { toast('Cihaz kaydı için programı sistem tepsisinden Çık ile kapatıp yeniden açın.'); return; }
  const name = h('input',{value:device.name || '',placeholder:'Örn. Ofis · Harness','aria-label':'Cihaz adı'});
  const checks = S.connections.map(c=>({c,input:h('input',{type:'checkbox',checked:device.connectionIds?.includes(c.id),'aria-label':c.name})}));
  const limits = Object.fromEntries([['dailyTokens','Günlük token bütçesi · 0 sınırsız',0],['rpm','Dakikadaki istek · 0 sınırsız',0],['concurrency','Eşzamanlı istek',2],['queueSize','Bekleme kuyruğu',20]].map(([key,label,value])=>[key,{label,input:h('input',{type:'number',min:key==='concurrency'?1:0,value:device.limits?.[key]??value})}]));
  const error = h('p',{role:'status',class:'small bad'});
  dialog(device.id?'Cihazı düzenle':'Yeni cihaz',h('div',{},h('label',{},'Cihaz adı',name),h('h3',{},'İzinli bağlantılar'),...checks.map(({c,input})=>h('label',{class:'row'},input,c.name)),...Object.values(limits).map(({label,input})=>h('label',{},label,input)),error),d=>[closeBtn(d),h('button',{class:'b p',onclick:async e=>{
    const button=e.currentTarget;button.disabled=true;
    try { const result=await window.api.saveDevice({id:device.id,name:name.value,connectionIds:checks.filter(x=>x.input.checked).map(x=>x.c.id),enabled:device.enabled??true,limits:Object.fromEntries(Object.entries(limits).map(([key,v])=>[key,Number(v.input.value)]))}); await load();
      if(result.apiKey){const key=h('input',{readonly:true,value:result.apiKey,class:'mono'}); dialog('Cihaz anahtarı oluşturuldu',h('div',{},h('p',{},'Bu anahtar yalnız şimdi gösterilir. İzin verdiğiniz bağlantının API adresiyle birlikte diğer cihazda kullanın.'),key,h('button',{class:'b',onclick:()=>act(()=>window.api.copy(result.apiKey),'Kopyalandı')},'Cihaz anahtarını kopyala')),d=>[closeBtn(d)]);}else d.close();
    } catch(err){error.textContent=err.message;} finally{button.disabled=false;}
  }},'Kaydet')]);
}
function requestsPage() {
  const runtime=S.requests || {active:[],recent:[]};
  const wrap=h('div',{},pageHead('GEÇİT TRAFİĞİ','Canlı istekler','İçerik kaydetmeden cihaz, model, yönlendirme ve süre takibi. Liste otomatik yenilenir.'));
  for(const [title,rows] of [['Devam eden ve kuyruktaki istekler',runtime.active],['Son tamamlanan istekler',runtime.recent]]){
    wrap.append(h('h2',{},title));
    if(!rows?.length) wrap.append(h('div',{class:'card small mut'},'İstek yok.'));
    for(const r of rows || []) wrap.append(h('div',{class:'card'},h('header',{},h('b',{},r.deviceName || 'Bağlantı anahtarı'),h('span',{class:'badge'},r.outcome || r.status)),h('p',{},S.connections.find(c=>c.id===r.connectionId)?.name || r.connectionId,' · ',r.model || 'Model bekleniyor'),h('p',{class:'small mut'},`${r.providerId || ''} · ${S.providers.flatMap(p=>p.accounts).find(a=>a.id===r.accountId)?.label || ''} · ${fmt(r.at)}${r.latencyMs!=null?' · '+Math.round(r.latencyMs)+' ms':''}${r.usageKnown?' · '+num((r.inputTokens||0)+(r.outputTokens||0))+' token':''}`)));
  } return wrap;
}
function backupPage() {
  if (!S.capabilities?.gatewayExpansion) return expansionRestartNotice();
  const password=h('input',{type:'password',autocomplete:'new-password',minlength:12,'aria-label':'Yedek parolası',placeholder:'En az 12 karakter'}),file=h('input',{type:'file',accept:'.json,application/json','aria-label':'Yedek dosyası'}),status=h('p',{role:'status',class:'small mut'});
  const task=async(button,fn)=>{button.disabled=true;try{await fn();}catch(e){status.textContent=e.message;}finally{button.disabled=false;}};
  const protection=S.backupProtection;
  return h('div',{},pageHead('TAŞINABİLİR AYARLAR','Yedekleme','Hesapları, bağlantıları ve cihaz ayarlarını parola ile şifreleyerek saklayın.'),protection?h('div',{class:'card'},h('h2',{},'Otomatik yerel koruma'),h('p',{class:'small mut'},`Hesap, anahtar ve ayar değişikliklerinde hemen; kullanım değişikliklerinde ${Math.round(protection.intervalMs/60000)} dakika arayla şifreli kopya alınır. En fazla ${protection.recentCopies} yakın geçmiş ve ${protection.dailyCopies} günlük kopya tutulur.`),h('p',{},`Son otomatik kopya: ${fmt(protection.lastSnapshotAt)}`),h('p',{class:'small mut'},'Bozuk kayıt açılışta en yeni sağlam kopyadan kurtarılır. Bu kopyalar aynı disktedir; disk arızasına karşı aşağıdan parola korumalı yedeği başka bir diske alın.')):null,h('div',{class:'card'},h('label',{},'Yedek parolası',password),h('p',{class:'small mut'},'Parola dosyaya yazılmaz. Geri yüklemek için aynı parola gerekir. Yedek hesap oturumlarını da içerir.'),
    h('button',{class:'b p',onclick:e=>task(e.currentTarget,async()=>{const text=await window.api.exportBackup(password.value);const blob=new Blob([text],{type:'application/json'}),url=URL.createObjectURL(blob),a=h('a',{href:url,download:`syzer-backup-${new Date().toISOString().slice(0,10)}.json`});document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);status.textContent='Şifreli yedek indirildi.';})},'Şifreli yedek indir'),
    h('h3',{},'Yedekten geri yükle'),file,h('p',{class:'small mut'},'Mevcut ayarlar değiştirilir. Önce mevcut kayıt dosyasının yerel geri dönüş kopyası oluşturulur. Aktif istek varken işlem yapılmaz.'),
    h('button',{class:'b',onclick:e=>task(e.currentTarget,async()=>{if(!file.files[0])throw new Error('Bir yedek dosyası seçin.');if(!confirm('Mevcut hesap, bağlantı ve cihaz ayarları yedekle değiştirilsin mi?'))return;const result=await window.api.importBackup(await file.files[0].text(),password.value);S=await window.api.state();status.textContent=`${result.providers} sağlayıcı ve ${result.connections} bağlantı geri yüklendi. Yerel geri dönüş kopyası: ${result.recovery}`;})},'Geri yükle'),status));
}
function setupPage() {
  if (!S.capabilities?.gatewayExpansion) return expansionRestartNotice();
  const connection=h('select',{'aria-label':'Kurulum bağlantısı'},S.connections.map(c=>h('option',{value:c.id},c.name)));
  const client=h('select',{'aria-label':'API protokolü'},h('option',{value:'gateway-openai'},'OpenAI'),h('option',{value:'gateway-anthropic'},'Anthropic'),h('option',{value:'gateway-gemini'},'Gemini'));
  const out=h('div'),status=h('p',{role:'status'});
  const reset=()=>{out.replaceChildren();status.textContent='Seçime ait bilgileri görmek için Kurulum bilgilerini hazırla düğmesine basın.';};
  client.addEventListener('change',reset);connection.addEventListener('change',reset);
  const button=h('button',{class:'b p',onclick:async()=>{button.disabled=true;try{const c=S.connections.find(c=>c.id===connection.value);if(!c)throw new Error('Önce bir bağlantı oluşturun.');out.replaceChildren(await gatewayPanel(c,client.value));status.textContent='Adres, anahtar ve modeli aynı ekrandan alıp uygulamanıza girin.';}catch(e){status.textContent=e.message;}finally{button.disabled=false;}}},'Kurulum bilgilerini hazırla');
  return h('div',{},pageHead('BAĞLANTI BİLGİLERİ VE KONTROL','Kurulum sihirbazı','Mevcut bağlantınızın adresini, API anahtarını ve modelini seçtiğiniz protokolde alın; ağ, anahtar ve model erişimini test edin.'),h('div',{class:'card'},h('p',{class:'small mut'},'Bu ekran program kurmaz. Kopyaladığınız bilgileri diğer uygulamanın sağlayıcı ayarlarına girersiniz. Aynı bilgilere bağlantının Gateway bilgileri ekranından da ulaşabilirsiniz.'),h('label',{},'1. API protokolü',client),h('label',{},'2. Bağlantı',connection),button,status,out));
}
function expansionRestartNotice() {
  return h('div',{class:'card'},h('h2',{},'Programı tamamen yeniden başlatın'),h('p',{},'Arayüz güncel, çalışan arka plan eski sürümde. Cihaz kaydı, kurulum kontrolü ve yedekleme için sistem tepsisindeki Syzer Router simgesinden Çık seçin; ardından Baslat.cmd ile açın.'),h('p',{class:'small mut'},'Pencerenin X düğmesi programı tepsiye indirir. Sayfayı yenilemek arka planı güncellemez.'));
}
initializeWorkspaceChrome();
$('#refresh-state').addEventListener('click', e => workspaceTask(e.currentTarget, '', () => load()));
load().catch(e => { $('#view').replaceChildren(h('div', { class: 'card empty' }, 'Başlatılamadı: ' + e.message)); });
setInterval(() => { if (!$('#dlg').open && !['settings','backup','setup'].includes(tab) && !document.activeElement?.matches('input,select,textarea') && !document.querySelector('details[open]')) load().catch(() => {}); }, 5000);
