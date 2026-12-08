// Spec 07: clicking a link to a video on another (non-target) site skips the block; typing the
// same URL does not. Needs webNavigation transition types from the browser.
const { test, expect } = require('./fixture');
const { expectBlocked } = require('./helpers');

const SOURCE = 'https://link-source.invalid/';
const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

test.beforeEach(async ({ storage, context }) => {
    await storage.clear();
    await storage.set({ siteSettings: { 'youtube.com': { linkBypass: true } } });
    await context.route(u => new URL(u).hostname === 'link-source.invalid', route => route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!DOCTYPE html><html><body><a id="go" href="${VIDEO}">video</a></body></html>`,
    }));
});

test('link from a non-target page to a video opens without a prompt', async ({ page, browserName }) => {
    // Playwright's Firefox (Juggler) may not report transition types; verify manually there.
    test.fixme(browserName === 'firefox', 'Juggler transition data unverified; check manually in Firefox');
    await page.goto(SOURCE);
    await Promise.all([
        page.waitForURL(u => String(u).includes('youtube.com/watch'), { timeout: 10000 }),
        page.click('#go'),
    ]);
    const blocked = await page.waitForURL(u => String(u).includes('prompt'), { timeout: 2000 })
        .then(() => true).catch(() => false);
    expect(blocked).toBe(false);
    await expect(page.locator('[data-testid="page-loaded"]')).toBeVisible();
});

test('typing the same video URL still shows the prompt', async ({ page }) => {
    await expectBlocked(page, VIDEO);
});

test('link to the YouTube homepage still shows the prompt', async ({ page }) => {
    await page.goto(SOURCE);
    await page.evaluate(() => { document.getElementById('go').href = 'https://www.youtube.com/'; });
    await Promise.all([
        page.waitForURL(u => String(u).includes('prompt'), { timeout: 10000 }),
        page.click('#go'),
    ]);
    expect(page.url()).toMatch(/prompt/);
});
