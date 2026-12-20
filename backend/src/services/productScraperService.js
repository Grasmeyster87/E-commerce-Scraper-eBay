import path from 'path';
import fs from 'fs';
import puppeteer from 'puppeteer-extra';
import { exec } from 'child_process';
import { fileURLToPath } from 'url';
import { ProductParser } from './productParser.js';
import { DBService } from '../utils/dbService.js';
import { SettingsDBService } from '../utils/settingsDbService.js';
import { BrowserService } from './browser.js';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Service for scraping detailed pages of each product.
 * Stores data in a separate "${tableName}_goods" table,
 * and optionally saves HTML and downloads media files into a folder named after the product table.
 * Supports resuming interrupted scraping and maintaining log_activ_table.txt and log_activ_table.json logs.
 */
export class ProductScraperService {
    static jobs = {};

    /**
     * Connects to the Chrome browser. Uses BrowserService to ensure an active browser instance.
     */
    static async connectBrowser() {
        return await BrowserService.ensureBrowser();
    }

    /**
     * Handles the shipping country and postal code selection modal.
     * @param {Object} page - Puppeteer page instance
     * @param {string} countryCode - Country code (default 'UA')
     * @param {string} postalCode - Postal code (default '39600')
     */
    static async handleShippingPreferences(page, countryCode = 'UA', postalCode = '39600') {
        try {
            const countrySelect = await page.$('select#country');
            if (!countrySelect) {
                return false;
            }

            console.log(`🌍 Виявлено форму вибору країни доставки. Встановлюємо: ${countryCode}, індекс: ${postalCode}`);

            await page.select('select#country', countryCode);
            await delay(800);

            const postalInput = await page.$('input#postalCode');
            if (postalInput) {
                await postalInput.click({ clickCount: 3 });
                await delay(200);
                await postalInput.type(postalCode, { delay: 50 });
            }
            await delay(500);

            const clicked = await page.evaluate(() => {
                const btn =
                    document.querySelector('button.submit-button') ||
                    document.querySelector('button.btn--primary[type="submit"]') ||
                    document.querySelector('button[type="submit"]');
                if (btn) {
                    btn.scrollIntoView({ block: 'center' });
                    btn.click();
                    return true;
                }
                const allButtons = Array.from(document.querySelectorAll('button'));
                const confirmBtn = allButtons.find((b) => b.textContent.trim() === 'Confirm');
                if (confirmBtn) {
                    confirmBtn.scrollIntoView({ block: 'center' });
                    confirmBtn.click();
                    return true;
                }
                return false;
            });

            if (!clicked) {
                await page.evaluate(() => {
                    const form = document.querySelector('form[action*="buyer-preferences"], form[action*="shipping-address"]');
                    if (form) form.submit();
                });
            }

            await delay(3000);
            return true;
        } catch (err) {
            console.log('⚠️ Помилка при обробці форми доставки:', err.message);
            return false;
        }
    }

    /**
     * Downloads an individual media file (image, video, document) to disk.
     * @param {string} fileUrl - Direct file URL
     * @param {string} destPath - Destination file path
     * @param {number} timeout - Request timeout in milliseconds
     * @returns {Promise<boolean>}
     */
    static async downloadMediaFile(fileUrl, destPath, timeout = 25000) {
        if (!fileUrl || !fileUrl.startsWith('http')) return false;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeout);

