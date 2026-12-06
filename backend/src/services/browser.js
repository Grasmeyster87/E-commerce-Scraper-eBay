import fs from 'fs';
import path from 'path';
import http from 'http';
import { fileURLToPath } from 'url';
import { exec, spawn } from 'child_process';
import puppeteer from 'puppeteer-extra';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Сервіс для керування браузером Chrome, профілем користувача та режимами скрапінгу (GUI / Headless).
 */
export class BrowserService {
    static currentMode = null; // 'gui' | 'headless' | null
    static activeBrowser = null;
    static chromePid = null;

    /**
     * Отримує абсолютний шлях до директорії browser_profile
     */
    static getProfilePath() {
        const profilePath = path.resolve(__dirname, '../../browser_profile');
        if (!fs.existsSync(profilePath)) {
            fs.mkdirSync(profilePath, { recursive: true });
        }
        return profilePath;
    }

    /**
     * Рекурсивно вираховує об'єм файлів у директорії в байтах
     */
    static calculateDirectorySize(dirPath) {
        if (!fs.existsSync(dirPath)) return 0;
        let totalSize = 0;

        function traverse(currentPath) {
            try {
                const entries = fs.readdirSync(currentPath, { withFileTypes: true });
                for (const entry of entries) {
                    const fullPath = path.join(currentPath, entry.name);
                    try {
                        if (entry.isDirectory()) {
                            traverse(fullPath);
                        } else if (entry.isFile()) {
                            const stats = fs.statSync(fullPath);
                            totalSize += stats.size;
                        }
                    } catch {
                        // Ігноруємо недоступні системні або тимчасові файли
                    }
                }
            } catch {
                // Ігноруємо помилки читання каталогу
            }
        }

        traverse(dirPath);
        return totalSize;
    }

    /**
     * Форматує кількість байтів у зручний формат (B, KB, MB, GB)
     */
    static formatBytes(bytes, decimals = 2) {
        if (!bytes || bytes === 0) return '0 B';
        const k = 1024;
        const dm = decimals < 0 ? 0 : decimals;
        const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return `${parseFloat((bytes / Math.pow(k, i)).toFixed(dm))} ${sizes[i]}`;
    }

    /**
     * Повертає об'єм папки профілю браузера в байтах та форматованому рядку
     */
    static getProfileSize() {
        const profilePath = this.getProfilePath();
        const bytes = this.calculateDirectorySize(profilePath);
        const formatted = this.formatBytes(bytes);
        return { bytes, formatted };
    }

    /**
     * Перевіряє, чи відповідає порт віддаленого налагодження Chrome (9222) по HTTP.
     */
    static isPortActive(port = 9222) {
        return new Promise((resolve) => {
            const req = http.get(`http://127.0.0.1:${port}/json/version`, (res) => {
                res.resume();
                resolve(res.statusCode === 200);
            });
            req.on('error', () => resolve(false));
            req.setTimeout(800, () => {
                req.destroy();
                resolve(false);
            });
        });
    }

    /**
     * Підключається до Chrome через Puppeteer з обмеженим таймаутом (щоб уникнути тривалого зависання сокета).
     */
    static async connectWithTimeout(port = 9222, timeoutMs = 2500) {
        const isReady = await this.isPortActive(port);
        if (!isReady) return null;

        let timeoutId;
        try {
            return await Promise.race([
                puppeteer.connect({
                    browserURL: `http://127.0.0.1:${port}`,
                    defaultViewport: null,
                }),
                new Promise((_, reject) => {
                    timeoutId = setTimeout(() => reject(new Error('CDP connect timeout')), timeoutMs);
                }),
            ]);
        } catch {
            return null;
        } finally {
            if (timeoutId) clearTimeout(timeoutId);
        }
    }

    /**
     * Перевіряє через tasklist, чи належить PID процесу Google Chrome (chrome.exe).
     */
    static isChromePid(pid) {
        if (!pid || isNaN(pid) || pid <= 0 || pid === process.pid) {
            return Promise.resolve(false);
        }
        return new Promise((resolve) => {
            exec(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, (err, stdout) => {
                if (err || !stdout) return resolve(false);
                const lower = stdout.toLowerCase();
                resolve(lower.includes('chrome.exe'));
            });
        });
    }

