import dns from 'node:dns';
import { MongoClient } from 'mongodb';
import {
    buildMongoUri,
    getMongoCredentials,
    maskMongoUri,
    sanitizeCollectionName,
} from './envService.js';

// Ensure SRV lookup works reliably on networks/OS where default DNS struggles with mongodb+srv://
// (matches test_connect_MongoDB/Atlas_Scraping.js)
dns.setServers(['1.1.1.1', '8.8.8.8']);

const DEFAULT_DB_NAME = 'scraping';

/**
 * Saves structured scraping rows into MongoDB Atlas cluster.
 * Uses bulk upsert keyed by item ID to prevent duplicates on repeated exports.
 */
export class AtlasDBService {
    static getConnectionUri(overrides = null) {
        const creds = overrides || getMongoCredentials('atlas');
        if (!creds.uri || !creds.uri.trim()) {
            throw new Error('MongoDB Atlas URI is not configured in backend/.env');
        }
        if (!creds.user || !creds.user.trim() || !creds.password) {
            throw new Error('MongoDB Atlas username and password are required');
        }
        return buildMongoUri({
            uri: creds.uri,
            user: creds.user,
            password: creds.password,
            requireCredentials: true,
        });
    }

    static async saveToAtlas(data, tableName, overrides = null) {
        if (!Array.isArray(data) || data.length === 0) {
            return { success: false, error: 'No data to save' };
        }

        const uri = this.getConnectionUri(overrides);
        const collectionName = sanitizeCollectionName(tableName);
        const client = new MongoClient(uri, { serverSelectionTimeoutMS: 10000 });

        try {
            await client.connect();
            const db = client.db(DEFAULT_DB_NAME);

            if (!(await db.listCollections({ name: collectionName }).hasNext())) {
                await db.createCollection(collectionName);
            }

            const collection = db.collection(collectionName);
            const savedAt = new Date().toISOString();

            const operations = data.map((row, idx) => {
                const record = { ...row, _updatedAt: savedAt };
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
            const maskedUri = maskMongoUri(uri);

            return {
                success: true,
                database: DEFAULT_DB_NAME,
                collection: collectionName,
                upsertedCount: result.upsertedCount,
                modifiedCount: result.modifiedCount,
                totalProcessed: data.length,
                filePath: `${maskedUri} → ${DEFAULT_DB_NAME}.${collectionName} (+${result.upsertedCount} / ~${result.modifiedCount})`,
            };
        } finally {
            await client.close().catch(() => {});
        }
    }

    static async testConnection(overrides = null) {
        const uri = this.getConnectionUri(overrides);
        const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
        try {
            await client.connect();
            await client.db(DEFAULT_DB_NAME).command({ ping: 1 });
            return { success: true, target: maskMongoUri(uri) };
        } finally {
            await client.close().catch(() => {});
        }
    }
}
