#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ENTRY = join(ROOT, 'dist', 'cli', 'index.js');
const DEST = join(homedir(), '.gemini', 'config', 'plugins', 'yt-research-local');

if (!existsSync(ENTRY)) {
  console.error('Error: dist/cli/index.js not found. Run `npm run build` first.');
  process.exit(1);
}

mkdirSync(DEST, { recursive: true });
rmSync(join(DEST, 'skills'), { recursive: true, force: true });
rmSync(join(DEST, 'agents'), { recursive: true, force: true });

cpSync(join(ROOT, 'skills'), join(DEST, 'skills'), { recursive: true });
cpSync(join(ROOT, 'agents'), join(DEST, 'agents'), { recursive: true });
cpSync(join(ROOT, 'README.md'), join(DEST, 'README.md'));

const pluginJson = {
  name: 'yt-research-local',
  displayName: 'YouTube Research Local',
  version: '0.2.0',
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
      command: process.execPath,
      args: [ENTRY, 'mcp'],
    },
  },
};

writeFileSync(join(DEST, 'plugin.json'), `${JSON.stringify(pluginJson, null, 2)}\n`, 'utf8');
writeFileSync(join(DEST, 'mcp_config.json'), `${JSON.stringify(mcpConfigJson, null, 2)}\n`, 'utf8');

console.log(`Installed yt-research-local plugin to: ${DEST}`);
console.log(`MCP command: ${process.execPath} ${ENTRY} mcp`);
console.log('Open customization://yt-research-local in Antigravity to manage the plugin.');
