const { net } = require('electron');
const { isIP } = require('node:net');

const anonymous = '0'.repeat(32);
const paths = ['/ubus', '/cgi-bin/luci/admin/ubus'];

class RouterError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

function routerOrigin(input) {
  const address = input.trim();
  let url;
  try {
    url = new URL(address.includes('://') ? address : 'https://' + address);
  } catch {
    throw new RouterError('Проверьте IP-адрес роутера.');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new RouterError('Укажите адрес OpenWrt без логина и пароля в адресной строке.');
  }
  if (url.protocol === 'http:') {
    const [first, second] = url.hostname.split('.').map(Number);
    const isLocal = isIP(url.hostname) === 4 && (
      first === 10 || first === 127 || (first === 192 && second === 168) ||
      (first === 172 && second >= 16 && second <= 31)
    );
    if (!isLocal) throw new RouterError('Для HTTP укажите локальный IPv4-адрес. Для других адресов используйте HTTPS.');
  }
  return url.origin;
}

async function rpc(endpoint, token, object, method, parameters = {}, timeout = 6000) {
  let response;
  try {
    response = await net.fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeout),
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [token, object, method, parameters] })
    });
  } catch (error) {
    const message = /CERT|SSL/.test(error.message)
      ? 'Не удалось проверить HTTPS роутера. Проверьте адрес и сертификат OpenWrt.'
      : 'Нет связи с OpenWrt. Проверьте адрес, протокол и подключение к сети роутера.';
    throw new RouterError(message, 'transport');
  }
  if (response.status >= 300 && response.status < 400) {
    throw new RouterError('Роутер перенаправляет запрос. Укажите его конечный адрес и протокол.', 'endpoint');
  }
  if (!response.ok) {
    throw new RouterError('API OpenWrt недоступен по этому адресу.', 'endpoint');
  }
  const reply = await response.json().catch(() => null);
  if (reply?.jsonrpc !== '2.0' || reply.id !== 1) {
    throw new RouterError('По этому адресу нет ответа от API OpenWrt.', 'endpoint');
  }
  const status = reply.result?.[0];
  if (status === 6 || [-32001, -32002].includes(reply.error?.code)) {
    throw new RouterError('OpenWrt отклонил запрос. Проверьте данные входа и права учётной записи.', 'access');
  }
  if (object === 'uci' && status === 4) {
    throw new RouterError('На роутере не найдена конфигурация Podkop.');
  }
  if (status !== 0) throw new RouterError('OpenWrt не смог выполнить запрос.');
  return reply.result[1];
}

async function login(origin, username, password) {
  let unavailable;
  for (const pathname of paths) {
    const endpoint = origin + pathname;
    try {
      const session = await rpc(endpoint, anonymous, 'session', 'login', { username, password });
      const token = session?.ubus_rpc_session;
      if (typeof token !== 'string' || !/^[0-9a-f]{32}$/i.test(token) || token === anonymous) {
        throw new RouterError('OpenWrt не открыл сеанс. Проверьте логин и пароль.');
      }
      return { origin, username, endpoint, token };
    } catch (error) {
      if (error.code !== 'endpoint') throw error;
      unavailable = error;
    }
  }
  throw unavailable;
}

function call(session, object, method, args, timeout) {
  return rpc(session.endpoint, session.token, object, method, args, timeout);
}

async function readConfig(session) {
  const config = await call(session, 'uci', 'get', { config: 'podkop' });
  if (!config?.values || typeof config.values !== 'object') {
    throw new RouterError('OpenWrt вернул неожиданный формат конфигурации Podkop.');
  }
  return config.values;
}

async function readSections(session) {
  return Object.entries(await readConfig(session))
    .filter(([, section]) => section?.['.type'] === 'section')
    .sort(([, a], [, b]) => (a['.index'] ?? 0) - (b['.index'] ?? 0))
    .map(([name, section]) => ({
      name,
      options: Object.fromEntries(Object.entries(section).filter(([key]) => !key.startsWith('.')))
    }));
}

async function logout(session) {
  await rpc(session.endpoint, session.token, 'session', 'destroy');
}

module.exports = { RouterError, routerOrigin, login, readConfig, readSections, logout, call };
