// electron/main.js
import { app, BrowserWindow } from 'electron';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
//const DIST_DIR = path.join(__dirname, '../dist');

const DIST_DIR = path.join(app.getAppPath(), 'dist');

const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js':   'application/javascript; charset=utf-8',
    '.mjs':  'application/javascript; charset=utf-8',
    '.css':  'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg':  'image/svg+xml',
    '.png':  'image/png',
    '.jpg':  'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif':  'image/gif',
    '.ico':  'image/x-icon',
    '.ttf':  'font/ttf',
    '.woff': 'font/woff',
    '.woff2':'font/woff2'
};

// Приоритет выбора контроллеров ЧПУ (сверху вниз)
const CNC_VID_PRIORITY = [
    0x0483, // Inectra / STM32 Virtual COM Port (высший приоритет)
    0x1a86, // WCH CH340 / CH341
    0x10c4, // Silicon Labs CP2102 / CP2104
    0x0403, // FTDI FT232R
    0x2341  // Arduino
];

function parseVid(rawVid) {
    if (rawVid == null || rawVid === '') return NaN;
    if (typeof rawVid === 'number') return rawVid;
    const str = String(rawVid).trim().toLowerCase();
    return parseInt(str.startsWith('0x') ? str : `0x${str}`, 16);
}

function startLocalServer(preferredPort = 41790) {
    return new Promise((resolve) => {
        const server = http.createServer((req, res) => {
            const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
            let filePath = path.join(DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);

            if (!filePath.startsWith(DIST_DIR)) {
                res.writeHead(403);
                res.end();
                return;
            }

            if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
                if (path.extname(urlPath)) {
                    res.writeHead(404);
                    res.end('Not found');
                    return;
                }
                filePath = path.join(DIST_DIR, 'index.html');
            }

            const ext = path.extname(filePath).toLowerCase();
            res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
            fs.createReadStream(filePath).pipe(res);
        });

        let currentPort = preferredPort;

        server.on('error', (err) => {
            if (err.code === 'EADDRINUSE') {
                currentPort += 1;
                server.listen(currentPort, '127.0.0.1');
            }
        });

        server.listen(currentPort, '127.0.0.1', () => {
            resolve(`http://127.0.0.1:${currentPort}`);
        });
    });
}

async function createWindow() {
    const appUrl = process.env.VITE_DEV_SERVER_URL || await startLocalServer();

    const win = new BrowserWindow({
        width: 1600,
        height: 960,
        minWidth: 1180,
        minHeight: 720,
        icon: path.join(app.getAppPath(), 'build/icon.ico'),
        backgroundColor: '#31363B',
        autoHideMenuBar: true,
        webPreferences: {
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    // Разрешаем доступ к Web Serial API без системных запросов
    win.webContents.session.setPermissionCheckHandler((_wc, permission) => {
        return permission === 'serial';
    });
    win.webContents.session.setDevicePermissionHandler((details) => {
        return details.deviceType === 'serial';
    });

    // Автоматический выбор COM-порта при вызове navigator.serial.requestPort()
    win.webContents.session.on('select-serial-port', (event, portList, _webContents, callback) => {
        event.preventDefault();
        console.log('[SERIAL] Доступные порты:', portList);

        if (!portList || portList.length === 0) {
            callback('');
            return;
        }

        let chosen = null;
        for (const targetVid of CNC_VID_PRIORITY) {
            chosen = portList.find(p => parseVid(p.vendorId) === targetVid);
            if (chosen) break;
        }

        // Если плата с известным VID не найдена — берём первый USB-порт (с непустым vendorId), исключая системный COM1
        if (!chosen) {
            chosen = portList.find(p => p.vendorId) || portList[0];
        }

        console.log('[SERIAL] Выбран порт:', chosen);
        callback(chosen.portId);
    });

    await win.loadURL(appUrl);
}

app.whenReady().then(() => {
    createWindow();

    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});
