const crypto = require(`crypto`);
const fs = require(`fs`);
const path = require(`path`);
const vm = require(`vm`);

const createDeferred = () => {
  let resolve = null;
  let reject = null;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

const loadMain = ({
  platform = `win32`,
  scaleFactor = 1,
  bounds = { width: 0, height: 0 },
  trayScale = scaleFactor,
  renderTrayIcons = jest.fn(async (wc, plain, colorCode, size) => ({
    value: `value:${plain}:${colorCode}:${size}`,
    trend: `trend:${plain}:${colorCode}:${size}`,
    age: `age:${plain}:${colorCode}:${size}`,
  })),
  isLoading = false,
} = {}) => {
  const createdTrays = [];
  class MockTray {
    constructor(image, guid) {
      this.initialImage = image;
      this.guid = guid;
      this.destroyed = false;
      this.setImage = jest.fn();
      this.setToolTip = jest.fn();
      this.setTitle = jest.fn();
      this.setContextMenu = jest.fn();
      this.on = jest.fn();
      this.getBounds = jest.fn(() => bounds);
      this.isDestroyed = jest.fn(() => this.destroyed);
      this.destroy = jest.fn(() => {
        this.destroyed = true;
      });
      createdTrays.push(this);
    }
  }

  const screenListeners = {};
  const screen = {
    getPrimaryDisplay: jest.fn(() => ({ scaleFactor })),
    getDisplayMatching: jest.fn(() => ({ scaleFactor: trayScale })),
    on: jest.fn((event, cb) => {
      screenListeners[event] = cb;
    }),
    removeListener: jest.fn((event, cb) => {
      if (screenListeners[event] === cb) {
        delete screenListeners[event];
      }
    }),
  };

  const appListeners = {};
  const electron = {
    app: {
      requestSingleInstanceLock: () => true,
      whenReady: () => ({ then: () => { } }),
      on: jest.fn((event, cb) => {
        appListeners[event] = cb;
      }),
      exit: jest.fn(),
      quit: jest.fn(),
    },
    Tray: MockTray,
    Menu: {
      buildFromTemplate: jest.fn((template) => ({ template })),
    },
    nativeImage: {
      createFromPath: jest.fn((p) => ({
        path: p,
        setTemplateImage: jest.fn(),
      })),
    },
    screen,
    nativeTheme: { on: () => { } },
    powerMonitor: { on: () => { } },
    shell: { openExternal: jest.fn() },
    dialog: { showMessageBox: jest.fn() },
    BrowserWindow: class { },
    ipcMain: { on: jest.fn(), handle: jest.fn() },
  };

  const webContentsListeners = {};
  const widget = {
    mainWindow: {
      isDestroyed: jest.fn(() => false),
      webContents: {
        setBackgroundThrottling: jest.fn(),
        isLoading: jest.fn(() => isLoading),
        isDestroyed: jest.fn(() => false),
        on: jest.fn((event, cb) => {
          webContentsListeners[event] = cb;
        }),
        removeListener: jest.fn((event, cb) => {
          if (webContentsListeners[event] === cb) {
            delete webContentsListeners[event];
          }
        }),
      },
      hide: jest.fn(),
    },
    settingsWindow: {
      center: jest.fn(),
      show: jest.fn(),
    },
  };

  const dependencies = {
    electron,
    crypto,
    path,
    fs: {
      readFileSync: () => JSON.stringify({
        menubar: {
          settings: `Settings`,
          open_site: `Open Nightscout`,
          quit: `Quit`,
        },
      }),
    },
    child_process: {},
    [`electron-store`]: class {
      get(key) {
        if (key === `LANGUAGE`) {
          return `en`;
        }
        return true;
      }
      has() {
        return false;
      }
    },
    ajv: class {
      compile() {
        return () => true;
      }
    },
    [`./js/logger`]: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
    [`./js/auto-update`]: () => { },
    [`./js/tray-icon`]: { renderTrayIcons },
  };

  const context = vm.createContext({
    require: (name) => dependencies[name],
    process: { platform, execPath: `C:\\Owlet\\Owlet.exe`, env: {} },
    Buffer,
    __dirname: path.join(__dirname, `..`),
    testWidget: widget,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, `../main.js`), `utf8`), context);
  vm.runInContext(`createMenuBarTray(testWidget);`, context);

  return {
    createdTrays,
    renderTrayIcons,
    screen,
    screenListeners,
    appListeners,
    webContentsListeners,
    widget,
    context,
  };
};

