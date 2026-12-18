import { build } from 'esbuild';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

// subset-font looks up its WASM module by name at runtime.
const require = createRequire(import.meta.url);
const moduleName = 'harfbuzzjs/dist/harfbuzz-subset.wasm';
const target = path.join('dist-electron/node_modules', moduleName);
await fs.mkdir(path.dirname(target), { recursive: true });
await fs.copyFile(require.resolve(moduleName), target);
await build({ entryPoints: ['electron/font-subset.cjs'], outfile: 'dist-electron/font-subset.cjs',
  platform: 'node', target: 'node22', format: 'cjs', bundle: true, external: [moduleName] });
