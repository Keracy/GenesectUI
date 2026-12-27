"""Package the local Windows release. Only runtime files are eligible."""
from pathlib import Path
import hashlib
import json
import os
import re
import subprocess
import sys
import zipfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
OUT = HERE / 'out'
APP_EXE = ROOT / 'Genesect.exe'
PY = 'Backend/python_embeded'
COMFY = 'Backend/ComfyUI'
SITE = PY + '/Lib/site-packages'
EXCLUDE = {'.git', '.github', '__pycache__', '.cache', '.pytest_cache', '.venv', 'tests', 'test'}
GPU = {'torch', 'torchvision', 'torchaudio', 'torchgen', 'functorch', '_rocm_sdk_core',
       '_rocm_sdk_libraries_custom', 'rocm_sdk_core', 'rocm_sdk_libraries_custom', 'rocm_sdk'}


def tree(folder):
    for directory, dirs, names in os.walk(ROOT / folder):
        dirs[:] = sorted(d for d in dirs if d not in EXCLUDE)
        for name in sorted(names):
            if name in ('direct_url.json', '.env', 'desktop.ini') or name.endswith(('.pyc', '.whl', '.log', '.lnk')):
                continue
            yield (Path(directory) / name).relative_to(ROOT).as_posix()


def application():
    yield from ['Genesect.exe', 'comfy_backend.py', 'control_worker.py', 'tagger_worker.py',
                'video_backend.py', 'desktop/host.py']
    dist = ROOT / 'desktop/dist'
    manifest = json.loads((dist / 'build-manifest.json').read_text(encoding='utf-8'))
    if not isinstance(manifest, dict) or not {'genesect_server.py', 'genesect/index.html', 'update.json'} <= manifest.keys():
        raise ValueError('Пересоберите ресурсы приложения.')
    for name, digest in manifest.items():
        path = 'desktop/dist/' + name
        file = dist / name
        if not re.fullmatch(r'[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*[.][A-Za-z0-9]+', name) or file.resolve() != dist.resolve() / name:
            raise ValueError('Недопустимый путь ресурса.')
        if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
            raise ValueError('Ресурс изменён после сборки: ' + name)
        if (path in ('desktop/dist/ReleaseSignature.exe', 'desktop/dist/update.json', 'desktop/dist/genesect/styles.json', 'desktop/dist/catalog.json')
                or path == 'desktop/dist/genesect_nodes.yaml'
                or re.fullmatch(r'genesect_nodes/(comfyui-krea2edit|ComfyUI-Krea2-Ostris-Edit)/(LICENSE\.txt|pyproject\.toml)', name)
                or re.fullmatch(r'desktop/dist/genesect/styles/[a-z0-9-]+\.webp', path)
                or path.startswith('desktop/dist/genesect_') and path.endswith('.py')
                or path.startswith('desktop/dist/genesect/') and path.endswith(('.html','.js','.css','.svg'))):
            yield path


def runtime():
    yield from application()
    for folder in ['Backend/client', 'control_runtime/packages', 'control_runtime/llama-b13504']:
        yield from tree(folder)
    for name in ('kaloscope-v2/class_mapping.csv', 'pixai-v1/config.json',
                 'pixai-v1/preprocessor_config.json'):
        yield 'control_runtime/models/' + name
    for file in sorted((ROOT / PY).iterdir()):
        if file.is_file() and file.name not in ('get-pip.py', 'python.cat'):
            yield PY + '/' + file.name
    for path in tree(SITE):
        package = path[len(SITE)+1:].split('/')[0]
        if package in GPU or package.startswith(('torch-', 'torchvision-', 'torchaudio-', 'rocm-', 'rocm_sdk_')):
            continue
        yield path
    for path in sorted((ROOT / COMFY).iterdir()):
        if path.is_file() and (path.suffix == '.py' or path.name in
                              ('LICENSE', 'alembic.ini', 'requirements.txt', 'default_workflow.json')):
            yield COMFY + '/' + path.name
    for folder in ('alembic_db', 'api_server', 'app', 'blueprints', 'comfy', 'comfy_api',
                   'comfy_api_nodes', 'comfy_config', 'comfy_execution', 'comfy_extras',
                   'middleware', 'utils', 'custom_nodes/ComfyUI-GGUF', 'models/vae_approx'):
        yield from tree(COMFY + '/' + folder)