describe(`multi-tray integration`, () => {
  test(`creates three independent Windows trays with context menus and click handlers`, async () => {
    const { createdTrays } = loadMain({ platform: `win32`, scaleFactor: 1 });

    expect(createdTrays).toHaveLength(3);
    const guids = new Set(createdTrays.map((t) => t.guid));
    expect(guids.size).toBe(3);

    for (const item of createdTrays) {
      expect(item.setContextMenu).toHaveBeenCalledTimes(1);
      expect(item.on).toHaveBeenCalledWith(`click`, expect.any(Function));
    }
  });

  test.each([
    [1, 16],
    [1.25, 20],
    [1.5, 24],
    [2, 32],
  ])(`renders three slot images at scale %s (%spx) and updates every tray`, async (scale, size) => {
    const { createdTrays, renderTrayIcons, widget, context } = loadMain({
      platform: `win32`,
      scaleFactor: scale,
    });
    renderTrayIcons.mockClear();
    createdTrays.forEach((t) => {
      t.setImage.mockClear();
      t.setToolTip.mockClear();
    });

    await vm.runInContext(`applyTrayTitle("\\x1b[33m4.4 → 3m\\x1b[0m")`, context);

    expect(renderTrayIcons).toHaveBeenCalledWith(
      widget.mainWindow.webContents,
      `4.4 → 3m`,
      `33`,
      size
    );

    const images = createdTrays.map((t) => t.setImage.mock.calls[0][0]);
    expect(images).toEqual(
      expect.arrayContaining([
        `value:4.4 → 3m:33:${size}`,
        `trend:4.4 → 3m:33:${size}`,
        `age:4.4 → 3m:33:${size}`,
      ])
    );
    for (const item of createdTrays) {
      expect(item.setToolTip).toHaveBeenCalledWith(`Owlet: 4.4 → 3m`);
    }
  });

  test(`ignores stale async render results when a newer title completes first`, async () => {
    const first = createDeferred();
    const second = createDeferred();
    const renderTrayIcons = jest.fn()
      .mockReturnValueOnce(Promise.resolve({ value: `init-v`, trend: `init-t`, age: `init-a` }))
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const { createdTrays, context } = loadMain({ platform: `win32`, renderTrayIcons });
    createdTrays.forEach((t) => t.setImage.mockClear());

    const p1 = vm.runInContext(`applyTrayTitle("\\x1b[33m4.4 → 1m\\x1b[0m")`, context);
    const p2 = vm.runInContext(`applyTrayTitle("\\x1b[32m5.6 ↑ 2m\\x1b[0m")`, context);

    second.resolve({ value: `new-v`, trend: `new-t`, age: `new-a` });
    await p2;

    first.resolve({ value: `old-v`, trend: `old-t`, age: `old-a` });
    await p1;

    const lastImages = createdTrays.map((t) => t.setImage.mock.calls.at(-1)[0]);
    expect(lastImages).toEqual(expect.arrayContaining([`new-v`, `new-t`, `new-a`]));
    expect(lastImages).not.toContain(`old-v`);
  });

  test(`redraws on display-metrics-changed and uses the tray display scale`, async () => {
    const bounds = { x: 2100, y: 980, width: 16, height: 16 };
    const { renderTrayIcons, screen, screenListeners, context } = loadMain({
      platform: `win32`,
      scaleFactor: 1,
      bounds,
      trayScale: 2,
    });

    await vm.runInContext(`applyTrayTitle("\\x1b[33m4.4 → 2m\\x1b[0m")`, context);
    renderTrayIcons.mockClear();

    await screenListeners[`display-metrics-changed`]();

    expect(screen.getDisplayMatching).toHaveBeenCalledWith(bounds);
    expect(renderTrayIcons).toHaveBeenCalledWith(
      expect.anything(),
      `4.4 → 2m`,
      `33`,
      32
    );
  });

  test(`destroys all Windows trays and removes screen and load listeners on cleanup`, () => {
    const { createdTrays, screen, widget, context } = loadMain({ platform: `win32` });

    vm.runInContext(`destroyMenuBarTrays();`, context);

    for (const item of createdTrays) {
      expect(item.destroy).toHaveBeenCalledTimes(1);
    }
    expect(screen.removeListener).toHaveBeenCalledWith(`display-metrics-changed`, expect.any(Function));
    expect(screen.removeListener).toHaveBeenCalledWith(`display-added`, expect.any(Function));
    expect(screen.removeListener).toHaveBeenCalledWith(`display-removed`, expect.any(Function));
    expect(widget.mainWindow.webContents.removeListener).toHaveBeenCalledWith(`did-finish-load`, expect.any(Function));
  });

  test(`handles destroyed mainWindow without rejecting`, async () => {
    const { widget, renderTrayIcons, context } = loadMain({ platform: `win32` });
    renderTrayIcons.mockClear();
    widget.mainWindow.isDestroyed.mockReturnValue(true);

    await expect(vm.runInContext(`applyTrayTitle("\\x1b[33m4.4 → 3m\\x1b[0m")`, context)).resolves.toBeUndefined();
    expect(renderTrayIcons).not.toHaveBeenCalled();
  });

  test(`leaves the macOS single-tray text-title path unchanged`, async () => {
    const { createdTrays, renderTrayIcons, context } = loadMain({
      platform: `darwin`,
      scaleFactor: 2,
    });

    await vm.runInContext(`applyTrayTitle("\\x1b[33m4.4 → 2m\\x1b[0m")`, context);

    expect(createdTrays).toHaveLength(1);
    expect(renderTrayIcons).not.toHaveBeenCalled();
    expect(createdTrays[0].setImage).not.toHaveBeenCalled();
    expect(createdTrays[0].setTitle).toHaveBeenCalledWith(`\x1b[33m4.4 → 2m\x1b[0m`);
  });
});
