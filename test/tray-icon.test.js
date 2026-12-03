jest.mock(`electron`, () => ({
  nativeImage: {
    createFromDataURL: jest.fn((dataUrl) => ({ dataUrl })),
  },
}));

const { nativeImage } = require(`electron`);
const {
  ICON_SIZE,
  parseTitle,
  getIconColor,
  getSlotTexts,
  buildCanvasRenderScript,
  renderTrayIcons,
} = require(`../js/tray-icon`);

describe(`Windows multi-tray icon renderer`, () => {
  beforeEach(() => {
    nativeImage.createFromDataURL.mockClear();
  });

  test(`exports 16px as the logical default icon size`, () => {
    expect(ICON_SIZE).toBe(16);
  });

  test.each([
    [`4.4 → 3m`, { value: `4.4`, trend: `→`, age: `3m`, frozen: false }],
    [`10.0 ↓ 59m`, { value: `10.0`, trend: `↓`, age: `59m`, frozen: false }],
    [`100.4 ↑ 2m`, { value: `100.4`, trend: `↑`, age: `2m`, frozen: false }],
    [`5.6↗ ❄ 999m`, { value: `5.6`, trend: `↗`, age: `999m`, frozen: true }],
    [`4.4 → -1m`, { value: `4.4`, trend: `→`, age: `0m`, frozen: false }],
    [`--`, { value: `--`, trend: ``, age: ``, frozen: false }],
    [``, { value: `--`, trend: ``, age: ``, frozen: false }],
    [undefined, { value: `--`, trend: ``, age: ``, frozen: false }],
  ])(`parses title %s into value, trend, age, and frozen`, (title, expected) => {
    expect(parseTitle(title)).toEqual(expected);
  });

  test(`replaces the trend slot with a snowflake when data is frozen`, () => {
    expect(getSlotTexts(`5.6 ↗ ❄ 999m`)).toEqual({
      value: `5.6`,
      trend: `❄`,
      age: `999m`,
    });
  });

  test.each([
    [`⇈`, `↑`],
    [`⤊`, `↑`],
    [`⇊`, `↓`],
    [`⤋`, `↓`],
    [`⇕`, `-`],
    [`⇼`, `-`],
  ])(`normalizes trend alias %s to %s for consistent font rendering`, (alias, canonical) => {
    expect(getSlotTexts(`5.6 ${alias} 2m`)).toEqual({
      value: `5.6`,
      trend: canonical,
      age: `2m`,
    });
  });

  test(`uses safe placeholders when trend or age is missing`, () => {
    expect(getSlotTexts(`--`)).toEqual({
      value: `--`,
      trend: `-`,
      age: `--`,
    });
    expect(getSlotTexts(`4.4`)).toEqual({
      value: `4.4`,
      trend: `-`,
      age: `--`,
    });
  });

  test.each([
    [`31`, `#E53935`],
    [`33`, `#F9A825`],
    [`32`, `#2E7D32`],
    [`90`, `#9E9E9E`],
    [`96`, `#0EB5ED`],
    [undefined, `#9E9E9E`],
  ])(`maps ANSI color code %s to hex %s`, (code, hex) => {
    expect(getIconColor(code)).toBe(hex);
  });

  test(`builds a self-contained Canvas rendering script for all three slots`, () => {
    const script = buildCanvasRenderScript(
      { value: `4.4`, trend: `→`, age: `3m` },
      `#F9A825`,
      24
    );

    expect(typeof script).toBe(`string`);
    expect(script).toContain(`createElement`);
    expect(script).toContain(`toDataURL`);
    expect(script).toContain(`#F9A825`);
    expect(script).toContain(`24`);
  });

  test(`executes Canvas rendering in webContents and converts data URLs to nativeImages`, async () => {
    const webContents = {
      executeJavaScript: jest.fn(async () => ({
        value: `data:image/png;base64,VALUE`,
        trend: `data:image/png;base64,TREND`,
        age: `data:image/png;base64,AGE`,
      })),
    };

    const icons = await renderTrayIcons(webContents, `4.4 → 3m`, `33`, 20);

    expect(webContents.executeJavaScript).toHaveBeenCalledTimes(1);
    expect(nativeImage.createFromDataURL).toHaveBeenCalledWith(`data:image/png;base64,VALUE`);
    expect(nativeImage.createFromDataURL).toHaveBeenCalledWith(`data:image/png;base64,TREND`);
    expect(nativeImage.createFromDataURL).toHaveBeenCalledWith(`data:image/png;base64,AGE`);
    expect(icons).toEqual({
      value: { dataUrl: `data:image/png;base64,VALUE` },
      trend: { dataUrl: `data:image/png;base64,TREND` },
      age: { dataUrl: `data:image/png;base64,AGE` },
    });
  });
});
