import { getMongoSettings, getPostgresSettings } from './envService.js';
import { MongoDBService } from './mongoDbService.js';
import { AtlasDBService } from './atlasDbService.js';
import { PostgresDBService } from './postgresDbService.js';

const LABEL_MAP = {
    local: 'MongoDB (Local)',
    atlas: 'MongoDB Atlas',
    postgresql: 'PostgreSQL 17',
};

function createEmptyEntry(enabled = false, missingFields = []) {
    return {
        enabled,
        isConfigured: missingFields.length === 0,
        missingFields,
        status: enabled ? 'pending' : 'disabled',
        target: '',
        message: '',
        checkedAt: null,
    };
}

let cachedStatus = {
    checkedAt: null,
    local: createEmptyEntry(),
    atlas: createEmptyEntry(),
    postgresql: createEmptyEntry(),
};

let activeChecksPromise = null;

/**
 * Checks a single database target: validates .env parameters and, if enabled & configured,
 * performs a real connection test.
 * @param {'local' | 'atlas' | 'postgresql'} targetKey
 * @param {Object} [options]
 * @param {boolean} [options.log=true]
 */
export async function checkSingleDatabase(targetKey, { log = true } = {}) {
    const label = LABEL_MAP[targetKey] || targetKey;
    const now = new Date().toISOString();

    let cfg;
    if (targetKey === 'local') cfg = getMongoSettings().local;
    else if (targetKey === 'atlas') cfg = getMongoSettings().atlas;
    else if (targetKey === 'postgresql') cfg = getPostgresSettings();
    else throw new Error(`Unknown database target: ${targetKey}`);

    const entry = {
        enabled: cfg.enabled,
        isConfigured: cfg.isConfigured,
        missingFields: cfg.missingFields || [],
        warnings: cfg.warnings || [],
        status: 'disabled',
        target: '',
        message: '',
        checkedAt: now,
    };

    if (!cfg.enabled) {
        entry.status = 'disabled';
        entry.message = 'Disabled in settings';
        if (log) {
            const extra = cfg.isConfigured
                ? 'credentials present in .env'
                : `missing in .env: ${entry.missingFields.join(', ')}`;
            console.log(`⚪ [DB CHECK] ${label}: вимкнено (${extra})`);
        }
    } else if (!cfg.isConfigured) {
        entry.status = 'incomplete';
        entry.message = `Missing required parameters in backend/.env: ${entry.missingFields.join(', ')}`;
        if (log) {
            console.warn(
                `⚠️ [DB CHECK] ${label}: увімкнено, але не вистачає параметрів у backend/.env → [${entry.missingFields.join(', ')}]`,
            );
        }
    } else {
        if (log && entry.warnings.length > 0) {
            console.warn(`⚠️ [DB CHECK] ${label}: ${entry.warnings.join('; ')}`);
        }
        try {
            const testResult =
                targetKey === 'local'
                    ? await MongoDBService.testConnection()
                    : targetKey === 'atlas'
                      ? await AtlasDBService.testConnection()
                      : await PostgresDBService.testConnection();

            entry.status = 'connected';
            entry.target = testResult.target || '';
            entry.message = testResult.target
                ? `Connected: ${testResult.target}`
                : 'Connected';
            if (log) {
                console.log(
                    `✅ [DB CHECK] ${label}: підключення успішне${entry.target ? ` (${entry.target})` : ''}`,
                );
            }
        } catch (err) {
            entry.status = 'error';
            entry.message = err.message || 'Connection failed';
            if (log) {
                console.error(
                    `❌ [DB CHECK] ${label}: помилка підключення → ${entry.message}`,
                );
            }
        }
    }

    cachedStatus[targetKey] = entry;
    cachedStatus.checkedAt = now;
    return entry;
}

/**
 * Validates backend/.env settings and tests connections for all enabled database targets.
 * Deduplicates concurrent calls so startup checks always finish cleanly without races.
 * Safe to invoke automatically on backend startup.
 */
export async function runStartupDatabaseChecks({ log = true } = {}) {
    if (activeChecksPromise) {
        return activeChecksPromise;
    }

    activeChecksPromise = (async () => {
        if (log) {
            console.log('🔎 [DB CHECK] Перевірка параметрів backend/.env та активних підключень...');
        }

        const [local, atlas, postgresql] = await Promise.all([
            checkSingleDatabase('local', { log }),
            checkSingleDatabase('atlas', { log }),
            checkSingleDatabase('postgresql', { log }),
        ]);

        const checkedAt = new Date().toISOString();
        cachedStatus = { checkedAt, local, atlas, postgresql };
        return cachedStatus;
    })();

    try {
        return await activeChecksPromise;
    } finally {
        activeChecksPromise = null;
    }
}

/**
 * Returns the latest cached database diagnostics synced with current .env completeness flags.
 */
export function getCachedDatabaseStatus() {
    const mongo = getMongoSettings();
    const pg = getPostgresSettings();

    const syncMeta = (prev, cfg) => {
        if (!cfg.enabled) {
            return {
                ...prev,
                enabled: false,
                isConfigured: cfg.isConfigured,
                missingFields: cfg.missingFields || [],
                warnings: cfg.warnings || [],
                status: 'disabled',
            };
        }
        if (!cfg.isConfigured) {
            return {
                ...prev,
                enabled: true,
                isConfigured: false,
                missingFields: cfg.missingFields || [],
                warnings: cfg.warnings || [],
                status: 'incomplete',
                message: `Missing required parameters in backend/.env: ${(cfg.missingFields || []).join(', ')}`,
            };
        }
        return {
            ...prev,
            enabled: true,
            isConfigured: true,
            missingFields: [],
            warnings: cfg.warnings || [],
        };
    };

    return {
        checkedAt: cachedStatus.checkedAt,
        local: syncMeta(cachedStatus.local, mongo.local),
        atlas: syncMeta(cachedStatus.atlas, mongo.atlas),
        postgresql: syncMeta(cachedStatus.postgresql, pg),
    };
}

/**
 * Awaits any in-flight startup check before returning the latest status.
 */
export async function waitForDatabaseStatus() {
    if (activeChecksPromise) {
        await activeChecksPromise.catch(() => {});
    }
    return getCachedDatabaseStatus();
}

/**
 * Updates cached status after a manual connection test button click.
 */
export function recordManualTestResult(targetKey, { ok, target = '', message = '' }) {
    if (!['local', 'atlas', 'postgresql'].includes(targetKey)) return;
    const now = new Date().toISOString();
    const prev = cachedStatus[targetKey] || createEmptyEntry();
    cachedStatus[targetKey] = {
        ...prev,
        status: ok ? 'connected' : 'error',
        target: target || prev.target || '',
        message: message || (ok ? 'Connected' : 'Connection failed'),
        checkedAt: now,
    };
    cachedStatus.checkedAt = now;
}
