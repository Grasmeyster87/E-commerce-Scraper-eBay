import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const BACKEND_ENV_PATH = path.join(__dirname, '../../.env');

/**
 * Reads a key-value map from backend/.env without mutating unrelated lines.
 * @returns {Record<string, string>}
 */
export function readEnvFile() {
    if (!fs.existsSync(BACKEND_ENV_PATH)) {
        return {};
    }
    const content = fs.readFileSync(BACKEND_ENV_PATH, 'utf8');
    const result = {};
    for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIndex = line.indexOf('=');
        if (eqIndex === -1) continue;
        const key = line.slice(0, eqIndex).trim();
        let value = line.slice(eqIndex + 1).trim();
        if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.slice(1, -1);
        }
        result[key] = value;
    }
    return result;
}

/**
 * Formats an env value safely for storage in backend/.env.
 * @param {string} value
 * @returns {string}
 */
function formatEnvValue(value) {
    const str = value === undefined || value === null ? '' : String(value);
    if (str === '') return '';
    // Quote values that contain whitespace, #, quotes, or backslashes
    if (/[\s#"'\\]/.test(str)) {
        return `"${str.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
    }
    return str;
}

/**
 * Updates specific keys in backend/.env while preserving existing comments and unrelated variables,
 * and immediately mirrors those values into process.env.
 * @param {Record<string, string>} updates
 */
export function updateEnvFile(updates) {
    const existingLines = fs.existsSync(BACKEND_ENV_PATH)
        ? fs.readFileSync(BACKEND_ENV_PATH, 'utf8').split(/\r?\n/)
        : [];

    const remainingKeys = new Set(Object.keys(updates));
    const nextLines = existingLines.map((rawLine) => {
        const match = rawLine.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=/);
        if (match && remainingKeys.has(match[1])) {
            const key = match[1];
            remainingKeys.delete(key);
            return `${key}=${formatEnvValue(updates[key])}`;
        }
        return rawLine;
    });

    // Remove trailing empty lines before appending new keys
    while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
        nextLines.pop();
    }

    for (const key of remainingKeys) {
        nextLines.push(`${key}=${formatEnvValue(updates[key])}`);
    }

    fs.writeFileSync(BACKEND_ENV_PATH, nextLines.join('\n') + '\n', 'utf8');

    // Sync in-memory process.env so changes take effect immediately without restart
    for (const [key, value] of Object.entries(updates)) {
        process.env[key] = value === undefined || value === null ? '' : String(value);
    }
}

/**
 * Builds a complete MongoDB connection URI by substituting placeholders or injecting credentials.
 * Leaves the URI unchanged if no credentials are provided.
 * @param {Object} params
 * @param {string} params.uri
 * @param {string} [params.user]
 * @param {string} [params.password]
 * @param {boolean} [params.requireCredentials=false]
 * @returns {string}
 */
export function buildMongoUri({ uri, user = '', password = '', requireCredentials = false }) {
    const trimmedUri = (uri || '').trim();
    const trimmedUser = (user || '').trim();
    const trimmedPass = password || '';

    if (!trimmedUri) {
        throw new Error('MongoDB connection URI is not configured');
    }

    if (requireCredentials && (!trimmedUser || !trimmedPass)) {
        throw new Error('MongoDB Atlas username and password are required');
    }

    if (!trimmedUser && !trimmedPass) {
        return trimmedUri;
    }

    const encodedUser = encodeURIComponent(trimmedUser);
    const encodedPass = encodeURIComponent(trimmedPass);

    // Replace common template placeholders (including <user_name>:<pasword> from Atlas_Scraping.js)
    const placeholderRegex = /<[^>]*user[^>]*>\s*:\s*<[^>]*pass?word[^>]*>/i;
    if (placeholderRegex.test(trimmedUri)) {
        return trimmedUri.replace(placeholderRegex, `${encodedUser}:${encodedPass}`);
    }

    // If URI already contains user:pass@ after protocol, return it replaced or as-is
    const schemeMatch = trimmedUri.match(/^(mongodb(?:\+srv)?:\/\/)([^@/]*@)?(.+)$/i);
    if (!schemeMatch) {
        return trimmedUri;
    }

    const [, scheme, existingAuth, rest] = schemeMatch;
    if (existingAuth && (!trimmedUser || !trimmedPass)) {
        return trimmedUri;
    }

    const authPart = trimmedPass ? `${encodedUser}:${encodedPass}@` : `${encodedUser}@`;
    return `${scheme}${authPart}${rest}`;
}

/**
 * Reads current MongoDB and Atlas configuration from backend/.env,
 * including explicit missingFields diagnostics.
 * Does not expose raw passwords in the API response.
 */
export function getMongoSettings() {
    const env = { ...readEnvFile() };

    const localEnabled = (env.MONGODB_ENABLED ?? process.env.MONGODB_ENABLED) === 'true';
    const localUser = env.MONGODB_USER ?? process.env.MONGODB_USER ?? '';
    const localPassword = env.MONGODB_PASSWORD ?? process.env.MONGODB_PASSWORD ?? '';
    const localUri = env.MONGODB_URI ?? process.env.MONGODB_URI ?? '';

    const localMissing = [];
    const localWarnings = [];
    const localUriTrimmed = localUri.trim();
    const localUriValid = !localUriTrimmed || /^mongodb(?:\+srv)?:\/\//i.test(localUriTrimmed);
    if (!localUriTrimmed) localMissing.push('uri');
    else if (!localUriValid) localMissing.push('uri (invalid scheme)');
    if (localUser.trim() && !localPassword) {
        localWarnings.push('password is empty while username is set');
    }

    const atlasEnabled = (env.ATLAS_ENABLED ?? process.env.ATLAS_ENABLED) === 'true';
    const atlasUser = env.ATLAS_USER ?? process.env.ATLAS_USER ?? '';
    const atlasPassword = env.ATLAS_PASSWORD ?? process.env.ATLAS_PASSWORD ?? '';
    const atlasUri = env.ATLAS_URI ?? process.env.ATLAS_URI ?? '';

    const atlasMissing = [];
    const atlasUriTrimmed = atlasUri.trim();
    const atlasUriValid = !atlasUriTrimmed || /^mongodb(?:\+srv)?:\/\//i.test(atlasUriTrimmed);
    if (!atlasUser.trim()) atlasMissing.push('user');
    if (!atlasPassword) atlasMissing.push('password');
    if (!atlasUriTrimmed) atlasMissing.push('uri');
    else if (!atlasUriValid) atlasMissing.push('uri (invalid scheme)');

    return {
        local: {
            enabled: localEnabled,
            user: localUser,
            uri: localUri,
            passwordConfigured: Boolean(localPassword),
            isConfigured: localMissing.length === 0,
            missingFields: localMissing,
            warnings: localWarnings,
        },
        atlas: {
            enabled: atlasEnabled,
            user: atlasUser,
            uri: atlasUri,
            passwordConfigured: Boolean(atlasPassword),
            isConfigured: atlasMissing.length === 0,
            missingFields: atlasMissing,
            warnings: [],
        },
    };
}

/**
 * Reads raw MongoDB/Atlas credentials (server-side only).
 * @param {'local' | 'atlas'} target
 */
export function getMongoCredentials(target) {
    const env = { ...readEnvFile() };
    if (target === 'atlas') {
        return {
            enabled: (env.ATLAS_ENABLED ?? process.env.ATLAS_ENABLED) === 'true',
            user: env.ATLAS_USER ?? process.env.ATLAS_USER ?? '',
            password: env.ATLAS_PASSWORD ?? process.env.ATLAS_PASSWORD ?? '',
            uri: env.ATLAS_URI ?? process.env.ATLAS_URI ?? '',
        };
    }
    return {
        enabled: (env.MONGODB_ENABLED ?? process.env.MONGODB_ENABLED) === 'true',
        user: env.MONGODB_USER ?? process.env.MONGODB_USER ?? '',
        password: env.MONGODB_PASSWORD ?? process.env.MONGODB_PASSWORD ?? '',
        uri: env.MONGODB_URI ?? process.env.MONGODB_URI ?? '',
    };
}

/**
 * Returns a sanitized display string for logs and UI responses (masks password).
 * @param {string} uri
 * @returns {string}
 */
export function maskMongoUri(uri) {
    return String(uri || '').replace(
        /^(mongodb(?:\+srv)?:\/\/)([^:@/]+):([^@/]+)@/i,
        '$1$2:***@',
    );
}

/**
 * Generates a safe MongoDB collection name from an active table name.
 * @param {string} tableName
 * @returns {string}
 */
export function sanitizeCollectionName(tableName) {
    const cleaned = String(tableName || 'scraped_items')
        .trim()
        .replace(/[^a-zA-Z0-9_.-]/g, '_');
    return cleaned || 'scraped_items';
}

/**
 * Recursively sanitizes object keys so they are safe for MongoDB storage
 * (replaces dots and strips leading '$' characters in nested maps like itemSpecifics).
 * @param {any} value
 * @returns {any}
 */
export function sanitizeForMongo(value) {
    if (Array.isArray(value)) {
        return value.map((item) => sanitizeForMongo(item));
    }
    if (value && typeof value === 'object' && !(value instanceof Date)) {
        const result = {};
        for (const [k, v] of Object.entries(value)) {
            if (k === '_id') continue;
            const safeKey = String(k).replace(/^\$+/, '_').replace(/\./g, '_');
            result[safeKey] = sanitizeForMongo(v);
        }
        return result;
    }
    return value;
}

/**
 * Reads current PostgreSQL configuration from backend/.env,
 * including explicit missingFields diagnostics.
 * Does not expose raw password in the API response.
 */
export function getPostgresSettings() {
    const env = { ...readEnvFile() };

    const enabled = (env.PG_ENABLED ?? process.env.PG_ENABLED) === 'true';
    const host = env.PGHOST ?? process.env.PGHOST ?? 'localhost';
    const port = env.PGPORT ?? process.env.PGPORT ?? '5433';
    const database = env.PGDATABASE ?? process.env.PGDATABASE ?? '';
    const user = env.PGUSER ?? process.env.PGUSER ?? '';
    const password = env.PGPASSWORD ?? process.env.PGPASSWORD ?? '';

    const portNum = Number(port);
    const validPort = Number.isInteger(portNum) && portNum > 0 && portNum <= 65535;
    const missingFields = [];
    if (!String(host).trim()) missingFields.push('PGHOST');
    if (!validPort) missingFields.push('PGPORT');
    if (!String(database).trim()) missingFields.push('PGDATABASE');
    if (!String(user).trim()) missingFields.push('PGUSER');
    if (!password) missingFields.push('PGPASSWORD');

    return {
        enabled,
        host,
        port: String(port || ''),
        database,
        user,
        passwordConfigured: Boolean(password),
        isConfigured: missingFields.length === 0,
        missingFields,
    };
}

/**
 * Reads raw PostgreSQL credentials (server-side only).
 */
export function getPostgresCredentials() {
    const env = { ...readEnvFile() };
    return {
        enabled: (env.PG_ENABLED ?? process.env.PG_ENABLED) === 'true',
        host: env.PGHOST ?? process.env.PGHOST ?? 'localhost',
        port: Number(env.PGPORT ?? process.env.PGPORT ?? 5433) || 5432,
        database: env.PGDATABASE ?? process.env.PGDATABASE ?? '',
        user: env.PGUSER ?? process.env.PGUSER ?? '',
        password: env.PGPASSWORD ?? process.env.PGPASSWORD ?? '',
    };
}
