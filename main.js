const { app, BrowserWindow, powerMonitor, ipcMain, nativeTheme, shell, dialog, Tray, Menu, nativeImage, screen } = require(`electron`);
const crypto = require(`crypto`);
const path = require(`path`);
const { readFileSync } = require(`fs`);
const { exec } = require(`child_process`);
const Store = require(`electron-store`);
const Ajv = require(`ajv`);
const log = require(`./js/logger`);
const requestToUpdate = require(`./js/auto-update`);
const { renderTrayIcons } = require(`./js/tray-icon`);

const isDev = process.env.NODE_ENV === `development`;
const isMac = process.platform == `darwin`;
const isLinux = process.platform == `linux`;

const SCHEMA = JSON.parse(readFileSync(path.join(__dirname, `js/config-schema.json`)));
const defaults = JSON.parse(readFileSync(path.join(__dirname, `js/config-default.json`)));

const config = new Store({ defaults });

if (config.has(`JWT_EXPIRATION`)) {
  config.delete(`JWT_EXPIRATION`);
}

const ajv = new Ajv();

const alert = (type, title, message, parentWindow = null) => {
  const options = {
    type,
    title,
    message,
    buttons: [`OK`],
    defaultId: 0,
    icon: `asset/icons/png/128x128.png`,
  };

  dialog.showMessageBox(parentWindow, options);
};


const isFirstRun = () => {
  const isFirstRun = config.get(`IS_FIRST_RUN`);
  if (isFirstRun) {
    config.set(`IS_FIRST_RUN`, false);
  }
  return isFirstRun;
};

if (config.size === 0) {
  try {
    config.clear();
    log.warn(`Config created successfully`);
  } catch (error) {
    const errorMessage = `Failed to create config: ${error}`;
    alert(`error`, `Config wasn't created`, errorMessage);
    log.error(errorMessage);
  }
}

const validate = ajv.compile(SCHEMA);
const configValid = validate(config.get());

const isMenuBarMode = () => config.get(`WIDGET.MENU_BAR_MODE`) && (isMac || process.platform === `win32`);

const WINDOWS_TRAY_SLOTS = [`age`, `trend`, `value`];

