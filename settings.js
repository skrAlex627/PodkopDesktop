'use strict';

(() => {
  const { settingsGroups } = globalThis.sectionSchema;
  const form = $('#podkopSettingsForm');
  const fields = $('#podkopSettingsFields');
  const status = $('#settingsStatus');
  let settings;
  let controls = new Map();

  function message(text, isError = false) {
    status.textContent = text;
    status.classList.toggle('error-message', isError);
  }

  function optionsList(id, entries) {
    const list = element('datalist');
    list.id = id;
    for (const [value, label] of entries) list.append(new Option(label || value, value));
    return list;
  }

  function listControl(key, field, value, choices) {
    const group = fieldGroup(field.label);
    const list = element('ul', undefined, 'community-list');
    const row = element('div', undefined, 'settings-list-entry');
    const item = element('input');
    const add = pickerButton('Добавить');
    const values = Array.isArray(value) ? [...value] : value ? [value] : [];
    item.setAttribute('aria-label', field.label + ' — новое значение');
    item.placeholder = key === 'routing_excluded_ips' ? '192.168.1.10' : 'Выберите или введите интерфейс';
    const listId = 'settings-options-' + key;
    item.setAttribute('list', listId);
    row.append(item, add, optionsList(listId, choices.map(choice => [choice, choice])));
    group.append(list, row);
    if (field.help) group.append(element('small', field.help, 'picker-hint'));

    function render() {
      list.replaceChildren();
      values.forEach((value, index) => {
        const entry = element('li', undefined, 'community-item');
        const remove = pickerButton('×', 'picker-remove');
        remove.setAttribute('aria-label', 'Убрать ' + value);
        remove.addEventListener('click', () => {
          values.splice(index, 1);
          render();
          item.focus();
        });
        entry.append(element('span', value), remove);
        list.append(entry);
      });
    }

    function addItem() {
      const value = item.value.trim();
      if (value && !values.includes(value)) {
        values.push(value);
        render();
      }
      item.value = '';
      item.focus();
    }
    item.addEventListener('keydown', event => {
      if (event.key === 'Enter' && item.value.trim()) {
        event.preventDefault();
        addItem();
      }
    });
    add.addEventListener('click', addItem);
    render();
    return { wrapper: group, input: group, read: () => [...values], pending: () => item.value.trim() };
  }

  function buildField(key, field) {
    const value = settings.options[key] ?? field.initial ?? '';
    const choices = settings.choices[field.choices] || [];
    let control;
    if (field.kind === 'list') {
      control = listControl(key, field, value, choices);
    } else {
      const wrapper = element('label', field.label);
      let input;
      if (field.options || field.choices === 'section') {
        input = element('select');
        const entries = field.options ? Object.entries(field.options) : [['', 'Выберите секцию…'], ...choices.map(name => [name, name])];
        if (value && !entries.some(([key]) => key === value)) entries.unshift([value, value]);
        for (const [value, label] of entries) input.add(new Option(label, value));
      } else {
        input = element('input');
        input.type = { flag: 'checkbox', number: 'number', password: 'password' }[field.kind] || 'text';
        if (field.kind === 'number') {
          input.min = field.min;
          input.max = field.max;
        }
        const suggestions = field.suggestions ? Object.entries(field.suggestions) : choices.map(name => [name, name]);
        if (suggestions.length) {
          const id = 'settings-options-' + key;
          input.setAttribute('list', id);
          wrapper.append(optionsList(id, suggestions));
        }
      }
      if (field.kind === 'flag') {
        input.checked = value === '1';
        wrapper.classList.add('check-label');
      } else input.value = value;
      wrapper.append(input);
      if (field.help) wrapper.append(element('small', field.help));
      control = { wrapper, input, read: () => field.kind === 'flag' ? (input.checked ? '1' : '0') :
        field.kind === 'password' ? input.value : input.value.trim() };
    }
    control.input.dataset.setting = key;
    return { ...control, field, initial: control.read() };
  }

  function updateDependencies() {
    const state = Object.fromEntries([...controls].map(([key, control]) => [key, control.read()]));
    for (const { wrapper, input, field } of controls.values()) {
      const visible = !field.when || field.when(state);
      wrapper.hidden = !visible;
      input.disabled = !visible;
    }
  }

  function render() {
    controls = new Map();
    fields.replaceChildren();
    form.hidden = !settings;
    if (!settings) return;
    for (const [title, group] of Object.entries(settingsGroups)) {
      const card = element('section', undefined, 'form-card');
      card.append(element('h2', title));
      for (const [key, field] of Object.entries(group)) {
        if (field.feature && (Array.isArray(settings.features) ? !settings.features.includes(field.feature)
          : !Object.hasOwn(settings.options, key))) continue;
        const control = buildField(key, field);
        controls.set(key, control);
        card.append(control.wrapper);
      }
      fields.append(card);
    }
    updateDependencies();
  }

  function changes() {
    return Object.fromEntries([...controls].filter(([, control]) => !control.input.disabled &&
      JSON.stringify(control.read()) !== JSON.stringify(control.initial))
      .map(([key, control]) => {
        const value = control.read();
        return [key, Array.isArray(value) && !value.length ? null : value];
      }));
  }

  async function load(force = false) {
    if (!activeOrigin || busy || (!force && settings)) return;
    if (force && (Object.keys(changes()).length || [...controls.values()].some(control => !control.input.disabled && control.pending?.())) &&
        !window.confirm('Загрузить настройки с роутера и сбросить изменения формы?')) return;
    setBusy(true);
    form.inert = true;
    message('Загружаем настройки с роутера…');
    const result = await request('settings');
    setBusy(false);
    form.inert = false;
    if (result.error) {
      message(result.error, true);
      return;
    }
    settings = result.settings;
    render();
    message('');
  }

  document.addEventListener('podkop-settings-open', () => load());
  document.addEventListener('podkop-session-reset', () => {
    settings = undefined;
    message('');
    render();
  });
  $('#reloadSettings').addEventListener('click', () => load(true));
  $('#resetSettings').addEventListener('click', () => {
    render();
    message('Изменения формы сброшены.');
  });
  form.addEventListener('change', updateDependencies);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    if ([...controls.values()].some(control => !control.input.disabled && control.pending?.())) {
      message('Нажмите «Добавить» рядом с введённым значением, чтобы включить его в список.', true);
      return;
    }
    const edited = changes();
    if (!Object.keys(edited).length) {
      message('Изменений нет.');
      return;
    }
    setBusy(true);
    form.inert = true;
    message('Применяем настройки на роутере…');
    const result = await request('saveSettings', { base: settings.options, changes: edited });
    setBusy(false);
    form.inert = false;
    if (result.error) {
      message(result.error, true);
      return;
    }
    if (result.options) settings.options = result.options;
    render();
    message(result.unchanged ? 'Изменений нет.' : 'Настройки применены к Podkop.');
    document.dispatchEvent(new Event('podkop-settings-applied'));
  });
})();
