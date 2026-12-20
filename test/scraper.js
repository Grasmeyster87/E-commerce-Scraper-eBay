import { exec } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import puppeteer from 'puppeteer-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';

// Enable Stealth plugin for basic anti-bot evasion
puppeteer.use(StealthPlugin());

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Scraper class for an individual eBay product page.
 * Connects to Chrome's remote debugging port (9222) using a local profile.
 */
export class ProductScraper {
    constructor(options = {}) {
        this.port = options.port || 9222;
        this.browserURL = `http://127.0.0.1:${this.port}`;
        this.profileDir = path.join(__dirname, 'browser_profile');
        this.debugDir = path.join(__dirname, 'debug');
        this.scriptPath = path.join(__dirname, 'launch_chrome.bat');
        this.browser = null;
        this.page = null;
    }

    /**
     * Checks whether Chrome is running on port 9222 and launches it automatically if not.
     */
    async ensureBrowser() {
        console.log(`🔍 Перевірка активної сесії Chrome на ${this.browserURL}...`);
        
        this.browser = await puppeteer
            .connect({
                browserURL: this.browserURL,
                defaultViewport: null,
            })
            .catch(() => null);

        if (!this.browser) {
            console.log(`🌐 Chrome не знайдено на порту ${this.port}. Запускаємо новий процес з профілем...`);
            
            // Launch launch_chrome.bat if it exists in the project folder
            if (fs.existsSync(this.scriptPath)) {
                exec(`"${this.scriptPath}"`, (err) => {
                    if (err) console.error('❌ Помилка виклику launch_chrome.bat:', err.message);
                });
            } else {
                // Launch Chrome directly if the batch script is missing
                const chromeCmd = `"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=${this.port} --user-data-dir="${this.profileDir}" --no-first-run --no-default-browser-check --disable-sync --start-maximized --disable-gpu`;
                exec(chromeCmd, (err) => {
                    if (err) console.error('❌ Помилка запуску Chrome:', err.message);
                });
            }

            // Wait for the debugging port to become available (up to 15 attempts, 1s each)
            for (let attempt = 1; attempt <= 15; attempt++) {
                try {
                    await delay(1000);
                    this.browser = await puppeteer.connect({
                        browserURL: this.browserURL,
                        defaultViewport: null,
                    });
                    console.log('✅ Успішно підключено до Chrome!');
                    break;
                } catch (e) {
                    if (attempt === 15) {
                        throw new Error(`Не вдалося підключитися до Chrome на ${this.browserURL} після 15 секунд очікування.`);
                    }
                }
            }
        } else {
            console.log('✅ Знайдено вже запущений Chrome з сесією відладки.');
        }

        const pages = await this.browser.pages();
        this.page = pages.length > 0 ? pages[0] : await this.browser.newPage();
        return { browser: this.browser, page: this.page };
    }

    /**
     * Handles the shipping country and postal code preferences modal.
     * Shown when browser_profile is empty (fresh profile).
     * Selects Ukraine (UA), enters postal code 39600, and clicks "Confirm".
     * @param {Object} page - Puppeteer page instance
     * @param {string} countryCode - Country code (default 'UA')
     * @param {string} postalCode - Postal code (default '39600')
     */
    async handleShippingPreferences(page, countryCode = 'UA', postalCode = '39600') {
        try {
            // Check whether the country selection form is present (select#country)
            const countrySelect = await page.$('select#country');
            if (!countrySelect) {
                console.log('ℹ️  Форма вибору країни доставки не виявлена — профіль вже налаштований.');
                return false;
            }

            console.log(`🌍 Виявлено форму вибору країни доставки. Встановлюємо: ${countryCode}, індекс: ${postalCode}`);

            // Select country from the dropdown
            await page.select('select#country', countryCode);
            await delay(800);

            // Clear postal code input and enter the new value
            const postalInput = await page.$('input#postalCode');
            if (postalInput) {
                await postalInput.click({ clickCount: 3 }); // select all text
                await delay(200);
                await postalInput.type(postalCode, { delay: 50 });
            }
            await delay(500);

            // Click the "Confirm" button using multiple strategies for reliability
            console.log('🔘 Шукаємо та натискаємо кнопку "Confirm"...');

            // Strategy 1: Direct DOM click via page.evaluate (most reliable)
            const clicked = await page.evaluate(() => {
                // Match button by common selectors
                const btn =
                    document.querySelector('button.submit-button') ||
                    document.querySelector('button.btn--primary[type="submit"]') ||
                    document.querySelector('button[type="submit"]');
                if (btn) {
                    btn.scrollIntoView({ block: 'center' });
                    btn.click();
                    return true;
                }
                // Fallback: locate button by exact text "Confirm"
                const allButtons = Array.from(document.querySelectorAll('button'));
                const confirmBtn = allButtons.find(b => b.textContent.trim() === 'Confirm');
                if (confirmBtn) {
                    confirmBtn.scrollIntoView({ block: 'center' });
                    confirmBtn.click();
                    return true;
                }
                return false;
            });

            if (clicked) {
                console.log('✅ Натиснуто кнопку "Confirm" — налаштування доставки збережено.');
            } else {
                // Strategy 2: Submit the form directly if button click did not trigger
                console.log('⚠️  Кнопку не знайдено, пробуємо сабміт форми напряму...');
                const submitted = await page.evaluate(() => {
                    const form = document.querySelector('form[action*="buyer-preferences"], form[action*="shipping-address"]');
                    if (form) {
                        form.submit();
                        return true;
                    }
                    return false;
                });
                if (submitted) {
                    console.log('✅ Форму відправлено через form.submit().');
                } else {
                    console.log('⚠️  Не вдалося ні натиснути кнопку, ні відправити форму.');
                }
            }

            // Wait for navigation after confirmation
            await delay(3000);

            return true;
        } catch (err) {
            console.log('⚠️  Помилка при обробці форми доставки:', err.message);
            return false;
        }
    }

