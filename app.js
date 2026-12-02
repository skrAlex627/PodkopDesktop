const $ = selector => document.querySelector(selector);
const dialog = $('#connectionDialog');
const address = $('#routerAddress');
const username = $('#routerLogin');
const password = $('#routerPassword');
const remember = $('#rememberPassword');
const account = $('#accountButton');
const connect = $('#connectButton');
const forget = $('#forgetPassword');
const refresh = $('#refreshSections');

let profile = {};
let activeOrigin = '';
let sections = [];
let selected = '';
let busy = false;
let toastTimer;

const modes = { proxy: 'Прокси', vpn: 'VPN', block: 'Блокировка', exclusion: 'Исключение' };
const configurations = { url: 'Одна ссылка', selector: 'Ручной выбор', urltest: 'URLTest', outbound: 'Конфигурация sing-box' };
const optionNames = new Map(Object.entries({
  connection_type: 'Тип подключения',
  proxy_config_type: 'Тип конфигурации',
  proxy_string: 'Ссылка прокси',
  outbound_json: 'Конфигурация sing-box',
  selector_proxy_links: 'Ссылки для ручного выбора',
  urltest_proxy_links: 'Ссылки для URLTest',
  urltest_fallback_links: 'Резервные ссылки URLTest',
  urltest_check_interval: 'Интервал проверки URLTest',
  urltest_tolerance: 'Допуск URLTest, мс',
  urltest_testing_url: 'Адрес проверки URLTest',
  urltest_download_check: 'Проверка загрузки',
  urltest_download_url: 'Адрес проверки загрузки',
  enable_udp_over_tcp: 'UDP через TCP',
  interface: 'Интерфейс VPN',
  domain_resolver_enabled: 'Встроенное разрешение доменов',
  domain_resolver_dns_type: 'Протокол DNS',
  domain_resolver_dns_server: 'Сервер DNS',
  community_lists: 'Списки сообщества',
  user_domain_list_type: 'Тип списка доменов',
  user_domains: 'Пользовательские домены',
  user_domains_text: 'Список доменов',
  user_subnet_list_type: 'Тип списка подсетей',
  user_subnets: 'Пользовательские подсети',
  user_subnets_text: 'Список подсетей',
  local_domain_lists: 'Локальные списки доменов',
  local_subnet_lists: 'Локальные списки подсетей',
  remote_domain_lists: 'Удалённые списки доменов',
  remote_subnet_lists: 'Удалённые списки подсетей',
  fully_routed_ips: 'IP-адреса для полной маршрутизации',
  mixed_proxy_enabled: 'Смешанный прокси',
  mixed_proxy_port: 'Порт смешанного прокси',
  resolve_real_ip_for_routing: 'Разрешать реальный IP'
}));

