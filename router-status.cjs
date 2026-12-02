const { setTimeout: delay } = require('node:timers/promises');
const { RouterError, call } = require('./openwrt.cjs');

const list = value => Array.isArray(value) ? value : [];
const map = (value, key) => value && Object.hasOwn(value, key) ? value[key] : undefined;
const wifiName = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
const keyModes = new Set(['psk', 'psk2', 'psk-mixed', 'sae', 'sae-mixed']);
const encryptionMode = encryption => String(encryption || 'none').split('+')[0];

function leasesView(data) {
  if (!data) return null;
  return [...list(data.dhcp_leases), ...list(data.dhcp6_leases)].map(lease => ({
    name: lease.hostname, mac: lease.macaddr, duid: lease.duid, iaid: lease.iaid,
    addresses: lease.ipaddr ? [lease.ipaddr] : list(lease.ip6addrs || (lease.ip6addr ? [lease.ip6addr] : [])),
    expires: lease.expires
  }));
}

function portsView(ports, devices) {
  if (!devices) return null;
  const known = list(ports?.result);
  const candidates = known.length ? known : Object.keys(devices)
    .filter(name => /^(?:eth|lan|wan)\d*$/.test(name)).map(device => ({ device }));
  return candidates.map(({ device: name, role }) => {
    const port = map(devices, name);
    return { name, role, carrier: port?.carrier, speed: port?.speed,
      tx: port?.statistics?.tx_bytes, rx: port?.statistics?.rx_bytes };
  });
}

function wanView(networks, devices) {
  if (!networks) return null;
  return list(networks.interface)
    .filter(entry => ['wan', 'wan6'].includes(entry.interface) ||
      list(entry.route).some(route => route.mask === 0 && ['::', '0.0.0.0'].includes(route.target)))
    .map(entry => ({
      name: entry.interface, up: entry.up, proto: entry.proto, uptime: entry.uptime, expires: entry.data?.leasetime == null
        ? undefined : Math.max(0, entry.data.leasetime - (entry.uptime || 0)),
      device: entry.l3_device || entry.device, mac: map(devices, entry.l3_device || entry.device)?.macaddr,
      ipv4: list(entry['ipv4-address']).map(address => address.address + '/' + address.mask),
      ipv6: list(entry['ipv6-address']).map(address => address.address + '/' + address.mask),
      gateways: list(entry.route).filter(route => route.mask === 0 && route.nexthop).map(route => route.nexthop),
      dns: list(entry['dns-server'])
    }));
}

function optionalRpc(session, object, method, args) {
  return call(session, object, method, args).catch(() => null);
}

async function overview(session) {
  const optional = (object, method, args) => optionalRpc(session, object, method, args);
  const conntrack = name => optional('file', 'read', { path: '/proc/sys/net/netfilter/nf_conntrack_' + name });
  const [board, info, time, ports, devices, networks, leases, count, max, wifi] = await Promise.all([
    optional('system', 'board'), optional('system', 'info'), optional('luci', 'getUnixtime'),
    optional('luci', 'getBuiltinEthernetPorts'), optional('network.device', 'status'),
    optional('network.interface', 'dump'), optional('luci-rpc', 'getDHCPLeases'), conntrack('count'), conntrack('max'),
    wireless(session).catch(() => null)
  ]);
  if (!(board || info || devices || networks || leases)) throw new RouterError('OpenWrt не вернул данные статуса. Проверьте подключение и права учётной записи.');
  const number = reply => /^\d+$/.test(reply?.data?.trim?.() || '') ? Number(reply.data.trim()) : null;
  return {
    board, info, time: time?.result || info?.localtime, ports: portsView(ports, devices),
    wan: wanView(networks, devices), leases: leasesView(leases), conntrack: { count: number(count), max: number(max) }, wifi
  };
}

async function wirelessConfig(session) {
  const result = await call(session, 'uci', 'get', { config: 'wireless' });
  if (!result?.values || typeof result.values !== 'object') throw new RouterError('Конфигурация Wi‑Fi недоступна.');
  return result.values;
}

