'use strict';

const communityCatalog = new Map([
  ['russia_inside', 'Russia inside'], ['russia_outside', 'Russia outside'],
  ['ukraine_inside', 'Ukraine'], ['geoblock', 'Geo Block'], ['block', 'Block'],
  ['porn', 'Porn'], ['news', 'News'], ['anime', 'Anime'], ['youtube', 'Youtube'],
  ['discord', 'Discord'], ['meta', 'Meta'], ['twitter', 'Twitter (X)'],
  ['hdrezka', 'HDRezka'], ['tiktok', 'Tik-Tok'], ['telegram', 'Telegram'],
  ['cloudflare', 'Cloudflare'], ['google_ai', 'Google AI'], ['google_play', 'Google Play'],
  ['hodca', 'H.O.D.C.A'], ['roblox', 'Roblox'], ['hetzner', 'Hetzner ASN'],
  ['ovh', 'OVH ASN'], ['digitalocean', 'Digital Ocean ASN'], ['cloudfront', 'CloudFront ASN']
]);
const regionalLists = new Set(['russia_inside', 'russia_outside', 'ukraine_inside']);
const insideLists = new Set([
  'russia_inside', 'meta', 'twitter', 'discord', 'telegram', 'cloudflare', 'google_ai',
  'google_play', 'hetzner', 'ovh', 'hodca', 'roblox', 'digitalocean', 'cloudfront'
]);
const proxyLinkKeys = new Set(['proxy_string', 'selector_proxy_links', 'urltest_proxy_links', 'urltest_fallback_links']);

function communityName(id) {
  return communityCatalog.get(id) || id;
}

function fieldGroup(title) {
  const fieldset = element('fieldset', undefined, 'picker-field');
  fieldset.append(element('legend', title));
  return fieldset;
}

function pickerButton(label, kind = 'outline') {
  const button = element('button', label, kind);
  button.type = 'button';
  return button;
}

function communityPicker(title, value) {
  const list = Array.isArray(value) ? [...value] : value ? [value] : [];
  const input = fieldGroup(title);
  const rows = element('ul', undefined, 'community-list');
  const select = element('select');
  select.setAttribute('aria-label', 'Добавить список сообщества');
  const hint = element('small', undefined, 'picker-hint');
  input.append(rows, select, hint);

  function conflict(id) {
    if (regionalLists.has(id) && list.some(item => item !== id && regionalLists.has(item))) return true;
    if (id === 'russia_inside') return list.some(item => !insideLists.has(item));
    return list.includes('russia_inside') && !insideLists.has(id);
  }

  function render() {
    rows.replaceChildren();
    list.forEach((id, index) => {
      const row = element('li', undefined, 'community-item');
      const remove = pickerButton('×', 'picker-remove');
      remove.setAttribute('aria-label', 'Убрать «' + communityName(id) + '»');
      remove.addEventListener('click', () => {
        list.splice(index, 1);
        render();
        (rows.children[Math.min(index, list.length - 1)]?.querySelector('button') || select).focus();
      });
      row.append(element('span', communityName(id)), remove);
      rows.append(row);
    });
    select.replaceChildren(new Option('Выберите список сообщества…', ''));
    let restricted = false;
    for (const [id, label] of communityCatalog) {
      if (list.includes(id)) continue;
      const option = new Option(label, id);
      option.disabled = conflict(id);
      restricted ||= option.disabled;
      select.add(option);
    }
    hint.textContent = restricted ? 'Несовместимые списки недоступны. Уберите конфликтующий список, чтобы выбрать другой.' : '';
    hint.hidden = !restricted;
  }

  select.addEventListener('change', () => {
    const id = select.value;
    if (!communityCatalog.has(id) || list.includes(id) || conflict(id)) return;
    list.push(id);
    render();
  });
  render();
  return { input, read: () => [...list] };
}

function splitProxyLinks(value) {
  if (Array.isArray(value)) return value.map(String);
  return typeof value === 'string' ? value.split(/\r?\n/).filter(line => line.trim()) : [];
}

