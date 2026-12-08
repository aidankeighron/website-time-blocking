// Spec 06, prompt.js: followActiveSessionIfGranting sends a 'free' (limits-only) session straight
// through to the site. prompt.js runs in jsdom on a plain http page via window.__extBridge.
const fs = require('fs');
const path = require('path');

describe('prompt.js follows a free session through', () => {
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

    test('free session -> navigates to the site instead of showing the picker', async () => {
        const now = Date.now();
        const r = await render({ activeSessions: { 'youtube.com': { type: 'free', origin: 'limitsOnly', startTime: now, lastActive: now } } });
        expect(r.navigations.length).toBeGreaterThan(0);
        expect(r.doc.getElementById('count-input')).toBeNull();
    });

    test('no session -> picker', async () => {
        const r = await render({});
        expect(r.navigations.length).toBe(0);
        expect(r.doc.getElementById('count-input')).not.toBeNull();
    });
});
