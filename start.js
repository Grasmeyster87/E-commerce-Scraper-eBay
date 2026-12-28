// start.js (project root)
/*import { createServer } from 'net';
import { writeFileSync } from 'fs';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Helper to find an available port
const getFreePort = (startPort) =>
    new Promise((resolve) => {
        const server = createServer();
        server.listen(startPort, () => {
            server.once('close', () => resolve(startPort));
            server.close();
        });
        server.on('error', () => resolve(getFreePort(startPort + 1)));
    });

async function startServers() {
    console.log('🔍 Шукаємо вільні порти...');

    // Start searching from default ports
    const backendPort = await getFreePort(5001);
    const frontendPort = await getFreePort(5173);

    console.log(
        `✅ Знайдено порти: Backend -> ${backendPort}, Frontend -> ${frontendPort}`,
    );

    // 1. Write selected ports to config files (.env)
    const backendEnvPath = path.join(__dirname, 'backend', '.env');
    const frontendEnvPath = path.join(__dirname, 'frontend', '.env');

    writeFileSync(backendEnvPath, `PORT=${backendPort}\n`);
    // Vite requires the VITE_ prefix for public environment variables
    writeFileSync(
        frontendEnvPath,
        `VITE_BACKEND_URL=http://localhost:${backendPort}\n`,
    );

    console.log('📝 Файли .env оновлено!');

    // 2. Start Backend (command passed as string)
    console.log('🚀 Запуск Backend...');
    // Instead of stdio: 'inherit', forward streams with prefixes:
    const backendProcess = spawn('npm run dev', {
        cwd: path.join(__dirname, 'backend'),
        shell: true,
    });

    backendProcess.stdout.on('data', (data) =>
        process.stdout.write(`\x1b[36m[BACKEND]\x1b[0m ${data}`),
    );
    backendProcess.stderr.on('data', (data) =>
        process.stderr.write(`\x1b[31m[BACKEND ERROR]\x1b[0m ${data}`),
    );

    const frontendProcess = spawn(`npm run dev -- --port ${frontendPort}`, {
        cwd: path.join(__dirname, 'frontend'),
        shell: true,
    });

    frontendProcess.stdout.on('data', (data) =>
        process.stdout.write(`\x1b[32m[FRONTEND]\x1b[0m ${data}`),
    );
    frontendProcess.stderr.on('data', (data) =>
        process.stderr.write(`\x1b[31m[FRONTEND ERROR]\x1b[0m ${data}`),
    );

    // Handle terminal shutdown (stop both processes)
    process.on('SIGINT', () => {
        console.log('\n🛑 Зупинка серверів...');
        backendProcess.kill();
        frontendProcess.kill();
        process.exit();
    });
}

startServers();*/

// start.js (project root)
import { createServer } from 'net';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { spawn } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/**
 * Updates (or appends) a single key in a .env file while preserving all other
 * variables and comments (MongoDB, Atlas, PostgreSQL credentials, etc.).
 */
function upsertEnvKey(filePath, key, value) {
    const existingLines = existsSync(filePath)
        ? readFileSync(filePath, 'utf8').split(/\r?\n/)
        : [];

    const keyRegex = new RegExp(`^\\s*${key}\\s*=`);
    let updated = false;
    const nextLines = existingLines.map((line) => {
        if (!updated && keyRegex.test(line)) {
            updated = true;
            return `${key}=${value}`;
        }
        return line;
    });

    while (nextLines.length > 0 && nextLines[nextLines.length - 1] === '') {
        nextLines.pop();
    }

    if (!updated) {
        nextLines.push(`${key}=${value}`);
    }

    writeFileSync(filePath, `${nextLines.join('\n')}\n`, 'utf8');
}

// Helper to find an available port
const getFreePort = (startPort) =>
    new Promise((resolve) => {
        const server = createServer();
        server.listen(startPort, () => {
            server.once('close', () => resolve(startPort));
            server.close();
        });
        server.on('error', () => resolve(getFreePort(startPort + 1)));
    });

async function startServers() {
    console.log('🔍 Шукаємо вільні порти...');

    // 1. Start backend port search at 5050 (avoids problematic Windows reserved range)
    const backendPort = await getFreePort(5050);

    // 2. Start frontend port search at 5173 or after backend port to guarantee no collision
    const frontendPort = await getFreePort(Math.max(5173, backendPort + 1));

    console.log(
        `✅ Знайдено порти: Backend -> ${backendPort}, Frontend -> ${frontendPort}`,
    );

    // Write selected ports to config files (.env) WITHOUT overwriting existing DB credentials
    const backendEnvPath = path.join(__dirname, 'backend', '.env');
    const frontendEnvPath = path.join(__dirname, 'frontend', '.env');

    upsertEnvKey(backendEnvPath, 'PORT', backendPort);
    upsertEnvKey(frontendEnvPath, 'VITE_BACKEND_URL', `http://localhost:${backendPort}`);

    console.log('📝 Файли .env оновлено!');

    // Start Backend
    console.log('🚀 Запуск Backend...');
    const backendProcess = spawn('npm run dev', {
        cwd: path.join(__dirname, 'backend'),
        shell: true,
    });

    backendProcess.stdout.on('data', (data) =>
        process.stdout.write(`\x1b[36m[BACKEND]\x1b[0m ${data}`),
    );
    backendProcess.stderr.on('data', (data) =>
        process.stderr.write(`\x1b[31m[BACKEND ERROR]\x1b[0m ${data}`),
    );

    // Start Frontend
    const frontendProcess = spawn(`npm run dev -- --port ${frontendPort}`, {
        cwd: path.join(__dirname, 'frontend'),
        shell: true,
    });

    frontendProcess.stdout.on('data', (data) =>
        process.stdout.write(`\x1b[32m[FRONTEND]\x1b[0m ${data}`),
    );
    frontendProcess.stderr.on('data', (data) =>
        process.stderr.write(`\x1b[31m[FRONTEND ERROR]\x1b[0m ${data}`),
    );

    // Handle terminal shutdown (stop both processes)
    process.on('SIGINT', () => {
        console.log('\n🛑 Зупинка серверів...');
        backendProcess.kill();
        frontendProcess.kill();
        process.exit();
    });
}

startServers();