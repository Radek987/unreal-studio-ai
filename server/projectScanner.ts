import fs from 'node:fs';
import path from 'node:path';
import type { ProjectIndex } from './types.js';

const SKIP_DIRS = new Set([
  'Binaries',
  'Intermediate',
  'Saved',
  'DerivedDataCache',
  '.git',
  '.vs',
  'node_modules',
  '__pycache__',
]);

const ASSET_EXTS = new Set(['.uasset', '.umap']);
const CPP_EXTS = new Set(['.h', '.hpp', '.cpp', '.cc']);
const CLASS_RE = /^\s*(?:class|struct)\s+(?:[A-Z0-9_]+_API\s+)?([UAFESI][A-Z][A-Za-z0-9_]+)/gm;

export function scanUeProject(projectPath: string): ProjectIndex {
  const index: ProjectIndex = {
    projectPath,
    uprojectFile: null,
    engineAssociation: null,
    plugins: [],
    cppModules: [],
    contentFolders: [],
    totalAssets: 0,
    totalCppFiles: 0,
    hasNativeMcpPluginHint: false,
    scannedAt: Date.now(),
  };

  if (!projectPath || !fs.existsSync(projectPath)) {
    return index;
  }

  let rootEntries: fs.Dirent[] = [];
  try {
    rootEntries = fs.readdirSync(projectPath, { withFileTypes: true });
  } catch {
    return index;
  }

  const uproject = rootEntries.find((e) => e.isFile() && e.name.endsWith('.uproject'));
  if (uproject) {
    const full = path.join(projectPath, uproject.name);
    index.uprojectFile = full;
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
      index.engineAssociation = parsed.EngineAssociation ?? null;
      if (Array.isArray(parsed.Plugins)) {
        index.plugins = parsed.Plugins.map((p: { Name?: string; Enabled?: boolean }) => ({
          name: String(p.Name ?? ''),
          enabled: Boolean(p.Enabled),
        })).filter((p: { name: string }) => p.name.length > 0);
        index.hasNativeMcpPluginHint = index.plugins.some(
          (p) => p.name === 'ModelContextProtocol' && p.enabled,
        );
      }
    } catch {
      // Malformed uproject JSON — keep going with folder scan
    }
  }

  // Scan Source/ modules
  const sourceDir = path.join(projectPath, 'Source');
  if (fs.existsSync(sourceDir)) {
    try {
      for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
        const modDir = path.join(sourceDir, entry.name);
        let fileCount = 0;
        const classes = new Set<string>();
        walk(modDir, 4, (filePath) => {
          const ext = path.extname(filePath).toLowerCase();
          if (!CPP_EXTS.has(ext)) return;
          fileCount++;
          if (ext === '.h' || ext === '.hpp') {
            if (classes.size < 40) {
              try {
                const src = fs.readFileSync(filePath, 'utf8');
                for (const m of src.matchAll(CLASS_RE)) {
                  classes.add(m[1]);
                  if (classes.size >= 40) break;
                }
              } catch {
                // ignore unreadable file
              }
            }
          }
        });
        index.totalCppFiles += fileCount;
        index.cppModules.push({
          name: entry.name,
          files: fileCount,
          classes: [...classes].sort(),
        });
      }
    } catch {
      // ignore
    }
  }

  // Scan Content/ top-level folder counts
  const contentDir = path.join(projectPath, 'Content');
  if (fs.existsSync(contentDir)) {
    try {
      const rootAssets = { count: 0 };
      for (const entry of fs.readdirSync(contentDir, { withFileTypes: true })) {
        if (entry.isFile() && ASSET_EXTS.has(path.extname(entry.name).toLowerCase())) {
          rootAssets.count++;
          continue;
        }
        if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
        let assetCount = 0;
        walk(path.join(contentDir, entry.name), 6, (filePath) => {
          if (ASSET_EXTS.has(path.extname(filePath).toLowerCase())) {
            assetCount++;
          }
        });
        if (assetCount > 0) {
          index.contentFolders.push({ path: `/Game/${entry.name}`, assetCount });
          index.totalAssets += assetCount;
        }
      }
      if (rootAssets.count > 0) {
        index.contentFolders.unshift({ path: '/Game', assetCount: rootAssets.count });
        index.totalAssets += rootAssets.count;
      }
      index.contentFolders.sort((a, b) => b.assetCount - a.assetCount);
    } catch {
      // ignore
    }
  }

  return index;
}

function walk(dir: string, maxDepth: number, onFile: (filePath: string) => void, depth = 0): void {
  if (depth > maxDepth) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, maxDepth, onFile, depth + 1);
    } else if (entry.isFile()) {
      onFile(full);
    }
  }
}
