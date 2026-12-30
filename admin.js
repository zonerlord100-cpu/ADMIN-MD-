const express = require('express');
const app = express();
const { spawn } = require('child_process');
const path = require('path');
const __path = process.cwd();
const bodyParser = require("body-parser");
const PORT = process.env.PORT || process.env.SERVER_PORT || 8000;
const HOSTED = !!(process.env.PORT || process.env.SERVER_PORT);
const qrRouter = require('./qr');
const pairRouter = require('./pair');
require('events').EventEmitter.defaultMaxListeners = 500;
app.use('/qr', qrRouter);
app.use('/code', pairRouter);
app.use('/pair', async (req, res) => res.sendFile(path.join(__path, 'pair.html')));
app.use('/', async (req, res) => res.sendFile(path.join(__path, 'main.html')));
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// The bot's webpair server owns the assigned public port on hosted deployments.
const shouldStartBot = String(process.env.START_BOT || 'true').toLowerCase() !== 'false';
const serveLegacySite = !shouldStartBot || !HOSTED;
let botProcess = null;
let webServer = null;
let shuttingDown = false;
function startBot() {
    if (process.env.ADMIN_CHILD === '1' || botProcess || shuttingDown) return;
    botProcess = spawn(process.execPath, [path.join(__dirname, 'bot', 'ADMIN.js')], {
        cwd: path.join(__dirname, 'bot'),
        env: { ...process.env, ADMIN_CHILD: '1' },
        stdio: 'inherit',
    });
    botProcess.on('exit', (code) => {
        botProcess = null;
        if (shouldStartBot && !shuttingDown) setTimeout(startBot, 5000).unref();
    });
}
if (serveLegacySite) {
    webServer = app.listen(PORT, () => {
        console.log(`ADMIN-MD pairing site running on http://localhost:${PORT}`);
    });
}
if (shouldStartBot) startBot();

for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
        shuttingDown = true;
        if (botProcess) botProcess.kill(signal);
        if (webServer) webServer.close();
        process.exitCode = 0;
    });
}

module.exports = app
