import crypto from 'crypto';
import pg from 'pg';
import { getPostgresCredentials } from './envService.js';

const { Pool } = pg;

function sanitizePgName(rawName) {
    const cleaned = String(rawName || 'scraped_items')
        .trim()
        .replace(/[^a-zA-Z0-9_]/g, '_')
        .replace(/_+/g, '_');
    return cleaned || 'scraped_items';
}

function quoteIdent(ident) {
    return `"${String(ident).replace(/"/g, '""')}"`;
}

function shortHash(input) {
    return crypto.createHash('sha1').update(String(input)).digest('hex').slice(0, 10);
}

function parseTimestampOrNull(value) {
    if (!value) return null;
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function buildPoolConfig(overrides = null) {
    const creds = overrides || getPostgresCredentials();
    const host = String(creds.host || '').trim();
    const port = Number(creds.port);
    const database = String(creds.database || '').trim();
    const user = String(creds.user || '').trim();
    const password = creds.password ?? '';

    if (!host || !database || !user || !password) {
        throw new Error('PostgreSQL connection parameters are incomplete in backend/.env');
    }
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
        throw new Error('PostgreSQL port is invalid');
    }

    return {
        host,
        port,
        database,
        user,
        password: String(password),
        connectionTimeoutMillis: 8000,
    };
}

/**
 * Service for persisting scraped search tables and related _goods product tables
 * into PostgreSQL 17 with a foreign key relationship (card_id -> id).
 */
export class PostgresDBService {
    static async testConnection(overrides = null) {
        const pool = new Pool(buildPoolConfig(overrides));
        try {
            const res = await pool.query('SELECT version() AS version, current_database() AS db');
            const row = res.rows[0] || {};
            const shortVersion = String(row.version || '').split(',')[0] || 'PostgreSQL';
            return {
                success: true,
                target: `${row.db || ''} (${shortVersion})`.trim(),
            };
        } finally {
            await pool.end().catch(() => {});
        }
    }

