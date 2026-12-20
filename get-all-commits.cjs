#!/usr/bin/env node
/**
 * Script to retrieve all commits (git log) across repository branches.
 *
 * Usage:
 *   node get-all-commits.cjs [repo_path] [--json] [--out=file.txt] [--remote] [--branches=b1,b2,...] [--all-branches]
 *
 * Examples:
 *   node get-all-commits.cjs                     // current directory, default branches (see DEFAULT_BRANCHES)
 *   node get-all-commits.cjs ../my-repo           // specified repository
 *   node get-all-commits.cjs --remote             // look up branches in origin/* if missing locally
 *   node get-all-commits.cjs --json               // JSON output format
 *   node get-all-commits.cjs --out=commits.txt    // write output to a file
 *   node get-all-commits.cjs --branches=main,develop,feature/x
 *                                                 // explicitly specify branch list
 *   node get-all-commits.cjs --all-branches       // legacy mode: all branches in repository
 */

const { execSync } = require('child_process');
const path = require('path');
const fs = require('fs');

// Default branches used when neither --branches nor --all-branches is provided
const DEFAULT_BRANCHES = ['main', 'develop', 'feature/backend-api', 'feature/frontend-ui'];

// --- Parse command-line arguments ---
const args = process.argv.slice(2);
const flags = {
  json: args.includes('--json'),
  remote: args.includes('--remote'),
  allBranches: args.includes('--all-branches'),
  out: null,
  branches: null,
  repoPath: '.',
};

for (const arg of args) {
  if (arg.startsWith('--out=')) {
    flags.out = arg.split('=')[1];
  } else if (arg.startsWith('--branches=')) {
    flags.branches = arg
      .split('=')[1]
      .split(',')
      .map((b) => b.trim())
      .filter(Boolean);
  } else if (!arg.startsWith('--')) {
    flags.repoPath = arg;
  }
}

const REPO_PATH = path.resolve(flags.repoPath);

function run(cmd) {
  return execSync(cmd, { cwd: REPO_PATH, encoding: 'utf-8', maxBuffer: 1024 * 1024 * 100 });
}

// --- Verify target directory is a git repository ---
try {
  run('git rev-parse --is-inside-work-tree');
} catch (e) {
  console.error(`Помилка: "${REPO_PATH}" не є git-репозиторієм.`);
  process.exit(1);
}

// --- Fetch full list of existing branches (local and optionally remote) ---
function getAllExistingBranches() {
  const refType = flags.remote ? '--all' : '--list';
  const raw = run(`git branch ${refType} --format="%(refname:short)"`);
  return raw
    .split('\n')
    .map((b) => b.trim())
    .filter(Boolean)
    // Exclude symbolic pointer HEAD -> origin/main
    .filter((b) => !b.includes('HEAD ->') && b !== 'HEAD');
}

// Checks whether a branch exists locally or as origin/branch
function resolveBranchRef(existing, name) {
  if (existing.includes(name)) return name;
  const remoteName = `origin/${name}`;
  if (existing.includes(remoteName)) return remoteName;
  return null;
}

// --- Determine which branches to process ---
function getBranches() {
  const existing = getAllExistingBranches();

  // "All branches" mode (legacy mode)
  if (flags.allBranches) {
    return existing;
  }

  const wanted = flags.branches || DEFAULT_BRANCHES;
  const resolved = [];

  for (const name of wanted) {
    const ref = resolveBranchRef(existing, name);
    if (ref) {
      resolved.push(ref);
    } else {
      console.error(`Увага: гілку "${name}" не знайдено (ні локально, ні як origin/${name}) — пропускаю.`);
    }
  }

  return resolved;
}

// --- git log output format ---
// Use unique control-character delimiters to safely parse multi-line commit messages
const FIELD_SEP = '\u0001';
const RECORD_SEP = '\u0002';
const LOG_FORMAT = `--pretty=format:%H${FIELD_SEP}%an${FIELD_SEP}%ae${FIELD_SEP}%ad${FIELD_SEP}%s${FIELD_SEP}%b${RECORD_SEP}`;

function getCommitsForBranch(branch) {
  let raw;
  try {
    raw = run(`git log ${LOG_FORMAT} --date=iso-strict "${branch}"`);
  } catch (e) {
    console.error(`Не вдалося отримати лог для гілки "${branch}": ${e.message}`);
    return [];
  }

  return raw
    .split(RECORD_SEP)
    .map((r) => r.trim())
    .filter(Boolean)
    .map((record) => {
      const [hash, authorName, authorEmail, date, subject, body] = record.split(FIELD_SEP);
      return {
        branch,
        hash,
        authorName,
        authorEmail,
        date,
        subject,
        body: (body || '').trim(),
      };
    });
}

// --- Main logic ---
function main() {
  const branches = getBranches();

  if (branches.length === 0) {
    console.error('Гілок не знайдено.');
    process.exit(1);
  }

  console.error(`Знайдено гілок: ${branches.length}`);

  const allCommits = [];
  const seenHashes = new Set(); // Deduplicate commits shared across multiple branches

  for (const branch of branches) {
    const commits = getCommitsForBranch(branch);
    for (const c of commits) {
      if (!seenHashes.has(c.hash)) {
        seenHashes.add(c.hash);
        allCommits.push(c);
      }
    }
    console.error(`  - ${branch}: ${commits.length} комітів`);
  }

  // Sort by date (newest first)
  allCommits.sort((a, b) => new Date(b.date) - new Date(a.date));

  let output;
  if (flags.json) {
    output = JSON.stringify(allCommits, null, 2);
  } else {
    output = allCommits
      .map((c) => {
        const msg = c.body ? `${c.subject}\n${c.body}` : c.subject;
        return [
          `Коміт:   ${c.hash}`,
          `Гілка:   ${c.branch}`,
          `Автор:   ${c.authorName} <${c.authorEmail}>`,
          `Дата:    ${c.date}`,
          `Повідомлення:`,
          msg
            .split('\n')
            .map((l) => `    ${l}`)
            .join('\n'),
          '-'.repeat(80),
        ].join('\n');
      })
      .join('\n\n');
  }

  if (flags.out) {
    fs.writeFileSync(flags.out, output, 'utf-8');
    console.error(`\nРезультат збережено у файл: ${flags.out}`);
  } else {
    console.log(output);
  }

  console.error(`\nВсього унікальних комітів: ${allCommits.length}`);
}

main();