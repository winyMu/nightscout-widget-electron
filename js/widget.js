"use strict";

import { getData } from "./backend.js";
import { prepareData, alert, convertUnitsFor } from "./util.js";

const CONNECTION_RETRY_LIMIT = 5;
const DATA_AGE_SHOW_LIMIT = 999;
const CONFIG = await window.electronAPI.getSettings();

const log = window.electronAPI.logger;

const RenderParams = {
  calc_trend: CONFIG.WIDGET.CALC_TREND,
  units_in_mmol: CONFIG.WIDGET.UNITS_IN_MMOL,
};

const Fields = {
  sgv: document.querySelector(`.sgv`),
  last: document.querySelector(`.sgv__last`),
  delta: document.querySelector(`.sgv__delta`),
  trend: document.querySelector(`.sgv__trend`),
  age: document.querySelector(`.sgv__age`),
  ageValue: document.querySelector(`.sgv__age-value`),
};

const flickerFields = document.querySelectorAll(`.sgv--flicker`);

const Buttons = {
  close: document.querySelector(`#button-close`),
  settings: document.querySelector(`#button-settings`),
  browse: document.querySelector(`#button-browse`),
};

const ModMap = {
  critical: `sgv__last--critical`,
  warning: `sgv__last--warning`,
  ok: `sgv__last--ok`,
  default: `sgv__last--`,
};

const MenuBarColors = {
  [ModMap.critical]: `\x1b[31m`,
  [ModMap.warning]: `\x1b[33m`,
  [ModMap.ok]: `\x1b[32m`,
  [ModMap.default]: `\x1b[90m`,
  frozen: `\x1b[96m`,
};

Buttons.close.addEventListener(`click`, () => {
  window.electronAPI.closeWindow();
});

Buttons.settings.addEventListener(`click`, () => {
  window.electronAPI.showSettings();
});

Buttons.browse.addEventListener(`pointerdown`, () => {
  Fields.last.classList.toggle(`sgv__last--accented`);

  log.info(`Open nightscout site was triggered`);
  window.electronAPI.openSite(`nightscout`);
});

Buttons.browse.addEventListener(`pointerup`, () => {
  Fields.last.classList.toggle(`sgv__last--accented`);
});

Fields.last.addEventListener(`mouseup`, (evt) => {
  evt.target.classList.toggle(`sgv__last--accented`, false);
});

const updateMenuBarTitle = (data, classMod, isFrozen) => {
  if (!CONFIG.WIDGET.MENU_BAR_MODE) {
    return;
  }

  const trend = data.directionChar || ``;
  const shownAge = Math.min(data.age, DATA_AGE_SHOW_LIMIT);
  const frozenMark = isFrozen ? ` ❄` : ``;
  const title = `${data.last}${trend ? ` ${trend}` : ``}${frozenMark} ${shownAge}m`;
  const color = isFrozen ? MenuBarColors.frozen : MenuBarColors[classMod];
  window.electronAPI.setMenuBarTitle(`${color}${title}\x1b[0m`);
};

const render = (data) => {
  Fields.last.textContent = data.last;
  Fields.delta.textContent = data.delta;
  Fields.trend.innerHTML = data.direction;
  Fields.ageValue.textContent = data.age;

  if (CONFIG.WIDGET.SHOW_AGE) {
    Fields.age.style.display = `block`;
  }

  if (!Fields.last.className.includes(ModMap.default)) {
    Fields.last.classList.add(ModMap.default);
  }

  if (data.age.toString().length > DATA_AGE_SHOW_LIMIT.toString().length) {
    Fields.ageValue.textContent = `${DATA_AGE_SHOW_LIMIT}`;
  }

  const isFrozen = CONFIG.WIDGET.AGE_LIMIT !== 0 && data.age > CONFIG.WIDGET.AGE_LIMIT;

  let classMod = ModMap.default;
  if (isFrozen) {
    Fields.sgv.classList.add(`sgv--frozen`);
  } else {
    if (Fields.sgv.classList.contains(`sgv--frozen`)) {
      Fields.sgv.classList.remove(`sgv--frozen`);
    }

    const lastResult = parseFloat(data.last);

    if (lastResult >= CONFIG.BG.HIGH || lastResult <= CONFIG.BG.LOW) {
      classMod = ModMap.critical;
    } else if (
      lastResult >= CONFIG.BG.TARGET.TOP ||
      lastResult <= CONFIG.BG.TARGET.BOTTOM
    ) {
      classMod = ModMap.warning;
    } else {
      classMod = ModMap.ok;
    }
  }

  Fields.last.className = Fields.last.className.replace(
    /sgv__last--\S*/,
    classMod,
  );

  updateMenuBarTitle(data, classMod, isFrozen);
};

window.electronAPI.setAgeVisibility((_evt, show) => {
  if (show) {
    Fields.age.style.display = `block`;
  } else {
    Fields.age.style.display = `none`;
  }
});

let isAlertShown = false;
let retry = 0;
let lastRawData = null;

const onSuccess = (result) => {
  retry = 0;
  isAlertShown = false;
  lastRawData = result;

  flickerFields.forEach((element) => {
    element.classList.remove(`sgv--flicker`);
  });

  render(prepareData(result, RenderParams));
};

const onError = (errorMessage) => {
  const msg = `${errorMessage} - was encountered over than ${retry++} times`;

  if (retry > CONNECTION_RETRY_LIMIT && !isAlertShown) {
    log.error(msg);
    Fields.sgv.classList.add(`sgv--frozen`);
    Fields.last.className = Fields.last.className.replace(
      /sgv__last--.*/,
      ModMap.default,
    );
    window.electronAPI.setMenuBarTitle(`${MenuBarColors[ModMap.default]}--\x1b[0m`);
    alert(`error`, `Connection error`, msg);
    isAlertShown = true;
  }
};

window.electronAPI.setUnits((_evt, isMMOL) => {
  log.info(`Test of displaying units in mmol/l: ${isMMOL} from mainWindow`);

  convertUnitsFor(CONFIG.BG, isMMOL);

  const onSuccessSwitch = (result) => {
    render(prepareData(result, { units_in_mmol: isMMOL }));
  };

  getData(onSuccessSwitch, onError);
});

window.electronAPI.setCalcTrend((_evt, calcTrend, isMMOL) => {
  log.info(`Test trend calculation: ${calcTrend}`);

  const onSuccessSwitch = (result) => {
    render(prepareData(result, { units_in_mmol: isMMOL, calc_trend: calcTrend }));
  };

  getData(onSuccessSwitch, onError);
});

document.addEventListener(`visibilitychange`, () => {
  if (document.visibilityState === `visible`) {
    getData(onSuccess, onError);
    log.info(`Get data due to visibility change`);
  }
});

setInterval(() => {
  getData(onSuccess, onError);
}, CONFIG.NIGHTSCOUT.INTERVAL * 1000);

// Keep the "N min" readout and frozen state fresh even when a request fails.
// prepareData recomputes age from the current clock using the last good sample.
setInterval(() => {
  if (!CONFIG.WIDGET.MENU_BAR_MODE || !lastRawData) {
    return;
  }
  render(prepareData(lastRawData, RenderParams));
}, 15000);

getData(onSuccess, onError);
