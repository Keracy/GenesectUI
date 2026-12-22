import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import ts from 'typescript';

// Check the scripts after the Python host has expanded the template fragments.
// The legacy DOM code is dynamically typed. Gate syntax, imports and name resolution.
export async function checkScripts(url, assets) {
  const options = {
    allowJs: true,
    checkJs: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleDetection: ts.ModuleDetectionKind.Force,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    baseUrl: assets,
    paths: { '/editor.js': ['editor.js'] },
  };
  const compiler = ts.createCompilerHost(options);
  const files = new Map();
  for (const [route, name] of [
    ['/', 'shell'],
    ['/workspace', 'workspace'],
  ]) {
    const response = await fetch(url + route);
    assert.ok(response.ok);
    const html = await response.text();
    const script =
      route === '/'
        ? html.match(/<script>([\s\S]*?)<\/script>/)
        : html.match(/<script type="module">([\s\S]*?)<\/script>/);
    assert.ok(script, route);
    files.set(resolve(assets, name + '.inline.js'), script[1]);
  }
  const read = compiler.readFile;
  compiler.readFile = (path) => files.get(resolve(path)) ?? read(path);
  const program = ts.createProgram([...files.keys()], options, compiler);
  const symbols = new Set([2304, 2305, 2307, 2448, 2451, 2454, 2552, 2580, 2614, 18004]);
  const errors = [
    ...program.getSyntacticDiagnostics(),
    ...program.getSemanticDiagnostics().filter((d) => symbols.has(d.code)),
  ];
  if (errors.length) throw Error(ts.formatDiagnostics(errors, compiler));
  if (files.get(resolve(assets, 'workspace.inline.js')).includes("import '/editor.js'"))
    assert.ok(program.getSourceFiles().some((f) => f.fileName.endsWith('/editor/scenes.js')));
  console.log('JS imports and references OK');
}