        try {
            const res = await fetch(fileUrl, {
                signal: controller.signal,
                headers: {
                    'User-Agent':
                        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                    Referer: 'https://www.ebay.com/',
                },
            });
            clearTimeout(timeoutId);

            if (!res.ok) return false;
            const arrayBuffer = await res.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);
            fs.writeFileSync(destPath, buffer);
            return true;
        } catch {
            clearTimeout(timeoutId);
            return false;
        }
    }

    /**
     * Appends an entry to the plain-text log file log_activ_table.txt
     */
    static appendTxtLog(tableFolder, message) {
        try {
            const txtLogPath = path.join(tableFolder, 'log_activ_table.txt');
            const timestamp = new Date().toISOString().replace('T', ' ').substring(0, 19);
            fs.appendFileSync(txtLogPath, `[${timestamp}] ${message}\n`, 'utf8');
        } catch (err) {
            console.error('⚠️ Помилка запису в log_activ_table.txt:', err.message);
        }
    }

    /**
     * Updates the status of an individual item in the JSON log log_activ_table.json
     */
    static updateItemLog(tableFolder, logData, item) {
        try {
            if (!logData.items) logData.items = {};
            if (item && item.card_id) {
                logData.items[item.card_id] = {
                    ...logData.items[item.card_id],
                    ...item,
                    lastUpdated: new Date().toISOString(),
                };
            }

            let completed = 0;
            let failed = 0;
            for (const it of Object.values(logData.items)) {
                if (it.status === 'completed') completed++;
                else if (it.status === 'error') failed++;
            }

            logData.completedCount = completed;
            logData.failedCount = failed;
            logData.isFullyFinished = logData.totalCards > 0 && logData.completedCount >= logData.totalCards;
            logData.lastUpdated = new Date().toISOString();

            const jsonLogPath = path.join(tableFolder, 'log_activ_table.json');
            fs.writeFileSync(jsonLogPath, JSON.stringify(logData, null, 2), 'utf8');
        } catch (err) {
            console.error('⚠️ Помилка оновлення log_activ_table.json:', err.message);
        }
    }

    /**
     * Checks and initializes the product folder and log files (log_activ_table.txt and log_activ_table.json).
     * Synchronizes state with the SQLite database (determines which products are already saved).
     */
    static async ensureTableFolderAndLog(tableFolder, tableName, productTableName, totalCards, dbSettings) {
        let isFolderNewlyCreated = false;
        if (!fs.existsSync(tableFolder)) {
            fs.mkdirSync(tableFolder, { recursive: true });
            isFolderNewlyCreated = true;
        }

        const jsonLogPath = path.join(tableFolder, 'log_activ_table.json');
        const txtLogPath = path.join(tableFolder, 'log_activ_table.txt');

        let logData = null;
        if (fs.existsSync(jsonLogPath)) {
            try {
                const raw = fs.readFileSync(jsonLogPath, 'utf8');
                logData = JSON.parse(raw);
            } catch (err) {
                console.warn('⚠️ Помилка парсингу log_activ_table.json, створюємо оновлений:', err.message);
            }
        }

        if (!logData) {
            logData = {
                tableName,
                productTableName,
                folder: tableFolder,
                status: 'idle',
                totalCards: totalCards,
                completedCount: 0,
                failedCount: 0,
                isFullyFinished: false,
                startedAt: new Date().toISOString(),
                lastUpdated: new Date().toISOString(),
                items: {},
            };
        } else {
            logData.totalCards = totalCards;
            logData.tableName = tableName;
            logData.productTableName = productTableName;
            logData.folder = tableFolder;
        }

        // Ensure the products table exists in the SQLite database
        try {
            await DBService.createProductTable(dbSettings, tableName);
        } catch (tblErr) {
            console.warn('⚠️ Помилка створення таблиці товарів:', tblErr.message);
        }

        // Sync with database: retrieve list of products already stored in DB
        const completedCardIds = new Set();
        try {
            const existingGoodsList = await DBService.getProductDetailsList(dbSettings, tableName);
            for (const item of existingGoodsList) {
                if (item.card_id) {
                    completedCardIds.add(String(item.card_id));
                    if (!logData.items[item.card_id] || logData.items[item.card_id].status !== 'completed') {
                        logData.items[item.card_id] = {
                            card_id: item.card_id,
                            itemId: item.itemId || '',
                            title: item.title || '',
                            url: item.url || '',
                            status: 'completed',
                            scrapedAt: item.scrapedAt || new Date().toISOString(),
                            htmlSaved: !!item.htmlFilePath,
                            mediaSaved: !!item.mediaFolderPath,
                        };
                    }
                }
            }
        } catch {}

        // Check products already marked as completed in logData.items
        for (const [cardId, itemInfo] of Object.entries(logData.items || {})) {
            if (itemInfo.status === 'completed') {
                completedCardIds.add(String(cardId));
            }
        }

        logData.completedCount = completedCardIds.size;
        logData.isFullyFinished = logData.totalCards > 0 && logData.completedCount >= logData.totalCards;
        logData.lastUpdated = new Date().toISOString();

        // Write the updated JSON log
        fs.writeFileSync(jsonLogPath, JSON.stringify(logData, null, 2), 'utf8');

        // Create initial header if the text log does not exist yet
        if (!fs.existsSync(txtLogPath)) {
            const header = [
                '======================================================================',
                `ЖУРНАЛ СКРАПІНГУ ТОВАРІВ ДЛЯ ТАБЛИЦІ: ${tableName}`,
                `Таблиця товарів: ${productTableName}`,
                `Папка: ${tableFolder}`,
                `Створено: ${new Date().toISOString().replace('T', ' ').substring(0, 19)}`,
                `Всього карток у таблиці посилань: ${totalCards}`,
                `Вже збережено товарів: ${completedCardIds.size}`,
                `Повний скрапінг завершено: ${logData.isFullyFinished ? 'ТАК' : 'НІ'}`,
                '======================================================================\n',
            ].join('\n');
            fs.writeFileSync(txtLogPath, header, 'utf8');
        }

        return {
            logData,
            completedCardIds,
            isFolderNewlyCreated,
            jsonLogPath,
            txtLogPath,
        };
    }

    /**
     * Retrieves readiness status and progress for an active table
     */
    static async checkExistingTableStatus(tableName, dbSettings) {
        if (!tableName) {
            throw new Error('Не вказано назву таблиці');
        }

        const db = await DBService.connect(dbSettings);
        let cards = [];
        try {
            cards = await DBService.all(db, `SELECT * FROM ${tableName}`);
        } catch (err) {
            db.close();
            throw new Error(`Таблицю "${tableName}" не знайдено або не вдалося прочитати: ${err.message}`);
        }
        db.close();

        const productTableName = `${tableName}_goods`;
        const dbPath = DBService.getDbPath(dbSettings);
        const dbDir = path.dirname(dbPath);
        const tableFolder = path.join(dbDir, productTableName);
        const folderExists = fs.existsSync(tableFolder);

        const { logData, completedCardIds } = await this.ensureTableFolderAndLog(
            tableFolder,
            tableName,
            productTableName,
            cards.length,
            dbSettings
        );

        const totalCards = cards.length;
        const completedCount = completedCardIds.size;
        const pendingCount = Math.max(0, totalCards - completedCount);
        const isFullyFinished = totalCards > 0 && completedCount >= totalCards;
        const meta = await SettingsDBService.getTableMetadata(tableName).catch(() => null);
        const totalPages = meta?.pagesCount || Math.max(1, Math.ceil(totalCards / (meta?.itemsPerPage || 60)));

        let recentLogs = [];
        const txtLogPath = path.join(tableFolder, 'log_activ_table.txt');
        if (fs.existsSync(txtLogPath)) {
            try {
                const lines = fs.readFileSync(txtLogPath, 'utf8').split('\n').filter(Boolean);
                recentLogs = lines.slice(-25);
            } catch {}
        }

        return {
            tableName,
            productTableName,
            folderPath: tableFolder,
            folderExists,
            totalCards,
            totalPages,
            completedCount,
            pendingCount,
            isFullyFinished,
            status: logData.status || (isFullyFinished ? 'completed' : 'idle'),
            logJson: logData,
            recentLogs,
        };
    }

    /**
     * Starts a background product scraping job for an existing table with SSE streaming support.
     */
    static async runExistingTableJob(jobId, tableName, dbSettings, options = {}) {
        const job = this.jobs[jobId];
        if (!job) return;

        const sendEvent = (data) => {
            if (!Array.isArray(job.eventHistory)) {
                job.eventHistory = [];
            }
            job.eventHistory.push(data);
            if (job.res) {
                job.res.write(`data: ${JSON.stringify(data)}\n\n`);
            }
        };

        const {
            saveProductHtml = false,
            saveProductMedia = false,
            pageDelays = [1500],
        } = options;

        let browser = null;
        try {
            const db = await DBService.connect(dbSettings);
            let cards = [];
            try {
                cards = await DBService.all(db, `SELECT * FROM ${tableName}`);
            } finally {
                db.close();
            }

            if (!cards || cards.length === 0) {
                job.status = 'error';
                job.isDone = true;
                sendEvent({ type: 'error', message: 'У таблиці немає карток або посилань для скрапінгу.' });
                return;
            }

            const productTableName = await DBService.createProductTable(dbSettings, tableName);
            const dbPath = DBService.getDbPath(dbSettings);
            const dbDir = path.dirname(dbPath);
            const tableFolder = path.join(dbDir, productTableName);

            const { logData, completedCardIds, isFolderNewlyCreated } = await this.ensureTableFolderAndLog(
                tableFolder,
                tableName,
                productTableName,
                cards.length,
                dbSettings
            );

            logData.status = 'running';
            this.appendTxtLog(
                tableFolder,
                `>>> ЗАПУСК СЕСІЇ СКРАПІНГУ ІСНУЮЧОЇ ТАБЛИЦІ [Завдання ${jobId}] | HTML: ${saveProductHtml} | Media: ${saveProductMedia}`
            );

            // Find cards that have not been successfully scraped yet
            const pendingCards = cards.filter((c) => !completedCardIds.has(String(c.id)));
            const meta = await SettingsDBService.getTableMetadata(tableName).catch(() => null);
            const totalPages = meta?.pagesCount || Math.max(1, Math.ceil(cards.length / (meta?.itemsPerPage || 60)));

            sendEvent({
                type: 'init',
                tableName,
                productTableName,
                tableFolder,
                folderExists: !isFolderNewlyCreated,
                totalCards: cards.length,
                totalPages,
                completedCount: completedCardIds.size,
                pendingCount: pendingCards.length,
                isFullyFinished: cards.length > 0 && completedCardIds.size >= cards.length,
            });

            // If all cards have already been scraped
            if (pendingCards.length === 0) {
                logData.status = 'completed';
                logData.isFullyFinished = true;
                this.updateItemLog(tableFolder, logData, {});
                this.appendTxtLog(tableFolder, `[ЗАВЕРШЕНО] Всі ${cards.length} товарів уже успішно скраплені раніше.`);

                job.isDone = true;
                sendEvent({
                    type: 'finish',
                    totalCards: cards.length,
                    completedCount: cards.length,
                    failedCount: 0,
                    isFullyFinished: true,
                    cancelled: false,
                    message: 'Всі товари вже скраплені.',
                });
                return;
            }

            // Connect to the browser (automatically launches Chrome if needed)
            console.log(
                `🌐 [ProductScraper] Підключення до браузера для "${tableName}" (pending: ${pendingCards.length})`
            );
            try {
                browser = await this.connectBrowser();
                console.log(`✅ [ProductScraper] Браузер підключено. Починаємо цикл товарів...`);
            } catch (browserErr) {
                job.status = 'error';
                job.isDone = true;
                logData.status = 'error';
                console.error(`❌ [ProductScraper] Помилка connectBrowser:`, browserErr);
                this.appendTxtLog(tableFolder, `[ПОМИЛКА БРАУЗЕРА] ${browserErr.message}`);
                sendEvent({ type: 'error', message: `Помилка підключення до Chrome: ${browserErr.message}` });
                return;
            }

            job.status = 'running';

            for (let i = 0; i < pendingCards.length; i++) {
                if (job.isCancelled) {
                    this.appendTxtLog(tableFolder, `[СКАСОВАНО] Скрапінг зупинено користувачем.`);
                    logData.status = 'cancelled';
                    break;
                }

                while (job.isPaused) {
                    await delay(500);
                    if (job.isCancelled) break;
                }

                if (job.isCancelled) break;

                const card = pendingCards[i];
                const currentIndex = completedCardIds.size + 1;

                if (!card.url || !card.url.includes('/itm/')) {
                    this.appendTxtLog(
                        tableFolder,
                        `[ПРОПУСК] [${currentIndex}/${cards.length}] Картка ${card.id} не має валідного /itm/ посилання: ${card.url || 'порожньо'}`
                    );
                    this.updateItemLog(tableFolder, logData, {
                        card_id: card.id,
                        url: card.url,
                        status: 'skipped',
                        error: 'Недійсне посилання на товар',
                    });
                    sendEvent({
                        type: 'progress',
                        current: currentIndex,
                        total: cards.length,
                        card_id: card.id,
                        url: card.url,
                        status: 'skipped',
                        message: 'Пропущено (немає /itm/)',
                    });
                    continue;
                }

                sendEvent({
                    type: 'item_start',
                    current: currentIndex,
                    total: cards.length,
                    card_id: card.id,
                    url: card.url,
                });

                let productPage = null;
                try {
                    productPage = await browser.newPage();
                    await productPage.goto(card.url, {
                        waitUntil: 'domcontentloaded',
                        timeout: 60000,
                    });

                    await delay(2000);

                    // Handle shipping preferences form
                    const prefsHandled = await this.handleShippingPreferences(productPage);
                    if (prefsHandled) {
                        const currentUrl = productPage.url();
                        if (!currentUrl.includes('/itm/')) {
                            await productPage.goto(card.url, {
                                waitUntil: 'domcontentloaded',
                                timeout: 60000,
                            });
                            await delay(2000);
                        }
                    }

                    // Lazy scroll to trigger media loading
                    await productPage.evaluate(async () => {
                        await new Promise((resolve) => {
                            let totalHeight = 0;
                            const distance = 400;
                            const timer = setInterval(() => {
                                window.scrollBy(0, distance);
                                totalHeight += distance;
                                if (totalHeight >= 1600) {
                                    clearInterval(timer);
                                    window.scrollTo(0, 0);
                                    resolve();
                                }
                            }, 150);
                        });
                    });
                    await delay(1000);

                    // 1. Parse product data
                    const productData = await ProductParser.parseProduct(productPage);
                    if (!productData.title) {
                        const pageTitle = await productPage.title().catch(() => '');
                        const pageUrl = productPage.url();
                        console.warn(
                            `⚠️ [ProductScraper] Не вдалося визначити назву товару ${card.id}. Title: "${pageTitle}" | URL: ${pageUrl}`
                        );
                    }
                    // 2. Parse description
                    const descriptionData = await ProductParser.parseDescription(productPage);

                    if (job.isCancelled || job.tableDeleted) break;

                    // 3. Save HTML and media
                    let htmlFilePath = null;
                    let mediaFolderPath = null;
                    let mediaCount = 0;

                    if (saveProductHtml || saveProductMedia) {
                        const rawTitle = productData.title || card.id || `item_${productData.itemId}`;
                        const safeTitle =
                            rawTitle
                                .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
                                .replace(/\s+/g, ' ')
                                .trim()
                                .substring(0, 80) || card.id;

                        const productFolder = path.join(tableFolder, safeTitle);
                        if (!fs.existsSync(productFolder)) {
                            fs.mkdirSync(productFolder, { recursive: true });
                        }

                        if (saveProductHtml) {
                            const htmlContent = await productPage.content();
                            htmlFilePath = path.join(productFolder, 'product.html');
                            fs.writeFileSync(htmlFilePath, htmlContent, 'utf8');
                        }

                        if (saveProductMedia) {
                            const mediaDir = path.join(productFolder, 'media');
                            if (!fs.existsSync(mediaDir)) {
                                fs.mkdirSync(mediaDir, { recursive: true });
                            }
                            mediaFolderPath = mediaDir;

                            const mediaUrls = new Set();
                            if (Array.isArray(productData.images)) {
                                productData.images.forEach((u) => {
                                    if (u) mediaUrls.add(u);
                                });
                            }
                            if (Array.isArray(productData.galleryLinks)) {
                                productData.galleryLinks.forEach((item) => {
                                    if (
                                        item &&
                                        item.url &&
                                        ['image', 'video', 'presentation/document'].includes(item.type)
                                    ) {
                                        mediaUrls.add(item.url);
                                    }
                                });
                            }

                            let idx = 1;
                            for (const mediaUrl of mediaUrls) {
                                try {
                                    let ext = '.jpg';
                                    try {
                                        const pathname = new URL(mediaUrl).pathname;
                                        const matchExt = pathname.match(/\.([a-zA-Z0-9]{3,5})$/);
                                        if (matchExt) ext = `.${matchExt[1]}`;
                                    } catch {}

                                    const filename = `media_${String(idx).padStart(2, '0')}${ext}`;
                                    const destPath = path.join(mediaDir, filename);
                                    const ok = await this.downloadMediaFile(mediaUrl, destPath);
                                    if (ok) mediaCount++;
                                    idx++;
                                } catch {}
                            }
                        }
                    }

                    // 4. Save to SQLite
                    await DBService.insertProductDetails(dbSettings, tableName, {
                        card_id: card.id,
                        itemId: productData.itemId,
                        title: productData.title,
                        price: productData.price,
                        approxPrice: productData.approxPrice,
                        condition: productData.condition,
                        availability: productData.availability,
                        shipping: productData.shipping,
                        returnsPolicy: productData.returnsPolicy,
                        seller: productData.seller,
                        breadcrumbs: productData.breadcrumbs,
                        itemSpecifics: productData.itemSpecifics,
                        images: productData.images,
                        galleryLinks: productData.galleryLinks,
                        descriptionText: descriptionData.text,
                        descriptionHtml: descriptionData.html,
                        descriptionStructured: descriptionData.structuredData,
                        htmlFilePath,
                        mediaFolderPath,
                        url: card.url,
                        scrapedAt: new Date().toISOString(),
                    });

                    completedCardIds.add(String(card.id));

                    // 5. Update logs
                    this.updateItemLog(tableFolder, logData, {
                        card_id: card.id,
                        itemId: productData.itemId,
                        title: productData.title,
                        url: card.url,
                        status: 'completed',
                        scrapedAt: new Date().toISOString(),
                        htmlSaved: !!htmlFilePath,
                        mediaCount,
                    });

                    this.appendTxtLog(
                        tableFolder,
                        `[УСПІХ] [${completedCardIds.size}/${cards.length}] ID: ${card.id} | ${productData.title || 'Без назви'} | URL: ${card.url}`
                    );

                    sendEvent({
                        type: 'progress',
                        current: completedCardIds.size,
                        total: cards.length,
                        card_id: card.id,
                        title: productData.title,
                        url: card.url,
                        status: 'completed',
                    });
                } catch (itemErr) {
                    if (job.tableDeleted) break;
                    console.error(`❌ Помилка скрапінгу товару ${card.url}:`, itemErr.message);

                    this.updateItemLog(tableFolder, logData, {
                        card_id: card.id,
                        url: card.url,
                        status: 'error',
                        error: itemErr.message,
                        scrapedAt: new Date().toISOString(),
                    });

                    this.appendTxtLog(
                        tableFolder,
                        `[ПОМИЛКА] [${currentIndex}/${cards.length}] ID: ${card.id} | URL: ${card.url} | ${itemErr.message}`
                    );

                    sendEvent({
                        type: 'progress',
                        current: completedCardIds.size,
                        total: cards.length,
                        card_id: card.id,
                        url: card.url,
                        status: 'error',
                        error: itemErr.message,
                    });
                } finally {
                    if (productPage) {
                        await productPage.close().catch(() => {});
                    }
                }

                if (job.isCancelled || job.tableDeleted) break;

                // Delay between products
                const delayMs = Array.isArray(pageDelays) && pageDelays.length > 0 ? pageDelays[0] : 1500;
                await delay(delayMs);
            }

            logData.isFullyFinished = cards.length > 0 && completedCardIds.size >= cards.length;
            logData.status = job.isCancelled
                ? 'cancelled'
                : logData.isFullyFinished
                  ? 'completed'
                  : 'interrupted';

            if (!job.tableDeleted && fs.existsSync(tableFolder)) {
                this.updateItemLog(tableFolder, logData, {});
            }

            const finishMsg = job.isCancelled
                ? `[СКАСОВАНО] Завдання зупинено користувачем. Збережено: ${completedCardIds.size}/${cards.length}.`
                : `[СЕСІЯ ЗАВЕРШЕНА] Опрацьовано: ${completedCardIds.size}/${cards.length}. Повний скрапінг: ${logData.isFullyFinished ? 'ТАК' : 'НІ'}`;
            if (!job.tableDeleted && fs.existsSync(tableFolder)) {
                this.appendTxtLog(tableFolder, finishMsg);
            }

            job.isDone = true;
            sendEvent({
                type: 'finish',
                totalCards: cards.length,
                completedCount: completedCardIds.size,
                failedCount: logData.failedCount,
                isFullyFinished: logData.isFullyFinished,
                cancelled: job.isCancelled,
                message: finishMsg,
            });
        } catch (err) {
            console.error('❌ Критична помилка у runExistingTableJob:', err);
            job.status = 'error';
            job.isDone = true;
            sendEvent({ type: 'error', message: err.message });
        } finally {
            if (browser) {
                await browser.disconnect().catch(() => {});
            }
        }
    }

    /**
     * Main method: scrapes detailed information for a list of product cards.
     * Used during normal search with automatic page scraping.
     * @param {Array<Object>} cards - Array of processed search cards (contains id, url, etc.)
     * @param {string} tableName - Name of the active search table
     * @param {Object} dbSettings - Database settings
     * @param {Object} options - Saving options (saveProductHtml, saveProductMedia, pageDelays)
     */
    static async scrapeProductsForCards(cards, tableName, dbSettings, options = {}) {
        const { saveProductHtml = false, saveProductMedia = false, pageDelays = [1500] } = options;

        if (!cards || cards.length === 0) return;

        // Create a separate table for products: "${tableName}_goods"
        const productTableName = await DBService.createProductTable(dbSettings, tableName);

        // Determine file storage path: create a folder named after the products table
        const dbPath = DBService.getDbPath(dbSettings);
        const dbDir = path.dirname(dbPath);
        const tableFolder = path.join(dbDir, productTableName);

        // Initialize or update logs and check existing products
        const { logData, completedCardIds } = await this.ensureTableFolderAndLog(
            tableFolder,
            tableName,
            productTableName,
            cards.length,
            dbSettings
        );

        console.log(`\n======================================================================`);
        console.log(`🛍️ ЗАПУСК СКРАПІНГУ СТОРІНОК ТОВАРІВ (Всього: ${cards.length})`);
        console.log(`🗄️ Таблиця товарів: "${productTableName}"`);
        console.log(`📁 Директорія таблиці товарів: "${tableFolder}"`);
        console.log(`💾 Збереження HTML: ${saveProductHtml ? 'УВІМКНЕНО' : 'ВИМКНЕНО'}`);
        console.log(`🖼️ Збереження фото/медіа: ${saveProductMedia ? 'УВІМКНЕНО' : 'ВИМКНЕНО'}`);
        console.log(`🔎 Вже збережено раніше: ${completedCardIds.size} / ${cards.length}`);
        console.log(`======================================================================\n`);

        this.appendTxtLog(
            tableFolder,
            `>>> ЗАПУСК СЕСІЇ СКРАПІНГУ ПІД ЧАС ПОШУКУ (Всього: ${cards.length}, збережено раніше: ${completedCardIds.size})`
        );

        let browser = null;
        try {
            browser = await this.connectBrowser();
        } catch (e) {
            console.error('❌ Не вдалося підключитися до Chrome на порт 9222 для скрапінгу товарів:', e.message);
            this.appendTxtLog(tableFolder, `[ПОМИЛКА БРАУЗЕРА] ${e.message}`);
            return;
        }

        try {
            let processedInThisRun = 0;

            for (let i = 0; i < cards.length; i++) {
                const card = cards[i];

                if (!card.url || !card.url.includes('/itm/')) {
                    console.log(`⏩ [${i + 1}/${cards.length}] Пропуск картки ${card.id} (немає валідного посилання на товар eBay)`);
                    this.updateItemLog(tableFolder, logData, {
                        card_id: card.id,
                        url: card.url,
                        status: 'skipped',
                        error: 'Недійсне посилання на товар',
                    });
                    continue;
                }

                // Check whether this product was already downloaded earlier
                if (completedCardIds.has(String(card.id))) {
                    console.log(`⏩ [${i + 1}/${cards.length}] Пропуск картки ${card.id} (вже успішно збережено в базі та папці)`);
                    continue;
                }

                console.log(`\n📦 [${i + 1}/${cards.length}] Скрапінг товару: ${card.url}`);
                let productPage = null;

                try {
                    // Open the product in a separate tab without disturbing the search page
                    productPage = await browser.newPage();
                    await productPage.goto(card.url, {
                        waitUntil: 'domcontentloaded',
                        timeout: 60000,
                    });

                    await delay(2000);

                    // Check and confirm shipping country/postal code
                    const prefsHandled = await this.handleShippingPreferences(productPage);
                    if (prefsHandled) {
                        const currentUrl = productPage.url();
                        if (!currentUrl.includes('/itm/')) {
                            console.log('🔁 Повертаємось на сторінку товару після налаштування доставки...');
                            await productPage.goto(card.url, {
                                waitUntil: 'domcontentloaded',
                                timeout: 60000,
                            });
                            await delay(2000);
                        }
                    }

                    // Smooth scroll to load lazy blocks and images
                    await productPage.evaluate(async () => {
                        await new Promise((resolve) => {
                            let totalHeight = 0;
                            const distance = 400;
                            const timer = setInterval(() => {
                                window.scrollBy(0, distance);
                                totalHeight += distance;
                                if (totalHeight >= 1600) {
                                    clearInterval(timer);
                                    window.scrollTo(0, 0);
                                    resolve();
                                }
                            }, 150);
                        });
                    });
                    await delay(1000);

                    // 1. Parse main product data
                    const productData = await ProductParser.parseProduct(productPage);

                    // 2. Parse product description from iframe
                    const descriptionData = await ProductParser.parseDescription(productPage);

                    // 3. Save HTML and media into a subfolder named after the product
                    let htmlFilePath = null;
                    let mediaFolderPath = null;
                    let mediaCount = 0;

                    if (saveProductHtml || saveProductMedia) {
                        const rawTitle = productData.title || card.id || `item_${productData.itemId}`;
                        const safeTitle =
                            rawTitle
                                .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
                                .replace(/\s+/g, ' ')
                                .trim()
                                .substring(0, 80) || card.id;

                        const productFolder = path.join(tableFolder, safeTitle);
                        if (!fs.existsSync(productFolder)) {
                            fs.mkdirSync(productFolder, { recursive: true });
                        }

                        // Save HTML
                        if (saveProductHtml) {
                            const htmlContent = await productPage.content();
                            htmlFilePath = path.join(productFolder, 'product.html');
                            fs.writeFileSync(htmlFilePath, htmlContent, 'utf8');
                            console.log(`💾 HTML збережено: ${htmlFilePath}`);
                        }

                        // Save photos, videos, presentations
                        if (saveProductMedia) {
                            const mediaDir = path.join(productFolder, 'media');
                            if (!fs.existsSync(mediaDir)) {
                                fs.mkdirSync(mediaDir, { recursive: true });
                            }
                            mediaFolderPath = mediaDir;

                            const mediaUrls = new Set();
                            if (Array.isArray(productData.images)) {
                                productData.images.forEach((u) => {
                                    if (u) mediaUrls.add(u);
                                });
                            }
                            if (Array.isArray(productData.galleryLinks)) {
                                productData.galleryLinks.forEach((item) => {
                                    if (
                                        item &&
                                        item.url &&
                                        ['image', 'video', 'presentation/document'].includes(item.type)
                                    ) {
                                        mediaUrls.add(item.url);
                                    }
                                });
                            }

                            let idx = 1;
                            for (const mediaUrl of mediaUrls) {
                                try {
                                    let ext = '.jpg';
                                    try {
                                        const pathname = new URL(mediaUrl).pathname;
                                        const matchExt = pathname.match(/\.([a-zA-Z0-9]{3,5})$/);
                                        if (matchExt) ext = `.${matchExt[1]}`;
                                    } catch {}

                                    const filename = `media_${String(idx).padStart(2, '0')}${ext}`;
                                    const destPath = path.join(mediaDir, filename);
                                    const ok = await this.downloadMediaFile(mediaUrl, destPath);
                                    if (ok) mediaCount++;
                                    idx++;
                                } catch {}
                            }
                            console.log(`🖼️ Завантажено ${mediaCount}/${mediaUrls.size} медіа-файлів у: ${mediaDir}`);
                        }
                    }

                    // 4. Save structured product data to the database
                    await DBService.insertProductDetails(dbSettings, tableName, {
                        card_id: card.id,
                        itemId: productData.itemId,
                        title: productData.title,
                        price: productData.price,
                        approxPrice: productData.approxPrice,
                        condition: productData.condition,
                        availability: productData.availability,
                        shipping: productData.shipping,
                        returnsPolicy: productData.returnsPolicy,
                        seller: productData.seller,
                        breadcrumbs: productData.breadcrumbs,
                        itemSpecifics: productData.itemSpecifics,
                        images: productData.images,
                        galleryLinks: productData.galleryLinks,
                        descriptionText: descriptionData.text,
                        descriptionHtml: descriptionData.html,
                        descriptionStructured: descriptionData.structuredData,
                        htmlFilePath,
                        mediaFolderPath,
                        url: card.url,
                        scrapedAt: new Date().toISOString(),
                    });

                    completedCardIds.add(String(card.id));
                    processedInThisRun++;

                    // 5. Update logs
                    this.updateItemLog(tableFolder, logData, {
                        card_id: card.id,
                        itemId: productData.itemId,
                        title: productData.title,
                        url: card.url,
                        status: 'completed',
                        scrapedAt: new Date().toISOString(),
                        htmlSaved: !!htmlFilePath,
                        mediaCount,
                    });

                    this.appendTxtLog(
                        tableFolder,
                        `[УСПІХ] [${completedCardIds.size}/${cards.length}] ID: ${card.id} | ${productData.title || 'Без назви'} | URL: ${card.url}`
                    );

                    console.log(`✅ Збережено товар у таблицю "${productTableName}": "${productData.title || card.id}"`);
                } catch (productErr) {
                    console.error(`❌ Помилка під час скрапінгу товару ${card.url}:`, productErr.message);

                    this.updateItemLog(tableFolder, logData, {
                        card_id: card.id,
                        url: card.url,
                        status: 'error',
                        error: productErr.message,
                        scrapedAt: new Date().toISOString(),
                    });

                    this.appendTxtLog(
                        tableFolder,
                        `[ПОМИЛКА] ID: ${card.id} | URL: ${card.url} | ${productErr.message}`
                    );
                } finally {
                    if (productPage) {
                        await productPage.close().catch(() => {});
                    }
                }

                // Short delay between products
                const delayMs = Array.isArray(pageDelays) && pageDelays.length > 0 ? pageDelays[0] : 1200;
                await delay(delayMs);
            }

            logData.isFullyFinished = cards.length > 0 && completedCardIds.size >= cards.length;
            logData.status = logData.isFullyFinished ? 'completed' : 'interrupted';
            this.updateItemLog(tableFolder, logData, {});

            const finishSummary = `🎉 Скрапінг сторінок товарів завершено! Успішно збережено в цій сесії: ${processedInThisRun}, всього: ${completedCardIds.size}/${cards.length} товарів у "${productTableName}". Повний скрапінг: ${logData.isFullyFinished ? 'ТАК' : 'НІ'}.\n`;
            console.log(finishSummary);
            this.appendTxtLog(tableFolder, finishSummary);
        } finally {
            if (browser) {
                await browser.disconnect().catch(() => {});
            }
        }
    }
}
