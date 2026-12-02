'use strict';

(() => {
  const mode = value => state => state.connection_type === value;
  const proxy = mode('proxy');
  const vpn = mode('vpn');
  const routed = state => proxy(state) || vpn(state);
  const type = value => state => proxy(state) && state.proxy_config_type === value;
  const listModes = { disabled: 'Отключено', dynamic: 'По одному на строку', text: 'Текстовый список' };
  const fields = {
    connection_type: { options: { proxy: 'Прокси', vpn: 'VPN', block: 'Блокировка', exclusion: 'Исключение' }, initial: 'proxy' },
    proxy_config_type: { options: { url: 'Одна ссылка', selector: 'Ручной выбор', urltest: 'URLTest', outbound: 'Конфигурация sing-box' }, initial: 'url', when: proxy },
    proxy_string: { kind: 'text', when: type('url'), secret: true },
    outbound_json: { kind: 'text', when: type('outbound'), secret: true },
    selector_proxy_links: { kind: 'list', when: type('selector'), secret: true },
    urltest_proxy_links: { kind: 'list', when: type('urltest'), secret: true },
    urltest_fallback_links: { kind: 'list', when: type('urltest'), secret: true, existing: true },
    urltest_check_interval: { options: { '30s': '30 секунд', '1m': '1 минута', '3m': '3 минуты', '5m': '5 минут' }, initial: '3m', when: type('urltest') },
    urltest_tolerance: { kind: 'number', min: 50, max: 1000, initial: '50', when: type('urltest') },
    urltest_testing_url: { kind: 'url', initial: 'https://www.gstatic.com/generate_204', when: type('urltest') },
    urltest_download_check: { options: { default: 'По умолчанию', off: 'Отключено', custom: 'Свой адрес' }, initial: 'default', when: type('urltest'), existing: true },
    urltest_download_url: { kind: 'url', when: state => type('urltest')(state) && state.urltest_download_check === 'custom', existing: true },
    enable_udp_over_tcp: { kind: 'flag', initial: '0', when: proxy },
    interface: { when: vpn },
    domain_resolver_enabled: { kind: 'flag', initial: '0', when: vpn },
    domain_resolver_dns_type: { options: { udp: 'UDP', doh: 'DNS через HTTPS', dot: 'DNS через TLS' }, initial: 'udp', when: state => vpn(state) && state.domain_resolver_enabled === '1' },
    domain_resolver_dns_server: { initial: '8.8.8.8', when: state => vpn(state) && state.domain_resolver_enabled === '1' },
    community_lists: { kind: 'list' },
    user_domain_list_type: { options: listModes, initial: 'disabled' },
    user_domains: { kind: 'list', when: state => state.user_domain_list_type === 'dynamic' },
    user_domains_text: { kind: 'text', when: state => state.user_domain_list_type === 'text' },
    user_subnet_list_type: { options: listModes, initial: 'disabled' },
    user_subnets: { kind: 'list', when: state => state.user_subnet_list_type === 'dynamic' },
    user_subnets_text: { kind: 'text', when: state => state.user_subnet_list_type === 'text' },
    local_domain_lists: { kind: 'list' },
    local_subnet_lists: { kind: 'list' },
    remote_domain_lists: { kind: 'list' },
    remote_subnet_lists: { kind: 'list' },
    fully_routed_ips: { kind: 'list', when: routed },
    mixed_proxy_enabled: { kind: 'flag', initial: '0', when: routed },
    mixed_proxy_port: { kind: 'number', min: 1, max: 65535, when: state => routed(state) && state.mixed_proxy_enabled === '1' },
    resolve_real_ip_for_routing: { kind: 'flag', initial: '0', when: routed }
  };
  const namePattern = /^[A-Za-z0-9_]{1,64}$/;
  const enabled = key => state => state[key] === '1';
  const flag = (label, help, when) => ({ label, help, when, kind: 'flag', initial: '0' });
  const number = (label, initial, help) => ({ label, initial, help, kind: 'number', min: 0, max: 2147483647 });
  const settingsGroups = {
    'DNS': {
      dns_type: { label: 'Протокол DNS', initial: 'udp', options: { udp: 'UDP (незащищённый DNS)', doh: 'DNS через HTTPS (DoH)', dot: 'DNS через TLS (DoT)' } },
      dns_server: { label: 'DNS-сервер', initial: '8.8.8.8', help: 'Выберите сервер или введите свой адрес.', suggestions: { '1.1.1.1': 'Cloudflare', '8.8.8.8': 'Google', '9.9.9.9': 'Quad9', '77.88.8.8': 'Яндекс', 'dns.adguard-dns.com': 'AdGuard', 'unfiltered.adguard-dns.com': 'AdGuard без фильтрации', 'family.adguard-dns.com': 'AdGuard семейный' } },
      bootstrap_dns_server: { label: 'Bootstrap DNS-сервер', initial: '77.88.8.8', help: 'Определяет IP-адрес основного DNS-сервера.', suggestions: { '77.88.8.8': 'Яндекс', '77.88.8.1': 'Яндекс', '1.1.1.1': 'Cloudflare', '1.0.0.1': 'Cloudflare', '8.8.8.8': 'Google', '8.8.4.4': 'Google', '9.9.9.9': 'Quad9', '9.9.9.11': 'Quad9' } },
      dns_rewrite_ttl: number('Перезапись TTL для DNS, с', '60', 'Время кэширования DNS-записей.')
    },
    'Сеть': {
      source_network_interfaces: { label: 'Сетевые интерфейсы источника', initial: ['br-lan'], kind: 'list', choices: 'source' },
      enable_output_network_interface: flag('Выбирать выходной интерфейс вручную', 'По умолчанию Podkop определяет его автоматически.'),
      output_network_interface: { label: 'Выходной интерфейс', choices: 'output', when: enabled('enable_output_network_interface') },
      enable_badwan_interface_monitoring: flag('Мониторинг интерфейсов (Bad WAN)'),
      badwan_monitored_interfaces: { label: 'Интерфейсы для мониторинга', choices: 'monitor', kind: 'list', when: enabled('enable_badwan_interface_monitoring') },
      badwan_reload_delay: { ...number('Задержка перезапуска, мс', '2000', 'Время после восстановления интерфейса.'), when: enabled('enable_badwan_interface_monitoring') },
      disable_quic: flag('Отключить QUIC'),
      dont_touch_dhcp: flag('Не изменять настройки DHCP'),
      exclude_ntp: flag('Исключить NTP из туннеля'),
      routing_excluded_ips: { label: 'IPv4-адреса вне маршрутизации', kind: 'list', help: 'Локальные IP, трафик которых Podkop не перенаправляет.' }
    },
    'YACD и sing-box': {
      enable_yacd: flag('Включить YACD'),
      enable_yacd_wan_access: flag('Разрешить доступ к YACD из WAN', 'Для внешнего доступа также нужны правила брандмауэра.', enabled('enable_yacd')),
      yacd_secret_key: { label: 'Секретный ключ YACD', kind: 'password', when: state => state.enable_yacd === '1' && state.enable_yacd_wan_access === '1' },
      enable_utls_fallback: { ...flag('Включить uTLS-fallback'), feature: 'tls.utls-fallback' },
      config_path: { label: 'Путь к конфигурации sing-box', initial: '/etc/sing-box/config.json', options: { '/etc/sing-box/config.json': 'Flash (/etc/sing-box/config.json)', '/tmp/sing-box/config.json': 'RAM (/tmp/sing-box/config.json)' } },
      cache_path: { label: 'Путь к файлу кэша', initial: '/tmp/sing-box/cache.db', suggestions: { '/tmp/sing-box/cache.db': 'RAM', '/usr/share/sing-box/cache.db': 'Flash' } },
      log_level: { label: 'Уровень журнала', initial: 'warn', options: { trace: 'Трассировка', debug: 'Отладка', info: 'Информация', warn: 'Предупреждения', error: 'Ошибки', fatal: 'Критические ошибки', panic: 'Авария' } }
    },
    'Обновление списков': {
      update_interval: { label: 'Частота обновления', initial: '1d', options: { '1h': 'Каждый час', '3h': 'Каждые 3 часа', '12h': 'Каждые 12 часов', '1d': 'Каждый день', '3d': 'Каждые 3 дня' } },
      download_lists_via_proxy: flag('Скачивать списки через прокси или VPN'),
      download_lists_via_proxy_section: { label: 'Секция для загрузки списков', choices: 'section', when: enabled('download_lists_via_proxy') }
    }
  };
  const settingsFields = Object.assign({}, ...Object.values(settingsGroups));
  const schema = { fields, namePattern, settingsGroups, settingsFields };
  if (typeof module !== 'undefined') module.exports = schema;
  else globalThis.sectionSchema = schema;
})();
