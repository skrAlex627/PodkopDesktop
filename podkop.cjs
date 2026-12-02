const { isDeepStrictEqual } = require('node:util');
const { isIP } = require('node:net');
const { fields, settingsFields, namePattern } = require('./section-schema.js');
const { RouterError, call, readConfig, readSections } = require('./openwrt.cjs');

const config = 'podkop';
const own = (value, key) => Object.hasOwn(value, key);

function validateField(key, value, before) {
  const field = fields[key];
  if (!own(fields, key) || (field.existing && !own(before, key) &&
      !(key === 'urltest_download_url' && own(before, 'urltest_download_check')))) {
    throw new RouterError('Этот параметр недоступен для изменения.');
  }
  if (value === null) return;
  const text = value => typeof value === 'string' && value.length <= 100000 && !value.includes('\0');
  if (field.kind === 'list' ? !Array.isArray(value) || !value.length ||
    value.length > 2000 || !value.every(text) : !text(value)) {
    throw new RouterError('Недопустимый формат параметра ' + key + '.');
  }
  if (field.options && !own(field.options, value)) throw new RouterError('Выберите допустимое значение.');
  if (field.kind === 'flag' && !['0', '1'].includes(value)) throw new RouterError('Неверное значение переключателя.');
  if (field.kind === 'number' && (!/^\d+$/.test(value) || +value < field.min || +value > field.max)) {
    throw new RouterError('Допустимый диапазон: ' + field.min + '–' + field.max + '.');
  }
  if (field.kind === 'url' || key.startsWith('remote_')) {
    for (const address of Array.isArray(value) ? value : [value]) {
      try {
        if (!['http:', 'https:'].includes(new URL(address).protocol)) throw new Error();
      } catch {
        throw new RouterError('Укажите корректные адреса HTTP или HTTPS.');
      }
    }
  }
  if (key.startsWith('local_') && value.some(item => !/^\/[A-Za-z0-9_./-]+$/.test(item))) {
    throw new RouterError('Путь к локальному списку должен начинаться с / и указывать на файл роутера.');
  }
  if (key === 'user_subnets' || key === 'user_subnets_text' || key === 'fully_routed_ips') {
    const items = Array.isArray(value) ? value : value.split('\n').flatMap(line => line.split('//')[0].split(/[\s,]+/)).filter(Boolean);
    if (items.some(item => {
      const [ip, prefix, extra] = item.split('/');
      return isIP(ip) !== 4 || ip === '0.0.0.0' || extra !== undefined ||
        (prefix !== undefined && (!/^\d{1,2}$/.test(prefix) || +prefix > 32));
    })) throw new RouterError('Укажите IPv4-адреса или подсети в формате CIDR.');
  }
  if (key === 'user_domains' || key === 'user_domains_text') {
    const items = Array.isArray(value) ? value : value.split('\n').flatMap(line => line.split('//')[0].split(/[\s,]+/)).filter(Boolean);
    if (items.some(item => !/^\.?[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*(?:\/[^\s]*)?$/.test(item))) {
      throw new RouterError('Укажите доменные имена без http:// или https://.');
    }
  }
  if (/^(proxy_string|selector_proxy_links|urltest_proxy_links|urltest_fallback_links)$/.test(key)) {
    const links = Array.isArray(value) ? value : value.split('\n').map(line => line.trim()).filter(line => line && !line.startsWith('//'));
    if (!links.length || links.some(link => !/^(?:vless|ss|trojan|socks|socks4|socks5|hy2|hysteria2):\/\/\S+$/i.test(link))) {
      throw new RouterError('Проверьте формат ссылок прокси.');
    }
  }
  if (key === 'outbound_json') {
    try {
      const outbound = JSON.parse(value);
      if (!outbound || Array.isArray(outbound) || typeof outbound.type !== 'string') throw new Error();
    } catch {
      throw new RouterError('Укажите объект JSON sing-box с полем type.');
    }
  }
}

function sectionOptions(section) {
  return Object.fromEntries(Object.entries(section).filter(([key]) => !key.startsWith('.')));
}

async function changeSection(session, input) {
  return changeConfig(session, input, 'section');
}

async function changeConfig(session, input, type) {
  const { action, name, base, changes } = input ?? {};
  if (typeof name !== 'string' || !namePattern.test(name) || !['create', 'update', 'delete'].includes(action)) {
    throw new RouterError('В имени секции допустимы только латинские буквы, цифры и подчёркивания (до 64 символов).');
  }
  const uci = (method, args = {}) => call(session, 'uci', method, args);
  const staged = await uci('changes');
  if (Object.values(staged?.changes ?? {}).some(items => Array.isArray(items) && items.length)) {
    throw new RouterError('В сеансе уже есть неприменённые изменения. Выйдите и подключитесь снова.');
  }
  const current = await readConfig(session);
  const existing = own(current, name) ? current[name] : null;
  const before = existing ? sectionOptions(existing) : {};
  if (action === 'create' ? existing : existing?.['.type'] !== type || !isDeepStrictEqual(base, before)) {
    throw new RouterError(action === 'create' ? 'Это имя уже занято.' : 'Конфигурация изменилась на роутере. Обновите данные и повторите действие.');
  }
  const values = {};
  const remove = [];
  const expected = { ...before };
  if (action !== 'delete') {
    if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw new RouterError('Обновите форму секции.');
    for (const [key, value] of Object.entries(changes)) {
      if (type === 'settings') validateSetting(key, value);
      else validateField(key, value, before);
      if (value === null) {
        if (own(before, key)) remove.push(key);
        delete expected[key];
      } else if (!isDeepStrictEqual(before[key], value)) {
        values[key] = value;
        expected[key] = value;
      }
    }
    if (action === 'update' && !Object.keys(values).length && !remove.length) return { unchanged: true };
    if (type === 'settings') validateSettingsCandidate(current, expected, changes);
    else validateSectionCandidate(expected, changes, action);
  }

  let applying = false;
  try {
    if (action === 'create') await uci('add', { config, type, name, values });
    if (action === 'delete') await uci('delete', { config, section: name });
    if (action === 'update') {
      if (Object.keys(values).length) await uci('set', { config, section: name, values });
      if (remove.length) await uci('delete', { config, section: name, options: remove });
    }
    applying = true;
    await uci('apply', { rollback: true, timeout: 45 });
    const applied = await readConfig(session);
    const actual = own(applied, name) ? applied[name] : undefined;
    if (action === 'delete' ? actual : actual?.['.type'] !== type || !isDeepStrictEqual(sectionOptions(actual), expected)) {
      throw new RouterError('Роутер не подтвердил ожидаемую конфигурацию.');
    }
    await uci('confirm');
  } catch (error) {
    if (applying) {
      const rolledBack = await uci('rollback').then(() => true, () => false);
      await uci('revert', { config }).catch(() => {});
      throw new RouterError(rolledBack
        ? 'Изменение не подтвердилось. OpenWrt выполнил откат.'
        : 'Не удалось подтвердить применение. OpenWrt настроен на автооткат через 45 секунд. Проверьте конфигурацию перед повтором.');
    }
    const cleaned = await uci('revert', { config }).then(() => true, () => false);
    if (!cleaned) throw new RouterError('Не удалось очистить черновик на роутере. Выйдите и подключитесь снова.');
    throw error;
  }
  return type === 'settings' ? { options: expected } : {};
}

function validateSectionCandidate(expected, changes, action) {
  const mode = expected.connection_type;
  if (!own(fields.connection_type.options, mode)) throw new RouterError('Выберите тип подключения.');
  if (mode === 'vpn' && (action === 'create' || own(changes, 'connection_type') || own(changes, 'interface')) &&
      !/^[\w.:-]{1,32}$/.test(expected.interface || '')) throw new RouterError('Укажите интерфейс VPN.');
  if (mode === 'proxy') {
    const type = expected.proxy_config_type || 'url';
    const target = new Map([['url', 'proxy_string'], ['selector', 'selector_proxy_links'], ['urltest', 'urltest_proxy_links'], ['outbound', 'outbound_json']]).get(type);
    if (!target || (!expected[target]?.length && (action === 'create' || own(changes, target) ||
      own(changes, 'connection_type') || own(changes, 'proxy_config_type')))) {
      throw new RouterError('Заполните параметры выбранного режима прокси.');
    }
  }
}

function validateSetting(key, value) {
  if (!own(settingsFields, key)) throw new RouterError('Этот параметр Podkop недоступен для изменения.');
  const field = settingsFields[key];
  if (value === null && field.kind === 'list') return;
  const list = field.kind === 'list';
  const items = list && Array.isArray(value) ? value : [value];
  if (list !== Array.isArray(value) || items.length > 2000 ||
      items.some(item => typeof item !== 'string' || item.length > 4096 || /[\u0000-\u001f]/.test(item))) {
    throw new RouterError('Проверьте поле «' + field.label + '».');
  }
  const invalid = () => { throw new RouterError('Проверьте поле «' + field.label + '».'); };
  if (field.options && !own(field.options, value)) invalid();
  if (field.kind === 'flag' && !['0', '1'].includes(value)) invalid();
  if (field.kind === 'number' && (!/^\d+$/.test(value) || +value > field.max)) invalid();
  if (field.choices && items.some(item => !/^[\w.:-]{1,64}$/.test(item))) invalid();
  if (key === 'routing_excluded_ips' && items.some(ip => isIP(ip) !== 4)) invalid();
  if (key === 'cache_path' && !/^\/(?:[\w.-]+\/)+cache\.db$/.test(value)) invalid();
  if (key === 'dns_server' || key === 'bootstrap_dns_server') {
    try {
      if (!/^[\w.:[\]/%~-]+$/.test(value)) invalid();
      const url = new URL('http://' + value);
      if (!url.hostname) invalid();
    } catch { invalid(); }
  }
}

function validateSettingsCandidate(configValues, options, changes) {
  const edited = (...keys) => keys.some(key => own(changes, key));
  if (options.enable_output_network_interface === '1' &&
      edited('enable_output_network_interface', 'output_network_interface') && !options.output_network_interface) {
    throw new RouterError('Выберите выходной интерфейс.');
  }
  if (options.enable_badwan_interface_monitoring === '1' &&
      edited('enable_badwan_interface_monitoring', 'badwan_monitored_interfaces') && !options.badwan_monitored_interfaces?.length) {
    throw new RouterError('Выберите хотя бы один интерфейс для мониторинга.');
  }
  if (options.enable_yacd === '1' && options.enable_yacd_wan_access === '1' &&
      edited('enable_yacd', 'enable_yacd_wan_access', 'yacd_secret_key') && !options.yacd_secret_key?.trim()) {
    throw new RouterError('Для доступа к YACD из WAN укажите секретный ключ.');
  }
  if (options.download_lists_via_proxy === '1' && edited('download_lists_via_proxy', 'download_lists_via_proxy_section')) {
    const name = options.download_lists_via_proxy_section;
    const section = own(configValues, name) ? configValues[name] : null;
    if (section?.['.type'] !== 'section' || !['proxy', 'vpn'].includes(section.connection_type)) {
      throw new RouterError('Выберите секцию прокси или VPN для скачивания списков.');
    }
  }
}

async function readSettings(session) {
  const configValues = await readConfig(session);
  const current = configValues.settings;
  if (current?.['.type'] !== 'settings') throw new RouterError('На роутере нет группы глобальных настроек Podkop.');
  const [devices, networks, features] = await Promise.all([
    call(session, 'luci-rpc', 'getNetworkDevices', {}).catch(() => ({})),
    call(session, 'network.interface', 'dump', {}).catch(() => ({})),
    podkopJson(session, ['get_sing_box_features']).catch(() => null)
  ]);
  const wired = Object.entries(devices || {}).filter(([, device]) =>
    !device?.wireless && !/wifi|wireless|wlan/.test(String(device?.type || ''))).map(([name]) => name);
  return {
    options: sectionOptions(current),
    features,
    choices: {
      source: wired.filter(name => !['wan', 'phy0-ap0', 'phy1-ap0', 'pppoe-wan', 'lo'].includes(name)),
      output: wired.filter(name => name !== 'br-lan' && name !== 'lo' && !/^(?:lan|tun|wg|vpn|awg|oc)/.test(name)),
      monitor: (Array.isArray(networks?.interface) ? networks.interface : []).map(network => network?.interface)
        .filter(name => typeof name === 'string' && !['lan', 'loopback'].includes(name) && !name.startsWith('@')),
      section: Object.entries(configValues).filter(([, section]) => section?.['.type'] === 'section' &&
        ['proxy', 'vpn'].includes(section.connection_type)).map(([name]) => name)
    }
  };
}

async function changeSettings(session, input) {
  return changeConfig(session, { ...input, action: 'update', name: 'settings' }, 'settings');
}

const checks = [
  ['DNS', 'check_dns_available', { dns_status: 'Основной DNS', dns_on_router: 'DNS роутера', bootstrap_dns_status: 'Резервный DNS' }],
  ['sing-box', 'check_sing_box', { sing_box_installed: 'Установлен', sing_box_version_ok: 'Версия подходит', sing_box_process_running: 'Процесс работает', sing_box_ports_listening: 'Порты слушают' }],
  ['nftables', 'check_nft_rules', { table_exist: 'Таблица Podkop', rules_mangle_exist: 'Правила маркировки', rules_proxy_exist: 'Правила прокси' }],
  ['FakeIP', 'check_fakeip', { fakeip: 'FakeIP на роутере' }]
];

async function podkopJson(session, params, timeout = 15000) {
  const result = await call(session, 'file', 'exec', { command: '/usr/bin/podkop', params }, timeout);
  if (!result || result.code !== 0 || !result.stdout) throw new RouterError('Podkop не вернул результат проверки.');
  try {
    const data = JSON.parse(result.stdout);
    if (!data || typeof data !== 'object' || data.error || data.message) throw new Error();
    return data;
  } catch {
    throw new RouterError('Podkop не вернул данные проверки. Проверьте, запущен ли сервис.');
  }
}

function isPassing(value) {
  return value === true || value === 1 || value === '1';
}

async function diagnostics(session) {
  const tasks = checks.map(async ([name, method, labels]) => {
    try {
      const result = await podkopJson(session, [method]);
      const items = Object.entries(labels).filter(([key]) => own(result, key) &&
          (key !== 'bootstrap_dns_status' || result.bootstrap_dns_server))
        .map(([key, label]) => ({ label, ok: isPassing(result[key]) }));
      return { name, items, error: items.length ? undefined : 'В ответе нет ожидаемых показателей.' };
    } catch (error) {
      return { name, error: error.message };
    }
  });
  tasks.push(latency(session).then(groups => ({
    name: 'Исходящие маршруты',
    items: groups.length
      ? groups.map(group => ({ label: group.name, ok: group.nodes.length > 0 && !group.error }))
      : [{ label: 'Активные маршруты', value: 'Секции прокси или VPN не настроены' }]
  }), error => ({ name: 'Исходящие маршруты', error: error.message })));
  return Promise.all(tasks);
}

function proxyName(link, fallback) {
  if (typeof link !== 'string' || !link.includes('#')) return fallback;
  try { return decodeURIComponent(link.slice(link.indexOf('#') + 1)).trim() || fallback; }
  catch { return fallback; }
}

async function latency(session, target) {
  if (target !== undefined && (typeof target !== 'string' || !namePattern.test(target))) {
    throw new RouterError('Выберите секцию из списка.');
  }
  const sections = (await readSections(session)).filter(({ name, options }) =>
    namePattern.test(name) && ['proxy', 'vpn'].includes(options.connection_type) && (!target || name === target));
  if (!sections.length) return [];
  const { proxies } = await podkopJson(session, ['clash_api', 'get_proxies']);
  if (!proxies || typeof proxies !== 'object') throw new RouterError('Список узлов sing-box недоступен. Проверьте Podkop в диагностике.');
  const groups = [];
  for (const section of sections) {
    const { name, options } = section;
    const group = name + '-out';
    const automatic = name + '-urltest-out';
    const root = own(proxies, group) ? proxies[group] : undefined;
    if (!root) {
      groups.push({ name, nodes: [], error: 'Секция отсутствует в запущенной конфигурации sing-box.' });
      continue;
    }
    const grouped = options.connection_type === 'proxy' && ['urltest', 'selector'].includes(options.proxy_config_type);
    const tags = grouped ? [...new Set([...(Array.isArray(root.all) ? root.all : []),
      ...(Array.isArray(proxies[automatic]?.all) ? proxies[automatic].all : [])])]
      .filter(tag => typeof tag === 'string' && (tag === automatic ||
        (tag.startsWith(name + '-') && /^\d+-out$/.test(tag.slice(name.length + 1))))) : [group];
    let response;
    let error;
    if (target) {
      try {
        response = await podkopJson(session, ['clash_api', grouped ? 'get_group_latency' : 'get_proxy_latency', group, grouped ? '10000' : '5000']);
      } catch (failure) {
        error = failure.message;
      }
    }
    const links = options.proxy_config_type === 'urltest'
      ? [...(Array.isArray(options.urltest_proxy_links) ? options.urltest_proxy_links : []),
        ...(Array.isArray(options.urltest_fallback_links) ? options.urltest_fallback_links : [])]
      : options.selector_proxy_links;
    const nodes = tags.map(tag => {
      const proxy = own(proxies, tag) ? proxies[tag] : undefined;
      const index = Number.parseInt(tag.slice(name.length + 1), 10) - 1;
      const displayName = tag === automatic ? 'Автовыбор' : grouped
        ? proxyName(Array.isArray(links) ? links[index] : undefined, tag)
        : proxyName(options.proxy_string, options.interface || tag);
      const value = target ? (grouped ? response?.[tag] : response?.delay) : proxy?.history?.at?.(-1)?.delay;
      return { tag, name: displayName, type: proxy?.type || '', selected: !grouped || root.now === tag,
        delay: typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null };
    });
    groups.push({ name, nodes, error, measured: Boolean(target) });
  }
  return groups;
}

module.exports = { changeSection, readSettings, changeSettings, diagnostics, latency };