// Windows Shell_NotifyIcon binds a tray GUID to the executable path.
// Derive deterministic path-scoped UUIDs so portable ZIP and NSIS installs
// do not collide while preserving per-install icon order across restarts.
const getTrayGuid = (slotKey) => {
  const bytes = crypto.createHash(`sha256`).update(`${process.execPath || `owlet`}:${slotKey}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString(`hex`);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
};

let tray = null;
let trays = null;
let trayWidget = null;
let trayRedrawListener = null;
let trayLoadListener = null;
let trayRenderSeq = 0;
let lastMenuBarTitle = ``;

const getTranslation = () => {
  const language = config.get(`LANGUAGE`) || `en`;
  const localePath = path.join(__dirname, `localization/locales/${language}.json`);

  try {
    return JSON.parse(readFileSync(localePath));
  } catch (error) {
    log.warn(`Failed to load "${language}" locale for menu bar: ${error}`);
    return JSON.parse(readFileSync(path.join(__dirname, `localization/locales/en.json`)));
  }
};

const destroyMenuBarTrays = () => {
  trayRenderSeq++;
  if (trayRedrawListener) {
    screen.removeListener(`display-metrics-changed`, trayRedrawListener);
    screen.removeListener(`display-added`, trayRedrawListener);
    screen.removeListener(`display-removed`, trayRedrawListener);
    trayRedrawListener = null;
  }
  if (trayLoadListener && trayWidget && trayWidget.mainWindow && !trayWidget.mainWindow.isDestroyed()) {
    const wc = trayWidget.mainWindow.webContents;
    if (wc && !wc.isDestroyed()) {
      wc.removeListener(`did-finish-load`, trayLoadListener);
    }
  }
  trayLoadListener = null;

  const allTrays = trays ? Object.values(trays) : (tray ? [tray] : []);
  for (const item of allTrays) {
    if (item && !item.isDestroyed()) {
      item.destroy();
    }
  }
  tray = null;
  trays = null;
  trayWidget = null;
};

const getTrayIconSize = (activeTrays) => {
  // Electron 27 converts the 1x bitmap directly to HICON on Windows;
  // higher-scale nativeImage representations do not select a different
  // tray bitmap. Render at the notification area's physical pixel size.
  let display = screen.getPrimaryDisplay();
  for (const item of activeTrays) {
    try {
      const bounds = item.getBounds();
      if (bounds.width > 0 && bounds.height > 0) {
        display = screen.getDisplayMatching(bounds);
        break;
      }
    } catch {
      // Hidden/overflow icons may not have bounds; keep the primary fallback.
    }
  }
  return Math.round(16 * display.scaleFactor);
};

const applyTrayTitle = async (title) => {
  lastMenuBarTitle = title || ``;
  if (isMac) {
    if (tray && !tray.isDestroyed()) {
      tray.setTitle(lastMenuBarTitle);
    }
    return;
  }

  if (!trays || !trayWidget) {
    return;
  }

  const activeTrays = Object.values(trays).filter((item) => item && !item.isDestroyed());
  if (activeTrays.length === 0) {
    return;
  }

  const esc = String.fromCharCode(27);
  const ansiPattern = new RegExp(`${esc}\\[[0-9;]*m`, `g`);
  const ansiCodePattern = new RegExp(`${esc}\\[(\\d+)m`);
  const plain = lastMenuBarTitle.replace(ansiPattern, ``).trim();
  const colorCode = (lastMenuBarTitle.match(ansiCodePattern) || [])[1];
  const tooltip = `Owlet${plain ? `: ${plain}` : ``}`;

  for (const item of activeTrays) {
    item.setToolTip(tooltip);
  }

  const seq = ++trayRenderSeq;
  try {
    if (!trayWidget.mainWindow || trayWidget.mainWindow.isDestroyed()) {
      return;
    }
    const webContents = trayWidget.mainWindow.webContents;
    if (!webContents || webContents.isDestroyed() || webContents.isLoading()) {
      return;
    }

    const iconSize = getTrayIconSize(activeTrays);
    const icons = await renderTrayIcons(webContents, plain, colorCode, iconSize);
    if (seq !== trayRenderSeq || !trays) {
      return;
    }
    for (const key of WINDOWS_TRAY_SLOTS) {
      const item = trays[key];
      if (item && !item.isDestroyed() && icons[key]) {
        item.setImage(icons[key]);
      }
    }
  } catch (error) {
    log.warn(`Failed to render Windows tray icons: ${error}`);
  }
};

const createMenuBarTray = (widget) => {
  destroyMenuBarTrays();

  const iconFile = isMac ? `menubarTemplate.png` : `32x32.png`;
  const icon = nativeImage.createFromPath(path.join(__dirname, `asset/icons/png/${iconFile}`));
  if (isMac) {
    icon.setTemplateImage(true);
  }

  const t = getTranslation().menubar;
  const showSettings = () => {
    widget.settingsWindow.center();
    widget.settingsWindow.show();
  };
  const contextMenu = Menu.buildFromTemplate([
    { label: t.settings, click: showSettings },
    {
      label: t.open_site,
      click: () => shell.openExternal(config.get(`NIGHTSCOUT.URL`)),
    },
    { type: `separator` },
    {
      label: t.quit,
      click: () => {
        destroyMenuBarTrays();
        app.exit();
      },
    },
  ]);

  trayWidget = widget;

  try {
    if (isMac) {
      tray = new Tray(icon);
      tray.setToolTip(`Owlet`);
      tray.setContextMenu(contextMenu);
      tray.on(`click`, showSettings);
    } else {
      trays = {};
      for (const key of WINDOWS_TRAY_SLOTS) {
        const item = new Tray(icon, getTrayGuid(key));
        trays[key] = item;
        item.setToolTip(`Owlet`);
        item.setContextMenu(contextMenu);
        item.on(`click`, showSettings);
      }
      tray = trays.value;

      trayRedrawListener = () => applyTrayTitle(lastMenuBarTitle);
      screen.on(`display-metrics-changed`, trayRedrawListener);
      screen.on(`display-added`, trayRedrawListener);
      screen.on(`display-removed`, trayRedrawListener);

      trayLoadListener = () => applyTrayTitle(lastMenuBarTitle);
      widget.mainWindow.webContents.on(`did-finish-load`, trayLoadListener);
    }
  } catch (error) {
    destroyMenuBarTrays();
    throw error;
  }

  applyTrayTitle(lastMenuBarTitle);

  widget.mainWindow.webContents.setBackgroundThrottling(false);
  widget.mainWindow.hide();
  log.info(`Menu bar mode enabled`);
};


const createWindow = () => {

  const widgetBounds = {
    width: 180,
    height: 80,
    x: config.get(`WIDGET.POSITION.x`),
    y: config.get(`WIDGET.POSITION.y`),
  };

  const mainWindow = new BrowserWindow({
    width: widgetBounds.width,
    height: widgetBounds.height,
    minWidth: widgetBounds.width,
    minHeight: widgetBounds.height,
    maxWidth: widgetBounds.width,
    maxHeight: widgetBounds.height,
    x: widgetBounds.x,
    y: widgetBounds.y,
    webPreferences: {
      preload: path.join(__dirname, `js/preload.js`)
    },
    alwaysOnTop: true,
    frame: false,
    skipTaskbar: true,
    transparent: true,
    resizable: false,
  });

  const settingsBounds = {
    width: 800,
    height: 530,
  };

  const getPosition = () => {
    const widgetLastPosition = config.get(`WIDGET.POSITION`);

    const x = widgetLastPosition.x - settingsBounds.width;
    const y = widgetLastPosition.y;

    return { x, y };
  };

  const settingsWindow = new BrowserWindow({
    width: settingsBounds.width,
    height: settingsBounds.height,
    minWidth: settingsBounds.width,
    minHeight: settingsBounds.height,
    maxWidth: settingsBounds.width,
    maxHeight: settingsBounds.height,
    x: getPosition().x,
    y: getPosition().y,
    webPreferences: {
      preload: path.join(__dirname, `js/preload.js`)
    },
    transparent: true,
    show: configValid ? false : true,
    ...(!isMenuBarMode() && { parent: mainWindow }),
    frame: false,
    resizable: false,
  });

  mainWindow.loadFile(`widget.html`);
  settingsWindow.loadFile(`settings.html`);

  settingsWindow.webContents.once(`ready-to-show`, () => {
    ipcMain.on(`check-validation`, () => {
      if (!configValid) {
        const errorPath = validate.errors[0].instancePath.substring(1).replaceAll(`/`, `.`);
        const errorReason = validate.errors[0].message;
        const errorMessage = `Config invalid on: ${errorPath}\nReason: ${errorReason}`;

        log.error(errorMessage.replaceAll(`\n`, ` `));
        log.error(`Schema reference: `, validate.errors[0]);

        if (!isFirstRun()) {
          alert(`error`, `Config invalid`, errorMessage, settingsWindow);
        }
      }
    });
  });

  mainWindow.on(`move`, () => {
    const { x, y } = mainWindow.getBounds();
    config.set(`WIDGET.POSITION`, { x, y });
    const childPosition = getPosition();
    settingsWindow.setPosition(childPosition.x, childPosition.y, false);
  });

  if (isLinux) {
    const linuxDependencies = {
      "wmctrl": `wmctrl`,
      "xdg-utils": `xdg-open`,
    };

    const checkDependencies = (() => {
      let missingCounter = 0;
      const missingDependencies = [];

      Object.entries(linuxDependencies).forEach(([package, command]) => {
        exec(`which ${command}`, (error) => {
          if (error) {
            log.error(`${package} is not installed on your system.`);
            missingDependencies.push(package);
          } else {
            log.info(`${package} is installed.`);
          }

          missingCounter++;

          if (missingCounter === Object.keys(linuxDependencies).length) {
            if (missingDependencies.length > 0) {
              const errorMessage = `Please install the following dependencies:\n - ${missingDependencies.join(`\n - `)}`;
              alert(`error`, `Missing dependencies`, errorMessage);
            }
          }
        });
      });
    });

    mainWindow.webContents.on(`ready-to-show`, () => {
      checkDependencies();
      exec(`wmctrl -r "${mainWindow.getTitle()}" -b add,skip_taskbar`, (error) => {
        if (error) {
          log.error(`Failed to execute wmctrl: ${error.message}`);
        }
      });
    });
  }

  mainWindow.webContents.on(`did-finish-load`, () => {
    requestToUpdate();
  });

  ipcMain.on(`open-site`, (evt, siteName) => {
    evt.preventDefault();
    let url = ``;

    switch (siteName) {
    case `nightscout`:
      url = config.get(`NIGHTSCOUT.URL`);
      break;
    case `poeditor`:
      url = `https://poeditor.com/join/project/PzcEMSOFc7`;
      break;
    default:
      break;
    }

    try {
      shell.openExternal(url);
      log.info(`Open site ${url} was triggered`);
    } catch (error) {
      log.error(`Requested site didn't open due to ${error}`);
    }

  });

  ipcMain.on(`show-settings`, (evt) => {
    evt.preventDefault();

    if (isMenuBarMode()) {
      settingsWindow.center();
    } else {
      settingsWindow.setBounds(getPosition());
    }
    settingsWindow.show();
  });

  ipcMain.on(`open-logfile`, () => {
    shell.openPath(app.getPath(`logs`));
  });

  settingsWindow.on(`close`, (evt) => {
    evt.preventDefault();
    settingsWindow.hide();
  });

  return { mainWindow, settingsWindow };

};

