import { build } from 'esbuild';
// Python substitutes session data into these templates after the production build.
import { transformWithEsbuild } from 'vite';
import { readFile, readdir, mkdir, writeFile as write, copyFile as copy } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, 'dist');
const out = join(dist, 'genesect');
// Package only files emitted by this run. Keep unrelated files in a live install untouched.
const emitted = new Set();
async function writeFile(path, data) {
  await write(path, data);
  emitted.add(path);
}
async function copyFile(source, path) {
  await copy(source, path);
  emitted.add(path);
}
await mkdir(out, { recursive: true });
await mkdir(join(dist, 'genesect_nodes'), { recursive: true });
for (const name of [
  'genesect_nodes.yaml',
  'genesect_nodes/cuda_memory.py',
  'genesect_nodes/finish.py',
  'genesect_nodes/krea_amd.py',
  'genesect_nodes/moss_amd.py',
  'genesect_nodes/moss_ref_fast.py',
  'genesect_nodes/comfyui-krea2edit/__init__.py',
  'genesect_nodes/comfyui-krea2edit/pyproject.toml',
  'genesect_nodes/comfyui-krea2edit/LICENSE.txt',
  'genesect_nodes/ComfyUI-Krea2-Ostris-Edit/__init__.py',
  'genesect_nodes/ComfyUI-Krea2-Ostris-Edit/nodes.py',
  'genesect_nodes/ComfyUI-Krea2-Ostris-Edit/LICENSE.txt',
]) {
  await mkdir(dirname(join(dist, name)), { recursive: true });
  await copyFile(join(here, name), join(dist, name));
}
await copyFile(join(here, '..', 'installer', 'catalog.json'), join(here, 'dist', 'catalog.json'));
for (const name of [
  'genesect_contracts.py',
  'genesect_diagnostics.py',
  'genesect_storage.py',
  'genesect_profiles.py',
  'genesect_adaptive.py',
  'genesect_retouch.py',
  'genesect_queue.py',
  'genesect_gallery.py',
]) {
  await copyFile(join(here, name), join(here, 'dist', name));
}
const signature = join(here, 'dist', 'ReleaseSignature.exe');
execFileSync(
  join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  ['/nologo', '/optimize+', '/r:System.Security.dll', '/out:' + signature, join(here, 'ReleaseSignature.cs')],
  { stdio: 'inherit' }
);
const config = JSON.parse(await readFile(join(here, 'update.json'), 'utf8'));
const { version } = JSON.parse(await readFile(join(here, 'src-tauri', 'tauri.conf.json'), 'utf8'));
await writeFile(join(here, 'dist', 'update.json'), JSON.stringify({ ...config, version }));
const modules = (await readdir(join(here, 'genesect', 'editor')))
  .filter((name) => name.endsWith('.js'))
  .map((name) => 'editor/' + name);
await mkdir(join(out, 'editor'), { recursive: true });
for (const name of [
  ...modules,
  'index.html',
  'shell.css',
  'updates.css',
  'shell.js',
  'workspace.html',
  'editor.css',
  'mobile.html',
  'mobile.css',
  'mobile.js',
  'mobile-share.js',
  'workspace.css',
  'workspace.js',
  'cards.js',
  'cards.css',
  'animadex.js',
  'animadex.css',
  'tagger.js',
  'tagger.css',
  'assistant.js',
  'assistant.css',
  'prompt-tags.js',
  'prompt-tags.css',
  'model-catalog.css',
  'model-catalog.js',
  'icon.svg',
  'manaphy.svg',
]) {
  const file = join(here, 'genesect', name);
  let data = await readFile(file, 'utf8');
  if (name.endsWith('.js') || name.endsWith('.css')) {
    const loader = name.endsWith('.css') ? 'css' : 'js';
    const result = await transformWithEsbuild(data, name, {
      loader,
      target: 'esnext',
      minifyWhitespace: true,
      minifyIdentifiers: false,
      legalComments: 'none',
      charset: 'utf8',
      sourcemap: false,
    });
    data = result.code;
  }
  await writeFile(join(out, name), data);
}
// Keep one entry point in release builds. Development loads the same imports directly.
const bundle = await build({
  entryPoints: [join(here, 'genesect', 'editor.js')],
  write: false,
  bundle: true,
  format: 'esm',
  target: 'esnext',
  charset: 'utf8',
  minifyWhitespace: true,
  legalComments: 'none',
});
await writeFile(join(out, 'editor.js'), bundle.outputFiles[0].contents);
const template = join(out, 'workspace.html');
const markup = await readFile(template, 'utf8');
const qr = await readFile(join(here, 'genesect', 'qr.js'), 'utf8');
await writeFile(
  template,
  markup.replace('QR_JS', () => qr)
);
await copyFile(join(here, 'genesect', 'qr.js'), join(out, 'qr.js'));
const styles = await readFile(join(here, 'genesect', 'styles.json'), 'utf8');
await mkdir(join(out, 'styles'), { recursive: true });
for (const { id } of JSON.parse(styles)) {
  const file = 'styles/' + id + '.webp';
  await copyFile(join(here, 'genesect', file), join(out, file));
}
await writeFile(join(out, 'styles.json'), styles);
await copyFile(join(here, 'genesect_mobile.py'), join(here, 'dist', 'genesect_mobile.py'));
await copyFile(join(here, 'genesect_server.py'), join(here, 'dist', 'genesect_server.py'));
await copyFile(join(here, 'genesect_updates.py'), join(here, 'dist', 'genesect_updates.py'));
await copyFile(join(here, 'genesect_resources.py'), join(here, 'dist', 'genesect_resources.py'));
await copyFile(join(here, 'genesect_prompt.py'), join(here, 'dist', 'genesect_prompt.py'));
await copyFile(join(here, 'genesect_openai.py'), join(here, 'dist', 'genesect_openai.py'));
await copyFile(join(here, 'genesect_blocks.py'), join(here, 'dist', 'genesect_blocks.py'));
await copyFile(join(here, 'genesect_directions.py'), join(here, 'dist', 'genesect_directions.py'));
await copyFile(join(here, 'genesect_danbooru.py'), join(here, 'dist', 'genesect_danbooru.py'));
await copyFile(join(here, 'genesect_models.py'), join(here, 'dist', 'genesect_models.py'));
await copyFile(join(here, 'genesect_cards.py'), join(here, 'dist', 'genesect_cards.py'));

emitted.add(signature);
const manifest = {};
for (const path of [...emitted].sort()) {
  const name = relative(dist, path).replaceAll('\\', '/');
  manifest[name] = createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
}
await write(join(dist, 'build-manifest.json'), JSON.stringify(manifest, null, 2));
