import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import 'dotenv/config';
import { runEbayScraper } from './scraperService.js';
import { FileHandler } from './utils/fileHandler.js';
import { DBService } from './utils/dbService.js';
import { CardService } from './utils/cardProcessor.js';
import { SettingsDBService } from './utils/settingsDbService.js';
import { LinkChecker } from './utils/linkChecker.js';
import { ProductScraperService } from './services/productScraperService.js';
import { BrowserService } from './services/browser.js';
import {
    getMongoSettings,
    getMongoCredentials,
    getPostgresSettings,
    getPostgresCredentials,
    updateEnvFile,
} from './utils/envService.js';
import { MongoDBService } from './utils/mongoDbService.js';
import { AtlasDBService } from './utils/atlasDbService.js';
import { PostgresDBService } from './utils/postgresDbService.js';
import {
    runStartupDatabaseChecks,
    checkSingleDatabase,
    getCachedDatabaseStatus,
    waitForDatabaseStatus,
    recordManualTestResult,
} from './utils/dbConnectionChecker.js';

const app = express();
const PORT = process.env.PORT || 5050;

// Prevent unexpected backend crashes with detailed logging
process.on('uncaughtException', (err) => {
    console.error('💥 [BACKEND] Uncaught Exception:', err);
});
process.on('unhandledRejection', (reason) => {
    console.error('💥 [BACKEND] Unhandled Rejection:', reason);
});

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// MAIN SCRAPING AND DB SAVING PROCESS
app.post('/api/scrape', async (req, res) => {
    // Disable HTTP timeout for extensive scraping processes
    req.setTimeout(0);

    const {
        query,
        searchMode,
        saveDebugHtml,
        action,
        itemsPerPage,
        activeTable,
        dbSettings,
        pageDelays,
        currentPage,
        scrapeProductPages = true,
        saveProductHtml = false,
        saveProductMedia = false,
        deferProductScraping = false,
    } = req.body;
    try {
        console.log(
            `🚀 Backend received -> Action: [${action.toUpperCase()}] | Table: ${activeTable || 'None'} | ScrapeProducts: ${scrapeProductPages} | SaveHtml: ${saveProductHtml} | SaveMedia: ${saveProductMedia} | DeferProducts: ${deferProductScraping}`,
        );

        // Collect raw data from the website
        const result = await runEbayScraper(
            query,
            searchMode,
            saveDebugHtml,
            action,
            itemsPerPage,
            pageDelays,
            currentPage,
        );

        // Process the cards
        const processedCards = CardService.processRawData(result.data);

        // If a new search yields 0 cards, do not create an empty table and return diagnostics
        if (action === 'search' && processedCards.length === 0) {
            console.warn(
                `⚠️ [SCRAPE] Початковий пошук повернув 0 карток! Діагностика:`,
                result.diagnostics || {},
            );
            return res.json({
                success: true,
                tableName: null,
                data: [],
                pagination: result.pagination,
                diagnostics: result.diagnostics || null,
            });
        }

        // Determine the table name
        let tableName = activeTable;

        // If this is the first search step OR the table name is missing for some reason — create it ONCE
        if (action === 'search' || !tableName) {
            tableName = await DBService.createTableForQuery(dbSettings, query, searchMode);
            console.log(
                `🗄️ CREATED ONE TABLE FOR THE ENTIRE QUERY: ${tableName}`,
            );
        } else {
            console.log(
                `♻️ APPENDING page data to the existing table: ${tableName}`,
            );
        }

        // Save cards to SQLite (they are appended to the same table)
        if (processedCards.length > 0) {
            await DBService.insertCards(dbSettings, tableName, processedCards);

            if (action === 'search') {
                await SettingsDBService.setTableMetadata(
                    tableName,
                    result.pagination?.currentPage || 1,
                    itemsPerPage || 60,
                ).catch(() => {});
            } else {
                const prevMeta = await SettingsDBService.getTableMetadata(tableName).catch(() => null);
                const nextPagesCount = Math.max(
                    (prevMeta?.pagesCount || 1) + 1,
                    result.pagination?.currentPage || 1,
                );
                await SettingsDBService.setTableMetadata(
                    tableName,
                    nextPagesCount,
                    prevMeta?.itemsPerPage || itemsPerPage || 60,
                ).catch(() => {});
            }
        }

        // Scrape each product detail page (if enabled and not deferred to the interactive modal)
        if (scrapeProductPages && processedCards.length > 0 && !deferProductScraping) {
            console.log(`🛍️ Starting detailed page scraping for ${processedCards.length} products...`);
            await ProductScraperService.scrapeProductsForCards(
                processedCards,
                tableName,
                dbSettings,
                {
                    saveProductHtml,
                    saveProductMedia,
                    pageDelays,
                },
            );
        }

        // Return the name back so the frontend can lock it in its loop
        res.json({
            success: true,
            tableName: tableName,
            data: processedCards,
            pagination: result.pagination,
            diagnostics: result.diagnostics || null,
        });
    } catch (error) {
        console.error('❌ Backend error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// FETCH DATA (PAGINATION)
app.post('/api/cards/list', async (req, res) => {
    const { dbSettings, tableName, page = 1, limit = 60 } = req.body;
    if (!tableName) return res.json({ cards: [], total: 0 });

    try {
        const offset = (page - 1) * limit;
        const data = await DBService.getCards(
            dbSettings,
            tableName,
            limit,
            offset,
        );
        res.json(data);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// FETCH LATEST TABLE (ON STARTUP)
app.post('/api/tables/latest', async (req, res) => {
    const { dbSettings } = req.body;
    try {
        const tableName = await DBService.getLatestTable(dbSettings);
        res.json({ tableName });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// FETCH ALL TABLES WITH ROW COUNTS
app.post('/api/tables/list', async (req, res) => {
    const { dbSettings } = req.body;
    try {
        const tables = await DBService.getAllTablesWithCounts(dbSettings);
        res.json({ tables });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// UPDATE CARD (CHECKBOXES)
app.put('/api/cards/:id', async (req, res) => {
    const { id } = req.params;
    const { dbSettings, tableName, updates } = req.body;
    try {
        await DBService.updateCard(dbSettings, tableName, id, updates);
        res.json({ success: true });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// DATA EXPORT (Sourced from DB, not Frontend)
app.post('/api/save', async (req, res) => {
    const { format, directory, dbSettings, tableName } = req.body;
    try {
        // Fetch all active cards from the DB
        const allActiveCards = await DBService.getAllActiveCards(
            dbSettings,
            tableName,
        );

        // Generate the table on the backend
        const tableData = CardService.extractTableData(allActiveCards);

        if (tableData.length === 0)
            throw new Error('No active cards available for export');

        const targetDir =
            !directory || directory.trim() === 'backend/data'
                ? null
                : directory.trim();
        let result;

        if (format === 'csv')
            result = FileHandler.saveToCSV(tableData, targetDir);
        else if (format === 'json')
            result = FileHandler.saveToJSON(tableData, targetDir);
        else if (format === 'sqlite')
            result = await FileHandler.saveToSQLite(tableData, targetDir);
        else if (format === 'xml')
            result = FileHandler.saveToXML(tableData, targetDir);
        else if (format === 'pdf')
            result = await FileHandler.saveToPDF(tableData, targetDir);
        else throw new Error('Unknown format');

        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Initialization of the service database at server startup
SettingsDBService.initDB()
    .then(() => console.log('⚙️ Service DB (servise_db.sqlite) initialized'))
    .catch((err) => console.error('❌ Failed to initialize Service DB:', err));

// NEW ROUTES FOR SETTINGS (DELAYS)

// Saving a profile
app.post('/api/settings/delays', async (req, res) => {
    const { profileName, pageDelays } = req.body;

    if (!profileName || !Array.isArray(pageDelays)) {
        return res
            .status(400)
            .json({ success: false, error: 'Invalid payload data' });
    }

    try {
        await SettingsDBService.saveProfile(profileName, pageDelays);
        console.log(`💾 Delay profile saved: [${profileName}]`);
        res.json({ success: true, message: 'Profile saved successfully' });
    } catch (error) {
        console.error('❌ Error saving delay profile:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Getting a list of profiles
app.get('/api/settings/delays', async (req, res) => {
    try {
        const profiles = await SettingsDBService.getProfiles();
        res.json({ success: true, profiles });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.listen(PORT, () => {
    console.log(`🟢 Server started: http://localhost:${PORT}`);
    // Automatically validate backend/.env credentials and test all enabled DB connections on startup
    runStartupDatabaseChecks({ log: true }).catch((err) => {
        console.error('❌ [DB CHECK] Startup check error:', err.message);
    });
});

// Endpoint for deleting an active table from a database
app.delete('/api/tables/:tableName', async (req, res) => {
    const { tableName } = req.params;
    // Getting the DB settings from the request body
    const { dbSettings } = req.body || {};

    if (!tableName || !tableName.startsWith('tbl_')) {
        return res.status(400).json({ error: 'Invalid table name' });
    }

    // Cancel active background jobs for this table before dropping it
    const activeJobPromises = [];
    Object.values(ProductScraperService.jobs).forEach((job) => {
        if (job && job.tableName === tableName && !job.isDone) {
            job.isCancelled = true;
            job.tableDeleted = true;
            if (job.donePromise) activeJobPromises.push(job.donePromise);
            console.log(`🛑 Скасовано активне завдання скрапінгу ${job.id} через видалення таблиці ${tableName}`);
        }
    });
    Object.values(LinkChecker.jobs).forEach((job) => {
        if (job && job.tableName === tableName) {
            job.isCancelled = true;
        }
    });

    if (activeJobPromises.length > 0) {
        await Promise.race([
            Promise.allSettled(activeJobPromises),
            new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
    }

    let db = null;
    try {
        // We use the correct methods of your DBService
        db = await DBService.connect(dbSettings);
        await DBService.run(db, `DROP TABLE IF EXISTS "${tableName}"`);
        await DBService.run(db, `DROP TABLE IF EXISTS "${tableName}_goods"`);
        await DBService.run(db, `DROP TABLE IF EXISTS "${tableName}_товари"`);

        await SettingsDBService.deleteTableMetadata(tableName).catch(() => {});

        // Delete the folder containing saved files for this table, if it exists
        const dbDir = path.dirname(DBService.getDbPath(dbSettings));
        const foldersToRemove = [
            path.join(dbDir, `${tableName}_goods`),
            path.join(dbDir, `${tableName}_товари`),
        ];
        const deletedFolders = [];
        for (const folderPath of foldersToRemove) {
            if (fs.existsSync(folderPath)) {
                try {
                    fs.rmSync(folderPath, { recursive: true, force: true });
                    deletedFolders.push(folderPath);
                    console.log(`🗑️ Deleted table assets folder: ${folderPath}`);
                } catch (rmErr) {
                    console.warn(`⚠️ Failed to delete folder ${folderPath}:`, rmErr.message);
                }
            }
        }

        console.log(`🗑️ Table dropped from database: ${tableName} (and "${tableName}_goods")`);
        res.json({
            success: true,
            message: `Table ${tableName} successfully deleted.`,
            deletedFolders,
        });
    } catch (error) {
        console.error(`❌ Error deleting table ${tableName}:`, error);
        res.status(500).json({ error: error.message });
    } finally {
        if (db) {
            try {
                db.close();
            } catch {}
        }
    }
});

// Endpoint for fetching scraped product details for a given table
app.post('/api/products/list', async (req, res) => {
    const { dbSettings, tableName } = req.body;
    if (!tableName) return res.json({ products: [] });

    try {
        const products = await DBService.getProductDetailsList(dbSettings, tableName);
        res.json({ success: true, products });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// LINK CHECKING - START JOB
app.post('/api/check-links/start', async (req, res) => {
    const { tableName, dbSettings } = req.body;
    if (!tableName) return res.status(400).json({ error: 'Table name is required' });

    const jobId = Date.now().toString();
    LinkChecker.jobs[jobId] = { tableName, status: 'starting', res: null, isPaused: false, isCancelled: false };

    // Fire the async task in the background
    LinkChecker.runJob(jobId, tableName, dbSettings).catch(console.error);

    res.json({ success: true, jobId });
});

// LINK CHECKING - JOB ACTION (PAUSE/RESUME/CANCEL)
app.post('/api/check-links/action', (req, res) => {
    const { jobId, action } = req.body;
    const job = LinkChecker.jobs[jobId];
    
    if (!job) return res.status(404).json({ error: 'Job not found' });
    
    if (action === 'pause') {
        job.isPaused = true;
    } else if (action === 'resume') {
        job.isPaused = false;
    } else if (action === 'cancel') {
        job.isCancelled = true;
    }
    
    res.json({ success: true, isPaused: job.isPaused, isCancelled: job.isCancelled });
});

// LINK CHECKING - SSE STREAM
app.get('/api/check-links/stream/:jobId', (req, res) => {
    const { jobId } = req.params;
    
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const job = LinkChecker.jobs[jobId];
    
    if (!job) {
        res.write(`data: ${JSON.stringify({ type: 'error', message: 'Job not found or expired' })}\n\n`);
        return res.end();
    }

    job.res = res;

    // Handle client disconnect
    req.on('close', () => {
        job.res = null;
        // Optionally, if you want to cancel the job when client disconnects, 
        // you could set job.status = 'cancelled' and check it in the loop.
    });
});

// ==========================================
// SCRAPING EXISTING TABLE ENDPOINTS
// ==========================================

// 1. Check existing table status and logs
app.post('/api/scrape-existing/status', async (req, res) => {
    const { tableName, dbSettings } = req.body;
    if (!tableName) return res.status(400).json({ error: 'Table name is required' });

    try {
        const status = await ProductScraperService.checkExistingTableStatus(tableName, dbSettings);
        res.json({ success: true, ...status });
    } catch (error) {
        console.error('❌ Error checking existing table status:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// 2. Start scraping job for existing table
app.post('/api/scrape-existing/start', async (req, res) => {
    const {
        tableName,
        dbSettings,
        saveProductHtml,
        saveProductMedia,
        pageDelays,
    } = req.body;
    if (!tableName) return res.status(400).json({ error: 'Table name is required' });

    const jobId = Date.now().toString();
    ProductScraperService.jobs[jobId] = {
        id: jobId,
        tableName,
        status: 'starting',
        res: null,
        isPaused: false,
        isCancelled: false,
        isDone: false,
        eventHistory: [],
    };

    // Run job in background
    ProductScraperService.jobs[jobId].donePromise = ProductScraperService.runExistingTableJob(
        jobId,
        tableName,
        dbSettings,
        {
            saveProductHtml,
            saveProductMedia,
            pageDelays,
        },
    ).catch(console.error);

    res.json({ success: true, jobId });
});

// 3. Pause / Resume / Cancel job
app.post('/api/scrape-existing/action', (req, res) => {
    const { jobId, action } = req.body;
    const job = ProductScraperService.jobs[jobId];

    if (!job) return res.status(404).json({ error: 'Job not found' });

    if (action === 'pause') {
        job.isPaused = true;
    } else if (action === 'resume') {
        job.isPaused = false;
    } else if (action === 'cancel') {
        job.isCancelled = true;
    }

    res.json({ success: true, isPaused: job.isPaused, isCancelled: job.isCancelled });
});

// 4. SSE Stream for real-time progress and logs
app.get('/api/scrape-existing/stream/:jobId', (req, res) => {
    const { jobId } = req.params;

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const job = ProductScraperService.jobs[jobId];

    if (!job) {
        res.write(`data: ${JSON.stringify({ type: 'error', message: 'Job not found or expired' })}\n\n`);
        return res.end();
    }

    job.res = res;

    // Immediately flush buffered events that may have occurred before EventSource connected
    if (Array.isArray(job.eventHistory) && job.eventHistory.length > 0) {
        for (const evt of job.eventHistory) {
            res.write(`data: ${JSON.stringify(evt)}\n\n`);
        }
    }

    if (job.isDone) {
        return res.end();
    }

    req.on('close', () => {
        job.res = null;
    });
});

// ==========================================
// BROWSER CONTROLLER PROFILE ENDPOINTS
// ==========================================

// 1. Get browser profile folder size
app.get('/api/browser/profile/size', (req, res) => {
    try {
        const sizeData = BrowserService.getProfileSize();
        res.json({ success: true, ...sizeData });
    } catch (error) {
        console.error('❌ Error calculating browser profile size:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// 2. Clear browser profile folder
app.post('/api/browser/profile/clear', async (req, res) => {
    try {
        const result = await BrowserService.clearProfile();
        res.json({ success: true, ...result });
    } catch (error) {
        console.error('❌ Error clearing browser profile:', error);
        res.status(500).json({ success: false, error: error.message });
    }
});

// GET: Retrieve active visualization layout strategy profile
app.get('/api/settings/visualizer-mode', async (req, res) => {
    try {
        const mode = await SettingsDBService.getVisualizerMode();
        res.json({ mode });
    } catch (error) {
        console.error('❌ Error fetching visualizer layout mode:', error);
        res.status(500).json({ error: error.message });
    }
});

// POST: Persist updated visualization layout strategy state profile
app.post('/api/settings/visualizer-mode', async (req, res) => {
    const { mode } = req.body;
    try {
        if (!['structural_ierar_block', 'structural_for_standart_date'].includes(mode)) {
            return res.status(400).json({ error: 'Invalid visualization layout mode specified' });
        }
        await SettingsDBService.setVisualizerMode(mode);
        res.json({ success: true, mode });
    } catch (error) {
        console.error('❌ Error saving visualizer layout mode:', error);
        res.status(500).json({ error: error.message });
    }
});

// DATA EXPORT (Sourced from DB, not Frontend)
app.post('/api/save', async (req, res) => {
    // Inject the visualizerLayout parameter requirement into the payload destructuring
    const { format, directory, dbSettings, tableName, visualizerLayout } = req.body;
    try {
        // Fetch all active cards from the DB
        const allActiveCards = await DBService.getAllActiveCards(
            dbSettings,
            tableName,
        );

        // Generate the table on the backend dynamically based on visualizer layout schema
        let tableData;
        if (visualizerLayout === 'structural_for_standart_date') {
            tableData = CardService.extractStandardTableData(allActiveCards);
        } else {
            tableData = CardService.extractTableData(allActiveCards);
        }

        if (tableData.length === 0)
            throw new Error('No active cards available for export');

        const targetDir =
            !directory || directory.trim() === 'backend/data'
                ? null
                : directory.trim();
        let result;

        if (format === 'csv')
            result = FileHandler.saveToCSV(tableData, targetDir);
        else if (format === 'json')
            result = FileHandler.saveToJSON(tableData, targetDir);
        else if (format === 'sqlite')
            result = await FileHandler.saveToSQLite(tableData, targetDir);
        else if (format === 'xml')
            result = FileHandler.saveToXML(tableData, targetDir);
        else if (format === 'pdf')
            result = await FileHandler.saveToPDF(tableData, targetDir);
        else throw new Error('Unknown format');

        res.json(result);
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ==========================================
// MONGODB & ATLAS SETTINGS AND EXPORT ROUTES
// ==========================================

// GET: Retrieve MongoDB and Atlas connection configuration from backend/.env (passwords masked)
app.get('/api/settings/mongodb', (req, res) => {
    try {
        const settings = getMongoSettings();
        const status = getCachedDatabaseStatus();
        res.json({
            success: true,
            ...settings,
            connectionStatus: {
                local: status.local,
                atlas: status.atlas,
            },
        });
    } catch (error) {
        console.error('❌ Error reading MongoDB settings:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// POST: Save MongoDB and Atlas connection configuration into backend/.env and re-check enabled connections
app.post('/api/settings/mongodb', async (req, res) => {
    const { local = {}, atlas = {} } = req.body || {};
    try {
        const existingLocal = getMongoCredentials('local');
        const existingAtlas = getMongoCredentials('atlas');

        const nextLocalPassword =
            local.clearPassword === true
                ? ''
                : local.password !== undefined && local.password !== ''
                  ? String(local.password)
                  : existingLocal.password;

        const nextAtlasPassword =
            atlas.clearPassword === true
                ? ''
                : atlas.password !== undefined && atlas.password !== ''
                  ? String(atlas.password)
                  : existingAtlas.password;

        updateEnvFile({
            MONGODB_ENABLED: local.enabled ? 'true' : 'false',
            MONGODB_USER: local.user !== undefined ? String(local.user).trim() : existingLocal.user,
            MONGODB_PASSWORD: nextLocalPassword,
            MONGODB_URI: local.uri !== undefined ? String(local.uri).trim() : existingLocal.uri,
            ATLAS_ENABLED: atlas.enabled ? 'true' : 'false',
            ATLAS_USER: atlas.user !== undefined ? String(atlas.user).trim() : existingAtlas.user,
            ATLAS_PASSWORD: nextAtlasPassword,
            ATLAS_URI: atlas.uri !== undefined ? String(atlas.uri).trim() : existingAtlas.uri,
        });

        const [localStatus, atlasStatus] = await Promise.all([
            checkSingleDatabase('local', { log: true }),
            checkSingleDatabase('atlas', { log: true }),
        ]);

        const settings = getMongoSettings();
        res.json({
            success: true,
            ...settings,
            connectionStatus: {
                local: localStatus,
                atlas: atlasStatus,
            },
        });
    } catch (error) {
        console.error('❌ Error saving MongoDB settings:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// POST: Test connection to local MongoDB or MongoDB Atlas
app.post('/api/settings/mongodb/test', async (req, res) => {
    const { target, config } = req.body || {};
    try {
        if (target !== 'local' && target !== 'atlas') {
            return res.status(400).json({ success: false, error: 'Invalid target' });
        }

        const existing = getMongoCredentials(target);
        const overrides = config
            ? {
                  user: config.user !== undefined ? String(config.user).trim() : existing.user,
                  password:
                      config.clearPassword === true
                          ? ''
                          : config.password !== undefined && config.password !== ''
                            ? String(config.password)
                            : existing.password,
                  uri: config.uri !== undefined ? String(config.uri).trim() : existing.uri,
              }
            : null;

        const result =
            target === 'atlas'
                ? await AtlasDBService.testConnection(overrides)
                : await MongoDBService.testConnection(overrides);

        recordManualTestResult(target, {
            ok: Boolean(result.success),
            target: result.target || '',
            message: result.target ? `Connected: ${result.target}` : 'Connected',
        });

        res.json(result);
    } catch (error) {
        recordManualTestResult(target, {
            ok: false,
            message: error.message,
        });
        console.error(`❌ MongoDB (${target}) connection test failed:`, error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Helper to fetch and flatten active cards for MongoDB / Atlas export
async function prepareTableDataForMongo(dbSettings, tableName, visualizerLayout) {
    const allActiveCards = await DBService.getAllActiveCards(dbSettings, tableName);
    const tableData =
        visualizerLayout === 'structural_for_standart_date'
            ? CardService.extractStandardTableData(allActiveCards)
            : CardService.extractTableData(allActiveCards);

    if (!tableData || tableData.length === 0) {
        throw new Error('No active cards available for export');
    }
    return tableData;
}

// POST: Save active table data + _goods table to local MongoDB
app.post('/api/save/mongodb', async (req, res) => {
    const { dbSettings, tableName, visualizerLayout } = req.body || {};
    try {
        const tableData = await prepareTableDataForMongo(dbSettings, tableName, visualizerLayout);
        const goodsData = await DBService.getProductDetailsList(dbSettings, tableName);
        const result = await MongoDBService.saveToMongoDB(tableData, tableName, null, goodsData);
        res.json(result);
    } catch (error) {
        console.error('❌ Local MongoDB export error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// POST: Save active table data + _goods table to MongoDB Atlas
app.post('/api/save/atlas', async (req, res) => {
    const { dbSettings, tableName, visualizerLayout } = req.body || {};
    try {
        const tableData = await prepareTableDataForMongo(dbSettings, tableName, visualizerLayout);
        const goodsData = await DBService.getProductDetailsList(dbSettings, tableName);
        const result = await AtlasDBService.saveToAtlas(tableData, tableName, null, goodsData);
        res.json(result);
    } catch (error) {
        console.error('❌ MongoDB Atlas export error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ==========================================
// POSTGRESQL 17 SETTINGS AND EXPORT ROUTES
// ==========================================

// GET: Retrieve PostgreSQL connection configuration from backend/.env (password masked)
app.get('/api/settings/postgresql', (req, res) => {
    try {
        const settings = getPostgresSettings();
        const status = getCachedDatabaseStatus();
        res.json({
            success: true,
            ...settings,
            connectionStatus: status.postgresql,
        });
    } catch (error) {
        console.error('❌ Error reading PostgreSQL settings:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// POST: Save PostgreSQL connection configuration into backend/.env and re-check if enabled
app.post('/api/settings/postgresql', async (req, res) => {
    const body = req.body || {};
    try {
        const existing = getPostgresCredentials();

        const nextPassword =
            body.clearPassword === true
                ? ''
                : body.password !== undefined && body.password !== ''
                  ? String(body.password)
                  : existing.password;

        updateEnvFile({
            PG_ENABLED: body.enabled ? 'true' : 'false',
            PGHOST: body.host !== undefined ? String(body.host).trim() : existing.host,
            PGPORT: body.port !== undefined ? String(body.port).trim() : String(existing.port || '5433'),
            PGDATABASE: body.database !== undefined ? String(body.database).trim() : existing.database,
            PGUSER: body.user !== undefined ? String(body.user).trim() : existing.user,
            PGPASSWORD: nextPassword,
        });

        const connectionStatus = await checkSingleDatabase('postgresql', { log: true });
        const settings = getPostgresSettings();
        res.json({ success: true, ...settings, connectionStatus });
    } catch (error) {
        console.error('❌ Error saving PostgreSQL settings:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// POST: Test connection to PostgreSQL 17
app.post('/api/settings/postgresql/test', async (req, res) => {
    const { config } = req.body || {};
    try {
        const existing = getPostgresCredentials();
        const overrides = config
            ? {
                  host: config.host !== undefined ? String(config.host).trim() : existing.host,
                  port: config.port !== undefined ? String(config.port).trim() : String(existing.port || '5433'),
                  database: config.database !== undefined ? String(config.database).trim() : existing.database,
                  user: config.user !== undefined ? String(config.user).trim() : existing.user,
                  password:
                      config.clearPassword === true
                          ? ''
                          : config.password !== undefined && config.password !== ''
                            ? String(config.password)
                            : existing.password,
              }
            : null;

        const result = await PostgresDBService.testConnection(overrides);
        recordManualTestResult('postgresql', {
            ok: Boolean(result.success),
            target: result.target || '',
            message: result.target ? `Connected: ${result.target}` : 'Connected',
        });
        res.json(result);
    } catch (error) {
        recordManualTestResult('postgresql', {
            ok: false,
            message: error.message,
        });
        console.error('❌ PostgreSQL connection test failed:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// GET: Retrieve latest cached startup/auto connection check status for all DB targets
app.get('/api/settings/databases/status', async (req, res) => {
    try {
        const refresh = req.query.refresh === 'true';
        const status = refresh
            ? await runStartupDatabaseChecks({ log: true })
            : await waitForDatabaseStatus();
        res.json({ success: true, ...status });
    } catch (error) {
        console.error('❌ Error checking database status:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// POST: Force re-validation of backend/.env and connection test for all enabled DB targets
app.post('/api/settings/databases/check', async (req, res) => {
    try {
        const status = await runStartupDatabaseChecks({ log: true });
        res.json({ success: true, ...status });
    } catch (error) {
        console.error('❌ Error checking database status:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// POST: Save active table data + _goods table (with foreign key) to PostgreSQL 17
app.post('/api/save/postgresql', async (req, res) => {
    const { dbSettings, tableName, visualizerLayout } = req.body || {};
    try {
        const tableData = await prepareTableDataForMongo(dbSettings, tableName, visualizerLayout);
        const goodsData = await DBService.getProductDetailsList(dbSettings, tableName);
        const result = await PostgresDBService.saveToPostgreSQL(tableData, tableName, null, goodsData);
        res.json(result);
    } catch (error) {
        console.error('❌ PostgreSQL export error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// ==========================================
// LOCAL PRODUCT CARD VIEWER & MEDIA ROUTES
// ==========================================

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp', '.svg', '.avif']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mov', '.m4v', '.ogg', '.avi']);
const DOC_EXTS = new Set(['.pdf', '.ppt', '.pptx', '.doc', '.docx', '.xls', '.xlsx', '.txt', '.csv']);

function isSafeSegment(seg) {
    if (!seg || typeof seg !== 'string') return false;
    if (seg === '.' || seg === '..') return false;
    return !/[\\/\0]/.test(seg) && !seg.includes('..');
}

function isInsideDirectory(targetPath, rootDir) {
    const resolvedRoot = path.resolve(rootDir);
    const resolvedTarget = path.resolve(targetPath);
    return resolvedTarget.startsWith(resolvedRoot + path.sep);
}

function resolveGoodsRoot(dbSettings, tableName) {
    const dbDir = path.dirname(DBService.getDbPath(dbSettings));
    const primary = path.join(dbDir, `${tableName}_goods`);
    if (fs.existsSync(primary)) return primary;
    const legacy = path.join(dbDir, `${tableName}_товари`);
    if (fs.existsSync(legacy)) return legacy;
    return primary;
}

function sanitizeProductFolderTitle(title, cardId) {
    return (
        String(title || cardId || '')
            .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
            .replace(/\s+/g, ' ')
            .trim()
            .substring(0, 80) || String(cardId || '')
    );
}

function classifyMediaFile(ext) {
    const lower = ext.toLowerCase();
    if (IMAGE_EXTS.has(lower)) return 'image';
    if (VIDEO_EXTS.has(lower)) return 'video';
    if (DOC_EXTS.has(lower)) return 'document';
    return 'other';
}

function buildDbSettingsFromQuery(query) {
    if (query?.source === 'custom' && query?.customPath) {
        return { source: 'custom', customPath: String(query.customPath) };
    }
    return { source: 'default' };
}

function buildDbQueryParams(dbSettings) {
    if (dbSettings?.source === 'custom' && dbSettings?.customPath) {
        return `&source=custom&customPath=${encodeURIComponent(dbSettings.customPath)}`;
    }
    return '';
}

function locateProductFolder(goodsRoot, product, cardId) {
    if (!fs.existsSync(goodsRoot)) return null;

    // 1. Trust explicit mediaFolderPath / htmlFilePath if they reside inside goodsRoot
    if (product?.mediaFolderPath) {
        const candidateDir = path.dirname(path.resolve(product.mediaFolderPath));
        if (isInsideDirectory(candidateDir, goodsRoot) && fs.existsSync(candidateDir)) {
            return candidateDir;
        }
    }
    if (product?.htmlFilePath) {
        const candidateDir = path.dirname(path.resolve(product.htmlFilePath));
        if (isInsideDirectory(candidateDir, goodsRoot) && fs.existsSync(candidateDir)) {
            return candidateDir;
        }
    }

    // 2. Fallback to sanitized title matching ProductScraperService
    const safeTitle = sanitizeProductFolderTitle(product?.title, cardId);
    if (safeTitle) {
        const exactCandidate = path.join(goodsRoot, safeTitle);
        if (isInsideDirectory(exactCandidate, goodsRoot) && fs.existsSync(exactCandidate)) {
            return exactCandidate;
        }
        // Prefix fallback in case directory name differs slightly in trailing whitespace/punctuation
        try {
            const entries = fs.readdirSync(goodsRoot, { withFileTypes: true });
            const trimmedPrefix = safeTitle.slice(0, 40).toLowerCase();
            const match = entries.find(
                (entry) =>
                    entry.isDirectory() &&
                    trimmedPrefix.length >= 8 &&
                    entry.name.toLowerCase().startsWith(trimmedPrefix),
            );
            if (match) {
                return path.join(goodsRoot, match.name);
            }
        } catch {}
    }

    return null;
}

// POST: Fetch single product card details from _goods table + local media file list
app.post('/api/products/detail', async (req, res) => {
    const { dbSettings, tableName, cardId } = req.body || {};
    if (!tableName || !/^tbl_[a-zA-Z0-9_]+$/.test(tableName) || !cardId) {
        return res.status(400).json({ success: false, error: 'Invalid tableName or cardId' });
    }

    try {
        const [card, detailResult] = await Promise.all([
            DBService.getCardById(dbSettings, tableName, cardId),
            DBService.getProductDetailsByCardId(dbSettings, tableName, cardId),
        ]);

        const { product, goodsTableName, tableExists } = detailResult;
        const goodsRoot = resolveGoodsRoot(dbSettings, tableName);
        const productFolder = product ? locateProductFolder(goodsRoot, product, cardId) : null;
        const productFolderName = productFolder ? path.basename(productFolder) : null;
        const dbQuery = buildDbQueryParams(dbSettings);

        const mediaFiles = [];
        if (productFolder && productFolderName) {
            const mediaDir = path.join(productFolder, 'media');
            if (isInsideDirectory(mediaDir, goodsRoot) && fs.existsSync(mediaDir)) {
                const entries = fs.readdirSync(mediaDir, { withFileTypes: true });
                for (const entry of entries) {
                    if (!entry.isFile() || !isSafeSegment(entry.name)) continue;
                    const fullPath = path.join(mediaDir, entry.name);
                    const stat = fs.statSync(fullPath);
                    const ext = path.extname(entry.name).toLowerCase();
                    mediaFiles.push({
                        name: entry.name,
                        size: stat.size,
                        ext,
                        kind: classifyMediaFile(ext),
                        url: `/api/products/media?table=${encodeURIComponent(tableName)}&folder=${encodeURIComponent(productFolderName)}&file=${encodeURIComponent(entry.name)}${dbQuery}`,
                    });
                }
                mediaFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
            }
        }

        const localHtmlPath =
            productFolder && isInsideDirectory(path.join(productFolder, 'product.html'), goodsRoot)
                ? path.join(productFolder, 'product.html')
                : null;
        const hasLocalHtml = Boolean(localHtmlPath && fs.existsSync(localHtmlPath));
        const localHtmlUrl =
            hasLocalHtml && productFolderName
                ? `/api/products/html?table=${encodeURIComponent(tableName)}&folder=${encodeURIComponent(productFolderName)}${dbQuery}`
                : null;

        res.json({
            success: true,
            tableName,
            goodsTableName,
            tableExists,
            card,
            product,
            productFolderName,
            mediaFiles,
            hasLocalHtml,
            localHtmlUrl,
        });
    } catch (error) {
        console.error('❌ Error fetching product detail:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// GET: Stream a local product media file safely
app.get('/api/products/media', (req, res) => {
    const tableName = String(req.query.table || '');
    const folder = String(req.query.folder || '');
    const file = String(req.query.file || '');

    if (!/^tbl_[a-zA-Z0-9_]+$/.test(tableName) || !isSafeSegment(folder) || !isSafeSegment(file)) {
        return res.status(400).send('Invalid parameters');
    }

    const dbSettings = buildDbSettingsFromQuery(req.query);
    const goodsRoot = resolveGoodsRoot(dbSettings, tableName);
    const filePath = path.join(goodsRoot, folder, 'media', file);

    if (!isInsideDirectory(filePath, goodsRoot) || !fs.existsSync(filePath)) {
        return res.status(404).send('Media file not found');
    }

    res.sendFile(path.resolve(filePath));
});

// GET: Stream saved product.html safely
app.get('/api/products/html', (req, res) => {
    const tableName = String(req.query.table || '');
    const folder = String(req.query.folder || '');

    if (!/^tbl_[a-zA-Z0-9_]+$/.test(tableName) || !isSafeSegment(folder)) {
        return res.status(400).send('Invalid parameters');
    }

    const dbSettings = buildDbSettingsFromQuery(req.query);
    const goodsRoot = resolveGoodsRoot(dbSettings, tableName);
    const filePath = path.join(goodsRoot, folder, 'product.html');

    if (!isInsideDirectory(filePath, goodsRoot) || !fs.existsSync(filePath)) {
        return res.status(404).send('Saved HTML not found');
    }

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.sendFile(path.resolve(filePath));
});