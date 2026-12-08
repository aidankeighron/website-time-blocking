// Real-Chrome layout test for the settings popup. jsdom cannot lay anything out, so this is the
// only place a width/height jump between tabs can be caught. Chrome sizes an extension popup to
// its content, so the popup page (options.html?popup=1) must be exactly the same size on every tab.
const { test, expect } = require('./fixture');

const TABS = ['sites', 'config', 'limits', 'shorts', 'bypass'];

test.skip(({ browserName }) => browserName !== 'chromium', 'moz-extension:// navigation is blocked under Playwright');

async function measure(page) {
    return page.evaluate(() => {
        const r = (el) => el.getBoundingClientRect();
        const panels = document.querySelector('.panels');
        return {
            popupClass: document.documentElement.classList.contains('is-popup'),
            htmlW: Math.round(r(document.documentElement).width),
            htmlH: Math.round(r(document.documentElement).height),
            bodyW: Math.round(r(document.body).width),
            panelsW: Math.round(r(panels).width),
            panelsH: Math.round(r(panels).height),
            panelScrolls: panels.scrollHeight > panels.clientHeight,
            // A positive value means content is wider than its box (horizontal overflow).
            panelOverflowX: panels.scrollWidth - panels.clientWidth,
            overflowingTabTitles: Array.from(document.querySelectorAll('.tab-t, .tab-s'))
                .filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.textContent),
            tabsBottom: Math.round(r(document.querySelector('.tabs')).bottom),
        };
    });
}

test('popup is the same fixed size on every tab and nothing overflows', async ({ context, extCtx }) => {
    const page = await context.newPage();
    // A real popup's viewport equals its own width, so also test with narrow viewports.
    for (const vw of [300, 520, 800]) {
    await page.setViewportSize({ width: vw, height: 600 });
    await page.goto(`${extCtx.extensionUrl}/options.html?popup=1`);
    await page.waitForSelector('.tab');

    const seen = {};
    for (const tab of TABS) {
        await page.click(`#tab-${tab}`);
        await expect(page.locator(`#panel-${tab}`)).toBeVisible();
        seen[tab] = await measure(page);
    }

    const first = seen[TABS[0]];
    expect(first.popupClass).toBe(true);
    expect(first.htmlW).toBe(520);
    expect(first.htmlH).toBe(600);
    for (const tab of TABS) {
        const m = seen[tab];
        expect({ tab, ...m, overflowingTabTitles: m.overflowingTabTitles }).toMatchObject({
            tab, htmlW: first.htmlW, htmlH: first.htmlH, bodyW: first.bodyW,
            panelsW: first.panelsW, panelsH: first.panelsH, tabsBottom: first.tabsBottom,
            panelOverflowX: 0, overflowingTabTitles: [],
        });
        expect(m.panelScrolls || tab !== 'sites').toBe(true);
    }
    }
    await page.close();
});

test('opening the Add Scheduled Limit modal does not resize the popup', async ({ context, extCtx }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 800, height: 600 });
    await page.goto(`${extCtx.extensionUrl}/options.html?popup=1#limits`);
    await page.waitForSelector('#add-scheduled-limit-btn');
    const before = await measure(page);
    await page.click('#add-scheduled-limit-btn');
    await expect(page.locator('#scheduled-limit-modal')).toBeVisible();
    const after = await measure(page);
    expect(after.htmlW).toBe(before.htmlW);
    expect(after.htmlH).toBe(before.htmlH);
    await page.close();
});

test('full-page settings (no ?popup) keep a centred container, not the popup box', async ({ context, extCtx }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1000, height: 700 });
    await page.goto(`${extCtx.extensionUrl}/options.html`);
    await page.waitForSelector('.tab');
    const m = await measure(page);
    expect(m.popupClass).toBe(false);
    expect(m.htmlW).toBeGreaterThan(520);
    await page.close();
});
