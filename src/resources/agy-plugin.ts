import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '../utils/fs.js';
import { readRegularFile } from '@soloai/shared/regular-file';

/**
 * Antigravity CLI reads a project's MCP servers only from a plugin
 * (`<root>/.agents/plugins/<name>/mcp_config.json`), and a directory is a
 * plugin only with a `plugin.json` beside it. soloai's project servers ride a
 * plugin of its own, named by this manifest.
 */
const MANIFEST = 'plugin.json';
const SOLOAI_PLUGIN = { name: 'soloai' } as const;

/** The servers file of a plugin, which soloai writes only in its own plugin's directory. */
const PLUGIN_MCP_FILE = 'mcp_config.json';

/** Make the directory of `mcpFile` the soloai plugin agy loads, leaving a manifest already there as it is. */
export async function ensureAgyPluginManifest(mcpFile: string): Promise<void> {
  const manifest = path.join(path.dirname(mcpFile), MANIFEST);

  if (fs.existsSync(manifest)) return;
  await writeJsonAtomic(manifest, SOLOAI_PLUGIN);
}

/**
 * Once soloai's emptied `mcpFile` is gone, remove the manifest soloai wrote
 * beside it and the directory left with nothing else. A manifest holding
 * anything but soloai's is the member's plugin, and stays.
 */
export async function removeAgyPluginManifest(mcpFile: string): Promise<void> {
  const dir = path.dirname(mcpFile);

  // Every emptied MCP file comes here; only soloai's plugin directory holds a manifest of soloai's.
  if (path.basename(mcpFile) !== PLUGIN_MCP_FILE || path.basename(dir) !== SOLOAI_PLUGIN.name) return;
  const manifest = path.join(dir, MANIFEST);
  let text: string;

  try {
    text = await readRegularFile(manifest, 'utf8');
  } catch {
    return;
  }

  let parsed: unknown;

  try {
    parsed = JSON.parse(text);
  } catch {
    return;
  }

  if (JSON.stringify(parsed) !== JSON.stringify(SOLOAI_PLUGIN)) return;
  await fs.promises.rm(manifest, { force: true });
  // rmdir takes only an empty directory: `plugins/` goes too when soloai's was its last plugin.
  await fs.promises.rmdir(dir).then(() => fs.promises.rmdir(path.dirname(dir))).catch(() => undefined);
}
