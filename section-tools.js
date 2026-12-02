'use strict';

(() => {
  const { fields } = globalThis.sectionSchema;
  const editor = $('#sectionEditor');
  const form = $('#sectionForm');
  const nameInput = $('#sectionName');
  const formError = $('#sectionError');
  const apply = $('#applySection');
  const add = $('#addSection');
  const close = $('#closeSection');
  const diagnose = $('#runDiagnostics');
  const load = $('#loadLatency');
  const tabs = [...document.querySelectorAll('#podkopTabs button')];
  const panels = [...document.querySelectorAll('.podkop-panel')];
  let base;
  let controls = new Map();
  let groups = new Map();
  let currentPanel = 'sectionLayout';

  [apply, add, close, diagnose, load].forEach(button => { button.dataset.routerAction = ''; });

  function showPanel(id) {
    currentPanel = id;
    const visible = Boolean(activeOrigin);
    $('#podkopTabs').hidden = !visible;
    $('#sectionActions').hidden = !visible || id !== 'sectionLayout';
    panels.forEach(panel => { panel.hidden = !visible || panel.id !== id; });
    tabs.forEach(tab => {
      tab.classList.toggle('active', tab.dataset.panel === id);
      tab.setAttribute('aria-pressed', String(tab.dataset.panel === id));
    });
  }

  function resetResults() {
    for (const id of ['diagnosticResults', 'diagnosticStatus', 'latencyResults', 'latencyStatus']) {
      $('#' + id).replaceChildren();
    }
    groups.clear();
  }

  document.addEventListener('podkop-rendered', () => showPanel(currentPanel));
  document.addEventListener('podkop-session-reset', () => {
    resetResults();
    currentPanel = 'sectionLayout';
  });
  document.addEventListener('podkop-settings-applied', resetResults);
  tabs.forEach(tab => tab.addEventListener('click', () => {
    showPanel(tab.dataset.panel);
    if (tab.dataset.panel === 'settingsPanel') document.dispatchEvent(new Event('podkop-settings-open'));
  }));

  function error(message = '') {
    formError.textContent = message;
    formError.hidden = !message;
  }

  function getValue(input, field) {
    if (field.kind === 'flag') return input.checked ? '1' : '0';
    if (field.kind === 'list') return input.value.split('\n').map(line => line.trim()).filter(Boolean);
    if (field.kind === 'text') return input.value;
    return input.value.trim();
  }

  function putValue(input, field, value) {
    if (field.kind === 'flag') input.checked = value === '1';
    else input.value = Array.isArray(value) ? value.join('\n') : value ?? '';
  }

  function showDependencies() {
    const state = Object.fromEntries([...controls].map(([key, control]) => [key, control.read()]));
    for (const { input, field, label } of controls.values()) {
      const visible = !field.when || field.when(state);
      label.hidden = !visible;
      input.disabled = !visible;
    }
  }

  function createControl(key, field, value) {
    const caption = optionNames.get(key) || key;
    const picker = key === 'community_lists' ? communityPicker(caption, value)
      : proxyLinkKeys.has(key) ? proxyPicker(caption, value, field) : null;
    if (picker) {
      picker.input.dataset.option = key;
      return { ...picker, field, label: picker.input, initial: picker.read() };
    }

    const label = element('label', caption);
    let input;
    if (field.options) {
      input = element('select');
      const choices = { ...field.options };
      if (value && !Object.hasOwn(choices, value)) {
        input.add(new Option(String(value), String(value)));
      }
      for (const [option, caption] of Object.entries(choices)) input.add(new Option(caption, option));
    } else if (['list', 'text'].includes(field.kind)) {
      input = element('textarea');
      input.rows = field.kind === 'text' ? 5 : 3;
      input.spellcheck = false;
    } else {
      input = element('input');
      input.type = { flag: 'checkbox', url: 'url', number: 'number' }[field.kind] || 'text';
      if (field.kind === 'number') {
        input.min = field.min;
        input.max = field.max;
      }
    }
    putValue(input, field, value);
    input.addEventListener('change', showDependencies);
    if (field.kind === 'flag') label.classList.add('check-label');
    input.dataset.option = key;
    label.append(input);
    if (field.kind === 'list') label.append(element('small', 'По одному значению на строку.'));
    const read = () => getValue(input, field);
    return { input, field, label, read, initial: read() };
  }

  function openEditor(section) {
    if (busy || !activeOrigin) return;
    base = section;
    error();
    controls = new Map();
    nameInput.value = section?.name || '';
    nameInput.readOnly = Boolean(section);
    $('#editorTitle').textContent = section ? 'Настройки секции' : 'Новая секция';
    const options = section?.options || {};
    for (const [key, field] of Object.entries(fields)) {
      if (field.existing && !Object.hasOwn(options, key) &&
          !(key === 'urltest_download_url' && Object.hasOwn(options, 'urltest_download_check'))) continue;
      controls.set(key, createControl(key, field, options[key] ?? field.initial));
    }
    $('#sectionFields').replaceChildren(...[...controls.values()].map(({ label }) => label));
    showDependencies();
    editor.showModal();
    (section ? controls.get('connection_type').input : nameInput).focus();
  }

  function same(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function makeChanges() {
    const changes = {};
    for (const [key, { input, read, initial }] of controls) {
      if (input.disabled) continue;
      const value = read();
      if (base && same(value, initial)) continue;
      if (value.length) changes[key] = value;
      else if (base && Object.hasOwn(base.options, key)) changes[key] = null;
    }
    // Include the default proxy mode when an older section has never stored it.
    if (changes.connection_type === 'proxy' && !base?.options.proxy_config_type && !changes.proxy_config_type) {
      changes.proxy_config_type = controls.get('proxy_config_type').input.value;
    }
    return changes;
  }

  function mutationSucceeded(result, name) {
    if (result.sections) sections = result.sections;
    selected = name || '';
    resetResults();
    renderSections();
    toast(result.warning || (result.unchanged ? 'Изменений нет.' : 'Настройки применены к Podkop.'));
  }

  add.addEventListener('click', () => openEditor());
  close.addEventListener('click', () => { if (!busy) editor.close(); });
  editor.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  editor.addEventListener('close', () => {
    controls.clear();
    $('#sectionFields').replaceChildren();
    base = undefined;
  });
  document.addEventListener('podkop-edit', event => openEditor(event.detail));
  document.addEventListener('podkop-delete', async event => {
    const section = event.detail;
    if (busy || !window.confirm('Удалить секцию «' + section.name + '»? Изменение будет применено на роутере.')) return;
    setBusy(true);
    const result = await request('changeSection', { action: 'delete', name: section.name, base: section.options });
    setBusy(false);
    if (result.error) toast(result.error);
    else mutationSucceeded(result);
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !form.reportValidity()) return;
    error();
    const name = nameInput.value.trim();
    const changes = makeChanges();
    setBusy(true);
    apply.textContent = 'Применяем…';
    const result = await request('changeSection', { action: base ? 'update' : 'create', name, base: base?.options, changes });
    setBusy(false);
    apply.textContent = 'Сохранить и применить';
    if (result.error) error(result.error);
    else {
      editor.close();
      mutationSucceeded(result, name);
    }
  });

  diagnose.addEventListener('click', async () => {
    if (busy) return;
    setBusy(true);
    const status = $('#diagnosticStatus');
    status.textContent = 'Выполняем проверки на роутере…';
    $('#diagnosticResults').replaceChildren();
    const result = await request('diagnostics');
    setBusy(false);
    if (result.error) {
      status.textContent = result.error;
      return;
    }
    status.textContent = 'Проверки завершены.';
    for (const check of result.checks) {
      const card = element('article', undefined, 'tool-card');
      card.append(element('h3', check.name));
      if (check.error) card.append(element('p', check.error, 'error-message'));
      for (const item of check.items || []) {
        const row = element('div', undefined, 'tool-row');
        row.append(element('span', item.label), element('strong',
          item.ok === undefined ? item.value : item.ok ? 'В порядке' : 'Проблема',
          item.ok === undefined ? '' : item.ok ? 'green' : 'error-message'));
        card.append(row);
      }
      $('#diagnosticResults').append(card);
    }
  });

  function renderLatency() {
    const items = $('#latencyResults');
    items.replaceChildren();
    for (const group of groups.values()) {
      const card = element('article', undefined, 'tool-card latency-group');
      const head = element('div', undefined, 'section-detail-heading');
      const button = element('button', 'Проверить задержку', 'outline');
      button.type = 'button';
      button.dataset.routerAction = '';
      button.disabled = busy;
      button.addEventListener('click', () => getLatency(group.name));
      head.append(element('h3', group.name), button);
      card.append(head);
      if (group.error) card.append(element('p', group.error, 'error-message'));
      if (!group.nodes.length && !group.error) card.append(element('p', 'sing-box не вернул узлы для секции.'));
      const nodeGrid = element('div', undefined, 'tools-grid');
      for (const node of group.nodes) {
        const row = element('div', undefined, 'tool-card' + (node.selected ? ' selected-node' : ''));
        row.append(element('strong', node.name), element('small', [node.type, node.selected ? 'Активный' : ''].filter(Boolean).join(' · ')));
        const value = node.delay ? node.delay + ' мс' : group.measured ? 'Нет ответа' : 'Не измерено';
        row.append(element('span', value, node.delay ? 'green' : ''));
        nodeGrid.append(row);
      }
      card.append(nodeGrid);
      items.append(card);
    }
  }

  async function getLatency(name) {
    if (busy) return;
    const status = $('#latencyStatus');
    status.textContent = name ? 'Измеряем задержку…' : 'Загружаем узлы из sing-box…';
    setBusy(true);
    const result = await request('latency', name);
    setBusy(false);
    if (result.error) {
      status.textContent = result.error;
      return;
    }
    if (!name) groups = new Map();
    for (const group of result.groups) groups.set(group.name, group);
    status.textContent = result.groups.length ? (name ? 'Проверка завершена.' : '') : 'Нет активных секций с прокси или VPN.';
    renderLatency();
  }

  load.addEventListener('click', () => getLatency());
  showPanel(currentPanel);
})();
