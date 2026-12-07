// Single source of truth for the settings scripts and their load order.
// options.html loads them in this order; jest tests concatenate them into one source.
const fs = require('fs');
const path = require('path');

const OPTIONS_SCRIPTS = [
    'options/common.js',
    'options/sites.js',
    'options/config.js',
    'options/limits.js',
    'options/bypass.js',
    'options/shorts.js',
    'options.js',
];

function readOptionsSource() {
    return OPTIONS_SCRIPTS
        .map(f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8'))
        .join('\n');
}

module.exports = { OPTIONS_SCRIPTS, readOptionsSource };