def payload():
    with zipfile.ZipFile(OUT / 'runtime.zip', 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=2) as z:
        for path in runtime():
            if '/onnxruntime/datasets/' in path:
                continue
            if path.lower().endswith(('.db', '.dpapi', '.gguf', '.onnx', '.safetensors')) and '/vae_approx/' not in path:
                raise ValueError('Unexpected data file: ' + path)
            z.write(APP_EXE if path=='Genesect.exe' else ROOT / path, 'app/' + path)
        for name in ('rocm_sdk', 'rocm-7.2.1.dist-info'):
            for path in tree(SITE + '/' + name):
                z.write(ROOT / path, 'amd/' + path)
        z.writestr('app/Backend/ComfyUI/extra_model_paths.yaml', 'genesect:\n  base_path: ../../AI_Models\n  checkpoints: checkpoints\n  diffusion_models: checkpoints\n  text_encoders: text_encoders\n  vae: vae\n  upscale_models: upscalers\n  loras: LoRA\n')
        z.writestr('app/ComfyUI-Backend.cmd', '@echo off\r\ncd /d "%~dp0Backend" || exit /b 1\r\n'
                   'python_embeded\\python.exe -s ComfyUI\\main.py --windows-standalone-build '
                   '--extra-model-paths-config ..\\desktop\\dist\\genesect_nodes.yaml '
                   '--disable-auto-launch --listen 127.0.0.1 --port 8188 --offline --disable-metadata '
                   '--cache-classic --disable-async-offload --disable-pinned-memory --reserve-vram 2\r\npause\r\n')
        print(len(z.filelist), 'runtime files, uncompressed', sum(f.file_size for f in z.filelist), flush=True)


def build():
    # Keep offsets absolute for both .NET ZipArchive and Python's zipfile.
    setup = OUT / 'Genesect-Setup.exe'
    compiler = Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    subprocess.run([compiler, '/nologo', '/target:winexe', '/optimize+', '/platform:x64', '/codepage:65001',
                    '/r:System.IO.Compression.dll', '/r:System.IO.Compression.FileSystem.dll',
                    '/r:System.Management.dll', '/r:System.Web.Extensions.dll',
                    '/win32icon:../desktop/src-tauri/icons/icon.ico', '/out:' + str(setup),
                    '/resource:catalog.json,catalog.json', 'Setup.cs', 'VideoMemory.cs'], cwd=HERE, check=True)
    with zipfile.ZipFile(setup, 'a', compression=zipfile.ZIP_DEFLATED) as z:
        z.write(HERE / 'install.py', 'setup/install.py')
        z.write(HERE / 'catalog.json', 'setup/catalog.json')
        with zipfile.ZipFile(OUT / 'runtime.zip') as archive:
            index = {}
            for info in archive.infolist():
                name = info.filename
                with archive.open(info) as src:
                    index[name] = (info.file_size, hashlib.file_digest(src, 'sha256').hexdigest())
                if name.startswith('app/' + PY + '/') and name.count('/') == 3:
                    z.writestr('setup/' + name.split('/')[-1], archive.read(info))
            z.writestr('runtime-index.json', json.dumps(index, separators=(',', ':')))
        z.write(OUT / 'runtime.zip', 'runtime.zip', compress_type=zipfile.ZIP_STORED)
    print(setup, setup.stat().st_size)


if __name__ == '__main__':
    OUT.mkdir(exist_ok=True)
    if '--reuse' not in sys.argv:
        payload()
    if '--payload' not in sys.argv:
        build()
