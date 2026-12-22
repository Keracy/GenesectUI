"""Update tests operate on disposable installs. No GitHub writes or network."""
import base64
import hashlib
import io
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile

import genesect_updates as u


class UpdateTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.config = dict(version="0.1.0",repository="owner/updates",public_key="test-key",runtime=None)
        u.write_json(self.root/"desktop/dist/update.json",self.config)
        self.client = u.Updater(self.root)
        self.client.enabled = True
        self.stable = dict(version="0.1.1",notes="Fix",date="2026-01-02",channel="stable",schema=1,
                           repository=self.config["repository"],app=dict(size=10,version="0.1.1",sha256="0"*64))
        self.beta = dict(self.stable,version="0.2.0-beta.3",channel="beta",app=dict(self.stable["app"],version="0.2.0-beta.3"))

    def test_channels_history_settings_and_no_downgrades(self):
        with patch.object(u,"fetch_feed",side_effect=lambda _,ch,tool:self.stable if ch=="stable" else self.beta):
            self.client.check()
            self.assertEqual(self.client.state()["latest"],"0.1.1")
            self.client.set_settings(dict(channel="beta",auto=False))
            self.client.check()
            self.assertEqual(self.client.state()["latest"],"0.2.0-beta.3")
            self.assertEqual(len(self.client.state()["history"]),2)
            self.assertFalse(u.read_json(self.client.folder/"settings.json")["auto"])
            self.client.config["version"]="0.2.0"
            self.client.check()
            self.assertIsNone(self.client.state()["latest"])
        self.assertLess(u.version("1.2.0-beta.9"),u.version("1.2.0-beta.10"))
        self.assertLess(u.version("1.2.0-beta.10"),u.version("1.2.0"))
        for bad in ("v1.0.0","1.1.0/../","01.0.0","1.0.0-beta.0"):
            with self.assertRaises(ValueError):
                u.version(bad)

    def test_renamed_repo_keeps_signed_identity(self):
        self.assertEqual(u.download_repo(self.config), "owner/updates")
        self.config["download_repository"] = "owner/renamed"
        with patch.object(u, "open_asset", return_value=io.BytesIO(b"{}")) as fetch, \
                patch.object(u, "verify", return_value=self.stable):
            self.assertEqual(u.fetch_feed(self.config, "stable", None)["repository"], "owner/updates")
            fetch.assert_called_once_with("owner/renamed", "updates", "stable.json")

    def test_rollback_restores_replaced_and_removes_new_files(self):
        work = self.root/".genesect-updates/stage-test"
        (work/"new/desktop/dist").mkdir(parents=True)
        for f in ["Genesect.exe","desktop/dist/new.py"]:
            (work/"new"/f).write_bytes(b"new")
        old = self.root/"Genesect.exe"
        old.write_bytes(b"old")
        project = self.root/"UnslothBatch/_editor/untouched.json"
        u.write_json(project,{"a":"b"})
        def failure():
            self.assertEqual(old.read_bytes(),b"new")
            raise RuntimeError("startup failed")
        with self.assertRaises(RuntimeError):
            u.replace_files(self.root,work,failure)
        self.assertEqual(old.read_bytes(),b"old")
        self.assertFalse((self.root/"desktop/dist/new.py").exists())
        self.assertEqual(u.read_json(project),{"a":"b"})

    def test_no_project_models_or_bad_names(self):
        for path in ("../x","/x","desktop/dist/../x","desktop/dist/CON.txt","desktop/dist/foo:bar",
                     "desktop/dist/foo\\bar","UnslothBatch/_editor/a.json","AI_Models/LoRA/l.safetensors",
                     "Backend/ComfyUI/models/x","Backend/ComfyUI/user/x","control_runtime/models/test"):
            for kind in ("runtime","app"):
                self.assertFalse(u.eligible(path,kind),path)
        with zipfile.ZipFile(self.root/"test.zip","w") as archive:
            archive.writestr("desktop/dist/abc.js","one")
            archive.writestr("desktop/dist/ABC.js","two")
        with self.assertRaises(ValueError):
            u.unpack(self.root/"test.zip",self.root,"app")

    def test_incomplete_or_corrupt_archive(self):
        with patch.object(u,"open_asset",return_value=io.BytesIO(b"abcdefghij")):
            with self.assertRaisesRegex(ValueError,"повреждён"):
                u.download("org/repo","app",self.stable["app"],self.root/"test.zip",lambda n:None)
        with zipfile.ZipFile(self.root/"test.zip","w") as z:
            z.writestr("Genesect.exe",b"new")
        with self.assertRaisesRegex(ValueError,"не все файлы"):
            u.unpack(self.root/"test.zip",self.root,"app")

    def test_unchanged_runtime_is_not_downloaded(self):
        runtime = dict(version="0.1.1",sha256="1"*64,size=100)
        self.stable.update(runtime=runtime)
        self.assertEqual(len(list(u.required_packages(self.config,self.stable))),2)
        self.config.update(runtime=runtime)
        self.assertEqual(list(u.required_packages(self.config,self.stable)),[("app",self.stable["app"])])

    def test_signed_metadata(self):
        tool = Path(u.__file__).parent/"dist/ReleaseSignature.exe"
        if not tool.exists():
            self.skipTest("Build assets before testing Windows signature verification")
        key = self.root/"test.dpapi"
        self.config["public_key"]=subprocess.check_output([tool,"init",key],encoding="ascii")
        payload = base64.b64encode(json.dumps(self.stable).encode()).decode()
        sig = subprocess.check_output([tool,"sign",key],input=payload+"\n",encoding="ascii")
        self.assertEqual(u.verify(dict(payload=payload,signature=sig),self.config,tool),self.stable)
        modified = base64.b64encode(json.dumps(self.beta).encode()).decode()
        with self.assertRaisesRegex(ValueError,"подпись"):
            u.verify(dict(payload=modified,signature=sig),self.config,tool)

    def test_prepare_and_install(self):
        body = io.BytesIO()
        next_config = dict(self.config,version=self.stable["version"])
        with zipfile.ZipFile(body,"w") as archive:
            for path in u.REQUIRED:
                archive.writestr(path, json.dumps(next_config) if path.endswith("update.json") else "new")
        raw = body.getvalue()
        self.stable["app"].update(size=len(raw),sha256=hashlib.sha256(raw).hexdigest())
        self.client.release = self.stable
        py = self.root/"Backend/python_embeded"
        py.mkdir(parents=True)
        (py/"python.exe").touch()
        shutil.copyfile(u.__file__,self.root/"desktop/dist/genesect_updates.py")
        with patch.object(u,"open_asset",return_value=io.BytesIO(raw)):
            self.client.prepare()
        self.assertEqual(self.client.state()["done"],len(raw))
        self.assertEqual(self.client.state()["phase"],"ready")
        self.assertTrue((self.client.work/"runner/worker.py").exists())
        u.replace_files(self.root,self.client.work,lambda:None)
        self.assertEqual(u.read_json(self.root/"desktop/dist/update.json"),next_config)