    /**
     * Saves both the active search table and its related "<tableName>_goods" table
     * inside a single transaction with FOREIGN KEY (card_id) REFERENCES "<tableName>" (id) ON DELETE CASCADE.
     */
    static async saveToPostgreSQL(tableData, tableName, overrides = null, goodsData = []) {
        if (!Array.isArray(tableData) || tableData.length === 0) {
            return { success: false, error: 'No data to save' };
        }

        const config = buildPoolConfig(overrides);
        const pool = new Pool(config);
        const client = await pool.connect();

        const mainTable = sanitizePgName(tableName);
        const goodsTable = `${mainTable}_goods`;
        const mainTableQuoted = quoteIdent(mainTable);
        const goodsTableQuoted = quoteIdent(goodsTable);
        const hash = shortHash(mainTable);
        const fkName = quoteIdent(`fk_${hash}_card_id`);
        const idxItemIdName = quoteIdent(`idx_${hash}_item_id`);

        let mainInserted = 0;
        let goodsInserted = 0;
        let goodsSkipped = 0;

        try {
            await client.query('BEGIN');

            // 1. Main search results table
            await client.query(`
                CREATE TABLE IF NOT EXISTS ${mainTableQuoted} (
                    id          TEXT PRIMARY KEY,
                    row_num     INTEGER,
                    url         TEXT,
                    image       TEXT,
                    data        JSONB NOT NULL,
                    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
                )
            `);

            // 2. Child product details table (_goods) linked to main table by foreign key
            await client.query(`
                CREATE TABLE IF NOT EXISTS ${goodsTableQuoted} (
                    card_id                 TEXT PRIMARY KEY,
                    item_id                 TEXT,
                    title                   TEXT,
                    price                   TEXT,
                    approx_price            TEXT,
                    condition               TEXT,
                    availability            TEXT,
                    shipping                TEXT,
                    returns_policy          TEXT,
                    seller_name             TEXT,
                    seller_score            TEXT,
                    seller_positive_percent TEXT,
                    breadcrumbs             JSONB,
                    item_specifics          JSONB,
                    images                  JSONB,
                    gallery_links           JSONB,
                    description_text        TEXT,
                    description_html        TEXT,
                    description_structured  JSONB,
                    html_file_path          TEXT,
                    media_folder_path       TEXT,
                    url                     TEXT,
                    scraped_at              TIMESTAMPTZ,
                    updated_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
                    CONSTRAINT ${fkName} FOREIGN KEY (card_id)
                        REFERENCES ${mainTableQuoted} (id) ON DELETE CASCADE
                )
            `);

            await client.query(
                `CREATE INDEX IF NOT EXISTS ${idxItemIdName} ON ${goodsTableQuoted} (item_id)`,
            );

            // 3. Upsert main search rows
            const insertedCardIds = new Set();
            const upsertMainSql = `
                INSERT INTO ${mainTableQuoted} (id, row_num, url, image, data, updated_at)
                VALUES ($1, $2, $3, $4, $5::jsonb, now())
                ON CONFLICT (id) DO UPDATE SET
                    row_num    = EXCLUDED.row_num,
                    url        = EXCLUDED.url,
                    image      = EXCLUDED.image,
                    data       = EXCLUDED.data,
                    updated_at = now()
            `;

            for (let i = 0; i < tableData.length; i++) {
                const row = tableData[i];
                const id =
                    row.ID !== undefined && row.ID !== null && String(row.ID).trim() !== ''
                        ? String(row.ID)
                        : `row_${row['№'] ?? i + 1}`;
                const rowNum = Number.isFinite(Number(row['№'])) ? Number(row['№']) : i + 1;
                const url = row.URL ? String(row.URL) : null;
                const image = row.Image ? String(row.Image) : null;

                await client.query(upsertMainSql, [id, rowNum, url, image, JSON.stringify(row)]);
                insertedCardIds.add(id);
                mainInserted++;
            }

            // 4. Upsert related _goods rows linked via card_id -> mainTable(id)
            if (Array.isArray(goodsData) && goodsData.length > 0) {
                const upsertGoodsSql = `
                    INSERT INTO ${goodsTableQuoted} (
                        card_id, item_id, title, price, approx_price, condition, availability,
                        shipping, returns_policy, seller_name, seller_score, seller_positive_percent,
                        breadcrumbs, item_specifics, images, gallery_links,
                        description_text, description_html, description_structured,
                        html_file_path, media_folder_path, url, scraped_at, updated_at
                    ) VALUES (
                        $1, $2, $3, $4, $5, $6, $7,
                        $8, $9, $10, $11, $12,
                        $13::jsonb, $14::jsonb, $15::jsonb, $16::jsonb,
                        $17, $18, $19::jsonb,
                        $20, $21, $22, $23, now()
                    )
                    ON CONFLICT (card_id) DO UPDATE SET
                        item_id                 = EXCLUDED.item_id,
                        title                   = EXCLUDED.title,
                        price                   = EXCLUDED.price,
                        approx_price            = EXCLUDED.approx_price,
                        condition               = EXCLUDED.condition,
                        availability            = EXCLUDED.availability,
                        shipping                = EXCLUDED.shipping,
                        returns_policy          = EXCLUDED.returns_policy,
                        seller_name             = EXCLUDED.seller_name,
                        seller_score            = EXCLUDED.seller_score,
                        seller_positive_percent = EXCLUDED.seller_positive_percent,
                        breadcrumbs             = EXCLUDED.breadcrumbs,
                        item_specifics          = EXCLUDED.item_specifics,
                        images                  = EXCLUDED.images,
                        gallery_links           = EXCLUDED.gallery_links,
                        description_text        = EXCLUDED.description_text,
                        description_html        = EXCLUDED.description_html,
                        description_structured  = EXCLUDED.description_structured,
                        html_file_path          = EXCLUDED.html_file_path,
                        media_folder_path       = EXCLUDED.media_folder_path,
                        url                     = EXCLUDED.url,
                        scraped_at              = EXCLUDED.scraped_at,
                        updated_at              = now()
                `;

                for (const item of goodsData) {
                    const cardId = item.card_id ? String(item.card_id) : '';
                    if (!cardId || !insertedCardIds.has(cardId)) {
                        goodsSkipped++;
                        continue;
                    }

                    await client.query(upsertGoodsSql, [
                        cardId,
                        item.itemId || '',
                        item.title || '',
                        item.price || '',
                        item.approxPrice || '',
                        item.condition || '',
                        item.availability || '',
                        item.shipping || '',
                        item.returnsPolicy || '',
                        item.sellerName || item.seller?.name || '',
                        item.sellerScore || item.seller?.score || '',
                        item.sellerPositivePercent || item.seller?.positivePercent || '',
                        JSON.stringify(item.breadcrumbs || []),
                        JSON.stringify(item.itemSpecifics || {}),
                        JSON.stringify(item.images || []),
                        JSON.stringify(item.galleryLinks || []),
                        item.descriptionText || '',
                        item.descriptionHtml || '',
                        JSON.stringify(item.descriptionStructured || {}),
                        item.htmlFilePath || null,
                        item.mediaFolderPath || null,
                        item.url || '',
                        parseTimestampOrNull(item.scrapedAt),
                    ]);
                    goodsInserted++;
                }
            }

            await client.query('COMMIT');

            // Note: PostgreSQL silently truncates identifiers longer than 63 bytes
            const actualMainName = Buffer.byteLength(mainTable, 'utf8') > 63
                ? mainTable.slice(0, 63)
                : mainTable;
            const actualGoodsName = Buffer.byteLength(goodsTable, 'utf8') > 63
                ? goodsTable.slice(0, 63)
                : goodsTable;

            const skippedNote = goodsSkipped > 0 ? `, skipped ${goodsSkipped}` : '';
            const targetSummary = `${config.host}:${config.port}/${config.database} → ${actualMainName} (${mainInserted}) | ${actualGoodsName} (${goodsInserted}${skippedNote})`;

            return {
                success: true,
                database: config.database,
                table: actualMainName,
                goodsTable: actualGoodsName,
                mainCount: mainInserted,
                goodsCount: goodsInserted,
                goodsSkipped,
                filePath: targetSummary,
            };
        } catch (error) {
            await client.query('ROLLBACK').catch(() => {});
            throw error;
        } finally {
            client.release();
            await pool.end().catch(() => {});
        }
    }
}
