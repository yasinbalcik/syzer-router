'use strict';
// The workspace is a view of real connections; it owns no duplicate account/routing data.
let workspaceSelection = sessionStorage.getItem('syzer-workspace') || '';
let workspaceSaving = false;
function uiIcon(name) {
  const paths = {
    grid: '<rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/>',
    layers: '<path d="m12 3 10 6-10 6L2 9l10-6Z"/><path d="m3 13 9 5 9-5M3 17l9 5 9-5"/>',
    route: '<circle cx="6" cy="5" r="3"/><circle cx="18" cy="19" r="3"/><path d="M9 5h7a4 4 0 0 1 0 8H8a4 4 0 0 0 0 8h7"/>',
    terminal: '<path d="m4 6 6 6-6 6m9 0h7"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
    play: '<path d="m8 4 12 8-12 8Z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6 7a7 7 0 0 1 12-2l2 2M4 17l2 2a7 7 0 0 0 12-2"/>',
    up: '<path d="m6 15 6-6 6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', right: '<path d="m9 5 7 7-7 7"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
    shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6Z"/><path d="m8 12 3 3 5-6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    chart: '<path d="M4 3v18h17M8 16v-5m5 5V7m5 9V4"/>',
    lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a18 18 0 0 1 0 18 18 18 0 0 1 0-18Z"/>',
    devices: '<rect x="2" y="4" width="14" height="11" rx="2"/><rect x="17" y="10" width="5" height="11" rx="1"/><path d="M9 15v5m-4 0h8"/>',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'ui-icon' })) svg.setAttribute(k, v);
  svg.innerHTML = paths[name] || paths.grid;
  return svg;
}
function workspaceButton(label, icon, onclick, attrs = {}) {
  return h('button', { type: 'button', class: 'b', onclick, ...attrs }, uiIcon(icon), label);
}
async function workspaceTask(button, label, fn) {
  const children = [...button.childNodes]; button.disabled = true; button.setAttribute('aria-busy', 'true'); button.replaceChildren(uiIcon('refresh'), label);
  try { return await fn(); }
  catch (err) { toast(err.message || 'İşlem tamamlanamadı.'); }
  finally { button.disabled = false; button.removeAttribute('aria-busy'); button.replaceChildren(...children); }
}
function workspaceQuota(account) {
  const q = account?.quota;
  const windows = (q?.windows || []).filter(w => !w.unlimited && (!w.resetAt || w.resetAt > Date.now()) && Number.isFinite(w.remainingPercent));
  const value = windows.length ? windows.reduce((a, b) => a.remainingPercent < b.remainingPercent ? a : b) : null;
  return { value, stale: !!q?.error || !!q?.updatedAt && Date.now() - q.updatedAt > 15 * 60000 };
}
function workspaceTargets(c) {
  const ref = c.defaultModel || '';
  const combo = S.combos.find(x => x.name === ref || `combo:${x.name}` === ref);
  return (combo ? combo.targets : [ref]).map(target => {
    const [providerId, ...model] = String(target).split('/');
    return { provider: S.providers.find(p => p.id === providerId), model: model.join('/'), target };
  }).filter(t => t.provider);
}
function workspaceAccounts(c, provider) {
  const ids = Array.isArray(c.accountIds) ? c.accountIds : c.pinnedAccountId ? [c.pinnedAccountId] : null;
  return ids ? ids.map(id => provider.accounts.find(a => a.id === id)).filter(Boolean) : provider.accounts;
}
function workspaceSaveInput(c) {
  return { id: c.id, name: c.name, slug: c.slug, defaultModel: c.defaultModel, models: c.models || {}, cli: c.cli, apiKey: c.apiKey, routingStrategy: c.routingStrategy || 'ordered', accountIds: c.accountIds ?? (c.pinnedAccountId ? [c.pinnedAccountId] : null) };
}
function workspaceAppId(c) { return c.cli?.startsWith('gateway-') ? c.cli : c.lastCli || c.cli; }
async function workspaceMove(c, provider, accountId, step, button) {
  if (workspaceSaving) return;
  const accounts = workspaceAccounts(c, provider), index = accounts.findIndex(a => a.id === accountId), next = index + step;
  if (index < 0 || next < 0 || next >= accounts.length) return;
  const base = workspaceSaveInput(c);
  const ids = base.accountIds ? [...base.accountIds] : workspaceTargets(c).filter((t, i, ts) => ts.findIndex(x => x.provider.id === t.provider.id) === i).flatMap(t => workspaceAccounts(c, t.provider).map(a => a.id));
  const a = ids.indexOf(accountId), b = ids.indexOf(accounts[next].id);
  if (a < 0 || b < 0) return;
  [ids[a], ids[b]] = [ids[b], ids[a]];
  workspaceSaving = true;
  try { await workspaceTask(button, 'Kaydediliyor…', async () => { await window.api.saveConnection({ ...base, accountIds: ids, routingStrategy: 'ordered' }); await load(); toast('Hesap önceliği kaydedildi'); }); }
  finally { workspaceSaving = false; if (tab === 'overview') render(); }
}
function workspaceDetailsDialog(c) {
  const name = h('input', { value: c.name, maxlength: 100, 'aria-label': 'Çalışma alanı adı' });
  const app = h('select', { 'aria-label': 'Çalışma alanı uygulaması' }, h('option', { value: '' }, 'Uygulama seçin'), S.cliTargets.map(t => h('option', { value: t.id }, t.name))); app.value = workspaceAppId(c) || '';
  const project = h('input', { value: c.lastProjectDir || '', placeholder: 'Proje klasörü seçin', 'aria-label': 'Çalışma alanı proje klasörü' });
  const status = h('p', { class: 'small bad', role: 'status' });
  const choose = workspaceButton('Klasör seç', 'folder', e => workspaceTask(e.currentTarget, 'Seçiliyor…', async () => { const dir = await window.api.chooseProject(); if (dir) project.value = dir; }), { disabled: !!window.api.browser });
  dialog('Çalışma alanını düzenle', h('div', {}, h('label', {}, 'Çalışma alanı adı', name), h('label', {}, 'Uygulama', app), h('label', {}, 'Proje klasörü', h('div', { class: 'row workspace-project-field' }, project, choose)),
    h('div', { class: 'workspace-settings-note' }, uiIcon('shield'), h('span', {}, 'Hesaplar ve model yönlendirmesi mevcut bağlantıdan kullanılır.')),
    workspaceButton('Model ve hesapları düzenle', 'settings', () => connDialog(c)), status), d => [closeBtn(d), workspaceButton('Değişiklikleri kaydet', 'check', async e => {
      if (!name.value.trim()) { status.textContent = 'Çalışma alanına bir ad verin.'; name.focus(); return; }
      if (project.value.trim() !== (c.lastProjectDir || '') && !S.capabilities?.workspaceProjects) { status.textContent = 'Proje klasörünü kaydetmek için Syzer Router’ı sistem tepsisinden Çık ile tamamen kapatıp yeniden açın.'; return; }
      await workspaceTask(e.currentTarget, 'Kaydediliyor…', async () => {
        await window.api.saveConnection({ ...workspaceSaveInput(c), name: name.value.trim(), cli: app.value, projectDir: project.value.trim() });
        d.close(); await load(); toast('Çalışma alanı kaydedildi');
      });
    }, { class: 'b p' })]);
}
function workspacePool(c, targets) {
  const wrap = h('div', { class: 'workspace-pool' });
  if (!targets.length) { wrap.append(h('p', { class: 'mut small' }, 'Model yönlendirmesini tamamlamak için bu çalışma alanını düzenleyin.')); return wrap; }
  const seen = new Set();
  for (const target of targets) {
    if (seen.has(target.provider.id)) continue;
    seen.add(target.provider.id);
    const provider = target.provider, accounts = workspaceAccounts(c, provider);
    wrap.append(h('div', { class: 'workspace-pool-heading' }, uiIcon('layers'), h('span', {}, targets.length > 1 ? `${provider.name} · hesap önceliği` : 'Hesap önceliği')));
    for (const [index, a] of accounts.slice(0, 8).entries()) {
      const q = workspaceQuota(a), ordered = !c.routingStrategy || c.routingStrategy === 'ordered';
      const reason = a.enabled === false ? 'Kapalı' : a.blocked ? `${a.blocked.reason === 'auth' ? 'Giriş gerekli' : 'Limit bekleniyor'}` : !ordered ? 'Dinamik hesap seçimi' : index === 0 ? 'Öncelikli hesap' : 'Yedek hesap';
      wrap.append(h('div', { class: 'workspace-account', 'data-workspace-account': a.id }, h('span', { class: 'workspace-rank' }, String(index + 1)),
        h('span', { class: 'workspace-avatar', 'aria-hidden': 'true' }, provider.name.slice(0, 1)),
        h('div', { class: 'grow' }, h('b', {}, a.label), h('div', { class: `small ${a.blocked || a.enabled === false ? 'warn' : 'mut'}` }, reason)),
        h('button', { class: 'text-button workspace-quota-link', onclick: () => quotaDialog(a.id), title: q.stale ? 'Son alınan kullanım · güncel değil' : 'Kullanım ayrıntıları' }, q.value ? `%${num(Math.round(q.value.remainingPercent * 10) / 10)} kaldı${q.stale ? ' · eski' : ''}` : 'Kullanım'),
        h('div', { class: 'workspace-move' }, workspaceButton('', 'up', e => workspaceMove(c, provider, a.id, -1, e.currentTarget), { disabled: !ordered || index === 0 || workspaceSaving, 'aria-label': `${a.label} hesabını yukarı taşı` }),
          workspaceButton('', 'down', e => workspaceMove(c, provider, a.id, 1, e.currentTarget), { disabled: !ordered || index === accounts.length - 1 || workspaceSaving, 'aria-label': `${a.label} hesabını aşağı taşı` }))));
    }
    if (!accounts.length) wrap.append(h('p', { class: 'small mut' }, 'Bu sağlayıcıdan seçili hesap yok. Düzenle bölümünden hesap seçin.'));
    if (accounts.length > 8) wrap.append(h('p', { class: 'small mut' }, `${accounts.length - 8} hesap daha · Tümünü model ve hesap ayarlarından düzenleyin.`));
  }
  if (c.routingStrategy && c.routingStrategy !== 'ordered') wrap.append(h('p', { class: 'small mut' }, 'Bu bağlantı dinamik hesap seçimi kullanıyor. Elle sıralamak için yönlendirme stratejisini Öncelik sırası yapın.'));
  return wrap;
}
function workspaceProviderSummary() {
  const list = h('div', { class: 'card workspace-providers' });
  const providers = S.providers.filter(p => p.accounts.length);
  for (const provider of providers.slice(0, 8)) {
    const values = provider.accounts.filter(a => a.enabled !== false).map(a => ({ account: a, ...workspaceQuota(a) })).filter(x => x.value);
    const best = values.sort((a, b) => Number(a.stale) - Number(b.stale) || a.value.remainingPercent - b.value.remainingPercent)[0];
    const first = best?.account || provider.accounts.find(a => a.enabled !== false) || provider.accounts[0];
    const meter = h('div', { class: 'workspace-provider-meter' });
    if (best) meter.append(h('div', { class: 'row between small' }, h('span', { class: 'mut' }, [best.value.group, best.value.label].filter(Boolean).join(' · ')), h('b', {}, `%${num(Math.round(best.value.remainingPercent * 10) / 10)} kaldı`)),
      h('progress', { max: 100, value: best.value.remainingPercent, class: best.value.remainingPercent <= 20 ? 'low' : '', 'aria-label': `${provider.name} kalan kota` }), best.stale ? h('span', { class: 'small warn' }, 'Son alınan değer · güncel değil') : null);
    else meter.append(h('span', { class: 'mut small' }, first.quota?.error ? 'Son sorgu başarısız' : 'Kullanım henüz bilinmiyor'));
    list.append(h('div', { class: 'workspace-provider-row' }, h('span', { class: 'workspace-avatar', 'aria-hidden': 'true' }, provider.name.slice(0, 1)),
      h('div', { class: 'grow' }, h('b', {}, provider.name), h('div', { class: 'small mut' }, `${provider.accounts.length} hesap · ${provider.oauth ? 'Abonelik / OAuth' : 'API anahtarı'}`)), meter,
      workspaceButton('', 'right', () => quotaDialog(first.id), { class: 'workspace-detail-button', 'aria-label': `${provider.name} kullanım ayrıntıları` })));
  }
  if (!providers.length) list.append(h('div', { class: 'empty compact' }, h('h2', {}, 'Önce bir hesap bağlayın'), h('p', {}, 'Kullanım kotaları sağlayıcıdan sorgulandığında burada görünür.'), workspaceButton('Hesap bağla', 'plus', () => navigate('providers'))));
  if (providers.length > 8) list.append(workspaceButton('Tüm sağlayıcıları gör', 'right', () => navigate('providers'), { class: 'text-button workspace-more' }));
  return list;
}
function workspacePage() {
  const selected = S.connections.find(c => c.id === workspaceSelection) || S.connections[0];
  if (selected) workspaceSelection = selected.id;
  const wrap = h('div', { class: 'workspace-page' }, pageHead('', 'Çalışma alanınız, hazır.', 'Hesaplarınız, modelleriniz ve projeleriniz. Tek bir yerden.', workspaceButton('Yeni çalışma alanı', 'plus', () => connDialog())));
  if (S.connections.length) {
    const tabs = h('div', { class: 'workspace-tabs', role: 'group', 'aria-label': 'Çalışma alanları' });
    for (const c of S.connections.slice(0, 12)) {
      const app = S.cliTargets.find(t => t.id === workspaceAppId(c));
      tabs.append(h('button', { class: 'workspace-tab', 'aria-pressed': String(c.id === selected.id), 'data-workspace-id': c.id, onclick: () => { workspaceSelection = c.id; sessionStorage.setItem('syzer-workspace', c.id); render(); } },
        h('span', { class: 'workspace-tab-icon' }, uiIcon('terminal')), h('span', { class: 'grow' }, h('b', {}, c.name), h('span', { class: 'small mut' }, app?.name || c.cli || 'Özel uygulama')), c.id === selected.id ? uiIcon('check') : null));
    }
    if (S.connections.length > 12) tabs.append(workspaceButton(`${S.connections.length - 12} çalışma alanı daha`, 'right', () => navigate('connections')));
    wrap.append(tabs);
    const c = selected, targets = workspaceTargets(c), r = c.runtime || {}, app = S.cliTargets.find(t => t.id === workspaceAppId(c)), failed = c.test?.ok === false && (!r.at || c.test.checkedAt >= r.at);
    const panel = h('article', { class: 'card workspace-panel', 'data-workspace-selected': c.id },
      h('header', { class: 'workspace-panel-heading' }, h('div', {}, h('h2', {}, c.name), h('p', { class: 'small mut' }, `${app?.name || c.cli || 'Özel uygulama'} · ${c.defaultModel || 'Model seçilmedi'}`)), workspaceButton('Düzenle', 'settings', () => workspaceDetailsDialog(c))));
    const launchLabel = window.api.browser ? 'Sohbeti aç' : app?.gateway ? 'Gateway bilgileri' : 'Çalışmaya başla';
    const run = h('div', { class: 'workspace-run' }, h('div', {}, h('span', { class: 'small mut' }, 'Proje klasörü'), h('div', { class: 'workspace-project' }, uiIcon('folder'), c.lastProjectDir || 'Henüz seçilmedi')),
      h('span', { class: `status-pill ${failed ? 'error' : r.ready ? 'ready' : ''}` }, failed ? 'Bağlantı testi başarısız' : r.ready ? 'Bağlantı hazır' : 'Kontrol gerekli'),
      workspaceButton(launchLabel, app?.gateway ? 'globe' : 'play', e => workspaceTask(e.currentTarget, 'Hazırlanıyor…', () => window.api.browser ? shareDialog(c) : app?.gateway ? cliDialog(c) : quickLaunch(c, e.currentTarget)), { class: 'b p workspace-launch' }),
      h('span', { class: 'small mut' }, window.api.browser ? 'Web üzerinden kullanın' : app?.gateway ? 'API adresi ve kurulum' : `${app?.name || 'Uygulama'} ile devam edin`),
      workspaceButton('Bağlantıyı test et', 'check', () => testDialog(c), { class: 'text-button' }));
    const pool = workspacePool(c, targets);
    if (targets.length > 1) pool.prepend(h('div', { class: 'workspace-targets' }, h('div', { class: 'small mut' }, 'Sağlayıcılar arası model sırası'), h('div', { class: 'workspace-chain' }, targets.map((t, i) => h('span', {}, `${i + 1}. ${t.provider.name} · ${t.model}`))), h('p', { class: 'small mut' }, 'Bu sıra yedek zincirinden gelir. Aşağıdaki oklar her sağlayıcının kendi hesap sırasını değiştirir.')));
    panel.append(h('div', { class: 'workspace-body' }, pool, run), h('div', { class: 'workspace-panel-footer small mut' }, uiIcon('shield'), c.routingStrategy && c.routingStrategy !== 'ordered' ? 'Hesaplar seçtiğiniz yönlendirme stratejisine göre kullanılır.' : 'Hesap önceliği korunur. Limit durumunda sıradaki uygun hesap denenir.', workspaceButton('Model ve hesaplar', 'settings', () => connDialog(c), { class: 'text-button' })));
    wrap.append(panel);
  } else wrap.append(h('div', { class: 'card empty workspace-empty' }, uiIcon('route'), h('h2', {}, 'İlk çalışma alanınızı oluşturun'), h('p', {}, 'Bir uygulama seçin, modelini ve kullanacağı hesapları bağlayın.'), workspaceButton('Çalışma alanı oluştur', 'plus', () => connDialog(), { class: 'b p' })));
  wrap.append(h('div', { class: 'section-heading workspace-section' }, h('div', {}, h('h2', {}, 'Hesaplar ve kullanım'), h('p', { class: 'small mut' }, `${S.providers.reduce((n, p) => n + p.accounts.length, 0)} bağlı hesap · ${S.providers.length} sağlayıcı`)),
    workspaceButton('Kullanımı yenile', 'refresh', e => workspaceTask(e.currentTarget, 'Sorgulanıyor…', async () => { const result = await window.api.checkAll(); await load(); const failures = S.providers.flatMap(p => p.accounts).filter(a => a.quota?.error).length; toast(failures ? `${failures} hesabın son sorgusu başarısız; kullanım ayrıntılarını kontrol edin.` : 'Kullanım sorguları tamamlandı'); return result; }))), workspaceProviderSummary(),
    h('div', { class: 'workspace-footer small mut' }, h('span', { class: 'row' }, uiIcon('lock'), 'Hesap bilgileriniz bu bilgisayarda şifreli tutulur.'), workspaceButton('Son etkinliği gör', 'clock', () => navigate('activity'), { class: 'text-button' })));
  return wrap;
}
function initializeWorkspaceChrome() {
  const icons = { overview: 'grid', connections: 'terminal', providers: 'layers', combos: 'route', activity: 'clock', analytics: 'chart', capacity: 'chart', sharing: 'globe', diagnostics: 'shield', settings: 'settings', devices: 'devices', requests: 'route', backup: 'lock', setup: 'check' };
  document.querySelectorAll('#nav button').forEach(button => button.querySelector('.nav-icon')?.replaceChildren(uiIcon(icons[button.dataset.tab])));
  document.querySelector('.brand-mark')?.replaceChildren(uiIcon('route'));
  document.querySelector('#refresh-state')?.replaceChildren(uiIcon('refresh'));
}
