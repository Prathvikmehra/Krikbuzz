/**
 * Generates server/public/sw.js from client/sw/sw.template.js after Vite finishes bundling.
 * Injects BUILD_ID, the full precache list (index.html, manifest, icons, assets/*), and shared routing logic.
 */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const publicDir = path.join(rootDir, 'server', 'public');
const templatePath = path.join(rootDir, 'client', 'sw', 'sw.template.js');
const routingPath = path.join(rootDir, 'client', 'sw', 'routing.js');
const outPath = path.join(publicDir, 'sw.js');

function resolveBuildId() {
  try {
    const sha = execSync('git rev-parse --short HEAD', { cwd: rootDir, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .trim();
    if (sha) return `${sha}-${Date.now()}`;
  } catch {
    // Fall back to timestamp when git metadata is unavailable (e.g. Docker/Render tarball).
  }
  return String(Date.now());
}

function collectFiles(dir, prefix) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      out.push(...collectFiles(path.join(dir, entry.name), rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

function main() {
  if (!fs.existsSync(publicDir)) {
    throw new Error(`Expected client build output directory at ${publicDir}`);
  }

  const buildId = resolveBuildId();
  const precacheSet = new Set(['/', '/index.html', '/manifest.webmanifest', '/theme-init.js']);
  for (const icon of collectFiles(path.join(publicDir, 'icons'), '/icons')) {
    precacheSet.add(icon);
  }
  for (const asset of collectFiles(path.join(publicDir, 'assets'), '/assets')) {
    precacheSet.add(asset);
  }
  const precacheList = Array.from(precacheSet).sort();

  const routingSrc = fs
    .readFileSync(routingPath, 'utf8')
    .replace(/^export\s+/gm, '')
    .trim();
  const templateSrc = fs.readFileSync(templatePath, 'utf8');

  const swSource = templateSrc
    .replace('__BUILD_ID__', buildId)
    .replace('__PRECACHE_ASSETS__', JSON.stringify(precacheList, null, 2))
    .replace('// __SW_ROUTING_HELPERS__', routingSrc);

  fs.writeFileSync(outPath, swSource, 'utf8');
  console.log(`Generated server/public/sw.js (BUILD_ID=${buildId}, precache=${precacheList.length} files)`);
}

main();
