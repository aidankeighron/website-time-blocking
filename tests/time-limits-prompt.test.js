// Spec 05, prompt.js: scheduled-limit block screen reason lines (all day, count, time + count,
// scoped sites) and the picker's "Scheduled limit active" box with count limits. prompt.js runs
// in jsdom on a plain http page and talks to the extension through window.__extBridge.
const fs = require('fs');
const path = require('path');

describe('block screen reason lines (prompt.js)', () => {
    const { JSDOM } = require('jsdom');
    const PROMPT_HTML = fs.readFileSync(path.join(__dirname, '..', 'prompt.html'), 'utf8');
    const PROMPT_JS = fs.readFileSync(path.join(__dirname, '..', 'prompt.js'), 'utf8');
    const windows = [];
    afterEach(() => { while (windows.length) windows.pop().close(); });

    async function render(query, storage, respond = {}) {
        const dom = new JSDOM(PROMPT_HTML.replace(/<script[^>]*><\/script>/g, ''), {
            url: `http://localhost/prompt.html?${query}`, runScripts: 'outside-only',
        });
        const { window } = dom;
        const messages = [];
        window.__extBridge = (op, dataStr, cb) => {
            const data = dataStr == null ? null : JSON.parse(dataStr);
            let r = {};
            if (op === 'get') {
                const keys = Array.isArray(data) ? data : Object.keys(data || {});
                for (const k of keys) {
                    if (k in storage) r[k] = storage[k];
                    else if (data && !Array.isArray(data)) r[k] = data[k];
                }
            } else if (op === 'sendMessage') {
                messages.push(data);
                if (data.action === 'getOverrideStatus') r = { emergency: { enabled: false }, extend: { enabled: false } };
                else if (data.action in respond) r = respond[data.action];
            }
            setTimeout(() => cb(JSON.stringify(r)), 0);
        };
        windows.push(window);
        window.eval(PROMPT_JS);
        await new Promise(r => setTimeout(r, 30));
        return { doc: window.document, messages };
    }
    const YT = encodeURIComponent('https://www.youtube.com/watch?v=abc');
    const entry = extra => ({ id: 'sl', days: [0, 1, 2, 3, 4, 5, 6], startHour: 4, startMinute: 0, endHour: 4, endMinute: 0, ...extra });

    test('all-day full block names the 4:00 AM reset', async () => {
        const { doc } = await render(`url=${YT}&msg=SCHEDULED_LIMIT&limitId=sl&reason=block`, { scheduledLimits: [entry({ allDay: true, limitMinutes: 0 })] });
        expect(doc.body.textContent).toContain('every day · All day (resets 4:00 AM)');
        expect(doc.body.textContent).toContain('fully blocked');
    });

    test('count-only and time+count reasons, scoped sites line', async () => {
        let r = await render(`url=${YT}&msg=SCHEDULED_LIMIT&limitId=sl&reason=count`,
            { scheduledLimits: [entry({ allDay: true, limitMinutes: null, limitCount: 5, sites: ['youtube.com'] })] });
        expect(r.doc.body.textContent).toContain('Count limit used up (5 of 5).');
        expect(r.doc.body.textContent).toContain('youtube.com is blocked until then.');
        r = await render(`url=${YT}&msg=SCHEDULED_LIMIT&limitId=sl&reason=time`,
            { scheduledLimits: [entry({ limitMinutes: 10, limitCount: 5 })] });
        expect(r.doc.body.textContent).toContain('10 min or count 5: time used up.');
        expect(r.doc.body.textContent).toContain('All target sites are blocked until then.');
    });

    test('the picker asks for caps for its own domain and shows count limits', async () => {
        const caps = { maxMinutes: 1440, maxVideos: 100, durationCapMinutes: 1440, countCap: 3,
            limits: [{ id: 'sl', limitMinutes: null, remainingMinutes: null, limitCount: 5, remainingCount: 3, endHour: 4, endMinute: 0, capsDuration: false }] };
        const { doc, messages } = await render(`url=${YT}`, {}, { getSessionCaps: caps });
        expect(messages).toContainEqual({ action: 'getSessionCaps', domain: 'youtube.com' });
        expect(doc.getElementById('active-limit').textContent).toContain('count 3 of 5 left, until 4:00 AM.');
        expect(doc.getElementById('count-input').max).toBe('3');
    });
});
