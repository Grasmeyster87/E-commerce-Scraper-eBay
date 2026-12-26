import { MongoClient } from 'mongodb';
import {
    buildMongoUri,
    getMongoCredentials,
    maskMongoUri,
    sanitizeCollectionName,
    sanitizeForMongo,
} from './envService.js';

const DEFAULT_DB_NAME = 'scraping';

/**
 * Saves structured scraping rows into a local MongoDB database.
 * Uses bulk upsert keyed by item ID (matching test_connect_MongoDB/MongoDB_Scraping.js).
 */
export class MongoDBService {
    static getConnectionUri(overrides = null) {
        const creds = overrides || getMongoCredentials('local');
        if (!creds.uri || !creds.uri.trim()) {
            throw new Error('Local MongoDB URI is not configured in backend/.env');
        }
        return buildMongoUri({
            uri: creds.uri,
            user: creds.user,
            password: creds.password,
            requireCredentials: false,
        });
    }

    static async saveToMongoDB(data, tableName, overrides = null, goodsData = []) {
        if (!Array.isArray(data) || data.length === 0) {
            return { success: false, error: 'No data to save' };
        }

        const uri = this.getConnectionUri(overrides);
        const collectionName = sanitizeCollectionName(tableName);
        const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });

        try {
            await client.connect();
            const db = client.db(DEFAULT_DB_NAME);

            if (!(await db.listCollections({ name: collectionName }).hasNext())) {
                await db.createCollection(collectionName);
            }

            const collection = db.collection(collectionName);
            const savedAt = new Date().toISOString();

            const operations = data.map((row, idx) => {
                const record = { ...sanitizeForMongo(row), _updatedAt: savedAt };
                const filterKey =
                    row.ID !== undefined && row.ID !== null && String(row.ID).trim() !== ''
                        ? { ID: String(row.ID) }
                        : { '№': row['№'] ?? idx + 1 };

                return {
                    updateOne: {
                        filter: filterKey,
                        update: { $set: record },
                        upsert: true,
                    },
                };
            });

            const result = await collection.bulkWrite(operations);

            let goodsCollectionName = null;
            let goodsUpsertedCount = 0;
            let goodsModifiedCount = 0;
            let goodsTotalProcessed = 0;

            if (Array.isArray(goodsData) && goodsData.length > 0) {
                goodsCollectionName = sanitizeCollectionName(`${tableName}_goods`);
                if (!(await db.listCollections({ name: goodsCollectionName }).hasNext())) {
                    await db.createCollection(goodsCollectionName);
                }

                const goodsCollection = db.collection(goodsCollectionName);
                const goodsOps = goodsData.map((item, idx) => {
                    const record = { ...sanitizeForMongo(item), _updatedAt: savedAt };
                    const filterKey =
                        item.card_id !== undefined && item.card_id !== null && String(item.card_id).trim() !== ''
                            ? { card_id: String(item.card_id) }
                            : item.itemId !== undefined && item.itemId !== null && String(item.itemId).trim() !== ''
                              ? { itemId: String(item.itemId) }
                              : { _fallbackIndex: idx };

                    return {
                        updateOne: {
                            filter: filterKey,
                            update: { $set: record },
                            upsert: true,
                        },
                    };
                });

                const goodsResult = await goodsCollection.bulkWrite(goodsOps);
                goodsUpsertedCount = goodsResult.upsertedCount;
                goodsModifiedCount = goodsResult.modifiedCount;
                goodsTotalProcessed = goodsData.length;
            }

            const maskedUri = maskMongoUri(uri);
            const mainSummary = `${DEFAULT_DB_NAME}.${collectionName} (+${result.upsertedCount} / ~${result.modifiedCount})`;
            const goodsSummary = goodsCollectionName
                ? ` | ${goodsCollectionName} (+${goodsUpsertedCount} / ~${goodsModifiedCount})`
                : '';

            return {
                success: true,
                database: DEFAULT_DB_NAME,
                collection: collectionName,
                upsertedCount: result.upsertedCount,
                modifiedCount: result.modifiedCount,
                totalProcessed: data.length,
                goodsCollection: goodsCollectionName,
                goodsUpsertedCount,
                goodsModifiedCount,
                goodsTotalProcessed,
                filePath: `${maskedUri} → ${mainSummary}${goodsSummary}`,
            };
        } finally {
            await client.close().catch(() => {});
        }
    }

    static async testConnection(overrides = null) {
        const uri = this.getConnectionUri(overrides);
        const client = new MongoClient(uri, { serverSelectionTimeoutMS: 5000 });
        try {
            await client.connect();
            await client.db(DEFAULT_DB_NAME).command({ ping: 1 });
            return { success: true, target: maskMongoUri(uri) };
        } finally {
            await client.close().catch(() => {});
        }
    }
}