function proxySummary(value, index) {
  const fallback = 'Прокси ' + (index + 1);
  const raw = value.trim();
  if (!raw) return { title: 'Новая ссылка', type: '', server: '' };
  if (raw.startsWith('//')) return { title: 'Комментарий', type: '', server: '' };
  try {
    const url = new URL(raw);
    const type = url.protocol.slice(0, -1).toUpperCase();
    let title = url.hash.slice(1).trim();
    try { title = decodeURIComponent(title).trim(); } catch { /* Keep malformed labels readable. */ }
    const server = url.host;
    return { title: title || fallback, type, server };
  } catch {
    return { title: fallback, type: '', server: '' };
  }
}

function proxyCard(value, index, { editable = false, onRemove, onPaste } = {}) {
  const card = element('article', undefined, 'proxy-card');
  const details = element('details');
  const summary = element('summary', undefined, 'proxy-title');
  const identity = element('span', undefined, 'proxy-identity');
  const title = element('strong');
  const meta = element('small');
  identity.append(title, meta);
  summary.append(element('span', String(index + 1).padStart(2, '0'), 'proxy-number'), identity,
    element('span', editable ? 'Изменить ссылку' : 'Показать ссылку', 'proxy-open-label'));
  details.append(summary);
  const content = element('div', undefined, 'proxy-content');
  const text = element('textarea');
  text.value = value;
  text.rows = 3;
  text.spellcheck = false;
  text.wrap = 'soft';
  text.readOnly = !editable;
  text.setAttribute('aria-label', 'Полная ссылка прокси ' + (index + 1));
  if (editable) text.placeholder = 'Вставьте ссылку прокси';
  const copy = pickerButton('Копировать', 'outline proxy-copy');
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text.value);
      toast('Ссылка скопирована.');
    } catch {
      text.focus();
      text.select();
      toast('Ссылка выделена. Нажмите Ctrl+C.');
    }
  });
  const update = () => {
    const info = proxySummary(text.value, index);
    title.textContent = info.title;
    meta.textContent = [info.type, info.server].filter(Boolean).join(' · ');
    meta.hidden = !meta.textContent;
    copy.disabled = !text.value.trim();
  };
  update();
  text.addEventListener('input', update);
  if (onPaste) text.addEventListener('paste', event => {
    const lines = splitProxyLinks(event.clipboardData?.getData('text/plain'));
    if (lines.length < 2 || (text.value.trim() && (text.selectionStart !== 0 || text.selectionEnd !== text.value.length))) return;
    event.preventDefault();
    onPaste(lines);
  });
  content.append(text, copy);
  details.append(content);
  card.append(details);
  if (editable) {
    const remove = pickerButton('×', 'picker-remove');
    remove.setAttribute('aria-label', 'Удалить ссылку ' + (index + 1));
    remove.addEventListener('click', onRemove);
    card.append(remove);
  }
  return { card, details, text };
}

function proxyPicker(title, value, field) {
  const input = fieldGroup(title);
  const list = element('div', undefined, 'proxy-cards');
  const add = pickerButton('＋ Добавить ссылку');
  input.append(list, add);
  let cards = [];

  function readRows() {
    return cards.map(card => card.text.value);
  }

  function render(values, focusIndex) {
    cards = values.map((value, index) => proxyCard(value, index, {
      editable: true,
      onRemove: () => {
        const rows = readRows();
        rows.splice(index, 1);
        render(rows);
        (cards[Math.min(index, cards.length - 1)]?.details.querySelector('summary') || add).focus();
      },
      onPaste: lines => {
        const rows = readRows();
        rows.splice(index, 1, ...lines);
        render(rows, index);
      }
    }));
    list.replaceChildren(...cards.map(card => card.card));
    if (Number.isInteger(focusIndex)) {
      const card = cards[focusIndex];
      card.details.open = true;
      card.text.focus();
    }
  }

  add.addEventListener('click', () => {
    const rows = readRows();
    render([...rows, ''], rows.length);
  });
  render(splitProxyLinks(value));
  return {
    input,
    read: () => {
      const lines = readRows().flatMap(splitProxyLinks).map(line => line.trim());
      return field.kind === 'list' ? lines : lines.join('\n');
    }
  };
}
