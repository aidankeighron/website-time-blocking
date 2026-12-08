// Spec 07, prompt.js: a link-bypass single_url session belongs to the tab that followed the link;
// other block-screen tabs for the domain must not follow it (that would end the grant).
// Harness copied from site-mode-prompt.test.js.
const fs = require('fs');
const path = require('path');

describe('prompt.js and link-bypass sessions', () => {
    const { JSDOM, VirtualConsole } = require('jsdom');
    const PROMPT_HTML = fs.readFileSync(path.join(__dirname, '..', 'prompt.html'), 'utf8');
    const PROMPT_JS = fs.readFileSync(path.join(__dirname, '..', 'prompt.js'), 'utf8');
    const windows = [];
    afterEach(() => { while (windows.length) windows.pop().close(); });

    async function render(storage) {
        const vc = new VirtualConsole();
        const navigations = [];
        vc.on('jsdomError', (e) => { if (/navigation/i.test(String(e && e.message))) navigations.push(e); });
        const YT = encodeURIComponent('https://www.youtube.com/');
        const dom = new JSDOM(PROMPT_HTML.replace(/<script[^>]*><\/script>/g, ''), {
            url: `http://localhost/prompt.html?url=${YT}`, runScripts: 'outside-only', virtualConsole: vc,
        });
        const { window } = dom;
        window.__extBridge = (op, dataStr, cb) => {
            const data = dataStr == null ? null : JSON.parse(dataStr);
            let r = {};
            if (op === 'get') {
                const keys = Array.isArray(data) ? data : Object.keys(data || {});
                for (const k of keys) if (k in storage) r[k] = storage[k];
            } else if (op === 'sendMessage' && data.action === 'getOverrideStatus') {
                r = { emergency: { enabled: false }, extend: { enabled: false } };
            }
            setTimeout(() => cb(JSON.stringify(r)), 0);
        };
        windows.push(window);
        window.eval(PROMPT_JS);
        await new Promise(r => setTimeout(r, 30));
        return { doc: window.document, navigations };
    }

    test('linkBypass single_url session -> picker stays (no navigation)', async () => {
        const now = Date.now();
        const r = await render({ activeSessions: { 'youtube.com': { type: 'single_url', origin: 'linkBypass', targetUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ', startTime: now, lastActive: now } } });
        expect(r.navigations.length).toBe(0);
        expect(r.doc.getElementById('count-input')).not.toBeNull();
    });

    test('Finish-video single_url session is still followed (unchanged)', async () => {
        const now = Date.now();
        const r = await render({ activeSessions: { 'youtube.com': { type: 'single_url', origin: 'finish', targetUrl: 'https://www.youtube.com/', startTime: now } } });
        expect(r.navigations.length).toBeGreaterThan(0);
    });
});
