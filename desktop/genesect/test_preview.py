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