    /**
     * Безпечно завершує процеси Chrome, що займають порт 9222.
     * Спершу закриває браузер штатно через CDP (щоб зберегти cookies та зняти Lock профілю),
     * і лише за потреби завершує підтверджені процеси chrome.exe (ніколи не процес Node.js).
     */
    static async killChromeProcesses(port = 9222) {
        console.log(`🔧 [BrowserService] Завершення Chrome на порті ${port} (Server PID: ${process.pid})...`);

        // 1. Штатне закриття через активне CDP-підключення (якщо activeBrowser вже відключений — перепідключаємося)
        let browserClosedGracefully = false;
        try {
            let browserToClose =
                this.activeBrowser && this.activeBrowser.connected
                    ? this.activeBrowser
                    : null;
            if (!browserToClose) {
                browserToClose = await this.connectWithTimeout(port, 2500);
            }
            if (browserToClose) {
                await browserToClose.close().catch(() => {});
                browserClosedGracefully = true;
            }
        } catch {}
        this.activeBrowser = null;

        // Якщо браузер закривався штатно, чекаємо до 3.5 сек, поки Chrome збереже профіль і закриє HTTP CDP
        if (browserClosedGracefully) {
            for (let i = 0; i < 14; i++) {
                await delay(250);
                const active = await this.isPortActive(port);
                if (!active) {
                    console.log('✅ [BrowserService] Chrome завершено штатно (cookies та профіль збережено).');
                    await delay(300);
                    break;
                }
            }
        }

        // 2. Перевіряємо залишкові процеси chrome.exe на порту (тільки Local Address LISTENING, виключаючи Server PID)
        const candidatePids = await new Promise((resolve) => {
            exec(`netstat -ano | findstr :${port}`, (err, stdout) => {
                const pids = new Set();
                if (this.chromePid && this.chromePid !== process.pid) {
                    pids.add(this.chromePid);
                }
                if (!err && stdout) {
                    const lines = stdout.trim().split('\n');
                    for (const line of lines) {
                        const parts = line.trim().split(/\s+/);
                        // Формат Windows netstat: Proto LocalAddress ForeignAddress State PID
                        if (parts.length >= 5) {
                            const localAddr = parts[1] || '';
                            const state = (parts[3] || '').toUpperCase();
                            const pid = parseInt(parts[parts.length - 1], 10);
                            if (
                                localAddr.endsWith(`:${port}`) &&
                                state === 'LISTENING' &&
                                pid &&
                                !isNaN(pid) &&
                                pid > 0 &&
                                pid !== process.pid
                            ) {
                                pids.add(pid);
                            }
                        }
                    }
                }
                resolve([...pids]);
            });
        });

        const verifiedChromePids = [];
        for (const pid of candidatePids) {
            if (await this.isChromePid(pid)) {
                verifiedChromePids.push(pid);
            }
        }

        if (verifiedChromePids.length > 0) {
            console.log(`🛑 [BrowserService] Примусове завершення процесів chrome.exe PID: ${verifiedChromePids.join(', ')}`);
            await Promise.all(
                verifiedChromePids.map(
                    (pid) =>
                        new Promise((res) => {
                            exec(`taskkill /F /T /PID ${pid}`, () => res());
                        }),
                ),
            );
            await delay(1000);
        }

        this.chromePid = null;
    }

    /**
     * Очищає вміст папки профілю браузера
     */
    static async clearProfile() {
        console.log('🧹 Запуск процедури очищення папки профілю браузера...');
        await this.killChromeProcesses(9222);
        this.currentMode = null;
        await delay(1200);

        const profilePath = this.getProfilePath();
        if (fs.existsSync(profilePath)) {
            const entries = fs.readdirSync(profilePath);
            for (const entry of entries) {
                const fullPath = path.join(profilePath, entry);
                try {
                    fs.rmSync(fullPath, { recursive: true, force: true });
                } catch (err) {
                    console.warn(`⚠️ Не вдалося видалити ${fullPath}:`, err.message);
                }
            }
        } else {
            fs.mkdirSync(profilePath, { recursive: true });
        }

        const updated = this.getProfileSize();
        console.log(`✅ Профіль браузера успішно очищено. Новий розмір: ${updated.formatted}`);
        return { success: true, ...updated };
    }

    /**
     * Знаходить шлях до виконуваного файлу chrome.exe
     */
    static getChromePath() {
        const possiblePaths = [
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            process.env.CHROME_PATH,
        ].filter(Boolean);

        for (const p of possiblePaths) {
            if (fs.existsSync(p)) return p;
        }
        return 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
    }

    /**
     * Запускає екземпляр Chrome з вказаними параметрами (GUI або Headless)
     */
    static async launchChrome({ headless = false } = {}) {
        const chromeExe = this.getChromePath();
        const profilePath = this.getProfilePath();

        if (!fs.existsSync(chromeExe)) {
            throw new Error(`Виконуваний файл Chrome не знайдено за шляхом: ${chromeExe}`);
        }

        const args = [
            `--remote-debugging-port=9222`,
            `--user-data-dir=${profilePath}`,
            `--no-first-run`,
            `--no-default-browser-check`,
            `--disable-sync`,
            `--disable-gpu`,
        ];

        if (headless) {
            args.push('--headless=new');
            args.push('--window-size=1920,1080');
            console.log('🚀 Запуск Chrome у фоновому HEADLESS-режимі (Scraping without GB)...');
        } else {
            args.push('--start-maximized');
            console.log('🚀 Запуск Chrome з графічним вікном (GUI)...');
        }

        const child = spawn(chromeExe, args, {
            detached: true,
            stdio: 'ignore',
        });
        this.chromePid = child.pid || null;
        child.unref();
        console.log(`🆔 [BrowserService] Запущено процес Chrome PID: ${this.chromePid} (режим: ${headless ? 'headless' : 'gui'})`);

        let browser = null;
        for (let attempt = 1; attempt <= 15; attempt++) {
            await delay(1000);
            try {
                browser = await puppeteer.connect({
                    browserURL: 'http://127.0.0.1:9222',
                    defaultViewport: null,
                });
                break;
            } catch (err) {
                if (attempt === 15) {
                    throw new Error(`Chrome не відповідає на порті 9222 після 15 секунд (${err.message})`);
                }
            }
        }

        this.currentMode = headless ? 'headless' : 'gui';
        this.activeBrowser = browser;
        return browser;
    }

    /**
     * Гарантує доступність інстансу Chrome у потрібному режимі (GUI чи Headless).
     * Якщо режим змінився або вимагається перезавантаження (наприклад, для GBFP), перезапускає браузер.
     */
    static async ensureBrowser({ headless = false, forceRestart = false } = {}) {
        const targetMode = headless ? 'headless' : 'gui';

        let browser = await this.connectWithTimeout(9222, 2500);

        if (browser) {
            if (!forceRestart && this.currentMode === targetMode) {
                this.activeBrowser = browser;
                return browser;
            }

            console.log(`🔁 Перезавантаження браузера для переходу з [${this.currentMode || 'поточного'}] у режим [${targetMode}]...`);
            this.activeBrowser = browser;
            await this.killChromeProcesses(9222);
            await delay(800);
        }

        return await this.launchChrome({ headless });
    }
}
