const express = require('express');
const app = express();
const { spawn } = require('child_process');
const path = require('path');
__path = process.cwd()
const bodyParser = require("body-parser");
const PORT = process.env.PORT || 8000;
let server = require('./qr'),
    code = require('./pair');
require('events').EventEmitter.defaultMaxListeners = 500;
app.use('/qr', server);
app.use('/code', code);
app.use('/pair',async (req, res, next) => {
res.sendFile(__path + '/pair.html')
})
app.use('/',async (req, res, next) => {
res.sendFile(__path + '/main.html')
})
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.listen(PORT, () => {
    console.log(`
Don't Forget To Give Star ADMIN-MD ⭐

 Server running on http://localhost:` + PORT)
})

// Optional single-dyno launch: set START_BOT=false to run only the pairing site.
const shouldStartBot = String(process.env.START_BOT || 'true').toLowerCase() !== 'false';
let botProcess = null;
function startBot() {
    if (process.env.ADMIN_CHILD === '1' || botProcess) return;
    botProcess = spawn(process.execPath, [path.join(__dirname, 'bot', 'ADMIN.js')], {
        cwd: path.join(__dirname, 'bot'),
        env: { ...process.env, ADMIN_CHILD: '1' },
        stdio: 'inherit',
    });
    botProcess.on('exit', (code) => {
        botProcess = null;
        if (shouldStartBot) setTimeout(startBot, 5000).unref();
    });
}
if (shouldStartBot) startBot();

module.exports = app