function showPage(id, label) {
  document.querySelectorAll('.page').forEach(page => page.classList.toggle('active', page.id === id));
  document.querySelectorAll('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.page === id));
  $('#crumb').textContent = 'Рабочее пространство / ' + label;
  window.scrollTo(0, 0);
  document.dispatchEvent(new CustomEvent('podkop-page-shown', { detail: id }));
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function toast(message) {
  const notice = $('#toast');
  notice.textContent = message;
  notice.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => notice.classList.remove('show'), 5500);
}

function connectionError(message) {
  $('#connectionError').textContent = message || '';
  $('#connectionError').hidden = !message;
}

function matchingProfile() {
  try {
    const input = address.value.trim();
    const origin = new URL(input.includes('://') ? input : 'https://' + input).origin;
    return profile.origin === origin && profile.username === username.value.trim();
  } catch {
    return false;
  }
}

function updatePasswordHint() {
  const hasSaved = profile.remembered && matchingProfile();
  password.placeholder = hasSaved ? '•'.repeat(profile.passwordLength) : '';
  if (password.placeholder) {
    password.setAttribute('aria-description', 'Пароль сохранён. Оставьте поле пустым для входа с ним.');
  } else {
    password.removeAttribute('aria-description');
  }
  forget.hidden = !profile.remembered;
  $('#httpNotice').hidden = !/^http:\/\//i.test(address.value.trim());
}

function openConnection() {
  if (busy) return;
  connectionError('');
  password.value = '';
  remember.checked = Boolean(profile.remembered && matchingProfile());
  updatePasswordHint();
  dialog.showModal();
  (matchingProfile() ? password : address).focus();
}

function setBusy(next) {
  busy = next;
  [account, connect, forget, refresh, $('#closeConnection')].forEach(button => { button.disabled = next; });
  document.querySelectorAll('[data-router-action]').forEach(button => { button.disabled = next; });
}

async function request(action, input) {
  const bridge = window.podkopDesktop;
  if (!bridge) return { error: 'Запустите Podkop Desktop с ярлыка на рабочем столе.' };
  try {
    return await bridge[action](input);
  } catch {
    return { error: 'Не удалось выполнить действие. Попробуйте ещё раз.' };
  }
}

function optionValue(key, value) {
  if (key === 'connection_type' && Object.hasOwn(modes, value)) return modes[value];
  if (key === 'proxy_config_type' && Object.hasOwn(configurations, value)) return configurations[value];
  if (/^(enable_|.*_enabled$|resolve_real_ip_for_routing$)/.test(key)) {
    if (value === '1') return 'Включено';
    if (value === '0') return 'Выключено';
  }
  if (Array.isArray(value)) return value.join('\n');
  if (value && typeof value === 'object') return JSON.stringify(value, null, 2);
  return value == null || value === '' ? '—' : String(value);
}

function renderOption(key, value) {
  const row = element('div', undefined, 'section-option');
  row.append(element('dt', optionNames.get(key) || key));
  const cell = element('dd');
  const text = optionValue(key, value);
  if (proxyLinkKeys.has(key) && splitProxyLinks(value).length) {
    const cards = element('div', undefined, 'proxy-cards');
    splitProxyLinks(value).forEach((link, index) => cards.append(proxyCard(link, index).card));
    cell.append(cards);
  } else if (key === 'community_lists' && text !== '—') {
    const lists = element('ul', undefined, 'community-preview');
    for (const id of Array.isArray(value) ? value : [value]) lists.append(element('li', communityName(id)));
    cell.append(lists);
  } else if (text !== '—' && /outbound_json|password|secret|token/.test(key)) {
    const details = element('details');
    const count = Array.isArray(value) ? ' (' + value.length + ')' : '';
    details.append(element('summary', 'Показать значение' + count));
    details.addEventListener('toggle', () => {
      if (details.open) details.append(element('code', text));
      else details.querySelector('code')?.remove();
    });
    cell.append(details);
  } else {
    cell.textContent = text;
  }
  row.append(cell);
  return row;
}

function renderSections() {
  const panel = $('#sectionLayout');
  const selector = $('#sectionSelector');
  const details = $('#sectionDetails');
  const connected = Boolean(activeOrigin);
  account.textContent = connected ? 'Выйти' : 'Войти';
  $('#routerName').textContent = connected ? new URL(activeOrigin).host : 'Нет подключения';
  $('.status-dot').classList.toggle('connected', connected);
  $('#overviewStatus').textContent = connected
    ? 'OpenWrt · ' + new URL(activeOrigin).host + ' · Секций Podkop: ' + sections.length
    : 'Войдите в OpenWrt, чтобы увидеть статус роутера.';
  $('#sectionsStatus').textContent = connected
    ? 'Секций на роутере: ' + sections.length
    : 'Подключитесь, чтобы загрузить секции с роутера.';
  $('#connectCard').hidden = connected;
  refresh.hidden = !connected;
  panel.hidden = !connected;
  document.dispatchEvent(new Event('podkop-rendered'));
  selector.replaceChildren();
  details.replaceChildren();
  selector.hidden = sections.length === 0;
  if (!connected) return;

  if (sections.length === 0) {
    details.append(element('h2', 'На роутере нет секций Podkop'));
    return;
  }

  const section = sections.find(item => item.name === selected) || sections[0];
  selected = section.name;
  for (const item of sections) {
    const mode = item.options.connection_type;
    const button = element('button', undefined, 'section-choice');
    button.type = 'button';
    button.setAttribute('aria-pressed', String(item.name === selected));
    button.append(element('strong', item.name), element('small', Object.hasOwn(modes, mode) ? modes[mode] : 'Секция'));
    button.addEventListener('click', () => {
      selected = item.name;
      renderSections();
      selector.querySelector('[aria-pressed="true"]')?.focus();
    });
    selector.append(button);
  }

  const heading = element('div', undefined, 'section-detail-heading');
  heading.append(element('h2', section.name));
  const actions = element('div', undefined, 'connection-actions');
  for (const [label, action, style] of [
    ['Редактировать', 'edit', 'outline'], ['Удалить', 'delete', 'outline danger-button']
  ]) {
    const button = element('button', label, style);
    button.type = 'button';
    button.dataset.routerAction = '';
    button.disabled = busy;
    button.addEventListener('click', () => document.dispatchEvent(new CustomEvent('podkop-' + action, { detail: section })));
    actions.append(button);
  }
  heading.append(actions);
  details.append(heading);
  const options = element('dl', undefined, 'section-options');
  const keys = Object.keys(section.options).sort((a, b) => Number(!optionNames.has(a)) - Number(!optionNames.has(b)));
  keys.forEach(key => options.append(renderOption(key, section.options[key])));
  if (keys.length) details.append(options);
  else details.append(element('p', 'Для этой секции нет сохранённых параметров.'));
}

document.querySelectorAll('.nav-item').forEach(button => {
  button.addEventListener('click', () => showPage(button.dataset.page, button.textContent.trim()));
});
$('[data-page-target="podkop"]').addEventListener('click', () => showPage('podkop', 'Podkop'));
$('[data-open-podkop]').addEventListener('click', openConnection);
$('#closeConnection').addEventListener('click', () => dialog.close());
dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
dialog.addEventListener('close', () => { password.value = ''; });
[address, username].forEach(input => input.addEventListener('input', () => {
  remember.checked = Boolean(profile.remembered && matchingProfile());
  updatePasswordHint();
}));

$('#connectionForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  setBusy(true);
  connectionError('');
  connect.textContent = 'Подключаемся…';
  const result = await request('login', {
    address: address.value, username: username.value, password: password.value, remember: remember.checked
  });
  setBusy(false);
  connect.textContent = 'Войти';
  if (result.error) {
    connectionError(result.error);
    return;
  }
  profile = result.profile;
  activeOrigin = result.origin;
  address.value = activeOrigin;
  sections = result.sections;
  selected = '';
  document.dispatchEvent(new Event('podkop-session-reset'));
  dialog.close();
  showPage('podkop', 'Podkop');
  renderSections();
  if (result.warning) toast(result.warning);
});

