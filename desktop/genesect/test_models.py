"""Offline catalog tests. No network requests or writes to installed model directories."""
import hashlib
import io
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.request import Request

import genesect_models as models


def weights(key):
    header = json.dumps({key: {"dtype": "F32", "shape": [1], "data_offsets": [0, 4]}}).encode()
    header += b" " * (-len(header) % 8)
    return len(header).to_bytes(8, "little") + header + bytes(4)


class Stream(io.BytesIO):
    status = 200
    headers = {}


class CatalogTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.cat = models.Catalog(self.root)
        self.data = dict(provider="hf", kind="lora", id="artist/ink")
        self.raw = weights("layers.0.lora_down.weight")

    def offer(self, raw=None):
        raw = self.raw if raw is None else raw
        sha = hashlib.sha256(raw).hexdigest()
        meta = dict(sha="c"*40, tags=["lora"], siblings=[dict(rfilename=p, size=len(raw), lfs={"sha256": sha})
                    for p in ("unet/model.safetensors", "file-00001-of-00002.safetensors", "ink.safetensors", "bad.ckpt")])
        with patch.object(models, "api", return_value=meta):
            items = self.cat.command("files", self.data)["items"]
        self.assertEqual(len(items), 1)
        self.assertNotIn("url", items[0])
        return dict(self.data, ticket=items[0]["ticket"])

    def install(self, data, raw):
        with patch.object(models, "connect", return_value=Stream(raw)):
            self.cat.command("download", data)
            self.cat.worker.join(3)
            return self.cat.command("status", {})["phase"]

    def test_hash_and_type_before_publish(self):
        self.assertEqual(self.install(self.offer(), b"broken"), "error")
        self.assertEqual(self.install(self.offer(b"not weights"), b"not weights"), "error")
        wrong = weights("model.diffusion_model.block")
        self.assertEqual(self.install(self.offer(wrong), wrong), "error")
        self.assertFalse(list(self.root.rglob("*.*")))
        self.assertEqual(self.install(self.offer(), self.raw), "done")
        path = self.root / "loras" / "ink.safetensors"
        self.assertEqual(path.read_bytes(), self.raw)
        path.write_bytes(b"existing file")
        self.assertEqual(self.install(self.offer(), self.raw), "error")
        self.assertEqual(path.read_bytes(), b"existing file")

    def test_lora_destinations_are_independent(self):
        folder = self.root / "AI_Models" / "LoRA"
        self.cat = models.Catalog(self.root, loras=folder)
        offer = self.offer()
        with self.assertRaises(ValueError):
            self.cat.command("download", dict(offer, video="invalid"))
        self.assertEqual(self.install(dict(offer, video=True), self.raw), "done")
        self.assertEqual((folder / "Video" / "ink.safetensors").read_bytes(), self.raw)
        self.assertTrue(self.cat.installed("lora", "ink.safetensors", True))
        self.assertFalse(self.cat.installed("lora", "ink.safetensors"))
        self.assertEqual(self.install(offer, self.raw), "done")
        self.assertEqual((folder / "ink.safetensors").read_bytes(), self.raw)
        (self.root / "loras").mkdir()
        (self.root / "loras" / "existing.safetensors").touch()
        self.assertTrue(self.cat.installed("lora", "existing.safetensors"))

    def test_import_only_publishes_complete_loras(self):
        name = "ink.safetensors"
        request = dict(name=name, size=len(self.raw), target="image")
        self.assertEqual(self.cat.command("check-import", request), {})
        checkpoint = weights("diffusion_model.weight")
        for raw, size in [(b"", 0), (b"bad", 3), (checkpoint, len(checkpoint)), (self.raw, len(self.raw)+1)]:
            with self.assertRaises(ValueError):
                self.cat.import_model(Stream(raw), size, name, "image")
            self.assertFalse(list(self.root.rglob("*.*")))
        with self.assertRaises(ValueError):
            self.cat.import_model(Stream(self.raw), len(self.raw), "../" + name, "video")
        path = self.root / "loras" / name
        with patch.object(models, "check_weights", side_effect=lambda *_: path.write_bytes(b"existing")):
            with self.assertRaisesRegex(ValueError, "уже установлен"):
                self.cat.import_model(Stream(self.raw), len(self.raw), name, "image")
        self.assertEqual(path.read_bytes(), b"existing")
        with self.assertRaisesRegex(ValueError, "уже установлен"):
            self.cat.command("check-import", request)
        self.assertEqual(self.cat.command("check-import", dict(request, target="video")), {})
        self.assertFalse(list(self.root.rglob("*.part")))

    def test_import_checkpoint_checks_type_before_publishing(self):
        folder = self.root / "AI_Models/checkpoints"
        catalog = models.Catalog(self.root, checkpoints=folder)
        raw = weights("model.diffusion_model.block")
        name = "Модель.safetensors"
        request = dict(name=name, size=len(raw), target="checkpoint")
        self.assertEqual(catalog.command("check-import", request), {})
        with self.assertRaises(ValueError):
            catalog.command("check-import", dict(request, target="other"))
        with self.assertRaises(ValueError):
            catalog.import_model(Stream(self.raw), len(self.raw), name, "checkpoint")
        self.assertEqual(list(folder.iterdir()), [])
        catalog.import_model(Stream(raw), len(raw), name, "checkpoint")
        with self.assertRaisesRegex(ValueError, "уже установлен"):
            catalog.command("check-import", request)
        self.assertEqual((folder / name).read_bytes(), raw)

    def test_upscaler_import_scope_and_validation(self):
        folder = self.root / "AI_Models/upscalers"
        catalog = models.Catalog(self.root, upscalers=folder)
        name = "4x-Test.pth"
        for target in ("image", "video", "checkpoint"):
            with self.assertRaises(ValueError):
                catalog.command("check-import", dict(target=target, name=name, size=6))
        with patch.object(models, "check_weights", side_effect=ValueError("Invalid")):
            with self.assertRaisesRegex(ValueError, "Invalid"):
                catalog.import_model(Stream(self.raw), len(self.raw), name, "upscaler")
        self.assertEqual(list(folder.iterdir()), [])
        with patch.object(models, "check_weights") as verify:
            catalog.import_model(Stream(self.raw), len(self.raw), name, "upscaler")
            self.assertEqual(verify.call_args.args[1:], ("upscaler", ".pth"))
        self.assertEqual((folder / name).read_bytes(), self.raw)
        self.assertTrue(catalog.installed("upscaler", name))

    def test_upscaler_hub_files_and_hash(self):
        data = dict(provider="civitai", kind="upscaler", id="123")
        f = dict(type="Model", name="4x-Test.pt", sizeKB=len(self.raw)/1024,
                 hashes={"SHA256": hashlib.sha256(self.raw).hexdigest()},
                 downloadUrl="https://civitai.com/api/download/models/45")
        meta = dict(id=123, name="Test", type="Upscaler", modelVersions=[dict(name="v2",
                    files=[f, dict(f, name="unsafe.pt", pickleScanResult="Danger"), dict(f, name="nohash.pth", hashes={})])])
        with patch.object(models, "page", return_value=([meta], "")) as page:
            item, = self.cat.command("search", data)["items"]
            self.assertEqual((item["kind"], page.call_args.args[2]["types"]), ("upscaler", "Upscaler"))
        with patch.object(models, "api", return_value=meta):
            entry, = self.cat.command("files", data)["items"]
        ticket = dict(data, ticket=entry["ticket"])
        with patch.object(models, "check_weights") as verify:
            self.assertEqual(self.install(ticket, b"wrong"), "error")
            verify.assert_not_called()
            self.assertEqual(self.install(ticket, self.raw), "done")
            self.assertEqual(verify.call_args.args[1:], ("upscaler", ".pt"))
        self.assertTrue(self.cat.installed("upscaler", "4x-Test.pt"))

    def test_hf_upscalers_do_not_require_text_to_image_pipeline(self):
        data = dict(provider="hf", kind="upscaler", query="UltraSharp")
        paths = ["4x-UltraSharp.pth", "4x-UltraSharp.safetensors", "upscale_lora.safetensors"]
        model = dict(id="artist/UltraSharp", sha="a"*40, siblings=[
            dict(rfilename=p, size=100, lfs=dict(sha256="b"*64)) for p in paths])
        with patch.object(models, "page", return_value=([model], "")) as page:
            item, = self.cat.command("search", data)["items"]
            self.assertNotIn("pipeline_tag", page.call_args.args[2])
            self.assertEqual(item["kind"], "upscaler")
        with patch.object(models, "api", return_value=model):
            items = self.cat.command("files", dict(data, id=item["id"]))["items"]
            self.assertEqual([x["name"] for x in items], paths[:2])

    def test_civitai_checkpoint_and_trigger_metadata(self):
        folder = self.root / "AI_Models/checkpoints"
        self.cat = models.Catalog(self.root, checkpoints=folder)
        raw = weights("model.diffusion_model.block")
        f = dict(type="Model", name="ink.safetensors", sizeKB=len(raw)/1024,
                 hashes={"SHA256": hashlib.sha256(raw).hexdigest().upper()},
                 downloadUrl="https://civitai.com/api/download/models/45")
        meta = dict(type="Checkpoint", modelVersions=[dict(name="v2", baseModel="SDXL", files=[f],
                                                           trainedWords=["ink"])])
        data = dict(provider="civitai", kind="checkpoint", id="123")
        with patch.object(models, "api", return_value=meta):
            item, = self.cat.command("files", data)["items"]
        self.assertEqual(item["triggers"], ["ink"])
        self.assertEqual(self.install(dict(data, ticket=item["ticket"]), raw), "done")
        self.assertEqual((folder / f["name"]).read_bytes(), raw)
        self.assertTrue(self.cat.installed("checkpoint", f["name"]))
        legacy = self.root / "checkpoints" / "legacy.safetensors"
        legacy.parent.mkdir()
        legacy.touch()
        self.assertTrue(self.cat.installed("checkpoint", legacy.name))
        with self.assertRaisesRegex(ValueError, "уже установлен"):
            self.cat.check_destination("checkpoint", legacy.name, False, len(raw))

    def test_cancel_does_not_publish_or_leave_partial_file(self):
        go = threading.Event()
        entered = threading.Event()
        class Slow(Stream):
            def read(self, n):
                entered.set()
                go.wait(3)
                return super().read(n)
        with patch.object(models, "connect", return_value=Slow(self.raw)):
            offer = self.offer()
            job = self.cat.command("download", offer)
            self.assertTrue(entered.wait(2))
            with self.assertRaises(ValueError):
                self.cat.command("download", offer)
            self.cat.command("cancel", job)
            go.set()
            self.cat.worker.join(3)
        self.assertEqual(self.cat.state["phase"], "cancelled")
        self.assertEqual(list((self.root / "loras").iterdir()), [])

    def test_only_catalog_offers_in_the_correct_scope(self):
        for name in ("../../x.safetensors", "a\\x.safetensors", "con.safetensors", "x.ckpt", "x:alt.safetensors"):
            with self.assertRaises(ValueError):
                models.filename(name)
        for data in (dict(self.data, ticket="fake"), dict(self.offer(), provider="civitai"), dict(self.offer(), kind="checkpoint")):
            with self.assertRaises(ValueError):
                self.cat.command("download", data)
        for value in ("https://localhost/model", "https://huggingface.co@elsewhere.invalid/file", "http://huggingface.co/repo/a"):
            with self.assertRaises(ValueError):
                models.checked_url(value, "huggingface.co", True)

    def test_key_saved_only_as_dpapi_and_scoped_by_service(self):
        if models.os.name != "nt":
            self.skipTest("Windows DPAPI")
        data = dict(provider="hf", token="not-a-real-api-key")
        result = self.cat.command("save-key", data, self.root)
        self.assertTrue(result["saved"])
        self.assertNotIn(data["token"], str(result))
        self.assertNotIn(data["token"].encode(), (self.root / "hf.dpapi").read_bytes())
        self.assertEqual(models.resolve_key(self.root, "hf", dict(access="saved")), data["token"])
        self.assertFalse(self.cat.command("access", dict(provider="civitai"), self.root)["saved"])
        self.assertFalse(self.cat.command("forget-key", data, self.root)["saved"])

    def test_environment_key_and_public_mode(self):
        with patch.dict(models.os.environ, CIVITAI_API_KEY="fake"):
            self.assertEqual(models.resolve_key(self.root, "civitai", dict(access="env")), "fake")
            self.assertEqual(models.resolve_key(self.root, "civitai", {}), "")

    def test_civitai_filters_cursor_and_cover(self):
        image = dict(type="image", nsfwLevel=1, url="https://image.civitai.com/test/original=true/a.jpg")
        unsafe = dict(image, nsfwLevel=8)
        f = dict(type="Model", name="ink.safetensors", metadata={"fp":"fp16"})
        version = dict(id=45, baseModel="Illustrious", files=[f], images=[unsafe, image])
        model = dict(type="LORA", name="Ink", id=33, modelVersions=[version])
        query = dict(provider="civitai", kind="all", period="Month", sort="recent", base="Illustrious",
                     format="SafeTensor", cursor="abc|123", query="@artist")
        with patch.object(models, "page", return_value=([model,dict(model, id=34, nsfw=True)], "next")) as page:
            result = self.cat.command("search", query)
            self.assertEqual(result["cursor"], "next")
            params = page.call_args.args[2]
            self.assertEqual((params["cursor"],params["sort"],params["username"]), ("abc|123","Newest","artist"))
            self.assertEqual(params["nsfw"],"false")
            self.assertEqual(params["fileFormats"], ["SafeTensor", "SafeTensor"])
            item, = result["items"]
            self.assertEqual(item["kind"], "lora")
            self.assertIn("width=450", self.cat.covers[item["cover"]])
            self.assertEqual(len(self.cat.command("search", dict(query,nsfw=True))["items"]),2)
            self.assertFalse(self.cat.command("search", dict(query,format="GGUF"))["items"])
            self.assertFalse(self.cat.command("search", dict(query,kind="checkpoint"))["items"])

    def test_cover_fallback_respects_base_and_visibility(self):
        image = dict(nsfwLevel=1, url="https://image.civitai.com/sample/width=1024/a.jpg")
        versions = [dict(baseModel="Illustrious", images=[]),
                    dict(baseModel="Pony", images=[image]),
                    dict(baseModel="Illustrious", images=[dict(image, nsfwLevel=8)])]
        self.assertEqual(models.civ_cover(versions, "Illustrious", False), "")
        versions.append(dict(baseModel="Illustrious", images=[image]))
        self.assertEqual(models.civ_cover(versions, "Illustrious", False),
                         "https://image.civitai.com/sample/width=450/a.jpg")

    def test_gallery_is_scoped_to_version_and_visibility(self):
        image = dict(nsfwLevel=1, url="https://image.civitai.com/test/original=true/a.jpg")
        unsafe = dict(nsfwLevel=8, url="https://image.civitai.com/test/width=450/b.jpg")
        images = [image, image, unsafe, dict(image, type="video", url=unsafe["url"]),
                  dict(image, url="https://example.com/a.jpg")]
        file = dict(name="ink.safetensors", type="Model", sizeKB=20, hashes={"SHA256": "a"*64},
                    downloadUrl="https://civitai.com/api/download/models/45")
        v1 = dict(name="v1", files=[file], images=images)
        v2 = dict(name="v2", files=[file], images=[])
        v3 = dict(name="v3", files=[dict(file, hashes={})], images=[image])
        model = dict(type="LORA", modelVersions=[v1, v2, v3])
        data = dict(provider="civitai", kind="lora", id="45")
        with patch.object(models, "api", return_value=model):
            result = self.cat.command("files", data)
            first, second = result["items"]
            key, = first["samples"]
            self.assertEqual(self.cat.samples[key], "https://image.civitai.com/test/width=1024/a.jpg")
            self.assertEqual(second["samples"], [])
            preview, = result["previews"]
            self.assertEqual(preview["samples"], [key])
            self.assertNotIn("ticket", preview)
            self.assertNotIn("https://", str(result))
            self.assertEqual(len(self.cat.command("files", dict(data, nsfw=True))["items"][0]["samples"]), 2)
            self.assertEqual(self.cat.command("files", dict(data, nsfw="false"))["items"][0]["samples"], [key])

    def test_hf_gallery_contains_only_repository_images_at_selected_revision(self):
        paths = ["ink.ckpt", "../bad.png", "logo.svg", "samples/ink #1.JPG", "ink.webp", "ink.webp"]
        model = dict(sha="c"*40, tags=["lora"], siblings=[dict(rfilename=p) for p in paths])
        with patch.object(models, "api", return_value=model):
            preview, = self.cat.command("files", self.data)["previews"]
            root = "https://huggingface.co/artist/ink/resolve/" + model["sha"] + "/"
            self.assertEqual([self.cat.samples[key] for key in preview["samples"]],
                             [root + "samples/ink%20%231.JPG", root + "ink.webp"])
            model["tags"].append("nsfw")
            self.assertFalse(self.cat.command("files", self.data)["previews"][0]["samples"])

    def test_sample_download_uses_anonymous_cover_proxy(self):
        key = self.cat.image_key("https://image.civitai.com/test/a.jpg", sample=True)
        with patch.object(models.request, "build_opener") as opener:
            opener.return_value.open.return_value = Stream(b"\xff\xd8\xffimage")
            self.assertEqual(self.cat.cover(key), (b"\xff\xd8\xffimage", "image/jpeg"))
            self.assertIsNone(opener.return_value.open.call_args.args[0].get_header("Authorization"))
        self.assertEqual(len(models.gallery(map(str, range(40)))), 16)

    def test_no_direct_links_or_untrusted_cover(self):
        for provider in models.SERVICES:
            with self.assertRaises(ValueError):
                self.cat.command("search", dict(provider=provider,kind="all",query="https://example.com/a"))
        with self.assertRaises(ValueError):
            self.cat.cover("https://example.com/a")

    def test_huggingface_file_types_and_tags(self):
        rows = [dict(id="artist/ink", tags=["lora"], siblings=[dict(rfilename="ink_fp16.safetensors")]),
                dict(id="artist/photo", tags=[], siblings=[dict(rfilename="photo.gguf")]),
                dict(id="artist/parts", tags=[], siblings=[dict(rfilename="unet/model.safetensors")])]
        with patch.object(models, "page", return_value=(rows, "next")) as page:
            query = dict(provider="hf",kind="all",query="#illustration",base="SDXL 1.0")
            items = self.cat.command("search", query)["items"]
            self.assertEqual([x["kind"] for x in items], ["lora","checkpoint"])
            self.assertEqual(page.call_args.args[2]["filter"], ["sdxl","illustration"])
            self.assertEqual(len(self.cat.command("search",dict(query,format="SafeTensor"))["items"]),1)

    def test_formats_and_auxiliary_files(self):
        examples = {"SafeTensor":"ink.safetensors", "PickleTensor":"ink.ckpt", "GGUF":"v1/ink.Q4_K_M.gguf",
                    "Diffusers":"model_index.json", "Core ML":"ink.mlpackage/Data/model.mlmodel",
                    "ONNX":"unet/model.onnx", "Other":"weights.npz"}
        self.assertEqual(set(examples), set(models.FORMATS) - {""})
        for fmt, path in examples.items():
            with self.subTest(fmt=fmt):
                self.assertEqual(models.hf_format(path), fmt)
                self.assertEqual(models.civ_format(dict(name="ink.zip", type="Model", metadata={"format":fmt})), fmt)
        for path in ["README.md", "ink.mlpackage/Data/weight.bin", "unet/model.safetensors", "optimizer.pt"]:
            self.assertFalse(models.hf_format(path))

    def test_read_only_format_has_no_install_ticket(self):
        sample = dict(type="Model", name="v2.ckpt", sizeKB=10, metadata={"format":"PickleTensor"},
                      downloadUrl="https://civitai.com/api/download/models/45", hashes={"SHA256":"a"*64})
        v1 = dict(name="v1", baseModel="Illustrious", files=[dict(sample, name="v1.safetensors", metadata={})])
        v2 = dict(name="v2", baseModel="Illustrious", files=[sample])
        model = dict(id=45, name="Ink", type="LORA", modelVersions=[v1,v2])
        d = dict(provider="civitai", kind="lora", id="45", format="PickleTensor")
        with patch.object(models, "page", return_value=([model], "")), patch.object(models, "api", return_value=model):
            self.assertEqual(len(self.cat.command("search",d)["items"]),1)
            self.assertFalse(self.cat.command("search",dict(d,format="ONNX"))["items"])
            result = self.cat.command("files",d)
            self.assertFalse(result["items"])
            preview, = result["previews"]
            self.assertEqual(preview["version"],"v2")
            self.assertNotIn("ticket",preview)
            self.assertNotIn("url",preview)
            self.assertFalse(self.cat.offers)
            mixed = self.cat.command("files",dict(d,format=""))
            self.assertEqual((len(mixed["items"]),len(mixed["previews"])),(1,1))

    def test_cdn_redirect_does_not_get_token(self):
        req = Request("https://huggingface.co/user/model")
        req.add_unredirected_header("Authorization", "Bearer test")
        redirect = models.Redirect("huggingface.co")
        new = redirect.redirect_request(req, None, 302, "", {}, "https://cas-bridge.xethub.hf.co/file")
        self.assertIsNone(new.get_header("Authorization"))

