'use strict';

(() => {
  const views = {
    overview: ['routerOverviewData', 'routerOverviewMessage', 'reloadOverview'],
    wifi: ['routerWifiData', 'routerWifiMessage', 'reloadWifi'],
    devices: ['routerDevicesData', 'routerDevicesMessage', 'reloadDevices'],
    system: ['routerSystemData', 'routerSystemMessage', 'reloadSystem']
  };
  const editor = $('#wifiEditor');
  const ssidInput = $('#wifiSsid');
  const keyInput = $('#wifiKey');
  let editing;
  const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  const unavailable = 'Данные недоступны';
  const display = value => value == null || value === '' ? '—' : String(value);

  function bytes(value) {
    if (!Number.isFinite(value)) return '—';
    const units = ['Б', 'КиБ', 'МиБ', 'ГиБ', 'ТиБ'];
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index++;
    }
    return number.format(value) + ' ' + units[index];
  }

  function elapsed(value) {
    if (!Number.isFinite(value)) return '—';
    let seconds = Math.max(0, Math.trunc(value));
    const parts = [];
    for (const [label, unit] of [['д.', 86400], ['ч.', 3600], ['мин.', 60], ['с.', 1]]) {
      const current = Math.floor(seconds / unit);
      if (current || unit === 1 && !parts.length) parts.push(current + ' ' + label);
      seconds %= unit;
    }
    return parts.join(' ');
  }

  function card(title, full = false) {
    const content = element('section', undefined, 'form-card router-card' + (full ? ' router-wide' : ''));
    content.append(element('h2', title));
    return content;
  }

  function rows(container, entries) {
    const data = element('dl', undefined, 'router-rows');
    for (const [label, value] of entries) {
      const row = element('div', undefined, 'section-option');
      const field = element('dd');
      if (value instanceof Node) field.append(value);
      else field.textContent = display(value);
      row.append(element('dt', label), field);
      data.append(row);
    }
    container.append(data);
  }

  function capacity(used, total, format = bytes) {
    if (!Number.isFinite(used) || !Number.isFinite(total) || total <= 0) return '—';
    const layout = element('div', undefined, 'router-meter');
    const indicator = element('progress');
    indicator.max = total;
    indicator.value = Math.max(0, Math.min(total, used));
    const summary = format(used) + ' / ' + format(total) + ' · ' + Math.floor(100 * used / total) + '%';
    indicator.setAttribute('aria-label', summary);
    layout.append(element('span', summary), indicator);
    return layout;
  }

  function routerTime(timestamp) {
    const date = new Date(timestamp * 1000);
    return timestamp && Number.isFinite(date.valueOf()) ? new Intl.DateTimeFormat('ru-RU', {
      dateStyle: 'medium', timeStyle: 'long', timeZone: 'UTC'
    }).format(date) : '—';
  }

  function systemCards(status) {
    const { board, info, time } = status;
    const system = card('Система');
    const release = board?.release;
    const load = Array.isArray(info?.load) ? info.load.map(value => number.format(value / 65536)).join(' / ') : null;
    rows(system, [
      ['Имя хоста', board?.hostname], ['Модель', board?.model], ['Архитектура', board?.system],
      ['Платформа', release?.target], ['Прошивка', release?.description || [release?.distribution, release?.version, release?.revision].filter(Boolean).join(' ')],
      ['Ядро', board?.kernel], ['Время роутера', routerTime(time)], ['Время работы', elapsed(info?.uptime)], ['Нагрузка (1 / 5 / 15 мин.)', load]
    ]);
    const resources = card('Память и хранилище');
    const mem = info?.memory || {};
    rows(resources, [
      ['Свободно (доступно)', capacity(mem.available ?? mem.free, mem.total)],
      ['Занято', capacity(mem.total - mem.free, mem.total)],
      ['Буферизовано', capacity(mem.buffered, mem.total)], ['Кэшировано', capacity(mem.cached, mem.total)],
      ['Дисковое пространство', capacity(info?.root?.used * 1024, info?.root?.total * 1024)],
      ['Временное хранилище', capacity(info?.tmp?.used * 1024, info?.tmp?.total * 1024)]
    ]);
    return [system, resources];
  }

  function networkCards(status) {
    const ports = card('Состояние портов');
    const portGrid = element('div', undefined, 'tools-grid router-ports');
    for (const port of status.ports || []) {
      const node = element('div', undefined, 'tool-card');
      const state = port.carrier == null ? unavailable : port.carrier ?
        (port.speed > 0 ? number.format(port.speed) + ' Мбит/с' : 'Подключён') : 'Нет соединения';
      node.append(element('strong', port.name + (port.role ? ' · ' + port.role.toUpperCase() : '')),
        element('span', state, port.carrier ? 'green' : ''),
        element('small', '↑ ' + bytes(port.tx) + ' · ↓ ' + bytes(port.rx)));
      portGrid.append(node);
    }
    ports.append(portGrid.children.length ? portGrid : element('p', status.ports ? 'Порты не найдены.' : unavailable));
    const network = card('Внешняя сеть');
    if (!(status.wan || []).length) network.append(element('p', status.wan ? 'Интерфейсы WAN не найдены.' : unavailable));
    for (const wan of status.wan || []) {
      const heading = element('h3', wan.name.toUpperCase() + (wan.up ? ' · Подключён' : ' · Нет связи'));
      network.append(heading);
      rows(network, [
        ['Протокол', ({ dhcp: 'DHCP-клиент', dhcpv6: 'DHCPv6-клиент', static: 'Статический', pppoe: 'PPPoE' })[wan.proto] || wan.proto],
        ['IPv4', wan.ipv4.join(', ')], ['IPv6', wan.ipv6.join(', ')], ['Шлюз', wan.gateways.join(', ')],
        ['DNS', wan.dns.join(', ')], ['Устройство', wan.device], ['MAC-адрес', wan.mac],
        ['Подключён', elapsed(wan.uptime)], ['Аренда истекает через', elapsed(wan.expires)]
      ]);
    }
    rows(network, [['Активные соединения', status.conntrack.max === null ? status.conntrack.count :
      capacity(status.conntrack.count, status.conntrack.max, value => number.format(value))]]);
    return [ports, network];
  }

  function tableCard(title, headers, data, empty) {
    const section = card(title, true);
    if (!data?.length) {
      section.append(element('p', empty));
      return section;
    }
    const scroll = element('div', undefined, 'router-table-scroll');
    const table = element('table', undefined, 'router-table');
    table.setAttribute('aria-label', title);
    const head = element('thead');
    const heading = element('tr');
    headers.forEach(header => {
      const cell = element('th', header);
      cell.scope = 'col';
      heading.append(cell);
    });
    head.append(heading);
    const body = element('tbody');
    data.forEach(cells => {
      const row = element('tr');
      cells.forEach(value => {
        const cell = element('td');
        if (value instanceof Node) cell.append(value);
        else cell.textContent = display(value);
        row.append(cell);
      });
      body.append(row);
    });
    table.append(head, body);
    scroll.append(table);
    section.append(scroll);
    return section;
  }

  function dhcpCard(leases) {
    return tableCard('Аренды DHCP', ['Хост', 'IP-адрес', 'MAC-адрес', 'DUID / IAID', 'Остаток времени'],
      leases?.map(lease => [lease.name, lease.addresses.join(', '), lease.mac,
        [lease.duid, lease.iaid].filter(value => value != null && value !== '').join(' / '),
        lease.expires === false ? 'Бессрочно' : elapsed(lease.expires)]),
      leases ? 'Нет активных аренд DHCP.' : unavailable);
  }

  function mbps(value) {
    return Number.isFinite(value) ? number.format(value / 1000) + ' Мбит/с' : '—';
  }

  function wifiSignal(signal, noise) {
    const known = Number.isFinite(signal) && signal < 0;
    const level = !known ? 0 : signal >= -55 ? 4 : signal >= -67 ? 3 : signal >= -79 ? 2 : 1;
    const quality = ['Нет данных о сигнале', 'Очень слабый сигнал', 'Слабый сигнал', 'Хороший сигнал', 'Сильный сигнал'][level];
    const cell = element('span', undefined, 'wifi-signal');
    const icon = element('span', undefined, 'wifi-signal-icon');
    icon.setAttribute('role', 'img');
    icon.setAttribute('aria-label', quality);
    icon.title = quality;
    for (const [index, part] of ['dot', 'inner', 'middle', 'outer'].entries()) {
      icon.append(element('span', undefined, 'wifi-signal-' + part + (index < level ? ' lit' : '')));
    }
    const knownNoise = Number.isFinite(noise) && noise < 0;
    cell.append(icon, element('span', known || knownNoise
      ? display(known ? signal : null) + ' / ' + display(knownNoise ? noise : null) + ' дБм' : '—'));
    return cell;
  }

  function clientsCard(wifi) {
    const entries = wifi?.clients ?? wifi?.partialClients;
    const section = tableCard('Подключённые клиенты Wi‑Fi',
      ['Сеть', 'Хост / IP', 'MAC-адрес', 'Сигнал / шум', 'Приём / передача'],
      entries?.map(client => [client.network, [client.name, ...(client.addresses || [])].filter(Boolean).join(' · '),
        client.mac, wifiSignal(client.signal, client.noise),
        mbps(client.rx) + ' / ' + mbps(client.tx)]), wifi?.clients ? 'Нет подключённых клиентов.' : unavailable);
    if (!wifi?.clients && entries?.length) section.append(element('p', 'Доступны данные только части точек доступа.'));
    return section;
  }

  const bands = { '2g': '2,4 ГГц', '5g': '5 ГГц', '6g': '6 ГГц', '11g': '2,4 ГГц', '11a': '5 ГГц' };
  const encryptionNames = { none: 'Открытая сеть', psk: 'WPA-PSK', psk2: 'WPA2-PSK', 'psk-mixed': 'WPA/WPA2-PSK',
    sae: 'WPA3-SAE', 'sae-mixed': 'WPA2/WPA3' };

  function wifiCard(wifi, editable = false) {
    const section = card('Беспроводные сети', true);
    if (!wifi || !wifi.radios.length && !wifi.networks.length) {
      section.append(element('p', wifi ? 'Беспроводные сети не настроены.' : unavailable));
      return section;
    }
    const grid = element('div', undefined, 'router-overview-grid');
    const names = new Set([...wifi.radios.map(radio => radio.name), ...wifi.networks.map(net => net.radio)]);
    for (const name of names) {
      const radio = wifi.radios.find(entry => entry.name === name);
      const block = element('article', undefined, 'tool-card radio-card');
      block.append(element('h3', [name || 'Радиомодуль', bands[radio?.band]].filter(Boolean).join(' · ')));
      if (radio) {
        rows(block, [
          ['Адаптер', radio.model], ['Канал', [radio.channel, radio.frequency ? number.format(radio.frequency / 1000) + ' ГГц' : '', radio.htmode].filter(Boolean).join(' · ')],
          ['Скорость', mbps(radio.bitrate)], ['Страна', radio.country], ['Шум', radio.noise == null ? null : radio.noise + ' дБм'],
          ['Мощность', radio.power == null ? null : radio.power + ' дБм']
        ]);
      }
      for (const net of wifi.networks.filter(entry => entry.radio === name)) {
        const row = element('div', undefined, 'wifi-network');
        const identity = element('div');
        identity.append(element('strong', net.ssid || 'Сеть без имени'),
          element('small', [encryptionNames[net.encryption.split('+')[0]] || net.encryption,
            net.disabled ? 'Отключена' : net.bssid, net.ifname].filter(Boolean).join(' · ')));
        row.append(identity);
        if (editable && net.canEdit) {
          const button = pickerButton('Изменить');
          button.dataset.routerAction = '';
          button.addEventListener('click', () => openEditor(net));
          row.append(button);
        }
        block.append(row);
      }
      grid.append(block);
    }
    section.append(grid);
    return section;
  }

  async function load(view) {
    if (busy || !Object.hasOwn(views, view) || !activeOrigin) return;
    const [container, status] = views[view].map(id => $('#' + id));
    setBusy(true);
    status.classList.remove('error-message');
    status.textContent = 'Загружаем данные с роутера…';
    const result = await request(view === 'wifi' ? 'wireless' : 'routerOverview');
    setBusy(false);
    if (result.error) {
      status.textContent = result.error;
      status.classList.add('error-message');
      return;
    }
    const data = result.status;
    const rendered = view === 'wifi' ? [wifiCard(result.wifi, true), clientsCard(result.wifi)] :
      view === 'system' ? systemCards(data) :
      view === 'devices' ? [dhcpCard(data.leases), clientsCard(data.wifi)] :
      [...systemCards(data), ...networkCards(data), dhcpCard(data.leases), wifiCard(data.wifi), clientsCard(data.wifi)];
    container.replaceChildren(...rendered);
    status.textContent = '';
  }

  function resetViews() {
    for (const [view, [content, status, reload]] of Object.entries(views)) {
      $('#' + content).replaceChildren();
      $('#' + reload).hidden = !activeOrigin;
      $('#' + status).classList.remove('error-message');
      $('#' + status).textContent = !activeOrigin && view !== 'overview' ? 'Войдите в OpenWrt, чтобы загрузить данные.' : '';
    }
  }

  function openEditor(net) {
    if (busy) return;
    editing = net;
    ssidInput.value = net.ssid;
    keyInput.value = '';
    $('#wifiKeyField').hidden = !net.canSetPassword;
    keyInput.disabled = !net.canSetPassword;
    $('#wifiEditStatus').textContent = '';
    editor.showModal();
  }

  $('#closeWifiEditor').addEventListener('click', () => { if (!busy) editor.close(); });
  editor.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  editor.addEventListener('close', () => { keyInput.value = ''; editing = undefined; });
  $('#wifiForm').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !editing) return;
    const edit = editing;
    const input = {
      id: edit.id, baseSsid: edit.ssid, baseEncryption: edit.encryption,
      ssid: ssidInput.value, password: edit.canSetPassword ? keyInput.value : ''
    };
    const status = $('#wifiEditStatus');
    status.classList.remove('error-message');
    status.textContent = 'Применяем настройки. При обрыве связи переподключитесь к Wi‑Fi.';
    ssidInput.readOnly = keyInput.readOnly = true;
    setBusy(true);
    const result = await request('saveWireless', input);
    setBusy(false);
    ssidInput.readOnly = keyInput.readOnly = false;
    if (result.error) {
      status.classList.add('error-message');
      status.textContent = result.error;
      return;
    }
    editor.close();
    toast(result.unchanged ? 'Изменений нет.' : 'Настройки Wi‑Fi применены.');
    await load('wifi');
  });

  for (const [view, [, , reload]] of Object.entries(views)) $('#' + reload).addEventListener('click', () => load(view));
  document.addEventListener('podkop-page-shown', event => load(event.detail));
  document.addEventListener('podkop-session-reset', resetViews);
  resetViews();
})();
