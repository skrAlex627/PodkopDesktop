const { app, BrowserWindow, ipcMain, safeStorage } = require('electron');
const { readFile, writeFile, rename, rm } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const router = require('./openwrt.cjs');
const podkop = require('./podkop.cjs');
const routerStatus = require('./router-status.cjs');

const homePage = pathToFileURL(path.join(__dirname, 'index.html')).href;
let session;
let busy = false;

function profilePath() {
  return path.join(app.getPath('userData'), 'router-profile.json');
}

async function readProfile() {
  try {
    return JSON.parse(await readFile(profilePath(), 'utf8')) ?? {};
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

async function saveProfile(profile) {
  const tempFile = profilePath() + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(tempFile, JSON.stringify(profile), { flag: 'wx' });
    await rename(tempFile, profilePath());
  } finally {
    await rm(tempFile, { force: true });
  }
}

function publicProfile(profile) {
  let passwordLength = 0;
  if (profile.encryptedPassword) {
    try {
      const saved = safeStorage.decryptString(Buffer.from(profile.encryptedPassword, 'base64'));
      passwordLength = [...new Intl.Segmenter().segment(saved)].length;
    } catch {
      // The profile can still be removed or updated if Windows cannot decrypt it.
    }
  }
  return {
    origin: profile.origin || '',
    username: profile.username || '',
    remembered: Boolean(profile.encryptedPassword),
    passwordLength
  };
}

function handle(action, operation) {
  ipcMain.handle('podkop:' + action, async (event, input) => {
    if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== homePage) {
      return { error: 'Действие доступно из главного окна приложения.' };
    }
    if (busy) return { error: 'Дождитесь завершения текущего запроса.' };
    busy = true;
    try {
      return await operation(input);
    } catch (error) {
      return {
        error: error instanceof router.RouterError ? error.message : 'Не удалось обработать запрос. Попробуйте ещё раз.',
        signedOut: !session
      };
    } finally {
      busy = false;
    }
  });
}

handle('profile', async () => ({ profile: publicProfile(await readProfile()) }));

handle('login', async input => {
  if (!input || typeof input.address !== 'string' || typeof input.username !== 'string' ||
      typeof input.password !== 'string' || typeof input.remember !== 'boolean') {
    throw new router.RouterError('Проверьте данные для входа.');
  }
  const origin = router.routerOrigin(input.address);
  const username = input.username.trim();
  if (!username) throw new router.RouterError('Введите логин OpenWrt.');

  let previous = {};
  let warning;
  try {
    previous = await readProfile();
  } catch {
    warning = 'Не удалось прочитать сохранённый профиль. Введите пароль вручную.';
  }
  let password = input.password;
  if (!password && previous.encryptedPassword && previous.origin === origin && previous.username === username) {
    try {
      password = safeStorage.decryptString(Buffer.from(previous.encryptedPassword, 'base64'));
    } catch {
      throw new router.RouterError('Не удалось прочитать сохранённый пароль. Введите его вручную.');
    }
  }

  const next = await router.login(origin, username, password);
  let sections;
  try {
    sections = await router.readSections(next);
  } catch (error) {
    await router.logout(next).catch(() => {});
    throw error;
  }

  const old = session;
  session = next;
  if (old) void router.logout(old).catch(() => {});

  const profile = { origin, username };
  if (input.remember && password) {
    try {
      if (!safeStorage.isEncryptionAvailable()) throw new Error();
      profile.encryptedPassword = safeStorage.encryptString(password).toString('base64');
    } catch {
      warning = 'Windows не удалось зашифровать пароль. Вход выполнен.';
    }
  }
  try {
    await saveProfile(profile);
  } catch {
    return {
      sections, origin, profile: publicProfile(previous),
      warning: 'Вход выполнен. Сохранить изменения профиля на компьютере не удалось.'
    };
  }
  return { sections, origin, profile: publicProfile(profile), warning };
});

handle('sections', async () => {
  if (!session) throw new router.RouterError('Войдите в OpenWrt.');
  try {
    return { sections: await router.readSections(session) };
  } catch (error) {
    if (error.code === 'access') session = undefined;
    throw error;
  }
});

function requireSession() {
  if (!session) throw new router.RouterError('Войдите в OpenWrt.');
  return session;
}

handle('change-section', async input => {
  const active = requireSession();
  const result = await podkop.changeSection(active, input);
  try {
    return { ...result, sections: await router.readSections(active) };
  } catch {
    return { ...result, warning: 'Изменение принято. Нажмите «Обновить», чтобы перечитать список секций.' };
  }
});

handle('diagnostics', async () => ({ checks: await podkop.diagnostics(requireSession()) }));
handle('settings', async () => ({ settings: await podkop.readSettings(requireSession()) }));
handle('save-settings', async input => podkop.changeSettings(requireSession(), input));
handle('router-overview', async () => ({ status: await routerStatus.overview(requireSession()) }));
handle('wireless', async () => ({ wifi: await routerStatus.wireless(requireSession()) }));
handle('save-wireless', async input => routerStatus.saveWireless(requireSession(), input));
handle('latency', async name => ({ groups: await podkop.latency(requireSession(), name) }));

handle('logout', async () => {
  const old = session;
  session = undefined;
  if (!old) return {};
  try {
    await router.logout(old);
    return {};
  } catch {
    return { warning: 'Вы вышли из приложения. Роутер не подтвердил завершение сеанса.' };
  }
});

handle('forget', async () => {
  const { origin, username } = await readProfile();
  const profile = { origin, username };
  await saveProfile(profile);
  return { profile: publicProfile(profile) };
});

function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 930,
    minWidth: 850,
    minHeight: 640,
    backgroundColor: '#0a0d0e',
    title: 'Podkop Desktop',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
