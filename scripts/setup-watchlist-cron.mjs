#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'dist', 'cli', 'index.js');
const DATA_DIR = join(homedir(), '.yt-research-local');
const LOG_PATH = join(DATA_DIR, 'watchlist.log');
const LABEL = 'com.yt-research-local.watchlist';
const PLIST_PATH = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const optVal = (name, fallback) => {
  const idx = args.indexOf(name);
  if (idx !== -1 && args[idx + 1] !== undefined) return args[idx + 1];
  return fallback;
};

function escapeXml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function escapeCron(value) {
  return String(value).replace(/%/g, '\\%');
}

function resolveStableNodeBin(override) {
  if (override) {
    if (!existsSync(override)) {
      console.error(`Error: --node-bin path does not exist: ${override}`);
      process.exit(1);
    }
    return override;
  }
  for (const candidate of ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node']) {
    if (existsSync(candidate)) return candidate;
  }
  return process.execPath;
}

const rawHour = String(optVal('--hour', '8'));
const rawMinute = String(optVal('--minute', '0'));
if (!/^\d{1,2}$/.test(rawHour) || !/^\d{1,2}$/.test(rawMinute)) {
  console.error('Error: --hour and --minute must be integer digits (0-23 and 0-59).');
  process.exit(1);
}
const hour = Number(rawHour);
const minute = Number(rawMinute);
if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
  console.error('Error: --hour must be 0-23 and --minute must be 0-59.');
  process.exit(1);
}

const nodeBin = resolveStableNodeBin(optVal('--node-bin', null));
const cronLine = `${minute} ${hour} * * * "${escapeCron(nodeBin)}" "${escapeCron(ENTRY)}" watchlist run >> "${escapeCron(LOG_PATH)}" 2>&1`;

if (flag('--cron')) {
  console.log('# Add this line via `crontab -e` to run watchlist daily:');
  console.log(cronLine);
  process.exit(0);
}

if (flag('--status')) {
  const exists = existsSync(PLIST_PATH);
  console.log(`Platform:   ${platform()}`);
  console.log(`Node bin:   ${nodeBin}`);
  console.log(`Plist:      ${PLIST_PATH} (${exists ? 'installed' : 'not installed'})`);
  console.log(`Log file:   ${LOG_PATH}`);
  console.log(`Cron line:  ${cronLine}`);
  if (platform() === 'darwin' && exists) {
    try {
      const out = execFileSync('launchctl', ['list', LABEL], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
      console.log(`launchctl:  loaded\n${out.trim()}`);
    } catch {
      console.log('launchctl:  not currently loaded');
    }
  }
  if (existsSync(LOG_PATH)) {
    const lines = readFileSync(LOG_PATH, 'utf8').trim().split('\n').slice(-10);
    console.log('\nRecent log lines:\n' + lines.join('\n'));
  }
  process.exit(0);
}

if (flag('--uninstall')) {
  if (platform() === 'darwin' && existsSync(PLIST_PATH)) {
    try {
      execFileSync('launchctl', ['unload', PLIST_PATH], { stdio: 'ignore' });
    } catch {
      // Ignore if not loaded
    }
    rmSync(PLIST_PATH, { force: true });
    console.log(`Removed launchd agent: ${PLIST_PATH}`);
  } else {
    console.log(`No launchd plist found at ${PLIST_PATH}.`);
  }
  process.exit(0);
}

// Default: --install
if (!existsSync(ENTRY)) {
  console.error('Error: dist/cli/index.js not found. Run `npm run build` first.');
  process.exit(1);
}

if (platform() !== 'darwin') {
  console.log('Automated launchd install is macOS-only. On Linux/other platforms, add this to `crontab -e`:');
  console.log(cronLine);
  process.exit(0);
}

mkdirSync(dirname(PLIST_PATH), { recursive: true });
mkdirSync(DATA_DIR, { recursive: true });

const dbEnvXml = process.env.YT_RESEARCH_DB
  ? `
  <key>EnvironmentVariables</key>
  <dict>
    <key>YT_RESEARCH_DB</key>
    <string>${escapeXml(process.env.YT_RESEARCH_DB)}</string>
  </dict>`
  : '';

const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(LABEL)}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(nodeBin)}</string>
    <string>${escapeXml(ENTRY)}</string>
    <string>watchlist</string>
    <string>run</string>
  </array>${dbEnvXml}
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>${hour}</integer>
    <key>Minute</key>
    <integer>${minute}</integer>
  </dict>
  <key>StandardOutPath</key>
  <string>${escapeXml(LOG_PATH)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(LOG_PATH)}</string>
  <key>RunAtLoad</key>
  <false/>
</dict>
</plist>
`;

writeFileSync(PLIST_PATH, plist, 'utf8');
execFileSync('plutil', ['-lint', PLIST_PATH], { stdio: 'inherit' });

try {
  execFileSync('launchctl', ['unload', PLIST_PATH], { stdio: 'ignore' });
} catch {
  // Ignore if not previously loaded
}
execFileSync('launchctl', ['load', PLIST_PATH], { stdio: 'inherit' });

console.log(`Installed daily watchlist launchd job: ${PLIST_PATH}`);
console.log(`Node bin: ${nodeBin}`);
console.log(`Schedule: daily at ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
console.log(`Log file: ${LOG_PATH}`);
console.log('Add niches first with: node dist/cli/index.js watchlist add "<name>" "<query>" --window month');
