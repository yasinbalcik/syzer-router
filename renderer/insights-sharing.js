'use strict';
let capacityFilters = {}, capacityOffset = 0;
const planLabels = { unknown: 'Bilinmiyor', free: 'Free', plus: 'Plus', pro: 'Pro', team: 'Team', business: 'Business', enterprise: 'Enterprise' };
const planLabel = value => planLabels[value] || value;
const capacityReasons = { unknown_scope: 'Kota kapsamı modelle eşleştirilemedi', mixed_models: 'Ortak kotada birden fazla model', plan_changed: 'Hesap türü değişti', partial_start: 'Dönemin başlangıcı görülmedi', not_exhausted: 'Tükeniş henüz gözlenmedi', missing_usage: 'Token ölçümü eksik', no_requests: 'İstek gözlenmedi', observed: 'Başlangıç ve tükeniş gözlendi' };
function capacityTable(headers, rows) {
  return h('div', { class: 'table-scroll' }, h('table', { class: 'analytics-table' }, h('thead', {}, h('tr', {}, headers.map(t => h('th', {}, t)))), h('tbody', {}, rows.map(row => h('tr', {}, row.map(value => h('td', {}, value)))))));
}
function capacityDownload(name, headers, rows) {
  const cell = value => '"' + String(value ?? '').replace(/^[=+@-]/, "'$&").replaceAll('"', '""') + '"';
  const url = URL.createObjectURL(new Blob(['\uFEFF' + [headers, ...rows].map(row => row.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const link = h('a', { href: url, download: name }); document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function accountPlanDialog(account) {
  const type = h('input', { value: account.manualPlan || '', placeholder: 'free, plus, pro…', maxlength: 60, 'aria-label': 'Yedek hesap türü' });
  const error = h('p', { role: 'status', class: 'danger-text' });
  dialog(`${account.label} · Hesap türü`, h('div', {}, h('p', {}, `Etkin tür: ${planLabel(account.plan || 'unknown')} · Kaynak: ${account.planSource === 'provider' ? 'sağlayıcı' : account.planSource === 'manual' ? 'elle seçim' : 'bilinmiyor'}`),
    h('p', { class: 'small mut' }, 'Sağlayıcının bildirdiği tür otomatik kullanılır. Bildirilmezse aşağıdaki değer kullanılır. Boş bırakmak otomatik/bilinmiyor demektir. Önceki ölçümlerin türü değişmez.'), h('label', {}, 'Yedek hesap türü', type), error), d => [closeBtn(d), h('button', { class: 'b p', onclick: async e => {
      e.currentTarget.disabled = true;
      try { await window.api.updateKey(account.id, { manualPlan: type.value.trim() }); d.close(); await load(); } catch (err) { error.textContent = err.message; } finally { e.target.disabled = false; }
    } }, 'Kaydet')]);
}
function measurementDetail(row) {
  const reasons = { selected: 'Seçildi', unavailable: 'Kullanılamıyor', quota: 'Kota beklemesinde', rate_limit: 'İstek limiti', quota_exhausted: 'Kota doldu', authentication: 'Kimlik doğrulama hatası', model_access: 'Model erişimi yok', cancelled: 'İptal edildi', provider_busy: 'Sağlayıcı yoğun', network: 'Ağ hatası' };
  const accounts = S.providers.flatMap(p => p.accounts);
  dialog('İstek ve yönlendirme kararı', h('div', {}, h('p', {}, `${row.providerName || row.providerId} · ${row.accountLabel || 'Hesap seçilmedi'} · ${row.model}`), h('p', {}, `${fmt(row.at)} · ${planLabel(row.plan)} · ${row.outcome} · ${num(Math.round(row.latencyMs || 0))} ms`),
    h('p', {}, row.inputTokens === null ? 'Token tüketimi bildirilmedi.' : `${num(row.inputTokens)} giriş + ${num(row.outputTokens)} çıkış tokenı`),
    h('h3', {}, 'Karar sırası'), ...(row.decisions || []).map((step, i) => h('p', {}, `${i + 1}. ${accounts.find(a => a.id === step.accountId)?.label || step.accountId} · ${step.model} · ${reasons[step.reason] || step.reason}${step.until ? ' · ' + fmt(step.until) : ''}`)),
    !row.decisions?.length ? h('p', { class: 'mut' }, 'Hesap seçiminden önce sonuçlandı.') : null), d => [closeBtn(d)]);
}
function capacityPage() {
  const root = h('div', {}, pageHead('HESAP TÜRÜ × MODEL', 'Hesap kapasitesi', 'Normal kullanımda gözlenen tüketim. Ek model isteği gönderilmez.'), h('p', { role: 'status' }, 'Ölçümler yükleniyor…'));
  if (!window.api.capacityReport) { root.append(h('p', {}, 'Uygulamayı yeniden başlatın.')); return root; }
  window.api.capacityReport({ ...capacityFilters, offset: capacityOffset }).then(report => {
    if (!root.isConnected) return;
    root.lastChild.remove();
    const update = () => { capacityOffset = 0; render(); };
    const filters = h('div', { class: 'capacity-filters' });
    for (const [key, label] of [['from', 'Başlangıç tarihi'], ['to', 'Bitiş tarihi']]) filters.append(h('label', {}, label, h('input', { type: 'date', value: capacityFilters[key] || '', 'aria-label': label, onchange: e => { capacityFilters[key] = e.target.value; update(); } })));
    for (const [key, label] of [['providerId', 'Sağlayıcı'], ['plan', 'Hesap türü'], ['authType', 'Giriş türü'], ['model', 'Model'], ['accountId', 'Hesap'], ['connectionId', 'Bağlantı']]) {
      const values = [...new Set(report.options.map(r => r[key]).filter(Boolean))].sort();
      const labelOf = value => key === 'plan' ? planLabel(value) : key === 'providerId' ? S.providers.find(p => p.id === value)?.name || value : key === 'accountId' ? S.providers.flatMap(p => p.accounts).find(a => a.id === value)?.label || value : key === 'connectionId' ? S.connections.find(c => c.id === value)?.name || value : value;
      const select = h('select', { 'aria-label': `Kapasite ${label}`, onchange: e => { capacityFilters[key] = e.target.value; update(); } }, h('option', { value: '' }, 'Tümü'), values.map(v => h('option', { value: v }, labelOf(v))));
      select.value = capacityFilters[key] || ''; filters.append(h('label', {}, label, select));
    }
    root.append(h('div', { class: 'card' }, filters, h('button', { class: 'b', onclick: () => { capacityFilters = {}; update(); } }, 'Filtreleri temizle')));
    const total = report.total;
    root.append(h('div', { class: 'metrics' }, ...[[num(total.requests), 'İstek'], [total.usageKnown ? num(total.inputTokens + total.outputTokens) : '—', 'Bildirilen token'], [`${num(total.usageKnown)} / ${num(total.requests)}`, 'Token ölçüm kapsamı'], [num(report.periods.filter(p => p.complete).length), 'Başlangıç ve tükenişi gözlenen dönem']].map(([value, label]) => h('div', { class: 'metric' }, h('span', { class: 'mut' }, label), h('strong', {}, value)))));
    if (report.status.error) root.append(h('p', { role: 'alert', class: 'danger-text' }, report.status.error));
    const daily = report.daily, max = Math.max(1, ...daily.map(r => r.inputTokens + r.outputTokens));
    const chart = h('div', { class: 'usage-chart capacity-chart', 'aria-label': 'Günlük bildirilen token grafiği' });
    for (const day of daily) chart.append(h('button', { class: 'day-bar', title: `${day.day} · ${num(day.inputTokens)} giriş / ${num(day.outputTokens)} çıkış · ${day.usageKnown}/${day.requests} ölçüm`, onclick: () => { capacityFilters.from = day.day; capacityFilters.to = day.day; update(); } }, h('span', { class: 'bar-stack' }, h('span', { class: `bar-success bar-h-${Math.round(day.inputTokens / max * 100)}` }), h('span', { class: `bar-cancelled bar-h-${Math.round(day.outputTokens / max * 100)}` })), h('span', { class: 'bar-date' }, day.day.slice(5))));
    root.append(h('div', { class: 'card chart-card' }, h('h2', {}, 'Günlük token kullanımı'), h('p', { class: 'small mut' }, 'Yeşil: giriş · Gri: çıkış. Bir güne tıklayarak filtreleyin. Son 366 veri günü gösterilir; geçmiş silinmez.'), daily.length ? chart : h('p', { class: 'mut' }, 'Henüz ölçüm yok.')));
    const groupRows = report.groups.map(g => [S.providers.find(p => p.id === g.providerId)?.name || g.providerId || 'Hesap seçilmedi', planLabel(g.plan), g.model || '—', g.authType, num(g.accounts), num(g.requests), g.usageKnown ? num(g.inputTokens + g.outputTokens) : '—', g.usageKnown ? num(Math.round((g.inputTokens + g.outputTokens) / Math.max(1, g.accountDays))) : '—', `${g.usageKnown}/${g.requests}`]);
    const groupHeaders = ['Sağlayıcı', 'Hesap türü', 'Model', 'Giriş', 'Hesap', 'İstek', 'Token', 'Aktif hesap-günü başına token', 'Ölçüm'];
    root.append(h('div', { class: 'card' }, h('header', {}, h('h2', {}, 'Hesap türü ve model kullanımı'), h('button', { class: 'b', onclick: () => capacityDownload('syzer-kapasite.csv', groupHeaders, groupRows) }, 'CSV indir')), capacityTable(groupHeaders, groupRows), h('p', { class: 'small mut' }, 'Günlük ortalama, kullanım olan hesap-günleri üzerinden hesaplanır. Tokenı bilinmeyen istekler sıfır kabul edilmez. İlk 500 grup gösterilir; filtrelerle daraltın.')));
    const cohorts = new Map();
    for (const p of report.periods.filter(p => p.complete)) { const key = JSON.stringify([p.providerId, p.plan, p.modelName, p.windowId]); if (!cohorts.has(key)) cohorts.set(key, []); cohorts.get(key).push(p); }
    const cohortRows = [...cohorts.values()].map(items => { const p = items[0], values = items.map(v => (v.input || 0) + (v.output || 0)).sort((a, b) => a - b), middle = Math.floor(values.length / 2), median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2; return [p.providerId, planLabel(p.plan), p.modelName, p.label, num(new Set(items.map(i => i.accountId)).size), num(items.length), num(Math.round(values.reduce((a, b) => a + b, 0) / values.length)), num(Math.round(median)), `${num(values[0])}–${num(values.at(-1))}`]; });
    root.append(h('div', { class: 'card' }, h('h2', {}, 'Limit dolana kadarki gözlenen kapasite'), h('p', { class: 'small mut' }, 'Yalnız başlangıçta %0 kullanım ve sonra %100 tükeniş görülen, tek model kullanılan, başarılı isteklerin tokenları tam bildirilen dönemler karşılaştırılır. Sağlayıcının sabit limiti değildir; Syzer dışındaki tüketim ve aradaki gözlem boşlukları bilinmez.'), cohortRows.length ? capacityTable(['Sağlayıcı', 'Tür', 'Model', 'Pencere', 'Hesap', 'Dönem', 'Ort. token', 'Medyan token', 'Aralık'], cohortRows) : h('p', {}, 'Henüz karşılaştırılabilir dönem yok. Normal kullanıma devam ettikçe oluşacak.')));
    root.append(h('div', { class: 'card' }, h('h2', {}, 'Kota dönemlerinin gözlem durumu'), h('p', { class: 'small mut' }, 'Son 1.000 ilgili dönem. İstek/giriş/bağlantı filtreleri kullanım tablosunu daraltır; kota ortak olabileceği için dönem kapasitesi hesap genelinde değerlendirilir.'), capacityTable(['Hesap', 'Tür', 'Pencere', 'Model', 'Gözlenen token', 'Başlangıç / son kullanım', 'Durum'], report.periods.map(p => [S.providers.flatMap(v => v.accounts).find(a => a.id === p.accountId)?.label || p.accountId, planLabel(p.plan), `${p.label} · ${fmt(p.resetAt)}`, p.models > 1 ? 'Birden fazla model' : p.modelName || p.model || '—', p.known ? num((p.input || 0) + (p.output || 0)) : '—', `%${p.firstUsed} → %${p.lastUsed}`, capacityReasons[p.reason] || p.reason]))));
    root.append(h('div', { class: 'card' }, h('header', {}, h('h2', {}, 'İstek ayrıntıları'), h('div', { class: 'row' }, h('button', { class: 'b', disabled: capacityOffset === 0, onclick: () => { capacityOffset = Math.max(0, capacityOffset - 100); render(); } }, 'Önceki'), h('span', {}, `${num(capacityOffset)} / ${num(total.requests)}`), h('button', { class: 'b', disabled: capacityOffset + 100 >= total.requests, onclick: () => { capacityOffset += 100; render(); } }, 'Sonraki'))), capacityTable(['Zaman', 'Hesap', 'Tür', 'Model', 'Sonuç', 'Token', 'Karar'], report.requests.map(r => [fmt(r.at), r.accountLabel || '—', planLabel(r.plan), r.model || '—', r.outcome, r.inputTokens === null ? '—' : num(r.inputTokens + r.outputTokens), h('button', { class: 'b', onclick: () => measurementDetail(r) }, 'İncele')]))));
    root.append(h('p', { class: 'small mut' }, 'Ayrıntılar siz silene kadar bu bilgisayarda saklanır. Mesaj ve yanıt içerikleri kaydedilmez. Bu arşiv ayar yedeğinden ayrıdır; eski günlük özetlerden ayrıntı üretilmez.'), h('button', { class: 'b d', onclick: async () => { if (!confirm('Tüm istek/kota ölçümleri ve kullanım özetleri silinsin mi? Hesaplarınız korunur.')) return; await act(() => window.api.clearMeasurements(), 'Ölçümler silindi'); } }, 'Ölçüm geçmişini sil'));
  }).catch(error => { if (root.isConnected) root.append(h('p', { role: 'alert', class: 'danger-text' }, error.message)); });
  return root;
}

function publicSharesPage() {
  const root = h('div', {}, pageHead('SOHBET VE API', 'İnternetten paylaş', 'Seçtiğiniz bağlantıları ayrı anahtarlarla paylaşın. Süre ve kullanım sınırları isteğe bağlıdır.', h('button', { class: 'b p', onclick: () => publicShareDialog() }, '+ Paylaşım oluştur')));
  const tunnel = S.tunnel || { status: 'stopped' };
  root.append(h('div', { class: 'card' }, h('h2', {}, 'İnternet bağlantısı'), h('p', {}, tunnel.status === 'running' ? tunnel.origin : tunnel.status === 'starting' ? 'Tünel başlatılıyor…' : tunnel.error || 'Tünel kapalı'),
    h('p', { class: 'small mut' }, 'Cloudflare Quick: kayıt gerektirmez, adres geçicidir, streaming yoktur. ngrok Free: ücretsiz hesap ve atanmış sabit adres; servis kullanım kotası ve tarayıcı karşılama sayfası geçerlidir. Uygulama ve bilgisayar açık kalmalıdır.'),
    window.api.browser ? h('p', {}, 'Tüneli masaüstü uygulamasından yönetin.') : h('div', { class: 'row' }, h('button', { class: 'b p', disabled: ['running', 'starting'].includes(tunnel.status), onclick: tunnelDialog }, 'Tünel başlat'), h('button', { class: 'b', disabled: !['running', 'starting'].includes(tunnel.status), onclick: () => act(() => window.api.stopTunnel(), 'Tünel durduruldu') }, 'Tüneli durdur'))));
  const shares = (S.devices || []).filter(d => d.share);
  if (!shares.length) root.append(h('div', { class: 'card empty' }, 'Henüz public paylaşım yok. Önce bir bağlantı oluşturun, sonra paylaşım ekleyin.'));
  for (const share of shares) root.append(h('div', { class: 'card' }, h('header', {}, h('h2', {}, share.name), h('span', { class: 'badge' }, share.enabled ? 'Etkin' : 'Kapalı')), h('p', {}, share.connectionIds.map(id => S.connections.find(c => c.id === id)?.name || id).join(', ')),
    h('p', { class: 'small mut' }, `${share.share.durationMs ? (share.share.renewDuration ? 'Otomatik süre yenileme · ' : 'Son tarih: ') + (share.share.renewDuration ? Math.round(share.share.durationMs / 60000) + ' dk' : fmt((share.renewedAt || share.createdAt) + share.share.durationMs)) : 'Süresiz'} · ${share.share.tokenLimit ? num(share.share.tokenLimit) + ' token' : 'Token sınırı yok'} · ${share.share.requestLimit ? num(share.share.requestLimit) + ' istek' : 'İstek sınırı yok'} · ${share.share.renewBudgetMs ? Math.round(share.share.renewBudgetMs / 3600000) + ' saatte bütçe yenilenir' : 'Bütçe elle yenilenir'}`),
    h('p', {}, `Bu bütçe döneminde: ${num(share.shareUsage?.tokens)} token · ${num(share.shareUsage?.requests)} istek · ${num(share.shareUsage?.unknown)} bilinmeyen tüketim`),
    h('div', { class: 'row share-actions' }, h('button', { class: 'b', onclick: () => publicShareInfo(share) }, 'Bağlantı bilgileri'), h('button', { class: 'b', onclick: () => publicShareDialog(null, share) }, 'Düzenle'), h('button', { class: 'b', onclick: () => act(() => window.api.renewShare(share.id), 'Süre ve bütçe yenilendi') }, 'Şimdi yenile'), h('button', { class: 'b', onclick: () => act(() => window.api.saveShare({ ...share, enabled: !share.enabled }), 'Erişim güncellendi') }, share.enabled ? 'Erişimi kapat' : 'Erişimi aç'), h('button', { class: 'b d', onclick: () => { if (confirm('Bu paylaşım anahtarı kalıcı iptal edilsin mi?')) void act(() => window.api.removeDevice(share.id), 'Paylaşım iptal edildi'); } }, 'İptal et'))));
  return root;
}
function publicShareInfo(share) {
  const origin = S.tunnel?.origin, key = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Sakladığınız paylaşım anahtarı' });
  const body = h('div', {}, h('p', { class: 'small mut' }, 'Anahtar yeniden gösterilmez. Sohbet linki oluşturmak için oluştururken sakladığınız anahtarı girin.'));
  if (!origin) body.append(h('p', {}, 'Adresleri görmek için önce masaüstünden tüneli başlatın.'));
  else {
    body.append(h('label', {}, 'Sakladığınız paylaşım anahtarı', key));
    for (const id of share.connectionIds) {
      const c = S.connections.find(v => v.id === id); if (!c) continue;
      const base = `${origin}/c/${c.slug}`;
      body.append(h('h3', {}, c.name));
      for (const [label, value] of [['OpenAI Base URL', `${base}/v1`], ['Anthropic Base URL', base], ['Model', c.defaultModel || Object.keys(c.models || {})[0] || '']]) body.append(h('label', {}, label, h('div', { class: 'row share-row' }, h('input', { readonly: true, value, class: 'mono' }), h('button', { class: 'b', onclick: () => act(() => window.api.copy(value), 'Kopyalandı') }, 'Kopyala'))));
      body.append(h('button', { class: 'b p', onclick: () => { if (!key.value.trim()) return toast('Sakladığınız paylaşım anahtarını girin.'); void act(() => window.api.copy(`${origin}/chat/${c.slug}#key=${encodeURIComponent(key.value.trim())}`), 'Sohbet bağlantısı kopyalandı'); } }, 'Sohbet bağlantısını kopyala'));
    }
    body.append(h('p', { class: 'small mut' }, S.tunnel.streaming ? 'Sohbet ve API erişimi aynı paylaşım sınırlarına tabidir.' : 'Bu tünelde API isteklerinde stream:false kullanın.'));
  }
  dialog(share.name + ' · Bağlantı bilgileri', body, d => [closeBtn(d)]);
}
function tunnelDialog() {
  const mode = h('select', { 'aria-label': 'Tünel türü' }, h('option', { value: 'cloudflare' }, 'Cloudflare Quick · ücretsiz / kayıtsız'), h('option', { value: 'ngrok' }, 'ngrok Free · ücretsiz hesap'));
  const token = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'ngrok authtoken' }), executable = h('input', { placeholder: 'Boşsa PATH üzerindeki program kullanılır', 'aria-label': 'Tünel programı yolu' });
  const tokenField = h('label', { hidden: true }, 'ngrok authtoken · yalnız bu çalıştırma için', token), error = h('p', { role: 'status', class: 'danger-text' });
  mode.onchange = () => { tokenField.hidden = mode.value !== 'ngrok'; };
  dialog('Ücretsiz tünel başlat', h('div', {}, h('label', {}, 'Tünel seçimi', mode), h('p', { class: 'small mut' }, 'cloudflared veya ngrok programını önceden kurun. Otomatik ücretli özellik açılmaz. ngrok authtoken ayar yedeğine veya ölçümlere kaydedilmez; yardımcı program için geçici yapılandırma kapatılınca silinir.'),
    h('div', { class: 'row' }, h('a', { class: 'b', href: 'https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/', target: '_blank', rel: 'noreferrer' }, 'cloudflared indir'), h('a', { class: 'b', href: 'https://ngrok.com/download', target: '_blank', rel: 'noreferrer' }, 'ngrok indir')),
    tokenField, h('label', {}, 'Programın tam .exe yolu · isteğe bağlı', executable), error), d => [closeBtn(d), h('button', { class: 'b p', onclick: async e => {
      const button = e.currentTarget; button.disabled = true; error.textContent = 'Tünel adresi bekleniyor…';
      try { await window.api.startTunnel({ mode: mode.value, token: token.value, executable: executable.value.trim() || undefined }); token.value = ''; d.close(); await load(); } catch (err) { error.textContent = err.message; } finally { button.disabled = false; }
    } }, 'Başlat')]);
}
function publicShareDialog(connection, share = {}) {
  const selected = share.connectionIds?.[0] || connection?.id || S.connections[0]?.id || '';
  const conn = h('select', { 'aria-label': 'Paylaşım bağlantısı' }, S.connections.map(c => h('option', { value: c.id }, c.name))); conn.value = selected;
  const name = h('input', { value: share.name || `${connection?.name || 'Model'} paylaşımı`, maxlength: 100, 'aria-label': 'Paylaşım adı' });
  const p = share.share || {};
  const duration = h('input', { type: 'number', min: 0, value: (p.durationMs || 0) / 60000, 'aria-label': 'Paylaşım süresi dakika' }), renewDuration = h('input', { type: 'checkbox', checked: p.renewDuration, 'aria-label': 'Süreyi otomatik yenile' });
  const tokens = h('input', { type: 'number', min: 0, value: p.tokenLimit || 0, 'aria-label': 'Paylaşım token limiti' }), requests = h('input', { type: 'number', min: 0, value: p.requestLimit || 0, 'aria-label': 'Paylaşım istek limiti' });
  const renewal = h('input', { type: 'number', min: 0, value: (p.renewBudgetMs || 0) / 3600000, 'aria-label': 'Bütçe yenileme saat' }), error = h('p', { class: 'danger-text', role: 'status' });
  dialog(share.id ? 'Paylaşımı düzenle' : 'Public paylaşım oluştur', h('div', {}, h('label', {}, 'Ad', name), h('label', {}, 'İzin verilen bağlantı', conn), h('div', { class: 'grid2' }, h('label', {}, 'Süre · dakika · 0 süresiz', duration), h('label', { class: 'row' }, renewDuration, 'Süreyi otomatik yenile'), h('label', {}, 'Token sınırı · 0 sınırsız', tokens), h('label', {}, 'İstek sınırı · 0 sınırsız', requests)), h('label', {}, 'Bütçeyi kaç saatte bir yenile? · 0 elle', renewal),
    h('p', { class: 'small mut' }, 'Sohbet ve API aynı anahtarı ve bütçeyi kullanır. Süre bitince yeni istekler durur. Devam eden isteklerin bildirilen tüketimi token sınırını aşabilir. Kabul edilen istekte token bildirilmezse (iptal/kesinti dahil) limitli paylaşım bütçe yenilenene kadar durur. Anahtar yalnız oluşturulurken gösterilir.'), error), d => [closeBtn(d), h('button', { class: 'b p', disabled: !selected, onclick: async e => {
      const button = e.currentTarget; button.disabled = true;
      try {
        const result = await window.api.saveShare({ id: share.id, name: name.value, connectionIds: [conn.value], enabled: share.enabled ?? true, limits: share.limits || { concurrency: 2, queueSize: 20 }, share: { public: true, durationMs: Number(duration.value) * 60000, renewDuration: renewDuration.checked, tokenLimit: Number(tokens.value), requestLimit: Number(requests.value), renewBudgetMs: Number(renewal.value) * 3600000 } });
        await load();
        if (!result.apiKey) { d.close(); return; }
        const c = S.connections.find(c => c.id === conn.value), origin = S.tunnel?.origin;
        const field = (label, value) => h('label', {}, label, h('div', { class: 'row share-row' }, h('input', { readonly: true, value, class: 'mono' }), h('button', { class: 'b', onclick: () => act(() => window.api.copy(value), 'Kopyalandı') }, 'Kopyala')));
        dialog('Paylaşım anahtarı oluşturuldu', h('div', {}, h('p', {}, 'Anahtarı şimdi kopyalayın. Sonradan gösterilmez; kaybolursa paylaşımı iptal edip yeniden oluşturun.'), field('API anahtarı', result.apiKey), ...(origin ? [field('Sohbet bağlantısı', `${origin}/chat/${c.slug}#key=${encodeURIComponent(result.apiKey)}`), field('OpenAI Base URL', `${origin}/c/${c.slug}/v1`), field('Anthropic Base URL', `${origin}/c/${c.slug}`), field('Model', c.defaultModel || Object.keys(c.models || {})[0] || '')] : [h('p', {}, 'Henüz tünel açık değil. Anahtarı saklayın; tünel açılınca adresi bu bağlantının /c/' + c.slug + '/v1 yoluyla kullanın.')]), h('p', { class: 'small mut' }, S.tunnel?.streaming === false ? 'Bu tünelde API isteklerinde stream:false kullanın.' : 'ngrok tarayıcı karşılama ekranını bir kez onaylamanız gerekebilir.')), modal => [closeBtn(modal)]);
      } catch (err) { error.textContent = err.message; } finally { button.disabled = false; }
    } }, 'Kaydet')]);
}
