/**
 * E-856: only text that is really cut off is a tab stop, and focus or hover shows all of it
 * (connectivity dialog cells and the two file headings on /adminPage/conf).
 *
 * jsdom has no layout, so the unit tests fake scrollWidth and clientWidth. Real truncation,
 * ResizeObserver timing and where Tab goes can only be checked in a browser.
 */
const { test, expect } = require('@playwright/test');
const { login } = require('./helpers');

const HEIGHT = 900;
const SHORT_PATH = '/a.conf';
const SHORT_TMP = '/t';
const SHORT_ROW = { server: 'a.test :80', location: '/', destination: '10.0.0.1:80', status: 'OK' };

let messages, state;

test.beforeEach(async ({ page }) => {
  await login(page);
  messages = (await (await page.request.get('/adminPage/i18n')).json()).obj.messages;
  state = { tmp: SHORT_TMP, nginxPath: SHORT_PATH, rows: [] };
  await page.route('**/adminPage/conf/pageData', async route => {
    const response = await route.fetch();
    const json = await response.json();
    Object.assign(json.obj, { tmp: state.tmp, nginxPath: state.nginxPath, decompose: false });
    await route.fulfill({ response, json });
  });
  // The paths typed here do not exist: never save them, and never ask the server to read them.
  await page.route('**/adminPage/conf/saveCmd', route => route.fulfill({
    json: { success: true, obj: Object.fromEntries(new URLSearchParams(route.request().postData())) },
  }));
  await page.route('**/adminPage/conf/loadOrg', route => route.fulfill({
    json: { success: true, obj: { conf: 'events {}', fileList: [] } },
  }));
  await page.route('**/adminPage/conf/testConnectivity', route => route.fulfill({ json: { success: true, obj: state.rows } }));
});

const tip = page => page.locator('.ant-tooltip:visible');
const cut = el => el.evaluate(e => e.scrollWidth > e.clientWidth);
const resize = (page, width) => page.setViewportSize({ width, height: HEIGHT });
const pathInput = page => page.locator('#conf-nginxPath');
const headings = page => page.locator('h2.panel-title');
const leftHeading = page => page.locator('.generated-column h2.panel-title');
const rightHeading = page => page.locator('h2#conf-target-title');
const rightText = path => messages['confStr.target'] + '：' + path;
const leftText = tmp => messages['confStr.build'] + '：' + tmp;
const dialog = page => page.locator('.ant-modal:visible');
const cells = page => dialog(page).locator('.conn-text');
const closeButton = page => dialog(page).locator('.ant-modal-footer button');

/** Width available to the text, read once the layout has stopped moving. */
const roomFor = el => el.evaluate(async e => {
  for (let last = -1, same = 0; same < 5;) {
    await new Promise(requestAnimationFrame);
    same = e.clientWidth === last ? same + 1 : 0;
    last = e.clientWidth;
  }
  return e.clientWidth;
});

/** prefix + start, padded until it is at least `width` px wide in the font of `el`; returns it without prefix. */
const textOfWidth = (el, start, width, prefix = '') => el.evaluate((e, { start, width, prefix }) => {
  const probe = e.cloneNode(false);
  probe.removeAttribute('id');
  Object.assign(probe.style, { position: 'absolute', visibility: 'hidden', width: 'max-content', overflow: 'visible' });
  e.parentNode.appendChild(probe);
  let text = start;
  do {
    text += 'a';
    probe.textContent = prefix + text;
  } while (probe.getBoundingClientRect().width < width);
  probe.remove();
  return text;
}, { start, width, prefix });