const singleInstance = app.requestSingleInstanceLock();
if (!singleInstance) {
  app.quit();
}

app.whenReady().then(() => {
  if (!isDev && isMac) {
    app.dock.hide();
  }


  const { session } = require(`electron`);

  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [`script-src 'self'`]
      }
    });
  });

  const widget = createWindow();
  log.info(`App was started successfully`);

  if (isMenuBarMode()) {
    try {
      createMenuBarTray(widget);
    } catch (error) {
      log.error(`Failed to create menu bar tray: ${error}`);
      alert(`error`, `Menu bar mode`, `Failed to enable menu bar mode. The desktop widget will be used instead.`);
    }
  }

  app.on(`activate`, () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });

  ipcMain.on(`log-message`, (evt, msg, level) => {
    evt.preventDefault();

    const prefix = `Renderer:`;
    switch (level) {
    case `info`:
      log.info(`${prefix} ${msg}`);
      break;
    case `warn`:
      log.warn(`${prefix} ${msg}`, `color: orange`);
      break;
    case `error`:
      log.error(`${prefix} ${msg}`, `color: red`);
      break;
    }
  });

  ipcMain.handle(`show-message-box`, async (evt, options) => {
    const result = await dialog.showMessageBox(BrowserWindow.getFocusedWindow(), options);
    return result.response;
  });

  ipcMain.handle(`show-message-box-sync`, async (evt, options) => {
    const result = await dialog.showMessageBoxSync(BrowserWindow.getFocusedWindow(), options);
    return result.response;
  });

  ipcMain.on(`close-window`, (evt) => {
    if (evt.sender.getTitle() === `Owlet`) {
      destroyMenuBarTrays();
      app.exit();
      log.info(`App was closed due to close-window event`);
    } else {
      widget.settingsWindow.hide();
    }
  });

  ipcMain.on(`restart`, () => {
    const args = process.argv.slice(1);
    const options = { args };
    if (process.env.APPIMAGE) {
      options.execPath = process.env.APPIMAGE;
      options.args.unshift(`--appimage-extract-and-run`);
    }
    destroyMenuBarTrays();
    app.relaunch(options);
    app.exit();
    log.info(`App was restarted due to renderer event`);
  });

  ipcMain.on(`menubar-title`, (_evt, title) => {
    applyTrayTitle(title);
  });

  ipcMain.handle(`get-settings`, async () => {
    return config.get();
  });

  ipcMain.handle(`get-version`, async () => {
    return app.getVersion();
  });

  ipcMain.handle(`get-platform`, async () => {
    return process.platform;
  });

  ipcMain.handle(`get-language`, async () => {

    const configLanguage = config.get(`LANGUAGE`);

    if (configLanguage) {
      return configLanguage;
    }

    const systemLanguages = app.getPreferredSystemLanguages();
    let systemLanguage = systemLanguages[0];

    const countryCodeRegex = /^[a-z]{2}-[A-Z]{2}$/;
    if (countryCodeRegex.test(systemLanguage)) {
      systemLanguage = systemLanguage.split(`-`)[0];
    }

    return systemLanguage;
  });

  ipcMain.on(`set-language`, (evt, language) => {
    evt.preventDefault();

    try {
      config.set(`LANGUAGE`, language);
    } catch (error) {
      log.error(error, language);
    }
  });

  ipcMain.handle(`get-translate`, async (evt, language) => {

    const translation = JSON.parse(readFileSync(path.join(__dirname, `localization/locales/${language}.json`)));
    return translation;
  });

  ipcMain.on(`set-settings`, (evt, data) => {
    evt.preventDefault();

    try {
      const { x, y } = widget.mainWindow.getBounds();
      config.set(`WIDGET.POSITION`, { x, y });

      config.set(`NIGHTSCOUT.URL`, data[`nightscout-url`]);
      config.set(`NIGHTSCOUT.TOKEN`, data[`nightscout-token`]);
      config.set(`NIGHTSCOUT.INTERVAL`, parseInt(data[`nightscout-interval`], 10));
      config.set(`WIDGET.AGE_LIMIT`, parseInt(data[`age-limit`], 10));
      config.set(`WIDGET.SHOW_AGE`, data[`show-age`]);
      config.set(`WIDGET.UNITS_IN_MMOL`, data[`units-in-mmol`]);
      config.set(`WIDGET.CALC_TREND`, data[`calc-trend`]);
      config.set(`WIDGET.MENU_BAR_MODE`, data[`menu-bar-mode`]);
      config.set(`BG.HIGH`, parseFloat(data[`bg-high`]));
      config.set(`BG.LOW`, parseFloat(data[`bg-low`]));
      config.set(`BG.TARGET.TOP`, parseFloat(data[`bg-target-top`]));
      config.set(`BG.TARGET.BOTTOM`, parseFloat(data[`bg-target-bottom`]));

      log.info(`Config was updated successfully`);
    } catch (error) {
      log.error(error, data);
    }

  });

  ipcMain.on(`test-age-visibility`, (_evt, show) => {
    widget.mainWindow.webContents.send(`set-age-visibility`, show);
  });

  ipcMain.on(`test-units`, (_evt, isMMOL) => {
    config.set(`WIDGET.UNITS_IN_MMOL`, isMMOL);
    widget.mainWindow.webContents.send(`set-units`, isMMOL);
    widget.settingsWindow.webContents.send(`set-units`, isMMOL);
  });

  ipcMain.on(`test-calc-trend`, (_evt, calcTrend, isMMOL) => {
    config.set(`WIDGET.CALC_TREND`, calcTrend);
    widget.mainWindow.webContents.send(`set-calc-trend`, calcTrend, isMMOL);
  });

});

