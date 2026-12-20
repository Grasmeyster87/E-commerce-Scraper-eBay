import fs from 'fs';
import path from 'path';

/**
 * Recursively prints directory contents to the console with a depth limit.
 * @param {string} directoryPath Path to the root directory.
 * @param {number} maxDepth Maximum nesting depth (0 for root only, 1 for root and direct subdirectories, etc.).
 * @param {number} currentDepth Current nesting depth (used in recursive calls; omit on initial call).
 * @param {string} prefix Console indentation prefix (used in recursive calls; omit on initial call).
 */
let directoryPath = './';
let maxDepth = 1;
let currentDepth = 0;

function listDirectoryContents(directoryPath, maxDepth, currentDepth = 0, prefix = '') {
    // Check if maximum depth has been exceeded
    if (currentDepth > maxDepth) {
        return;
    }

    try {
        const items = fs.readdirSync(directoryPath, { withFileTypes: true });

        items.forEach(item => {
            if (item.isDirectory() && ['node_modules', '.git'].includes(item.name)) { 
                return; // Exclude folders from traversal
            }
            /*
            Include only specific folders: similarly, you can use if (item.isDirectory() && !['src', 'public'].includes(item.name)) { continue; } to scan only listed directories.
            */
            const fullPath = path.join(directoryPath, item.name);

            if (item.isDirectory()) {
                console.log(`${prefix}📁 ${item.name}/`);
                // Recursive call for subdirectory with incremented depth
                listDirectoryContents(fullPath, maxDepth, currentDepth + 1, prefix + '  ');
            } else {
                console.log(`${prefix}📄 ${item.name}`);
            }
        });
    } catch (error) {
        // Error handling, e.g., insufficient permissions or invalid path
        console.error(`Ошибка при доступе к ${directoryPath}: ${error.message}`);
    }
}

// --- Script usage ---

// 1. Specify the path to the root directory you want to scan
const rootDirectory = './'; // <-- CHANGE THIS PATH AS NEEDED

// 2. Specify maximum scan depth
// 0: Files/folders directly in the root directory only.
// 1: Root directory and its immediate subdirectories.
// 2: Root, its subdirectories, and subdirectories inside them.
// Etc.
const scanDepth = 2; // <-- CHANGE THIS DEPTH AS NEEDED

console.log(`Сканирование каталога: ${rootDirectory} (Глубина: ${scanDepth})\n`);
listDirectoryContents(rootDirectory, scanDepth);