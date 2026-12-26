/**
 * Scans git-tracked files and full git commit history for leaked keys or credentials.
 * Masks matched values so secrets are never echoed to console logs, exiting non-zero on hits.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname_compat(), '..');

function __dirname_compat() {
  return path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
}

const RULES = [
  { name: 'Google/Gemini API key', regex: /AIza[0-9A-Za-z_-]{35}/g },
  { name: 'Groq API key', regex: /gsk_[0-9A-Za-z]{20,}/g },
  {
    name: 'Postgres URL with credentials',
    regex: /postgres(?:ql)?:\/\/[^:\s"'`<>]+:[^@\s"'`<>]{3,}@(?!localhost\b|127\.0\.0\.1\b|HOST\b)[^\s"'`<>]+/gi
  },
  {
    name: 'Redis URL with credentials',
    regex: /rediss?:\/\/[^:\s"'`<>]*:[^@\s"'`<>]{4,}@(?!localhost\b|127\.0\.0\.1\b|HOST\b)[^\s"'`<>]+/gi
  },
  { name: 'Private key block', regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g }
];

const PLACEHOLDER_TOKENS = [
  'user:pass@',
  'user:password@',
  'user:secret@',
  'your-',
  'changeme',
  'example',
  'placeholder',
  '<<'
];

function isPlaceholder(match) {
  const lower = match.toLowerCase();
  return PLACEHOLDER_TOKENS.some((token) => lower.includes(token));
}

function maskSecret(value) {
  return `${value.slice(0, 4)}****`;
}

function scanText(text, sourceLabel, findings) {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const rule of RULES) {
      rule.regex.lastIndex = 0;
      let m;
      while ((m = rule.regex.exec(line)) !== null) {
        if (isPlaceholder(m[0])) continue;
        findings.push({
          source: sourceLabel,
          line: i + 1,
          rule: rule.name,
          masked: maskSecret(m[0])
        });
      }
    }
  }
}

function main() {
  const findings = [];

  // 1. Ensure no .env file (except .env.example) is tracked by git.
  const trackedRaw = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' });
  const trackedFiles = trackedRaw.split('\0').filter(Boolean);

  for (const rel of trackedFiles) {
    const base = path.basename(rel);
    if ((base === '.env' || base.startsWith('.env.')) && !base.endsWith('.example')) {
      findings.push({
        source: `tracked:${rel}`,
        line: 1,
        rule: 'Tracked env file',
        masked: '.env****'
      });
    }

    const fullPath = path.join(ROOT, rel);
    if (!fs.existsSync(fullPath)) continue;
    const stat = fs.statSync(fullPath);
    if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
    const buf = fs.readFileSync(fullPath);
    if (buf.includes(0)) continue; // skip binary files
    scanText(buf.toString('utf8'), `tree:${rel}`, findings);
  }

  // 2. Scan commit patches in full git history.
  const commitsRaw = execFileSync('git', ['rev-list', '--all'], { cwd: ROOT, encoding: 'utf8' });
  const commits = commitsRaw.split(/\r?\n/).filter(Boolean);

  for (const sha of commits) {
    const patch = execFileSync(
      'git',
      ['show', '--format=', '--unified=0', sha],
      { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
    );
    const addedOnly = patch
      .split(/\r?\n/)
      .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
      .map((l) => l.slice(1))
      .join('\n');
    scanText(addedOnly, `commit:${sha.slice(0, 7)}`, findings);
  }

  if (findings.length === 0) {
    console.log(
      `secret-scan: OK (${trackedFiles.length} tracked files, ${commits.length} commits scanned, 0 secrets found)`
    );
    process.exit(0);
  }

  console.error(`secret-scan: FOUND ${findings.length} potential secret(s):`);
  for (const f of findings) {
    console.error(`- [${f.rule}] ${f.source}:${f.line} -> ${f.masked}`);
  }
  process.exit(1);
}

main();
