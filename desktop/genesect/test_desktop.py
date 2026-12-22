"""Verify the shell, development assets and close protection without a GPU."""
import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.parse import quote

import host


class DesktopTest(unittest.TestCase):
    def setUp(self):
        base = tempfile.TemporaryDirectory()
        self.addCleanup(base.cleanup)
        override = patch.multiple(host.api, ROOT=Path(base.name), DESKTOP=True, DEV=False)
        override.start()
        self.addCleanup(override.stop)
        self.server = host.api.ThreadingHTTPServer(("127.0.0.1", 0), host.Handler)
        self.addCleanup(self.server.server_close)
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()
        self.addCleanup(self.server.shutdown)

    def request(self, path, method="GET", token=""):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        try:
            conn.request(method, path, headers={"X-Session": token})
            r = conn.getresponse()
            return r.status, r.read().decode("utf8")
        finally:
            conn.close()

    def test_release_and_dev(self):
        for dev in (False, True):
            folder = host.HERE if dev else host.HERE / "dist"
            with patch.multiple(host.api, UI=folder / "genesect", DEV=dev):
                for path in ("/", "/workspace"):
                    status, html = self.request(path)
                    self.assertEqual(status, 200)
                    self.assertIn(host.api.TOKEN, html)
                    self.assertFalse(any(key in html for key in
                        ("STUDIO_JS", "EDITOR_JS", "SHELL_JS", "EDITOR_CSS", "SHELL_CSS", "TOKEN_HERE")))
                    self.assertEqual("/__dev" in html, dev and path == "/")
                self.assertEqual(self.request("/__dev")[0], 200 if dev else 404)
                self.assertEqual(self.request("/__editor.css")[0], 200 if dev else 404)

    def test_theme_persists_and_notifies_the_native_window(self):
        for theme, asset, name in (("light", "manaphy.svg", "Manaphy"), ("dark", "icon.svg", "Genesect")):
            with patch("builtins.print") as control:
                host.api.command("/theme", {"theme": theme})
                control.assert_called_once_with("THEME " + theme, flush=True)
            for path in ("/", "/workspace"):
                self.assertIn(f'data-theme="{theme}"', self.request(path)[1])
            status, svg = self.request("/" + asset)
            self.assertEqual(status, 200)
            self.assertIn(name, svg)

    def test_upscaler_choices_are_in_workspace_before_engine_connects(self):
        model = host.api.ROOT / "Models/Sharp & Bright.pth"
        model.parent.mkdir()
        model.touch()
        with patch.multiple(host.api.comfy, HOME=host.api.ROOT, UPSCALER_DIR=model.parent,
                            info=unittest.mock.Mock(side_effect=AssertionError("ComfyUI unavailable"))):
            status, page = self.request("/workspace")
        self.assertEqual(status, 200)
        for field in ("plainUpscaler", "labUpscaler", "upscaler", "upscale-upscaler"):
            with self.subTest(field=field):
                start = page.index(f'<select id="{field}"')
                select = page[start:page.index("</select>", start)]
                self.assertEqual(select.count("<option "), len(host.api.comfy.METHODS)+1)
                self.assertIn('value="model:Sharp &amp; Bright.pth"', select)
                for key, title in host.api.comfy.METHODS.items():
                    self.assertIn(f'<option value="{key}">{title}</option>', select)

    def test_tagger_upload_requires_session_and_returns_separate_groups(self):
        blob = b"image bytes"
        result = dict(groups=dict(general=[["blue_sky", .9]], artists=[["test", .3]]), errors=[])
        with patch.object(host.api, "tag_image", return_value=result) as tag:
            for token, status in (("", 403), (host.api.TOKEN, 200)):
                conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
                try:
                    conn.request("POST", "/tagger", blob, {"X-Session": token})
                    response = conn.getresponse()
                    self.assertEqual(response.status, status)
                    if status == 200:
                        self.assertEqual(json.loads(response.read()), result)
                finally:
                    conn.close()
            tag.assert_called_once_with(blob)

    def test_model_import_scoped_to_session_and_destination(self):
        name = "Облака + дым.safetensors"
        size = 2 * 1024 * 1024
        header = json.dumps({"layer.lora_A.weight": dict(dtype="U8", shape=[size], data_offsets=[0, size])}).encode()
        raw = len(header).to_bytes(8, "little") + header + bytes(size)
        catalog = host.api.Catalog(host.api.ROOT / "models", loras=host.api.ROOT / "LoRA",
                                   checkpoints=host.api.ROOT / "AI_Models/checkpoints")

        def upload(mode, token, body):
            conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
            try:
                conn.request("POST", "/model-catalog/import/" + mode, body,
                             {"X-Session": token, "X-Model-Name": quote(name)})
                response = conn.getresponse()
                return response.status, response.read()
            finally:
                conn.close()

        with patch.object(host.api, "MODEL_CATALOG", catalog):
            self.assertEqual(upload("video", "", b"x")[0], 403)
            self.assertFalse(catalog.loras.exists())
            for mode in ("image", "video"):
                status, result = upload(mode, host.api.TOKEN, raw)
                self.assertEqual(status, 200, result)
                self.assertEqual(json.loads(result), dict(name=name, video=mode == "video"))
                self.assertEqual(upload(mode, host.api.TOKEN, b"new")[0], 400)
                folder = catalog.loras / "Video" if mode == "video" else catalog.loras
                self.assertEqual((folder / name).read_bytes(), raw)
            checkpoint = raw.replace(b"layer.lora_A", b"unet.layer_1")
            self.assertEqual(upload("checkpoint", host.api.TOKEN, checkpoint)[0], 200)
            self.assertEqual((catalog.checkpoints / name).read_bytes(), checkpoint)
            self.assertFalse(list(host.api.ROOT.rglob("*.part")))

    def test_close_when_queued_or_idle(self):
        with patch("builtins.print") as control:
            self.assertEqual(self.request("/desktop/close", "POST")[0], 403)
            control.assert_not_called()
            with patch.object(host.api, "WAITING", [{}]):
                self.request("/desktop/close", "POST", host.api.TOKEN)
                control.assert_called_with("BACKGROUND", flush=True)
            self.request("/desktop/close", "POST", host.api.TOKEN)
            control.assert_called_with("EXIT", flush=True)

    def test_checkpoint_path_upgrade_preserves_existing_paths(self):
        import yaml
        root = host.api.ROOT
        path = root / "Backend/ComfyUI/extra_model_paths.yaml"
        path.parent.mkdir(parents=True)
        original = b"# user settings\r\ngenesect:\r\n  base_path: ../../AI_Models\r\n  loras: LoRA\r\ncustom:\r\n  checkpoints: D:/Models"
        path.write_bytes(original)
        host.ensure_model_paths(root)
        updated = path.read_bytes()
        self.assertTrue(updated.startswith(original))
        section = yaml.safe_load(updated)["genesect_models"]
        folder = (path.parent / section["base_path"] / section["checkpoints"]).resolve()
        self.assertEqual(folder, root / "AI_Models/checkpoints")
        self.assertTrue(folder.is_dir())
        self.assertEqual(section["upscale_models"], "upscalers")
        self.assertTrue((root / "AI_Models/upscalers").is_dir())
        host.ensure_model_paths(root)
        self.assertEqual(path.read_bytes(), updated)

    def test_checkpoint_path_already_in_multiline_config(self):
        root = host.api.ROOT
        path = root / "Backend/ComfyUI/extra_model_paths.yaml"
        path.parent.mkdir(parents=True)
        original = b"models:\n  base_path: ../../AI_Models\n  checkpoints: |\n    other\n    checkpoints\n  upscale_models: upscalers\n"
        path.write_bytes(original)
        host.ensure_model_paths(root)
        self.assertEqual(path.read_bytes(), original)
        self.assertTrue((root / "AI_Models/checkpoints").is_dir())

    def test_external_engine_not_started_twice(self):
        with patch.object(host, "ROOT", host.api.ROOT), patch.object(host, "port_open", return_value=True), patch.object(host.subprocess, "Popen") as start:
            self.assertIsNone(host.start_engine())
            start.assert_not_called()
