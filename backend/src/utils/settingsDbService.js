import sqlite3 from 'sqlite3';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Path to new configuration database
const serviceDbPath = path.join(__dirname, '../../config/servise_db.sqlite');

export class SettingsDBService {
    /**
     * Initializes a connection to the servise_db.sqlite database.
     */
    static connect() {
        const dir = path.dirname(serviceDbPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

        return new Promise((resolve, reject) => {
            const db = new sqlite3.Database(serviceDbPath, (err) => {
                if (err) reject(err);
                else resolve(db);
            });
        });
    }

    /**
     * Initializes all necessary tables in the service database
     */
    static async initDB() {
        const db = await this.connect();
        return new Promise((resolve, reject) => {
            db.serialize(() => {
                // 1. Table for delay profiles
                db.run(`
                    CREATE TABLE IF NOT EXISTS delay_profiles (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        profileName TEXT UNIQUE,
                        delays TEXT
                    )
                `);

                // 2. Table for visualizer settings
                db.run(`
                    CREATE TABLE IF NOT EXISTS visualizer_settings (
                        key TEXT PRIMARY KEY,
                        value TEXT
                    )
                `);

                // 3. Table for search table metadata (pagesCount, itemsPerPage)
                db.run(`
                    CREATE TABLE IF NOT EXISTS table_metadata (
                        tableName TEXT PRIMARY KEY,
                        pagesCount INTEGER DEFAULT 1,
                        itemsPerPage INTEGER DEFAULT 60,
                        updatedAt TEXT
                    )
                `);

                // 4. Seed default layout mode if not initialized yet
                db.run(`
                    INSERT OR IGNORE INTO visualizer_settings (key, value)
                    VALUES ('mode', 'structural_for_standart_date')
                `, (err) => {
                    db.close();
                    if (err) reject(err);
                    else resolve();
                });
            });
        });
    }

    /**
     * Retrieves the saved layout mode configuration for the Matrix Visualizer.
     * @returns {Promise<string>} The configured layout mode.
     */
    static async getVisualizerMode() {
        const db = await this.connect();
        return new Promise((resolve, reject) => {
            db.get(
                `SELECT value FROM visualizer_settings WHERE key = 'mode'`,
                (err, row) => {
                    db.close();
                    if (err) reject(err);
                    else resolve(row ? row.value : 'structural_for_standart_date');
                }
            );
        });
    }

    /**
     * Persists the newly selected layout mode token in the SQLite store.
     * @param {string} mode - Target layout strategy mode string.
     */
    static async setVisualizerMode(mode) {
        const db = await this.connect();
        return new Promise((resolve, reject) => {
            db.run(
                `
                INSERT INTO visualizer_settings (key, value)
                VALUES ('mode', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                `,
                [mode],
                (err) => {
                    db.close();
                    if (err) reject(err);
                    else resolve();
                }
            );
        });
    }

    /**
     * Saves or updates an existing profile by name
     */
    static async saveProfile(profileName, delays) {
        const db = await this.connect();
        const delaysJson = JSON.stringify(delays);

        return new Promise((resolve, reject) => {
            // We use UPSERT logic: if the profile exists - update it, if not - create it
            const query = `
                INSERT INTO delay_profiles (profileName, delays) 
                VALUES (?, ?) 
                ON CONFLICT(profileName) DO UPDATE SET delays = excluded.delays
            `;

            db.run(query, [profileName, delaysJson], function (err) {
                db.close();
                if (err) reject(err);
                else resolve(this.lastID);
            });
        });
    }

    /**
     * Gets all saved profiles
     */
    static async getProfiles() {
        const db = await this.connect();
        return new Promise((resolve, reject) => {
            db.all(
                `SELECT * FROM delay_profiles ORDER BY profileName ASC`,
                [],
                (err, rows) => {
                    db.close();
                    if (err) reject(err);
                    else {
                        const profiles = rows.map((row) => ({
                            id: row.id,
                            profileName: row.profileName,
                            delays: JSON.parse(row.delays),
                        }));
                        resolve(profiles);
                    }
                },
            );
        });
    }

    /**
     * Saves or updates page metadata for a scraped table.
     */
    static async setTableMetadata(tableName, pagesCount = 1, itemsPerPage = 60) {
        if (!tableName) return;
        const db = await this.connect();
        return new Promise((resolve, reject) => {
            db.run(
                `
                INSERT INTO table_metadata (tableName, pagesCount, itemsPerPage, updatedAt)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(tableName) DO UPDATE SET
                    pagesCount = excluded.pagesCount,
                    itemsPerPage = excluded.itemsPerPage,
                    updatedAt = excluded.updatedAt
                `,
                [tableName, pagesCount, itemsPerPage, new Date().toISOString()],
                (err) => {
                    db.close();
                    if (err) reject(err);
                    else resolve();
                },
            );
        });
    }

    /**
     * Retrieves stored page metadata for a scraped table.
     */
    static async getTableMetadata(tableName) {
        if (!tableName) return null;
        const db = await this.connect();
        return new Promise((resolve, reject) => {
            db.get(
                `SELECT tableName, pagesCount, itemsPerPage, updatedAt FROM table_metadata WHERE tableName = ?`,
                [tableName],
                (err, row) => {
                    db.close();
                    if (err) reject(err);
                    else resolve(row || null);
                },
            );
        });
    }

    /**
     * Deletes stored metadata when a table is dropped.
     */
    static async deleteTableMetadata(tableName) {
        if (!tableName) return;
        const db = await this.connect();
        return new Promise((resolve, reject) => {
            db.run(
                `DELETE FROM table_metadata WHERE tableName = ?`,
                [tableName],
                (err) => {
                    db.close();
                    if (err) reject(err);
                    else resolve();
                },
            );
        });
    }
}