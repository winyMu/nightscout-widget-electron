"use strict";

const zlib = require(`zlib`);
const { nativeImage } = require(`electron`);

const ICON_SIZE = 32;
const LINE_GAP = 2;

const GLYPHS = {
  [`0`]: [`111`, `101`, `101`, `101`, `111`],
  [`1`]: [`010`, `110`, `010`, `010`, `111`],
  [`2`]: [`111`, `001`, `111`, `100`, `111`],
  [`3`]: [`111`, `001`, `111`, `001`, `111`],
  [`4`]: [`101`, `101`, `111`, `001`, `001`],
  [`5`]: [`111`, `100`, `111`, `001`, `111`],
  [`6`]: [`111`, `100`, `111`, `101`, `111`],
  [`7`]: [`111`, `001`, `010`, `010`, `010`],
  [`8`]: [`111`, `101`, `111`, `101`, `111`],
  [`9`]: [`111`, `101`, `111`, `001`, `111`],
  [`.`]: [`0`, `0`, `0`, `0`, `1`],
  [`-`]: [`000`, `000`, `111`, `000`, `000`],
  [`m`]: [`00000`, `11110`, `10101`, `10101`, `10101`],
  [` `]: [`000`, `000`, `000`, `000`, `000`],
  [`↑`]: [`00100`, `01110`, `11111`, `00100`, `00100`],
  [`↓`]: [`00100`, `00100`, `11111`, `01110`, `00100`],
  [`→`]: [`00000`, `01000`, `11110`, `11110`, `01000`],
  [`↗`]: [`00001`, `00011`, `00110`, `11100`, `10000`],
  [`↘`]: [`10000`, `01100`, `00110`, `00011`, `00001`],
  [`❄`]: [`101`, `010`, `111`, `010`, `101`],
};

const TREND_ALIASES = {
  [`⇈`]: `↑`,
  [`⤊`]: `↑`,
  [`⇊`]: `↓`,
  [`⤋`]: `↓`,
  [`⇕`]: `-`,
  [`⇼`]: `-`,
};

const COLORS = {
  [`31`]: [229, 57, 53],
  [`33`]: [249, 168, 37],
  [`32`]: [46, 125, 50],
  [`90`]: [158, 158, 158],
  [`96`]: [14, 181, 237],
  default: [255, 255, 255],
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

const crc32 = (buffer) => {
  let crc = 0xFFFFFFFF;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
};

const chunk = (tag, data) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(tag, `ascii`), data]);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, checksum]);
};

const buildPng = (pixels) => {
  const stride = ICON_SIZE * 4;
  const raw = Buffer.alloc(ICON_SIZE * (stride + 1));
  for (let y = 0; y < ICON_SIZE; y++) {
    const offset = y * (stride + 1);
    raw[offset] = 0;
    pixels.copy(raw, offset + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(ICON_SIZE, 0);
  ihdr.writeUInt32BE(ICON_SIZE, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk(`IHDR`, ihdr),
    chunk(`IDAT`, zlib.deflateSync(raw, { level: 9 })),
    chunk(`IEND`, Buffer.alloc(0)),
  ]);
};

const parseTitle = (title) => {
  const tokens = String(title || `--`).trim().split(/\s+/).filter(Boolean);
  let value = tokens.shift() || `--`;
  let trend = ``;
  let age = ``;
  let frozen = false;

  for (const token of tokens) {
    if (token === `❄`) {
      frozen = true;
    } else if (/^\d+m$/.test(token)) {
      age = token;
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

const sanitize = (text) => {
  return [...text]
    .map((char) => TREND_ALIASES[char] || char)
    .filter((char) => char in GLYPHS)
    .join(``);
};

const textWidth = (text, scale, spacing = 0) => {
  const chars = [...text];
  return chars.reduce((width, char) => width + GLYPHS[char][0].length * scale, 0)
    + Math.max(0, chars.length - 1) * spacing;
};

const fitScale = (text, scales) => {
  for (const scale of scales) {
    if (textWidth(text, scale) <= ICON_SIZE) {
      return scale;
    }
  }
  return scales[scales.length - 1];
};

const drawLine = (pixels, text, scale, startY, color, spacing = 0) => {
  if (!text) {
    return 0;
  }

  const glyphHeight = 5 * scale;
  const totalWidth = textWidth(text, scale, spacing);
  let charX = Math.max(0, Math.floor((ICON_SIZE - totalWidth) / 2));
  const [r, g, b] = color;

  for (const char of text) {
    const glyph = GLYPHS[char];

    for (let row = 0; row < glyph.length; row++) {
      for (let col = 0; col < glyph[row].length; col++) {
        if (glyph[row][col] !== `1`) {
          continue;
        }

        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const x = charX + col * scale + dx;
            const y = startY + row * scale + dy;
            if (x >= ICON_SIZE || y >= ICON_SIZE) {
              continue;
            }

            const offset = (y * ICON_SIZE + x) * 4;
            pixels[offset] = r;
            pixels[offset + 1] = g;
            pixels[offset + 2] = b;
            pixels[offset + 3] = 255;
          }
        }
      }
    }

    charX += glyph[0].length * scale + spacing;
  }

  return glyphHeight;
};

const renderValueIcon = (title, colorCode) => {
  const { value, trend, age, frozen } = parseTitle(title);
  const valueText = sanitize(value) || `-`;
  const valueScale = fitScale(valueText, [4, 3, 2]);

  const SUB_SPACING = 2;
  const snowflake = frozen ? `❄` : ``;
  const fitsLine = (text, scale) => textWidth(text, scale, SUB_SPACING) <= ICON_SIZE;
  let subText = sanitize(`${trend}${age}${snowflake}`);
  if (!fitsLine(subText, 2)) {
    subText = sanitize(`${trend}${age}`);
  }
  if (!fitsLine(subText, 2)) {
    subText = sanitize(`${age}`);
  }
  const subScale = subText ? [3, 2, 1].find((scale) => fitsLine(subText, scale)) || 1 : 0;

  const valueHeight = 5 * valueScale;
  const subHeight = subText ? 5 * subScale : 0;
  const totalHeight = valueHeight + (subText ? LINE_GAP + subHeight : 0);
  const startY = Math.max(0, Math.floor((ICON_SIZE - totalHeight) / 2));

  const color = COLORS[colorCode] || COLORS.default;
  const pixels = Buffer.alloc(ICON_SIZE * ICON_SIZE * 4);

  drawLine(pixels, valueText, valueScale, startY, color);
  if (subText) {
    drawLine(pixels, subText, subScale, startY + valueHeight + LINE_GAP, color, SUB_SPACING);
  }

  return nativeImage.createFromBuffer(buildPng(pixels));
};

module.exports = { renderValueIcon };
