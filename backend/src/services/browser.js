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
 * Service for managing the Chrome browser instance and user profile directory.
 */
export class BrowserService {
    static activeBrowser = null;
    static chromePid = null;

    /**
     * Returns the absolute path to the browser_profile directory (creates it if missing).
     */
    static getProfilePath() {
        const profilePath = path.resolve(__dirname, '../../browser_profile');
        if (!fs.existsSync(profilePath)) {
            fs.mkdirSync(profilePath, { recursive: true });
        }
        return profilePath;
    }

    /**
     * Recursively calculates the total size of files in a directory in bytes.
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
                        // Ignore inaccessible system or temporary files
                    }
                }
            } catch {
                // Ignore directory read errors
            }
        }

        traverse(dirPath);
        return totalSize;
    }

    /**
     * Formats a byte count into a human-readable string (B, KB, MB, GB, TB).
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
     * Returns the browser profile folder size in bytes and formatted string.
     */
    static getProfileSize() {
        const profilePath = this.getProfilePath();
        const bytes = this.calculateDirectorySize(profilePath);
        const formatted = this.formatBytes(bytes);
        return { bytes, formatted };
    }

    /**
     * Checks whether Chrome's remote debugging port (9222) responds over HTTP.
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
     * Connects to Chrome via Puppeteer with a bounded timeout to avoid long socket hangs.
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
     * Checks via Windows tasklist whether the given PID belongs to Google Chrome (chrome.exe).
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
     * Safely terminates Chrome processes bound to port 9222.
     * Closes Chrome gracefully via CDP first (preserving cookies and releasing profile locks),
     * and only force-kills confirmed chrome.exe processes listening on the port (never Node.js).
     */
    static async killChromeProcesses(port = 9222) {
        console.log(`🔧 [BrowserService] Stopping Chrome on port ${port} (Server PID: ${process.pid})...`);

        // 1. Graceful shutdown via active CDP connection (reconnect if activeBrowser is disconnected)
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

        // If closed gracefully, wait up to 3.5s for Chrome to flush the profile and release HTTP CDP
        if (browserClosedGracefully) {
            for (let i = 0; i < 14; i++) {
                await delay(250);
                const active = await this.isPortActive(port);
                if (!active) {
                    console.log('✅ [BrowserService] Chrome closed gracefully (cookies and profile saved).');
                    await delay(300);
                    break;
                }
            }
        }

        // 2. Check for lingering chrome.exe processes (only Local Address LISTENING, excluding Server PID)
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
                        // Windows netstat format: Proto LocalAddress ForeignAddress State PID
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
            console.log(`🛑 [BrowserService] Force-killing chrome.exe PID: ${verifiedChromePids.join(', ')}`);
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
     * Clears the contents of the browser profile directory.
     */
    static async clearProfile() {
        console.log('🧹 Starting browser profile cleanup...');
        await this.killChromeProcesses(9222);
        await delay(1200);

        const profilePath = this.getProfilePath();
        if (fs.existsSync(profilePath)) {
            const entries = fs.readdirSync(profilePath);
            for (const entry of entries) {
                const fullPath = path.join(profilePath, entry);
                try {
                    fs.rmSync(fullPath, { recursive: true, force: true });
                } catch (err) {
                    console.warn(`⚠️ Failed to delete ${fullPath}:`, err.message);
                }
            }
        } else {
            fs.mkdirSync(profilePath, { recursive: true });
        }

        const updated = this.getProfileSize();
        console.log(`✅ Browser profile cleared successfully. New size: ${updated.formatted}`);
        return { success: true, ...updated };
    }

    /**
     * Resolves the executable path to chrome.exe.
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
     * Launches a standard Chrome instance with remote debugging enabled.
     */
    static async launchChrome() {
        const chromeExe = this.getChromePath();
        const profilePath = this.getProfilePath();

        if (!fs.existsSync(chromeExe)) {
            throw new Error(`Chrome executable not found at path: ${chromeExe}`);
        }

        const args = [
            `--remote-debugging-port=9222`,
            `--user-data-dir=${profilePath}`,
            `--no-first-run`,
            `--no-default-browser-check`,
            `--disable-sync`,
            `--disable-gpu`,
            `--start-maximized`,
        ];

        console.log('🚀 Launching Chrome browser...');

        const child = spawn(chromeExe, args, {
            detached: true,
            stdio: 'ignore',
        });
        this.chromePid = child.pid || null;
        child.unref();
        console.log(`🆔 [BrowserService] Spawned Chrome PID: ${this.chromePid}`);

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
                    throw new Error(`Chrome did not respond on port 9222 after 15 seconds (${err.message})`);
                }
            }
        }

        this.activeBrowser = browser;
        return browser;
    }

    /**
     * Ensures a Chrome instance is running and reachable on port 9222.
     */
    static async ensureBrowser({ forceRestart = false } = {}) {
        let browser = await this.connectWithTimeout(9222, 2500);

        if (browser) {
            if (!forceRestart) {
                this.activeBrowser = browser;
                return browser;
            }

            console.log('🔁 Restarting Chrome browser...');
            this.activeBrowser = browser;
            await this.killChromeProcesses(9222);
            await delay(800);
        }

        return await this.launchChrome();
    }
}