async function wireless(session) {
  const optional = (object, method, args) => optionalRpc(session, object, method, args);
  const [config, runtime, dhcp] = await Promise.all([
    wirelessConfig(session), optional('luci-rpc', 'getWirelessDevices'), optional('luci-rpc', 'getDHCPLeases')
  ]);
  const leases = leasesView(dhcp);
  const hosts = new Map((leases || []).filter(lease => typeof lease.mac === 'string').map(lease => [lease.mac.toUpperCase(), lease]));
  const wirelessIfaces = [];
  const radios = Object.entries(config).filter(([, value]) => value?.['.type'] === 'wifi-device').map(([name, value]) => {
    const radio = map(runtime, name);
    const radioInfo = { ...radio?.iwinfo, ...list(radio?.interfaces).find(iface => iface.iwinfo)?.iwinfo };
    for (const iface of list(radio?.interfaces)) wirelessIfaces.push({ ...iface, radio: name });
    return { name, band: value.band ?? value.hwmode, channel: radioInfo?.channel || value.channel,
      frequency: radioInfo?.frequency, htmode: value.htmode, noise: radioInfo?.noise,
      bitrate: radioInfo?.bitrate, power: radioInfo?.txpower, country: radioInfo?.country || value.country,
      model: radioInfo?.hardware?.name, up: radio?.up };
  });
  const networks = Object.entries(config).filter(([, value]) => value?.['.type'] === 'wifi-iface')
    .map(([id, value]) => {
      const live = wirelessIfaces.find(iface => iface.section === id);
      return { id, ssid: value.ssid || '', radio: value.device, encryption: value.encryption || 'none',
        mode: value.mode, canEdit: wifiName.test(id) && ['ap', 'ap-wds'].includes(value.mode),
        canSetPassword: keyModes.has(encryptionMode(value.encryption)), keySaved: Boolean(value.key),
        disabled: value.disabled === '1' || map(config, value.device)?.disabled === '1',
        ifname: live?.ifname, bssid: live?.iwinfo?.bssid, channel: live?.iwinfo?.channel };
    });
  const clients = await Promise.all(wirelessIfaces.filter(iface => wifiName.test(iface.ifname || '') &&
    (iface.config?.mode === 'ap' || networks.some(network => network.id === iface.section && network.canEdit)))
    .map(async iface => {
      const result = await optional('iwinfo', 'assoclist', { device: iface.ifname });
      if (!result) return null;
      return list(result.results).map(client => {
        const lease = hosts.get(String(client.mac).toUpperCase());
        return { network: networks.find(network => network.id === iface.section)?.ssid || iface.ifname,
          mac: client.mac, signal: client.signal, noise: client.noise, rx: client.rx?.rate, tx: client.tx?.rate,
          name: lease?.name, addresses: lease?.addresses };
      });
    }));
  return { radios, networks, clients: !runtime || clients.some(entry => entry === null) ? null : clients.flat(),
    partialClients: clients.filter(Boolean).flat() };
}

async function saveWireless(session, input, { settleMs = 6500 } = {}) {
  const { id, baseSsid, baseEncryption, ssid, password } = input ?? {};
  if (typeof id !== 'string' || !wifiName.test(id) || typeof ssid !== 'string' || typeof password !== 'string') {
    throw new RouterError('Проверьте выбранную сеть.');
  }
  const length = Buffer.byteLength(ssid);
  if (!ssid.trim() || length > 32 || /[\u0000-\u001f\u007f]/.test(ssid)) {
    throw new RouterError('Введите имя сети длиной от 1 до 32 байт без управляющих символов.');
  }
  const uci = (method, args) => call(session, 'uci', method, args);
  const draft = await uci('changes');
  if (Object.values(draft?.changes || {}).some(value => list(value).length)) {
    throw new RouterError('В сеансе уже есть неприменённые изменения. Подключитесь снова.');
  }
  const existing = map(await wirelessConfig(session), id);
  if (existing?.['.type'] !== 'wifi-iface' || !['ap', 'ap-wds'].includes(existing.mode) ||
      (existing.ssid || '') !== baseSsid || (existing.encryption || 'none') !== baseEncryption) {
    throw new RouterError('Сеть изменилась на роутере. Обновите список Wi‑Fi.');
  }
  const values = {};
  if (existing.ssid !== ssid) values.ssid = ssid;
  if (password) {
    const mode = encryptionMode(existing.encryption);
    const rawPSK = mode.startsWith('psk') && /^[0-9a-f]{64}$/i.test(password);
    const bytes = Buffer.byteLength(password);
    if (!keyModes.has(mode) || (!rawPSK && (bytes < 8 || bytes > 63)) || /[\u0000-\u001f\u007f]/.test(password)) {
      throw new RouterError('Для выбранной защиты введите пароль Wi‑Fi длиной от 8 до 63 байт.');
    }
    if (existing.key !== password) values.key = password;
  }
  if (!Object.keys(values).length) return { unchanged: true };
  try {
    await uci('set', { config: 'wireless', section: id, values });
  } catch (error) {
    await uci('revert', { config: 'wireless' }).catch(() => {});
    throw error;
  }
  const deadline = Date.now() + 78000;
  try {
    await uci('apply', { rollback: true, timeout: 90 });
  } catch (error) {
    if (error.code !== 'transport') {
      await uci('revert', { config: 'wireless' }).catch(() => {});
      throw error;
    }
  }
  await delay(settleMs);
  while (Date.now() < deadline) {
    let updated;
    try {
      updated = map(await wirelessConfig(session), id);
    } catch (error) {
      if (error.code === 'transport') {
        await delay(1200);
        continue;
      }
      break;
    }
    if (updated && Object.entries(values).every(([key, value]) => updated[key] === value)) {
      try {
        await uci('confirm');
        return { updated: true };
      } catch (error) {
        if (error.code === 'transport') {
          await delay(1200);
          continue;
        }
      }
    }
    break;
  }
  const rolledBack = await uci('rollback').then(() => true, () => false);
  await uci('revert', { config: 'wireless' }).catch(() => {});
  throw new RouterError(rolledBack
    ? 'OpenWrt вернул прежние настройки Wi‑Fi.'
    : 'Подтверждение не получено. OpenWrt должен восстановить прежние настройки через 90 секунд. Обновите список после подключения.');
}

module.exports = { overview, wireless, saveWireless };
