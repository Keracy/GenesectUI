// Python substitutes session data into these templates after the production build.
import { transformWithEsbuild } from 'vite';
import { readFile, mkdir, writeFile, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'dist', 'genesect');
await mkdir(out, { recursive: true });
const signature = join(here, 'dist', 'ReleaseSignature.exe');
execFileSync(join(process.env.WINDIR,'Microsoft.NET','Framework64','v4.0.30319','csc.exe'),
  ['/nologo','/optimize+', '/r:System.Security.dll', '/out:'+signature, join(here,'ReleaseSignature.cs')], {stdio:'inherit'});
const config = JSON.parse(await readFile(join(here,'update.json'),'utf8'));
const {version} = JSON.parse(await readFile(join(here,'src-tauri','tauri.conf.json'),'utf8'));
await writeFile(join(here,'dist','update.json'), JSON.stringify({...config,version}));
for (const name of ['index.html','shell.css','shell.js','workspace.html','editor.css',
                    'mobile.html','mobile.css','mobile.js','mobile-share.js',
                    'editor.js','workspace.css','workspace.js','cards.js','cards.css',
                    'animadex.js','animadex.css','tagger.js','tagger.css','assistant.js','assistant.css',
                    'prompt-tags.js','prompt-tags.css','model-catalog.css','model-catalog.js','icon.svg','manaphy.svg']) {
  const file = join(here, 'genesect', name);
  let data = await readFile(file, 'utf8');
  if (name.endsWith('.js') || name.endsWith('.css')) {
    const loader = name.endsWith('.css') ? 'css' : 'js';
    const result = await transformWithEsbuild(data, name, {
      loader, target: 'esnext', minifyWhitespace: true, minifyIdentifiers: false,
      legalComments: 'none', charset: 'utf8', sourcemap: false
    });
    data = result.code;
  }
  await writeFile(join(out, name), data);
}
await copyFile(join(here,'genesect','qr.js'),join(out,'qr.js'));
const styles = await readFile(join(here,'genesect','styles.json'),'utf8');
await mkdir(join(out,'styles'),{recursive:true});
for (const {id} of JSON.parse(styles)) {
  const file = 'styles/'+id+'.webp';
  await copyFile(join(here,'genesect',file),join(out,file));
}
await writeFile(join(out,'styles.json'),styles);
await copyFile(join(here,'genesect_mobile.py'), join(here,'dist','genesect_mobile.py'));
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
