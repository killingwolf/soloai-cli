import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

const IGNORED_ENTRIES = new Set(['.git', '.DS_Store', 'Thumbs.db', 'node_modules']);

function sha256(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex').slice(0, 16);
}

/** Deterministic SHA-256 prefix for a single file or arbitrary text. */
export function hashString(content: string): string {
  return sha256(content.replace(/\r\n/g, '\n'));
}

/** Deterministic SHA-256 prefix for a JSON-serializable object with sorted keys. */
export function hashCanonicalJson(value: unknown): string {
  const canonical = stableStringify(value);
  return sha256(canonical);
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** Deterministic SHA-256 prefix for a file or directory tree. */
export async function hashPath(targetPath: string): Promise<string> {
  const st = await stat(targetPath);
  if (st.isFile()) {
    const content = await readFile(targetPath);
    return sha256(content);
  }

  const hash = createHash('sha256');
  const walk = async (dir: string, relBase: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (IGNORED_ENTRIES.has(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        hash.update(`dir:${rel}\n`);
        await walk(abs, rel);
      } else if (entry.isFile()) {
        const content = await readFile(abs);
        hash.update(`file:${rel}:${content.length}\n`);
        hash.update(content);
        hash.update('\n');
      }
    }
  };
  await walk(targetPath, '');
  return hash.digest('hex').slice(0, 16);
}

/** Extract a concise human-readable preview (up to ~6 lines) for CLI/Dashboard comparison. */
export async function previewPath(targetPath: string, maxLines = 6): Promise<string> {
  try {
    const st = await stat(targetPath);
    let fileToRead = targetPath;
    if (st.isDirectory()) {
      for (const candidate of ['SKILL.md', 'WORKFLOW.yaml', 'hook.yaml', 'README.md']) {
        const probe = path.join(targetPath, candidate);
        try {
          const ps = await stat(probe);
          if (ps.isFile()) {
            fileToRead = probe;
            break;
          }
        } catch {
          // try next candidate
        }
      }
      if (fileToRead === targetPath) {
        const entries = (await readdir(targetPath)).filter((e) => !IGNORED_ENTRIES.has(e)).sort();
        return `Directory (${entries.length} entries): ${entries.slice(0, 6).join(', ')}`;
      }
    }
    const raw = await readFile(fileToRead, 'utf-8');
    return previewText(raw, maxLines);
  } catch {
    return '';
  }
}

export function previewText(text: string, maxLines = 6): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n').slice(0, maxLines);
  return lines.join('\n').slice(0, 500);
}
