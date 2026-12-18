// Builds plugins/web/panel.js, the plugin's results panel, from src/kicad/panel.ts.
//   npm ci && npm run build
// The output is a plain, unminified bundle of the files in src/, so it can be read beside them.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const panelOptions = (dir, version) => ({
  // Paths in the bundle's comments are relative to this folder, so the build is the same from anywhere.
  absWorkingDir: dir,
  entryPoints: [path.join(dir, 'src/kicad/panel.ts')],
  outfile: path.join(dir, 'plugins/web/panel.js'),
  // es2019 and an IIFE: older WebKitGTK and the WebKit in KiCad's macOS build run it as one inline script.
  bundle: true, platform: 'browser', format: 'iife', target: 'es2019', minify: false, legalComments: 'inline',
  define: { __VERSION__: JSON.stringify(version) },
  logLevel: 'warning',
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const version = JSON.parse(readFileSync(path.join(dir, 'metadata.json'))).versions[0].version;
  await build(panelOptions(dir, version));
  console.log(`plugins/web/panel.js ${version}`);
}
