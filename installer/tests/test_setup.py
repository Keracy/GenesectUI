from pathlib import Path
import hashlib
import io
import json
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import install as setup
sys.path.insert(0, str(setup.HERE.parent))
import comfy_backend as comfy


class Response(io.BytesIO):
    url = 'https://example.test/download'
    def __init__(self, data, offset=0):
        super().__init__(data[offset:])
        self.status = 206 if offset else 200
        self.headers = {'Content-Range': f'bytes {offset}-{len(data)-1}/{len(data)}'}


class ByteRange(io.BytesIO):
    status = 206
    url = 'https://cdn.example.test/file?signature=hidden'
    def __init__(self, data, start, end, size):
        super().__init__(data)
        self.headers = {'Content-Range': f'bytes {start}-{end}/{size}'}


class InstallerTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.dest = self.root / 'file'
        self.part = self.root / 'file.part'
        self.item = dict(url=Response.url, size=6, sha=hashlib.sha256(b'abcdef').hexdigest())

    def test_resume_and_reuse(self):
        self.part.write_bytes(b'abc')
        with patch.object(setup.request, 'urlopen', return_value=Response(b'abcdef', 3)) as http:
            setup.download(self.item, self.dest, lambda *args: None)
            self.assertEqual(http.call_args.args[0].get_header('Range'), 'bytes=3-')
            setup.download(self.item, self.dest, lambda *args: None)
            self.assertEqual(http.call_count, 1)
        self.assertEqual(self.dest.read_bytes(), b'abcdef')
        self.assertFalse(self.part.exists())

    def test_bounded_requests_never_count_as_failures(self):
        data=b'abcdef'
        calls=[]
        def fake(req, **kw):
            calls.append(req.get_header('Range'))
            start=(len(calls)-1)*2
            return ByteRange(data[start:start+2],start,start+1,len(data))
        with patch.object(setup,'RANGE_BYTES',2),patch.object(setup.request,'urlopen',side_effect=fake), \
                patch.object(setup,'pause_retry',side_effect=AssertionError):
            setup.download(self.item,self.dest,lambda *args:None,self.root/'log')
        self.assertEqual(calls,['bytes=0-1','bytes=2-3','bytes=4-5'])
        self.assertEqual(self.dest.read_bytes(),data)
        log=(self.root/'log').read_text('utf-8')
        self.assertIn('cdn.example.test',log)
        self.assertNotIn('signature',log)

    def test_range_starts_over_two_gib(self):
        start=2**31+42
        end=start+setup.RANGE_BYTES-1
        size=6*2**30
        with patch.object(setup.request,'urlopen',return_value=ByteRange(b'abc',start,end,size)) as http:
            response=list(setup.network_chunks(Response.url,start,size,None,setup.RANGE_BYTES))
        self.assertEqual(http.call_args.args[0].get_header('Range'),f'bytes={start}-{end}')
        self.assertEqual(response[0][:2],(206,end+1))

    def test_short_response_resumes_with_smaller_ranges(self):
        self.part.write_bytes(b'a')
        with patch.object(setup,'RANGE_BYTES',4),patch.object(setup,'RECOVERY_BYTES',2), \
                patch.object(setup.time,'sleep'),patch.object(setup.request,'urlopen',side_effect=[
                    ByteRange(b'b',1,4,6),ByteRange(b'cd',2,3,6),ByteRange(b'ef',4,5,6)]) as http:
            setup.download(self.item,self.dest,lambda *args:None)
        self.assertEqual([x.args[0].get_header('Range') for x in http.call_args_list],
                         ['bytes=1-4','bytes=2-3','bytes=4-5'])
        self.assertEqual(self.dest.read_bytes(),b'abcdef')

    def test_rate_limit_respects_server_time_and_keeps_partial(self):
        self.part.write_bytes(b'abc')
        error=setup.error.HTTPError(Response.url,429,'Too many requests',
            {'Retry-After':'4','RateLimit':'"resolvers";r=0;t=7'},None)
        states=[]
        with patch.object(setup.time,'sleep') as sleep, patch.object(setup.request,'urlopen',
                side_effect=[error,Response(b'abcdef',3)]) as http:
            setup.download(self.item,self.dest,lambda n,state:states.append(state))
        self.assertEqual(sleep.call_count,8*4)
        self.assertTrue(any('HTTP 429' in s for s in states))
        self.assertEqual(http.call_args.args[0].get_header('Range'),'bytes=3-')
        self.assertEqual(self.dest.read_bytes(),b'abcdef')

    def test_retry_after_seconds_and_http_date(self):
        self.assertEqual(setup.retry_after(503,{'Retry-After':'30'}),30)
        self.assertEqual(setup.retry_after(429,{}),60)
        with patch.object(setup.time,'time',return_value=0):
            self.assertEqual(setup.retry_after(503,{'Retry-After':'Thu, 01 Jan 1970 00:01:00 GMT'}),60)

    def test_server_ignores_range(self):
        self.part.write_bytes(b'abc')
        with patch.object(setup.request, 'urlopen', return_value=Response(b'abcdef')):
            setup.download(self.item, self.dest, lambda *args: None)
        self.assertEqual(self.dest.read_bytes(), b'abcdef')

    def test_corrupt_file_never_published(self):
        with patch.object(setup.request, 'urlopen', return_value=Response(b'abcxxx')):
            with self.assertRaisesRegex(ValueError, 'SHA-256'):
                setup.download(self.item, self.dest, lambda *args: None)
        self.assertFalse(self.dest.exists())

    def test_cancellation(self):
        self.part.write_bytes(b'abc')
        with patch.object(setup, 'CANCEL', self.root), self.assertRaises(InterruptedError):
            setup.download(self.item, self.dest, lambda *args: None)
        self.assertEqual(self.part.read_bytes(), b'abc')

    def test_idle_socket_reconnects_without_rehash(self):
        release = threading.Event()
        self.addCleanup(release.set)
        class Stall(Response):
            def read1(self, size):
                if self.tell():
                    release.wait(5)
                return super().read1(3)

        updates = []
        with patch.object(setup, 'IDLE_TIMEOUT', .15), patch.object(setup, 'POLL', .01), \
                patch.object(setup.time, 'sleep'), patch.object(setup,'digest',wraps=setup.digest) as hashes, \
                patch.object(setup.request, 'urlopen',side_effect=[Stall(b'abcdef'), Response(b'abcdef',3)]) as http:
            setup.download(self.item,self.dest,lambda n,s:updates.append((n,s)),self.root/'log')
            self.assertEqual(http.call_args.args[0].get_header('Range'),'bytes=3-')
            self.assertEqual(hashes.call_count,1)
        self.assertTrue(any(n==3 and 'Повтор' in s for n,s in updates))
        self.assertEqual(self.dest.read_bytes(),b'abcdef')
        self.assertIn('Нет данных', (self.root/'log').read_text('utf-8'))

    def test_cancel_during_connection(self):
        release = threading.Event()
        self.addCleanup(release.set)
        cancel = self.root/'cancel'
        def blocked(*args,**kwargs):
            cancel.touch()
            release.wait(4)
            return Response(b'abcdef')
        with patch.object(setup,'POLL',.01), patch.object(setup,'CANCEL',cancel), \
                patch.object(setup.request,'urlopen',side_effect=blocked):
            with self.assertRaises(InterruptedError):
                setup.download(self.item,self.dest,lambda *args:None)
            self.assertFalse(self.dest.exists())

    def test_many_disconnects_with_progress(self):
        with patch.object(setup,'MIB',1), patch.object(setup,'MAX_FAILURES',2), \
                patch.object(setup.time,'sleep'), patch.object(setup.request,'urlopen',
                    side_effect=[Response(b'abc'),Response(b'abcde'),Response(b'abcdef')]):
            setup.download(self.item,self.dest,lambda *args:None)
        self.assertEqual(self.dest.read_bytes(),b'abcdef')

    def test_bad_range_never_appended(self):
        self.part.write_bytes(b'abc')
        with patch.object(setup,'MAX_FAILURES',1), \
                patch.object(setup.request,'urlopen',return_value=Response(b'abcdef',2)):
            with self.assertRaisesRegex(RuntimeError,'диапазон'):
                setup.download(self.item,self.dest,lambda *args:None)
        self.assertEqual(self.part.read_bytes(),b'abc')

    def test_resume_rejects_mismatched_full_response(self):
        self.part.write_bytes(b'abc')
        with patch.object(setup.request,'urlopen',return_value=Response(b'xxydef')):
            with self.assertRaisesRegex(ValueError,'начало'):
                setup.download(self.item,self.dest,lambda *args:None)
        self.assertEqual(self.part.read_bytes(),b'abc')

    def test_existing_install_not_touched(self):
        self.dest.write_bytes(b'x')
        with self.assertRaises(ValueError):
            setup.install(None, self.root, 'amd', [])
        self.assertEqual(self.dest.read_bytes(), b'x')

    def fake_setup(self):
        files = {'app/Genesect.exe': b'exe', 'app/Backend/python_embeded/python.exe': b'python',
                 'app/Backend/ComfyUI/main.py': b'comfy', 'amd/roc.py': b'roc'}
        payload = io.BytesIO()
        with ZipFile(payload, 'w') as archive:
            for name, data in files.items():
                archive.writestr(name, data)
        with ZipFile(self.dest, 'w') as exe:
            exe.writestr('runtime.zip', payload.getvalue())
            exe.writestr('runtime-index.json', json.dumps({
                n: [len(d), hashlib.sha256(d).hexdigest()] for n, d in files.items()}))

    def test_partial_runtime_only_repairs_bad_files(self):
        self.fake_setup()
        app = self.root / 'app'
        with patch.object(setup, 'report'):
            setup.prepare_runtime(self.dest, app, setup.runtime_plan(self.dest, app, 'nvidia'), 'nvidia')
            self.assertFalse((app / 'roc.py').exists())
            (app / 'Genesect.exe').write_bytes(b'bad')
            (app / 'Backend/ComfyUI/main.py').unlink()
            missing = setup.runtime_plan(self.dest, app, 'amd')
            self.assertEqual(set(missing), {'app/Genesect.exe', 'app/Backend/ComfyUI/main.py', 'amd/roc.py'})
            setup.prepare_runtime(self.dest, app, missing, 'amd')
            self.assertFalse(setup.runtime_plan(self.dest, app, 'amd'))

    def test_legacy_setup_resumes_at_model_without_pip_or_unpack(self):
        self.fake_setup()
        target = self.root / 'Genesect'
        work = self.root / 'Genesect.installing'
        work.mkdir()
        app = work / 'app'
        model = dict(self.item, path='Backend/ComfyUI/models/checkpoints/model.bin')
        with patch.object(setup, 'report'):
            setup.prepare_runtime(self.dest, app, setup.runtime_plan(self.dest, app, 'nvidia'), 'nvidia')
        (work / 'runtime-state.json').unlink()
        (work / 'setup.json').write_text(json.dumps([setup.MARKER, 'nvidia']))
        site = app / 'Backend/python_embeded/Lib/site-packages'
        wheels = setup.CAT['gpu']['nvidia']
        for package in ('torch-2.9.1+cu128','torchaudio-2.9.1+cu128','torchvision-0.24.1+cu128'):
            record = site / (package+'.dist-info') / 'RECORD'
            record.parent.mkdir(parents=True)
            record.write_text('installed')
            module = site / package.split('-')[0]
            module.mkdir()
            (module / '__init__.py').touch()
        self.assertTrue(setup.installed_packages(app, wheels))
        self.assertFalse(setup.installed_packages(app, setup.CAT['gpu']['amd']))
        (app / (model['path']+'.part')).write_bytes(b'abc')
        with patch.object(setup, 'select_files', return_value=(wheels, [model])), \
                patch.object(setup, 'prerequisites'), patch.object(setup, 'run') as run, \
                patch.object(setup, 'report'), patch.object(setup, 'unpack') as unpack, \
                patch.object(setup, 'require_space') as space, \
                patch.object(setup.request, 'urlopen', return_value=Response(b'abcdef',3)) as http:
            with patch.object(setup, 'download', side_effect=InterruptedError):
                with self.assertRaises(InterruptedError):
                    setup.install(self.dest, target, 'nvidia', ['wai'])
            self.assertEqual(run.call_count, 2)
            with patch.object(setup.hashlib, 'file_digest', side_effect=AssertionError('unexpected rehash')):
                setup.install(self.dest, target, 'nvidia', ['wai'])
        self.assertEqual(run.call_count, 3)  # Only the final launch test ran on retry.
        unpack.assert_not_called()
        self.assertFalse(any('pip' in call.args[0] for call in run.call_args_list))
        self.assertLess(space.call_args.args[1], 100*setup.MIB)
        self.assertEqual(http.call_count, 1)
        self.assertEqual(http.call_args.args[0].get_header('Range'), 'bytes=3-')
        self.assertEqual((target / model['path']).read_bytes(), b'abcdef')
        self.assertFalse(work.exists())

    def test_image_checkpoint_directory_and_legacy_install(self):
        for key in ('m0', 'm1'):
            item = setup.CAT['files'][key]
            name = Path(item['path']).name
            self.assertEqual(setup.model_path(self.root, item), self.root / 'AI_Models/checkpoints' / name)
            self.assertEqual(setup.initial_engine([item]), dict(checkpoint=name))
            legacy = self.root / 'Backend/ComfyUI/models/checkpoints' / name
            legacy.parent.mkdir(parents=True, exist_ok=True)
            legacy.touch()
            self.assertEqual(setup.model_path(self.root, item), legacy)

    def test_add_only_models_preserves_installed_app_and_settings(self):
        self.fake_setup()
        app = self.root / 'app'
        model = dict(self.item, path='AI_Models/checkpoints/model.bin')
        with patch.object(setup, 'report'), patch.object(setup, 'select_files', return_value=([], [model])):
            with self.assertRaises(ValueError):
                setup.install(None, app, 'amd', ['wai'], models_only=True)
            setup.prepare_runtime(self.dest, app, setup.runtime_plan(self.dest, app, 'amd'), 'amd')
            settings = app / 'UnslothBatch/_editor/engine-v3.json'
            settings.write_bytes(b'custom')
            (app / (model['path']+'.genesect.part')).write_bytes(b'abc')
            with patch.object(setup.request, 'urlopen', return_value=Response(b'abcdef',3)) as http, \
                    patch.object(setup, 'run') as run:
                for _ in range(2):
                    setup.install(None, app, 'amd', ['wai'], models_only=True)
            run.assert_not_called()
            self.assertEqual(http.call_count, 1)
            self.assertEqual(http.call_args.args[0].get_header('Range'), 'bytes=3-')
            self.assertEqual(settings.read_bytes(), b'custom')
            self.assertEqual((app / model['path']).read_bytes(), b'abcdef')
            (app / model['path']).write_bytes(b'custom')
            with self.assertRaises(ValueError):
                setup.install(None, app, 'amd', ['wai'], models_only=True)
            self.assertEqual((app / model['path']).read_bytes(), b'custom')

    def test_bundles(self):
        for gpu, expected in [('amd','rocm'), ('nvidia','cu128')]:
            wheels, files = setup.select_files(gpu, ['wan5', 'wan14', 'ltx2','ltx13'])
            self.assertTrue(all(expected in w['url'] for w in wheels))
            names = [f['path'].split('/')[-1] for f in files]
            self.assertEqual(names.count('umt5_xxl_fp8_e4m3fn_scaled.safetensors'),1)
            self.assertEqual(names.count('t5xxl_fp8_e4m3fn_scaled.safetensors'),1)
            self.assertEqual(setup.select_files(gpu, [])[1], [])
            for f in wheels+list(setup.CAT['files'].values()):
                self.assertRegex(f['sha'], '^[0-9a-f]{64}$')
                self.assertTrue(f['url'].startswith('https://'))

    def test_model_guide(self):
        models = setup.CAT['models']
        self.assertTrue(all(m['description'] for m in models))
        self.assertEqual({m['id'] for m in models if m.get('recommended')},
                         {'wai', 'control', 'pose', 'tagger'})
        for bundle in (m for m in models if 'parts' in m):
            self.assertCountEqual(setup.select_files('amd', [bundle['id']])[1],
                                  setup.select_files('amd', bundle['parts'])[1])
        qwen = [m for m in models if m['category'] == 'qwen']
        self.assertEqual({m['id']: m['vram'] for m in qwen},
                         dict(q06=0, q17=4, q4=6, prompt=8, q14=16, q35=16, q32=24))
        for model in qwen:
            files = setup.select_files('amd', [model['id']])[1]
            self.assertEqual(len(files), 1)
            self.assertRegex(files[0]['path'], r'^control_runtime/models/prompt/Qwen3(?:\.6)?-.*\.gguf$')
            self.assertIsNone(setup.initial_engine(files))

    def test_recommended_files(self):
        for assistant, name in [('prompt', 'Qwen3-8B-Q4_K_M.gguf'),
                                ('q35', 'Qwen3.6-35B-A3B-UD-IQ3_S.gguf')]:
            files = setup.select_files('nvidia', ['wai','control','pose','tagger',assistant])[1]
            self.assertEqual(setup.initial_engine(files), dict(checkpoint=comfy.DEFAULT))
            self.assertCountEqual([Path(f['path']).name for f in files],
                                  [comfy.DEFAULT, 'xinsir-union-sdxl-promax.safetensors',
                                   'dwpose.onnx', 'yolox.onnx', 'depth.onnx',
                                   'kaloscope_2-0.onnx', 'model.safetensors', name])

    def test_advanced_alternatives(self):
        files = setup.select_files('amd', ['noob', 'cnPose', 'cnDepth', 'sdpose', 'depthBase',
                                           'wd', 'kaloscope', 'q4'])[1]
        paths = {f['path'] for f in files}
        self.assertIn('control_runtime/models/wd-eva02-v3/selected_tags.csv', paths)
        self.assertIn('control_runtime/models/wd-eva02-v3/model.onnx', paths)
        self.assertIn('control_runtime/models/depth-base.onnx', paths)
        self.assertNotIn('control_runtime/models/depth.onnx', paths)
        self.assertNotIn('control_runtime/models/pixai-v1/model.safetensors', paths)
        self.assertEqual(setup.initial_engine(files), dict(checkpoint='NoobAI-XL-v1.1.safetensors'))
        poses = setup.select_files('amd', ['dwpose','sdpose'])[1]
        self.assertEqual(len(poses), 3)

    def test_tagger_uses_only_installed_models_and_merges_tags(self):
        import tagger_worker as tagger
        from PIL import Image
        image = io.BytesIO()
        Image.new('RGB', (32, 32)).save(image, 'PNG')
        for key in ('wd', 'wdTags'):
            file = self.root / setup.CAT['files'][key]['path']
            file.parent.mkdir(parents=True, exist_ok=True)
            file.touch()
        with patch.object(tagger, 'models', self.root / 'control_runtime/models'), \
                patch.object(tagger, 'wd_eva', return_value={'general': [('sky', .7)]}), \
                patch.object(tagger, 'pixai', return_value={'general': [('sky', .8), ('sea', .9)]}) as pixai:
            result = tagger.recognize(image.getvalue())
            pixai.assert_not_called()
            self.assertEqual(result['models'], ['WD EVA02'])
            self.assertEqual(result['errors'], [])
            file = self.root / setup.CAT['files']['m13']['path']
            file.parent.mkdir(parents=True)
            file.touch()
            result = tagger.recognize(image.getvalue())
            self.assertEqual(result['groups']['general'], [('sea', .9), ('sky', .8)])

    def test_anima_bundles_share_encoder_and_vae(self):
        files = setup.select_files('amd', ['base','turbo'])[1]
        self.assertEqual(len(files), 4)
        expected = {Path(setup.CAT["files"][k]["path"]).name for k in ("turbo", "base", "encoder", "vae")}
        self.assertEqual({Path(i["path"]).name for i in files}, expected)
        for key in ("turbo", "base", "aesthetic", "moss"):
            batch = setup.select_files("nvidia", [key])[1]
            self.assertEqual(len(batch), 3)
            self.assertEqual({Path(i["path"]).parent.name for i in batch}, {"checkpoints", "text_encoders", "vae"})
            settings = setup.initial_engine(batch)
            self.assertEqual(settings["checkpoint"], Path(batch[0]["path"]).name)
            self.assertEqual(settings["scheduler"], "simple")
            self.assertEqual(settings["sampler"], "er_sde" if key in ("base","moss") else "euler")
        self.assertEqual(setup.initial_engine(setup.select_files("amd", ["wai","base"])[1])["checkpoint"], comfy.DEFAULT)

    def test_existing_anima_paths_are_reused(self):
        for key, directory in [("base","diffusion_models"), ("encoder","text_encoders"), ("vae","vae")]:
            item = setup.CAT["files"][key]
            legacy = self.root / "Backend/ComfyUI/models" / directory / Path(item["path"]).name
            legacy.parent.mkdir(parents=True)
            legacy.touch()
            self.assertEqual(setup.model_path(self.root, item), legacy)

    def test_manifest_excludes_stale_modules_and_detects_changes(self):
        import build

        dist = self.root / "desktop/dist"
        (dist / "genesect").mkdir(parents=True)
        files = ["genesect_server.py", "genesect/index.html", "update.json"]
        for name in [*files, "genesect/stale.js"]:
            (dist / name).write_bytes(b"new")
        manifest = {name: hashlib.sha256(b"new").hexdigest() for name in files}
        (dist / "build-manifest.json").write_text(json.dumps(manifest))
        with patch.object(build, "ROOT", self.root):
            self.assertNotIn("desktop/dist/genesect/stale.js", set(build.application()))
            (dist / files[0]).write_bytes(b"changed")
            with self.assertRaises(ValueError):
                list(build.application())

    def test_application_packages_editor_dependencies(self):
        import build

        payload = set(build.application())
        self.assertIn("desktop/dist/genesect_contracts.py", payload)
        for node in ("cuda_memory", "krea_amd", "moss_amd"):
            self.assertIn(f"desktop/dist/genesect_nodes/{node}.py", payload)
        self.assertIn("desktop/dist/genesect_nodes/moss_ref_fast.py", payload)
        for directory in ("comfyui-krea2edit", "ComfyUI-Krea2-Ostris-Edit"):
            for name in ("__init__.py", "LICENSE.txt"):
                self.assertIn(f"desktop/dist/genesect_nodes/{directory}/{name}", payload)
        self.assertIn("desktop/dist/genesect_nodes/ComfyUI-Krea2-Ostris-Edit/nodes.py", payload)
        self.assertIn("desktop/dist/genesect_nodes/comfyui-krea2edit/pyproject.toml", payload)
        modules = (build.ROOT / "desktop/genesect/editor").glob("*.js")
        for module in modules:
            self.assertIn("desktop/dist/genesect/editor/" + module.name, payload)
        self.assertFalse(any(path.startswith("desktop/tests/") for path in payload))

    def test_runtime_payload(self):
        version = json.loads((setup.HERE.parent / "desktop/package.json").read_text(encoding="utf-8"))["version"]
        path = setup.HERE / "out" / ("v" + version) / "Genesect-Setup.exe"
        if not path.is_file():
            path = setup.HERE / "out/Genesect-Setup.exe"
        if not path.is_file():
            self.skipTest("Requires a built installer")
        with ZipFile(path) as exe, exe.open('runtime.zip') as stream, ZipFile(stream) as archive:
            names = set(archive.namelist())
            self.assertFalse(any('/UnslothBatch/' in s or '/user/' in s or
                                 '/.git/' in s or '/backups/' in s or
                                 s.endswith(('.dpapi','.gguf','.onnx')) for s in names))
            for s in ('Genesect.exe', 'desktop/host.py', 'desktop/dist/genesect_server.py',
                      'Backend/python_embeded/python.exe','Backend/ComfyUI/main.py',
                      'control_runtime/llama-b13504/llama-completion.exe'):
                self.assertIn('app/'+s, names)
            self.assertIn('amd/Backend/python_embeded/Lib/site-packages/rocm_sdk/__init__.py', names)
            self.assertFalse(any('/site-packages/torch/' in s or '/_rocm_sdk_core/' in s for s in names))


if __name__ == '__main__':
    unittest.main()
