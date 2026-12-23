"""ComfyUI image messages, per-tab access and persisted workspace sizes."""
import http.client
import json
import struct
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import genesect_server as app
import comfy_backend as comfy


class PreviewTest(unittest.TestCase):
    def test_finish_targets_only_the_current_pass_in_its_tab(self):
        task = dict(kind="manual", started=0, job=dict(tab="first"), project_id="p")
        live = dict(active=True, pass_id="current", step=3, total_steps=10)
        owner = dict(tab_id="first", project_id="p", pass_id="current")
        jobs = app.GenerationQueue(task=task, live_request=live)
        with patch.object(app, "JOBS", jobs), patch.object(comfy, "api", return_value={"accepted": True}) as api:
            for other in (dict(owner, tab_id="other"), dict(owner, project_id="other")):
                self.assertNotIn("pass_id", app.task_status(other)["meta"]["live"])
                with self.assertRaises(ValueError):
                    app.command("/task/finish-pass", other)
            self.assertEqual(app.task_status(owner)["meta"]["live"]["pass_id"], "current")
            for _ in range(2):
                app.command("/task/finish-pass", owner)
            self.assertTrue(app.task_status(owner)["meta"]["live"]["finishing"])
            live["pass_id"] = "next"
            with self.assertRaises(ValueError):
                app.command("/task/finish-pass", owner)
            api.assert_called_once_with("/genesect/finish", {"pass_id": "current"}, timeout=3)
            self.assertFalse(app.task_status(owner)["meta"]["live"]["finishing"])

    def test_optional_sampler_is_scoped_per_pass(self):
        graph = {key: dict(class_type="KSampler", inputs={}) for key in ("sample", "refine")}
        with patch.object(comfy, "api", return_value={}):
            self.assertEqual(comfy.enable_early_finish(graph), {})
            self.assertEqual(graph["sample"]["class_type"], "KSampler")
        with patch.object(comfy, "api", return_value={"GenesectKSampler": {}}):
            passes = comfy.enable_early_finish(graph)
            self.assertNotEqual(passes["sample"], passes["refine"])
            for node, key in passes.items():
                self.assertEqual(graph[node]["inputs"]["pass_id"], key)
                self.assertEqual(graph[node]["class_type"], "GenesectKSampler")

    def test_image_jobs_request_latent2rgb(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(comfy,"HOME",Path(tmp)), \
                patch.object(comfy,"connect",return_value=("test",Mock())), \
                patch.object(comfy,"build",return_value=({}, (64,64))), \
                patch.object(comfy,"api",return_value={"prompt_id":"xyz"}) as api, \
                patch.object(comfy,"wait_result",side_effect=RuntimeError("test end")):
            for enabled in (True,False):
                api.reset_mock()
                with self.assertRaisesRegex(RuntimeError, "test end"):
                    comfy.render({}, {"preview_enabled":enabled})
                args=api.call_args_list[0].args
                self.assertEqual(args[0],"/prompt")
                if enabled:
                    self.assertEqual(args[1]["extra_data"]["preview_method"],"latent2rgb")
                else:
                    self.assertNotIn("extra_data",args[1])

    def test_external_engine_keeps_its_standard_decode(self):
        graph = {"base":dict(class_type="CheckpointLoaderSimple"), "decode":dict(class_type="VAEDecode")}
        with patch.object(comfy,"api",side_effect=RuntimeError("unsupported")):
            comfy.enable_adaptive_decode(graph)
        self.assertEqual(graph["decode"]["class_type"], "VAEDecode")

    def test_paired_graph_reuses_vae_and_cleans_both_outputs(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(comfy,"HOME",Path(tmp)), \
                patch.object(comfy,"connect",return_value=("test",None)), \
                patch.object(comfy,"choices",return_value=["base"]):
            root = Path(tmp)
            for name in ("input","output"):
                (root/name).mkdir()
            png = b"\x89PNG\r\n\x1a\n" + bytes(8) + (512).to_bytes(4,"big")*2
            outputs = {}
            def api(path, body=None, timeout=None):
                if path == "/object_info/GenesectVAEDecode":
                    return {"GenesectVAEDecode": {}}
                if path == "/prompt":
                    graph = body["prompt"]
                    previous = graph["previousDecode"]["inputs"]
                    self.assertEqual(previous["after"], ["decode",0])
                    self.assertEqual(previous["vae"], graph["decode"]["inputs"]["vae"])
                    latent = graph["previous"]["inputs"]["latent"]
                    self.assertEqual((root/"input"/latent).read_bytes(), b"old")
                    for i,node in enumerate(("image","previousImage","latent")):
                        prefix = graph[node]["inputs"]["filename_prefix"]
                        ext = "latent" if node=="latent" else "png"
                        filename = f"{prefix}_{i:05}_.{ext}"
                        (root/"output"/filename).write_bytes(png + node.encode())
                        outputs[node] = {"latents" if node=="latent" else "images":
                                         [dict(type="output",filename=filename,subfolder="")]}
                    return {"prompt_id":"test"}
                return {}
            progress = {}
            params = dict(checkpoint="base",size="512x512",prompt="cube",seed=3,steps=4,
                          guidance=5.,sampler="euler",scheduler="normal")
            with patch.object(comfy,"api",api), patch.object(comfy,"wait_result",return_value=outputs):
                raw,lat = comfy.render(params, progress, previous=b"old")
            self.assertEqual((raw,lat), (png+b"image",png+b"latent"))
            self.assertEqual(progress["previous_png"],png+b"previousImage")
            self.assertFalse(list((root/"input").iterdir()))
            self.assertFalse(list((root/"output").iterdir()))

    def test_websocket_steps_hires_and_foreign_preview(self):
        def step(job,node,i):
            return json.dumps(dict(type="progress",data=dict(prompt_id=job,node=node,value=i,max=10)))
        def packet(name):
            return struct.pack(">II",1,1)+b"\xff\xd8\xff"+name
        ws=Mock()
        ws.recv.side_effect=[
            step("ours","sample",1),packet(b"first"),step("ours","sample",2),
            step("ours","refine",1),step("ours","refine",2),packet(b"hires"),
            step("another","sample",3),packet(b"foreign"),
            json.dumps(dict(type="execution_success",data=dict(prompt_id="ours")))
        ]
        progress={"preview_enabled":True}
        result={"ours":{"status":{"completed":True},"outputs":{"image":1}}}
        with patch.object(comfy,"api",side_effect=[{},result]):
            self.assertEqual(comfy.wait_result("ours",ws,progress),{"image":1})
        self.assertEqual(progress["prompt_id"], "ours")
        self.assertEqual(progress["preview"][1:],("image/jpeg",b"\xff\xd8\xffhires"))
        self.assertEqual(progress["phase"],"ComfyUI · Upscale")
        self.assertEqual(progress["step"],2)
        self.assertGreaterEqual(progress["eta_seconds"],0)

    def test_metadata_and_invalid_packets(self):
        meta=json.dumps(dict(prompt_id="a")).encode()
        png=b"\x89PNG\r\n\x1a\nimage"
        packet=struct.pack(">II",4,len(meta))+meta+png
        self.assertEqual(comfy.preview_packet(packet,"a"),("image/png",png))
        for invalid in [packet,packet[:13],b"",struct.pack(">II",1,1)+b"text"]:
            self.assertIsNone(comfy.preview_packet(invalid,"b"))

    def test_only_owner_receives_revision_and_stale_images_expire(self):
        active=dict(active=True,preview=("current","image/jpeg",b"frame"),step=4,total_steps=10)
        task=dict(kind="manual",started=0,job=dict(tab="first"),project_id="p")
        with patch.multiple(app,JOBS=app.GenerationQueue(task=task,live_request=active),RESULTS={}):
            for tab,project in [("first","p"),("second","p"),("first","other")]:
                result=app.task_status(dict(tab_id=tab,project_id=project))
                json.dumps(result)
                self.assertEqual("preview" in result["meta"]["live"],(tab,project)==("first","p"))
            with app.ThreadingHTTPServer(("127.0.0.1",0),app.Handler) as server:
                threading.Thread(target=server.serve_forever,args=(.05,),daemon=True).start()
                try:
                    for revision,expected in [("current",b"frame"),("old",b"")]:
                        c=http.client.HTTPConnection("127.0.0.1",server.server_port,timeout=3)
                        c.request("GET",f"/preview/{app.TOKEN}/{revision}")
                        self.assertEqual(c.getresponse().read(),expected)
                        c.close()
                finally:
                    server.shutdown()

    def test_panel_widths(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(app,"ROOT",Path(tmp)):
            for side,value in [("left",440),("right",368)]:
                app.command("/layout/width",dict(side=side,width=value))
            self.assertEqual(app.interface_widths(),{"left":440,"right":368})
            app.command("/layout/width",dict(side="left",width=None))
            self.assertEqual(app.interface_widths(),{"right":368})
            with self.assertRaises(ValueError):
                app.command("/layout/width",dict(side="right",width=10))
