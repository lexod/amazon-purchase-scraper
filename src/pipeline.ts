import { spawn } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

process.umask(0o077);
const raw = process.argv.slice(2).filter((a) => a !== '--');
const allItems = raw.includes('--all-items');
const exportArgs = raw.filter((a) => a !== '--all-items');

function run(file: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', 'tsx', file, ...args], { stdio: ['inherit', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d: Buffer) => { process.stdout.write(d); out += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { process.stderr.write(d); out += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, out }));
  });
}

async function newestExport(): Promise<string | null> {
  const dir = 'output';
  let names: string[];
  try { names = await readdir(dir); } catch { return null; }
  // Full exports only — exclude checkpoint lists (orders-list-*.json).
  const jsons = names.filter((n) => /^orders-\d{4}-\d{2}-\d{2}-.+\.json$/i.test(n) && !/^orders-list-/i.test(n));
  let best: { path: string; mtime: number } | null = null;
  for (const n of jsons) {
    const path = join(dir, n);
    const mtime = (await stat(path)).mtimeMs;
    if (!best || mtime > best.mtime) best = { path, mtime };
  }
  return best?.path ?? null;
}

const exported = await run('src/export.ts', exportArgs);
const fromLog = exported.out.match(/Wrote (output\/orders-\S+\.json)/)?.[1] ?? null;
const input = fromLog ?? await newestExport();
if (!input) {
  console.error('export-csv: no JSON export found to flatten');
  process.exit(exported.code || 1);
}

const flattenArgs = [`--input=${input}`, ...(allItems ? ['--all-items'] : [])];
const flattened = await run('src/flatten.ts', flattenArgs);
process.exit(exported.code || flattened.code);