/** The ResizeObserver runs after layout: without this wait, dropping the tab stop too early goes unnoticed. */
async function remeasuredAsFitting(page, el) {
  await expect.poll(() => el.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function moveAway(page) {
  await page.mouse.move(0, 0);
  await expect(tip(page)).toHaveCount(0);
}

async function hoverShows(page, el, text) {
  await el.hover();
  await expect(tip(page)).toHaveText(text);
  await moveAway(page);
}

/** Only meaningful after hoverShows() proved that a tooltip does appear on this page. */
async function hoverShowsNothing(page, el) {
  await el.hover();
  await page.waitForTimeout(500); // absence has no event to wait for; the tooltip delay is about 100ms
  await expect(tip(page)).toHaveCount(0);
  await moveAway(page);
}

async function focusShows(page, el, text, next) {
  // blur 前先把滑鼠移開，免得 antd 的收起計時器被 mouseenter 清掉
  await moveAway(page);
  await el.focus();
  await expect(tip(page)).toHaveText(text);
  await next.focus();
  await expect(tip(page)).toHaveCount(0);
}

async function openConf(page, data = {}) {
  Object.assign(state, data);
  await page.goto('/adminPage/conf');
  await expect(leftHeading(page)).toHaveText(leftText(state.tmp));
  await expect(rightHeading(page)).toHaveText(rightText(state.nginxPath));
  await expect(pathInput(page)).toBeEnabled();
}

async function setPath(page, path) {
  await pathInput(page).fill(path);
  await expect(rightHeading(page)).toHaveText(rightText(path));
}

async function openDialog(page, rows) {
  state.rows = rows;
  await page.locator('[data-action="test-conn"]').click();
  await expect(dialog(page).locator('tr.ant-table-row')).toHaveCount(rows.length);
}

async function closeDialog(page) {
  await closeButton(page).click();
  await expect(dialog(page)).toHaveCount(0);
}

/** Nine rows; only the server and destination of the fifth are too long for their columns. */
async function openNineRows(page) {
  await openConf(page);
  await openDialog(page, [SHORT_ROW]);
  const server = cells(page).nth(0), destination = cells(page).nth(2);
  const long = {
    ...SHORT_ROW,
    server: await textOfWidth(server, 'long.test-', await roomFor(server) * 1.5),
    destination: await textOfWidth(destination, 'long.host-', await roomFor(destination) * 1.5),
  };
  await closeDialog(page);
  const rows = Array.from({ length: 9 }, (_, i) => i === 4 ? long : { ...SHORT_ROW, destination: '10.0.0.' + i + ':80' });
  await openDialog(page, rows);
  await expect(cells(page)).toHaveCount(27);
  // Precondition: exactly these two cells are cut off.
  expect(await cells(page).evaluateAll(all => all.flatMap((e, i) => e.scrollWidth > e.clientWidth ? [i] : []))).toEqual([12, 14]);
  return { long, server: cells(page).nth(12), location: cells(page).nth(13), destination: cells(page).nth(14) };
}

/** One row whose destination fits at 1440 and is cut off at 920; leaves the dialog open at 1440. */
async function openNarrowingCell(page) {
  await resize(page, 1440);
  await openConf(page);
  await openDialog(page, [SHORT_ROW]);
  const cell = cells(page).nth(2);
  const wide = await roomFor(cell);
  await resize(page, 920);
  const narrow = await roomFor(cell);
  expect(narrow).toBeLessThan(wide);
  const destination = await textOfWidth(cell, 'host-', (wide + narrow) / 2);
  await resize(page, 1440);
  await closeDialog(page);
  await openDialog(page, [{ ...SHORT_ROW, destination }]);
  await expect(cell).toHaveText(destination);
  await roomFor(cell);
  expect(await cut(cell)).toBe(false);
  await expect(cell).not.toHaveAttribute('tabindex');
  return { cell, destination };
}

test.describe('truncated text focus: connectivity dialog', () => {
  test('only truncated cells are tab stops', async ({ page }) => {
    await resize(page, 1440);
    const { server, destination } = await openNineRows(page);
    await expect(dialog(page).locator('.conn-text[tabindex="0"]')).toHaveCount(2);
    await expect(server).toHaveAttribute('tabindex', '0');
    await expect(destination).toHaveAttribute('tabindex', '0');
    await expect(dialog(page).locator('.conn-text:not([tabindex])')).toHaveCount(25);

    await server.focus();
    await page.keyboard.press('Tab');
    await expect(destination).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(closeButton(page)).toBeFocused();
    // Ant puts a space between two CJK characters on a button.
    expect((await page.evaluate(() => document.activeElement.textContent)).replace(/\s/g, '')).toBe(messages['commonStr.close']);
  });

  test('truncated cell shows its text and keeps its style', async ({ page }) => {
    await resize(page, 1440);
    const { long, server, location, destination } = await openNineRows(page);
    for (const [cell, text] of [[server, long.server], [destination, long.destination]]) {
      await focusShows(page, cell, text, closeButton(page));
      await hoverShows(page, cell, text);
      await expect(cell).toHaveCSS('overflow', 'hidden');
      await expect(cell).toHaveCSS('text-overflow', 'ellipsis');
    }
    await hoverShowsNothing(page, cells(page).nth(2));
    await hoverShowsNothing(page, location);
    await expect(destination).toHaveCSS('font-family', /monospace/);
    await expect(location).toHaveCSS('font-family', /monospace/);
  });

  test('cell is re-judged when the window narrows', async ({ page }) => {
    const { cell, destination } = await openNarrowingCell(page);
    await resize(page, 920);
    await expect.poll(() => cut(cell)).toBe(true);
    await expect(cell).toHaveAttribute('tabindex', '0');
    await focusShows(page, cell, destination, closeButton(page));
    await expect(closeButton(page)).toBeFocused();
    await resize(page, 1440);
    await expect.poll(() => cut(cell)).toBe(false);
    await expect(cell).not.toHaveAttribute('tabindex');
  });

  test('focused cell keeps its tab stop until blur', async ({ page }) => {
    const { cell, destination } = await openNarrowingCell(page);
    await resize(page, 920);
    await expect.poll(() => cut(cell)).toBe(true);
    await expect(cell).toHaveAttribute('tabindex', '0');
    // blur 前先把滑鼠移開，免得 antd 的收起計時器被 mouseenter 清掉
    await moveAway(page);
    await cell.focus();
    await expect(tip(page)).toHaveText(destination);

    await resize(page, 1440);
    await remeasuredAsFitting(page, cell);
    await expect(cell).toBeFocused();
    await expect(cell).toHaveAttribute('tabindex', '0');

    await page.keyboard.press('Tab');
    await expect(cell).not.toBeFocused();
    await expect(cell).not.toHaveAttribute('tabindex');
    await expect(tip(page)).toHaveCount(0);
  });
});

test.describe('truncated text focus: file headings', () => {
  /** A path that makes the right heading 1.5 times as wide as its column. */
  const longPath = async page => textOfWidth(rightHeading(page), '/', await roomFor(rightHeading(page)) * 1.5, rightText(''));

  async function expectBothFit(page) {
    await expect(headings(page)).toHaveCount(2);
    for (const heading of [leftHeading(page), rightHeading(page)]) {
      await expect.poll(() => cut(heading)).toBe(false);
      await expect(heading).not.toHaveAttribute('tabindex');
    }
  }

  test('headings that fit are not tab stops', async ({ page }) => {
    await resize(page, 1440);
    await openConf(page);
    await expectBothFit(page);

    // Control: a tooltip does appear on this page when a heading is cut off.
    const path = await longPath(page);
    await setPath(page, path);
    expect(await cut(rightHeading(page))).toBe(true);
    await hoverShows(page, rightHeading(page), rightText(path));

    await setPath(page, SHORT_PATH);
    await expectBothFit(page);
    await hoverShowsNothing(page, leftHeading(page));
    await hoverShowsNothing(page, rightHeading(page));
  });

  test('long target path makes the heading focusable', async ({ page }) => {
    await resize(page, 1440);
    await openConf(page);
    const heading = rightHeading(page);
    const path = await longPath(page);
    expect(await cut(heading)).toBe(false);

    await setPath(page, path);
    expect(await cut(heading)).toBe(true);
    await expect(heading).toHaveAttribute('tabindex', '0');
    await focusShows(page, heading, rightText(path), pathInput(page));
    await hoverShows(page, heading, rightText(path));

    await setPath(page, SHORT_PATH);
    expect(await cut(heading)).toBe(false);
    await expect(heading).not.toHaveAttribute('tabindex');
    await hoverShowsNothing(page, heading);
  });

  test('long tmp path makes the left heading focusable', async ({ page }) => {
    await resize(page, 1440);
    await openConf(page);
    const heading = leftHeading(page);
    const tmp = await textOfWidth(heading, '/', await roomFor(heading) * 1.5, leftText(''));

    await openConf(page, { tmp });
    expect(await cut(heading)).toBe(true);
    await expect(heading).toHaveAttribute('tabindex', '0');
    await focusShows(page, heading, leftText(tmp), pathInput(page));
  });

  test('heading is re-judged on resize and keeps focus', async ({ page }) => {
    const columns = () => page.locator('.conf-columns').evaluate(e => getComputedStyle(e).gridTemplateColumns.split(' ').length);
    await resize(page, 1440);
    await openConf(page);
    const heading = rightHeading(page);
    const wide = await roomFor(heading);
    expect(await columns()).toBe(2);
    await resize(page, 1000);
    const narrow = await roomFor(heading);
    expect(await columns()).toBe(2);
    expect(narrow).toBeLessThan(wide);
    const path = await textOfWidth(heading, '/', (wide + narrow) / 2, rightText(''));

    await resize(page, 1440);
    await setPath(page, path);
    await expect.poll(() => cut(heading)).toBe(false);
    await expect(heading).not.toHaveAttribute('tabindex');

    await resize(page, 1000);
    await expect.poll(() => cut(heading)).toBe(true);
    await expect(heading).toHaveAttribute('tabindex', '0');
    await expect(heading).not.toBeFocused();
    await resize(page, 1440);
    await expect.poll(() => cut(heading)).toBe(false);
    await expect(heading).not.toHaveAttribute('tabindex');

    await resize(page, 1000);
    await expect.poll(() => cut(heading)).toBe(true);
    await expect(heading).toHaveAttribute('tabindex', '0');
    // blur 前先把滑鼠移開，免得 antd 的收起計時器被 mouseenter 清掉
    await moveAway(page);
    await heading.focus();
    await expect(tip(page)).toHaveText(rightText(path));
    await resize(page, 1440);
    await remeasuredAsFitting(page, heading);
    await expect(heading).toBeFocused();
    await expect(heading).toHaveAttribute('tabindex', '0');

    await pathInput(page).focus();
    await expect(heading).not.toHaveAttribute('tabindex');
    await expect(tip(page)).toHaveCount(0);
  });
});