    /**
     * Opens a product page by URL.
     * @param {string} url - eBay product page URL
     * @param {Object} options - Loading options (saveHtml, scroll)
     */
    async openProductPage(url, options = { saveHtml: true, scroll: true }) {
        await this.ensureBrowser();

        console.log(`🔗 Перехід на сторінку товару: ${url}`);
        await this.page.goto(url, {
            waitUntil: 'domcontentloaded',
            timeout: 60000,
        });

        // Wait for initial content mount
        await delay(2500);

        // Handle shipping preferences modal (appears on fresh profiles)
        const prefsHandled = await this.handleShippingPreferences(this.page);
        if (prefsHandled) {
            // If the form was handled, navigate back to the product page
            // because Confirm can redirect eBay to another page
            const currentUrl = this.page.url();
            if (!currentUrl.includes('/itm/')) {
                console.log('🔁 Повертаємось на сторінку товару після налаштування доставки...');
                await this.page.goto(url, {
                    waitUntil: 'domcontentloaded',
                    timeout: 60000,
                });
                await delay(2500);
            }
        }

        // Smooth scroll to trigger lazy-loaded images and sections
        if (options.scroll) {
            console.log('📜 Виконуємо скрол сторінки для тригера динамічних блоків...');
            await this.page.evaluate(async () => {
                await new Promise((resolve) => {
                    let totalHeight = 0;
                    const distance = 400;
                    const timer = setInterval(() => {
                        window.scrollBy(0, distance);
                        totalHeight += distance;
                        if (totalHeight >= 1600) {
                            clearInterval(timer);
                            window.scrollTo(0, 0); // Scroll back to top
                            resolve();
                        }
                    }, 150);
                });
            });
            await delay(1000);
        }

        // Save HTML snapshot for tag analysis
        let savedHtmlPath = null;
        if (options.saveHtml) {
            savedHtmlPath = await this.saveDebugHtml();
        }

        return {
            page: this.page,
            browser: this.browser,
            savedHtmlPath,
        };
    }

    /**
     * Saves the current page HTML into the debug/ folder.
     */
    async saveDebugHtml(filenamePrefix = 'product') {
        if (!fs.existsSync(this.debugDir)) {
            fs.mkdirSync(this.debugDir, { recursive: true });
        }

        const html = await this.page.content();
        const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
        const filepath = path.join(this.debugDir, `${filenamePrefix}_${timestamp}.html`);
        const latestPath = path.join(this.debugDir, 'latest_product.html');

        fs.writeFileSync(filepath, html, 'utf8');
        fs.writeFileSync(latestPath, html, 'utf8');

        console.log(`💾 HTML збережено: ${filepath}`);
        console.log(`💾 Також оновлено: ${latestPath}`);
        return filepath;
    }

    /**
     * Disconnects from Chrome without closing the browser window so the session stays alive.
     */
    async disconnect() {
        if (this.browser) {
            await this.browser.disconnect().catch(() => {});
            console.log('🔌 Відключено від відладочної сесії Chrome.');
        }
    }
}