if (isMac) {
  powerMonitor.on(`unlock-screen`, () => {
    if (isMenuBarMode()) {
      return;
    }

    if (app.isHidden()) {
      app.show();
      log.info(`App is shown after unlock-screen event`);
    } else if (!app.isHidden()) {
      log.silly(`Duplicated powerMonitor event handler called by 'unlock-screen' event`);
    }
  });

  powerMonitor.on(`resume`, () => {
    if (isMenuBarMode()) {
      return;
    }

    if (app.isHidden()) {
      app.show();
      log.info(`App is shown after resume event`);
    } else if (!app.isHidden()) {
      log.silly(`Duplicated powerMonitor event handler called by 'resume' event`);
    } else {
      app.relaunch();
      app.exit();
      log.info(`App was restarted after resume from sleep`);
    }
  });

  nativeTheme.on(`updated`, () => {
    if (isMenuBarMode()) {
      return;
    }

    if (app.isHidden()) {
      app.show();
      log.info(`App is shown after theme change event`);
    } else if (!app.isHidden()) {
      log.silly(`Duplicated nativeTheme event handler called by 'updated' event`);
    } else {
      app.relaunch();
      app.exit();
      log.info(`App was restarted due to theme change`);
    }
  });
}

app.on(`before-quit`, () => {
  destroyMenuBarTrays();
});

app.on(`window-all-closed`, () => {
  app.quit();
});
