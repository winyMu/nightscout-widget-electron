"use strict";

const zlib = require(`zlib`);
const { nativeImage } = require(`electron`);

const ICON_SIZE = 32;

// Compact 3x5 pixel font. Glyph widths vary so the value can stay as large as possible.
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
  [`m`]: [`000`, `111`, `101`, `101`, `101`],
  [`↑`]: [`010`, `111`, `010`, `010`, `010`],
  [`↓`]: [`010`, `010`, `010`, `111`, `010`],
  [`→`]: [`000`, `010`, `111`, `010`, `000`],
  [`↗`]: [`001`, `011`, `110`, `010`, `010`],
  [`↘`]: [`100`, `110`, `011`, `010`, `010`],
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

  for (const token of tokens) {
    if (token === `❄`) {
      continue;
    }
    if (/^\d+m$/.test(token)) {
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

  return { value, trend, age };
};

const sanitize = (text) => {
  return [...text]
    .map((char) => TREND_ALIASES[char] || char)
    .filter((char) => char in GLYPHS)
    .join(``);
};

const columnsOf = (text, scale) => {
  return [...text].reduce((width, char) => width + GLYPHS[char][0].length * scale, 0);
};

const SEG_GAP = 2;

const layoutWidth = (segments) => {
  return segments.reduce((width, seg) => width + columnsOf(seg.text, seg.scale), 0)
    + Math.max(0, segments.length - 1) * SEG_GAP;
};

const drawLine = (pixels, segments, color) => {
  const [r, g, b] = color;
  const totalWidth = layoutWidth(segments);
  let charX = Math.max(0, Math.floor((ICON_SIZE - totalWidth) / 2));

  for (const seg of segments) {
    const glyphHeight = 5 * seg.scale;
    const startY = ICON_SIZE - 2 - glyphHeight;

    for (const char of seg.text) {
      const glyph = GLYPHS[char];

      for (let row = 0; row < glyph.length; row++) {
        for (let col = 0; col < glyph[row].length; col++) {
          if (glyph[row][col] !== `1`) {
            continue;
          }

          for (let dy = 0; dy < seg.scale; dy++) {
            for (let dx = 0; dx < seg.scale; dx++) {
              const x = charX + col * seg.scale + dx;
              const y = startY + row * seg.scale + dy;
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

      charX += glyph[0].length * seg.scale;
    }

    charX += SEG_GAP;
  }
};

const renderValueIcon = (title, colorCode) => {
  const { value, trend, age } = parseTitle(title);
  const valueText = sanitize(value) || `-`;
  const trendText = sanitize(trend);
  const ageText = sanitize(age);
  const ageShort = ageText.endsWith(`m`) ? ageText.slice(0, -1) : ageText;

  // macOS draws a text title of arbitrary width. The Windows tray is a fixed
  // 32x32 icon: keep everything on one line, but let the secondary readouts
  // use a smaller font so the glucose value stays as large as possible.
  const candidates = [
    [[2, 2, 2], ageText],
    [[2, 1, 1], ageText],
    [[2, 1, 1], ageShort],
    [[1, 1, 1], ageText],
    [[1, 1, 1], ageShort],
  ];

  let segments = null;
  for (const [[valueScale, trendScale, ageScale], shownAge] of candidates) {
    const layout = [
      { text: valueText, scale: valueScale },
      { text: trendText, scale: trendScale },
      { text: shownAge, scale: ageScale },
    ].filter((seg) => seg.text);
    if (layoutWidth(layout) <= ICON_SIZE) {
      segments = layout;
      break;
    }
  }
  if (!segments) {
    segments = [{ text: valueText, scale: 1 }];
  }

  const pixels = Buffer.alloc(ICON_SIZE * ICON_SIZE * 4);
  drawLine(pixels, segments, COLORS[colorCode] || COLORS.default);

  return nativeImage.createFromBuffer(buildPng(pixels));
};

module.exports = { renderValueIcon };
