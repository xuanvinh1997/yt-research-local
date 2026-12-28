#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'dist', 'cli', 'index.js');
const DEST = join(homedir(), '.gemini', 'config', 'plugins', 'yt-research-local');
const STAGING = join(homedir(), '.gemini', 'config', 'plugins', `.yt-research-local.staging-${process.pid}`);
const BACKUP = join(homedir(), '.gemini', 'config', 'plugins', `.yt-research-local.bak-${process.pid}`);

function resolveStableNodeBin() {
  const candidates = ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'];
  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  return process.execPath;
}

if (!existsSync(ENTRY)) {
  console.error('Error: dist/cli/index.js not found. Run `npm run build` first.');
  process.exit(1);
}

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
const version = typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
const nodeBin = resolveStableNodeBin();

rmSync(STAGING, { recursive: true, force: true });
mkdirSync(STAGING, { recursive: true });

try {
  cpSync(join(ROOT, 'skills'), join(STAGING, 'skills'), { recursive: true });
  cpSync(join(ROOT, 'agents'), join(STAGING, 'agents'), { recursive: true });
  cpSync(join(ROOT, 'README.md'), join(STAGING, 'README.md'));

  const pluginJson = {
    name: 'yt-research-local',
    displayName: 'YouTube Research Local',
    version,
    description:
      'Free, zero-credit local YouTube research suite: outlier videos, niche finding & validation, competitor analysis, comment mining, title formulas, thumbnail contact sheets, script breakdowns, and sponsor detection via local youtubei.js + SQLite MCP.',
    repository: 'https://github.com/xuanvinh1997/yt-research-local',
    suggestedPrompts: [
      'Analyze @AlexHormozi: top outliers, winning formats, and hooks',
      'Find and validate unsaturated AI automation YouTube niches',
      'Find sponsors and monetization gaps for @thekoerneroffice',
    ],
  };

  const mcpConfigJson = {
    mcpServers: {
      youtube: {
        command: nodeBin,
        args: [ENTRY, 'mcp'],
      },
    },
  };

  writeFileSync(join(STAGING, 'plugin.json'), `${JSON.stringify(pluginJson, null, 2)}\n`, 'utf8');
  writeFileSync(join(STAGING, 'mcp_config.json'), `${JSON.stringify(mcpConfigJson, null, 2)}\n`, 'utf8');

  mkdirSync(dirname(DEST), { recursive: true });
  const hadPrev = existsSync(DEST);
  if (hadPrev) {
    rmSync(BACKUP, { recursive: true, force: true });
    renameSync(DEST, BACKUP);
  }
  try {
    renameSync(STAGING, DEST);
  } catch (err) {
    if (hadPrev && existsSync(BACKUP)) {
      renameSync(BACKUP, DEST);
    }
    throw err;
  }
  if (hadPrev) {
    rmSync(BACKUP, { recursive: true, force: true });
  }
} finally {
  rmSync(STAGING, { recursive: true, force: true });
}

console.log(`Installed yt-research-local v${version} plugin to: ${DEST}`);
console.log(`MCP command: ${nodeBin} ${ENTRY} mcp`);
console.log('Open customization://yt-research-local in Antigravity to manage the plugin.');
