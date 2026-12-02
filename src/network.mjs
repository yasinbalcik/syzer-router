import { networkInterfaces } from 'node:os';
import { randomBytes } from 'node:crypto';
import { RouterError } from './util.mjs';
import { buildCliProfile } from './cli-profiles.mjs';

function networkEntries(interfaces) {
  const entries = Object.entries(interfaces).flatMap(([name, addresses]) => (addresses || [])
    .filter(a => a && !a.internal && a.family === 'IPv4' && !a.address.startsWith('169.254.'))
    .map(a => {
      const virtual = /hamachi|tailscale|zerotier|wireguard|openvpn|\bvpn\b|\btap\b|\btun\b|vethernet|virtualbox|vmware/i.test(name);
      const privateIp = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      return { address: a.address, interfaceName: name, kind: virtual ? 'vpn' : privateIp ? 'lan' : 'network', rank: virtual ? 2 : privateIp ? 0 : 1 };
    }));
  return entries.sort((a, b) => a.rank - b.rank).filter((a, i, all) => all.findIndex(b => b.address === a.address) === i);
}

export function lanAddresses(interfaces = networkInterfaces()) {
  return networkEntries(interfaces).map(a => a.address);
}

export function networkView(port, interfaces = networkInterfaces()) {
  const addresses = networkEntries(interfaces).map(({ rank, ...a }) => ({ ...a, url: `http://${a.address}:${port}`, label: `${a.kind === 'vpn' ? 'Sanal ağ / VPN' : a.kind === 'lan' ? 'Yerel ağ' : 'Ağ adresi'} · ${a.interfaceName}` }));
  return { localUrl: `http://127.0.0.1:${port}`, urls: addresses.map(a => a.url), addresses };
}

export function checkNetwork(req, port, allowLan) {
  const peer = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (!['127.0.0.1', '::1'].includes(peer) && !allowLan) throw new RouterError(403, 'Yerel ağ erişimi kapalı. Masaüstünde Ayarlar → Yerel ağ erişimini açın.');
  const hosts = ['127.0.0.1', 'localhost', '[::1]', ...(allowLan ? lanAddresses() : [])].map(ip => `${ip}:${port}`);
  if (!hosts.includes(req.headers.host)) throw new RouterError(403, 'Geçersiz Host.');
  if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new RouterError(403, 'Farklı kaynaktan erişim reddedildi.');
}

// Paylaşım, genel yönetim/geçit anahtarını diğer cihazlara taşımaz.
export async function shareConnection(manager, id, port) {
  await manager.store.update(d => {
    const conn = d.connections.find(c => c.id === id);
    if (!conn) throw new RouterError(404, 'Bağlantı bulunamadı.');
    if (!conn.apiKey || conn.apiKey === d.gatewayKey || conn.apiKey === d.webKey) conn.apiKey = 'syz_conn_' + randomBytes(24).toString('hex');
    return d;
  });
  const conn = manager.store.get().connections.find(c => c.id === id);
  const network = networkView(port);
  const gateways = [{ url: network.localUrl, label: 'Bu bilgisayar', kind: 'local' }, ...network.addresses].map(({ url: origin, label, kind }) => ({ origin, label, kind, profiles: Object.fromEntries(['openai', 'anthropic', 'gemini'].map(protocol => [protocol, buildCliProfile(`gateway-${protocol}`, {
    slug: conn.slug, baseUrl: `${origin}/c/${conn.slug}/v1`, key: conn.apiKey, model: conn.defaultModel || Object.keys(conn.models || {})[0] || 'model',
  }).gateway])) }));
  return { urls: network.urls.map(base => `${base}/chat/${conn.slug}#key=${encodeURIComponent(conn.apiKey)}`), localUrl: `${network.localUrl}/chat/${conn.slug}#key=${encodeURIComponent(conn.apiKey)}`, apiKey: conn.apiKey, gateways };
}