forget.addEventListener('click', async () => {
  setBusy(true);
  const result = await request('forget');
  setBusy(false);
  if (result.error) {
    connectionError(result.error);
    return;
  }
  profile = result.profile;
  remember.checked = false;
  password.value = '';
  updatePasswordHint();
  toast('Сохранённый пароль удалён.');
});

function clearSession() {
  activeOrigin = '';
  sections = [];
  selected = '';
  document.dispatchEvent(new Event('podkop-session-reset'));
  renderSections();
}

account.addEventListener('click', async () => {
  if (!activeOrigin) {
    openConnection();
    return;
  }
  setBusy(true);
  const result = await request('logout');
  setBusy(false);
  if (result.error) {
    toast(result.error);
    return;
  }
  clearSession();
  toast(result.warning || 'Сеанс OpenWrt завершён.');
});

$('#connectionButton').addEventListener('click', openConnection);

refresh.addEventListener('click', async () => {
  setBusy(true);
  const result = await request('sections');
  setBusy(false);
  if (result.error) {
    if (result.signedOut) clearSession();
    toast(result.signedOut ? 'Сеанс завершён. Войдите снова.' : result.error);
    return;
  }
  sections = result.sections;
  renderSections();
});

const clockFormat = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' });
function updateClock() {
  $('#clock').textContent = clockFormat.format(new Date());
}

renderSections();
updateClock();
setInterval(updateClock, 30000);
request('profile').then(result => {
  if (!result.profile || dialog.open || activeOrigin) return;
  profile = result.profile;
  address.value = profile.origin || localStorage.getItem('podkop.routerAddress') || address.value;
  username.value = profile.username || username.value;
  updatePasswordHint();
});
