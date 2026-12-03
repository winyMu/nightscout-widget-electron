"use strict";

const { nativeImage } = require(`electron`);

const ICON_SIZE = 16;

const TREND_ALIASES = {
  [`⇈`]: `↑`,
  [`⤊`]: `↑`,
  [`⇊`]: `↓`,
  [`⤋`]: `↓`,
  [`⇕`]: `-`,
  [`⇼`]: `-`,
};

const COLORS = {
  [`31`]: `#E53935`,
  [`33`]: `#F9A825`,
  [`32`]: `#2E7D32`,
  [`90`]: `#9E9E9E`,
  [`96`]: `#0EB5ED`,
  default: `#9E9E9E`,
};

const getIconColor = (colorCode) => COLORS[colorCode] || COLORS.default;

const parseTitle = (title) => {
  const tokens = String(title || `--`).trim().split(/\s+/).filter(Boolean);
  let value = tokens.shift() || `--`;
  let trend = ``;
  let age = ``;
  let frozen = false;

  for (const token of tokens) {
    if (token === `❄`) {
      frozen = true;
      continue;
    }
    if (/^-?\d+m$/.test(token)) {
      age = token.startsWith(`-`) ? `0m` : token;
    } else if (!trend) {
      trend = token;
    }
  }

  const attached = value.match(/^([0-9.]+)([^0-9.]+)$/);
  if (attached) {
    value = attached[1];
    trend = trend || attached[2];
  }

  return { value, trend, age, frozen };
};

const normalizeTrend = (trend) => {
  const first = [...String(trend || ``)][0];
  if (!first) {
    return `-`;
  }
  return TREND_ALIASES[first] || first;
};

const getSlotTexts = (title) => {
  const { value, trend, age, frozen } = parseTitle(title);
  return {
    value: value || `--`,
    trend: frozen ? `❄` : normalizeTrend(trend),
    age: age || `--`,
  };
};

const buildCanvasRenderScript = (slots, color, size = ICON_SIZE) => {
  const payload = JSON.stringify({ slots, color, size });
  return `(() => {
    const { slots, color, size } = ${payload};
    const fontFamily = '"Bahnschrift Condensed", "Arial Narrow", "Segoe UI Variable", "Segoe UI", -apple-system, BlinkMacSystemFont, Arial, sans-serif';
    const makeCanvas = () => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      return canvas;
    };

    const drawTextSlot = (text, targetHeightRatio, minScaleX) => {
      const canvas = makeCanvas();
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = color;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';

      const maxWidth = size;
      const targetHeight = size * targetHeightRatio;
      const minFont = Math.max(6, size * 0.45);
      let fontSize = size * 1.18;
      ctx.font = '700 ' + fontSize + 'px ' + fontFamily;

      // Fit vertical cap-height using a reference digit ('8') so short
      // punctuation such as '--' or '-' does not get blown up into a block.
      const refMetrics = ctx.measureText('8');
      const measuredHeight = (refMetrics.actualBoundingBoxAscent || 0) + (refMetrics.actualBoundingBoxDescent || 0);
      if (measuredHeight > 0) {
        fontSize = fontSize * (targetHeight / measuredHeight);
        ctx.font = '700 ' + fontSize + 'px ' + fontFamily;
      }
      let metrics = ctx.measureText(text);

      // Condense horizontally down to minScaleX before reducing height for very wide values.
      let scaleX = 1;
      if (metrics.width > maxWidth) {
        const neededScale = maxWidth / metrics.width;
        if (neededScale >= minScaleX) {
          scaleX = neededScale;
        } else {
          scaleX = minScaleX;
          while (ctx.measureText(text).width * scaleX > maxWidth && fontSize > minFont) {
            fontSize = Math.max(minFont, fontSize - 0.5);
            ctx.font = '700 ' + fontSize + 'px ' + fontFamily;
          }
          metrics = ctx.measureText(text);
          if (metrics.width * scaleX > maxWidth) {
            scaleX = maxWidth / metrics.width;
          }
        }
      }

      const ascent = metrics.actualBoundingBoxAscent;
      const descent = metrics.actualBoundingBoxDescent;
      let y = size / 2;
      if (typeof ascent === 'number' && typeof descent === 'number' && (ascent + descent) > 0) {
        y = size / 2 + (ascent - descent) / 2;
      } else {
        ctx.textBaseline = 'middle';
      }

      ctx.save();
      ctx.translate(size / 2, y);
      ctx.scale(scaleX, 1);
      ctx.fillText(text, 0, 0);
      ctx.restore();
      return canvas.toDataURL('image/png');
    };

    const drawSnowflakeSlot = () => {
      const canvas = makeCanvas();
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.translate(size / 2, size / 2);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.25, size * 0.085);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const arm = size * 0.39;
      const branchPos = arm * 0.56;
      const branchLen = arm * 0.32;
      for (let i = 0; i < 6; i++) {
        ctx.save();
        ctx.rotate((i * Math.PI) / 3);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -arm);
        ctx.moveTo(-branchLen * 0.72, -branchPos - branchLen * 0.72);
        ctx.lineTo(0, -branchPos);
        ctx.lineTo(branchLen * 0.72, -branchPos - branchLen * 0.72);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();
      return canvas.toDataURL('image/png');
    };

    const drawTrendSlot = (symbol) => {
      if (symbol === '❄') {
        return drawSnowflakeSlot();
      }
      const angles = { '→': 0, '↘': Math.PI / 4, '↓': Math.PI / 2, '↑': -Math.PI / 2, '↗': -Math.PI / 4 };
      if (!(symbol in angles)) {
        return drawTextSlot(symbol, 0.84, 0.65);
      }

      const canvas = makeCanvas();
      const ctx = canvas.getContext('2d');
      ctx.clearRect(0, 0, size, size);
      ctx.save();
      ctx.translate(size / 2, size / 2);
      ctx.rotate(angles[symbol]);
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.75, size * 0.125);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';

      const half = size * 0.35;
      const head = size * 0.21;
      ctx.beginPath();
      ctx.moveTo(-half, 0);
      ctx.lineTo(half, 0);
      ctx.moveTo(half - head, -head);
      ctx.lineTo(half, 0);
      ctx.lineTo(half - head, head);
      ctx.stroke();
      ctx.restore();
      return canvas.toDataURL('image/png');
    };

    return {
      value: drawTextSlot(slots.value, 0.86, 0.62),
      trend: drawTrendSlot(slots.trend),
      age: drawTextSlot(slots.age, 0.78, 0.62),
    };
  })()`;
};

const renderTrayIcons = async (webContents, title, colorCode, size = ICON_SIZE) => {
  const slots = getSlotTexts(title);
  const color = getIconColor(colorCode);
  const script = buildCanvasRenderScript(slots, color, size);
  const dataUrls = await webContents.executeJavaScript(script, true);
  return {
    value: nativeImage.createFromDataURL(dataUrls.value),
    trend: nativeImage.createFromDataURL(dataUrls.trend),
    age: nativeImage.createFromDataURL(dataUrls.age),
  };
};

module.exports = {
  ICON_SIZE,
  parseTitle,
  getIconColor,
  getSlotTexts,
  buildCanvasRenderScript,
  renderTrayIcons,
};
