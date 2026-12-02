"use strict";

const zlib = require(`zlib`);
const { nativeImage } = require(`electron`);

const ICON_SIZE = 32;
const SCALE = 2;
const ADVANCE = 8;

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
  [`.`]: [`000`, `000`, `000`, `000`, `010`],
  [`-`]: [`000`, `000`, `111`, `000`, `000`],
  [` `]: [`000`, `000`, `000`, `000`, `000`],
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

const renderValueIcon = (value, colorCode) => {
  const text = String(value || `-`).slice(0, 4).split(``).filter((char) => char in GLYPHS).join(``) || `-`;
  const glyphWidth = 3 * SCALE;
  const glyphHeight = 5 * SCALE;
  const totalWidth = text.length * ADVANCE - (ADVANCE - glyphWidth);
  const startX = Math.max(0, Math.floor((ICON_SIZE - totalWidth) / 2));
  const startY = Math.floor((ICON_SIZE - glyphHeight) / 2);
  const [r, g, b] = COLORS[colorCode] || COLORS.default;

  const pixels = Buffer.alloc(ICON_SIZE * ICON_SIZE * 4);

  for (let index = 0; index < text.length; index++) {
    const glyph = GLYPHS[text[index]];
    const charX = startX + index * ADVANCE;

    for (let row = 0; row < glyph.length; row++) {
      for (let col = 0; col < glyph[row].length; col++) {
        if (glyph[row][col] !== `1`) {
          continue;
        }

        for (let dy = 0; dy < SCALE; dy++) {
          for (let dx = 0; dx < SCALE; dx++) {
            const x = charX + col * SCALE + dx;
            const y = startY + row * SCALE + dy;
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
  }

  return nativeImage.createFromBuffer(buildPng(pixels));
};

module.exports = { renderValueIcon };
