import http.client
import ipaddress
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch

import genesect_server as api
import genesect_mobile as mobile


class MobileTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        for obj, key, value in ((api, "ROOT", root), (api.video, "OUTPUT", root/"videos")):
            p = patch.object(obj, key, value)
            p.start()
            self.addCleanup(p.stop)
        self.base = root/"2026-01-01_12-00-00_beef"
        self.base.mkdir()
        self.file = self.base/"0001_42.png"
        api.Image.new("RGB", (550, 720), "green").save(self.file)
        self.file.with_suffix(".txt").write_text("hills", encoding="utf-8")
        self.key = self.base.name+"_"+self.file.name
        self.viewer = mobile.Viewer(api, "127.0.0.1", ("Test", ipaddress.ip_network("127.0.0.0/8")), 0)
        threading.Thread(target=self.viewer.serve_forever,args=(.01,),daemon=True).start()
        self.addCleanup(self.viewer.stop)
        self.cookie = ""

    def request(self, path, data=None, method="GET", **headers):
        conn = http.client.HTTPConnection(*self.viewer.server_address, timeout=4)
        if self.cookie:
            headers["Cookie"] = self.cookie
        if data is not None:
            method = "POST"
            headers["Content-Type"] = "application/json"
        try:
            conn.request(method, path, body=json.dumps(data) if data is not None else None, headers=headers)
            r = conn.getresponse()
            return r.status, r.headers, r.read()
        finally:
            conn.close()

    def login(self):
        code, h, _ = self.request("/g/login", {"pin":self.viewer.pin})
        self.assertEqual(code, 200)
        self.assertIn("HttpOnly", h["Set-Cookie"])
        self.cookie = h["Set-Cookie"].split(";")[0]

    def test_isolation(self):
        self.assertNotIn(api.TOKEN.encode(), self.request("/")[2])
        for url in ("/g/index","/g/info/"+self.key,"/g/thumb/"+self.key,"/g/view/"+self.key,"/g/download/"+self.key):
            self.assertEqual(self.request(url)[0], 401)
        self.assertEqual(self.request("/g/login", {"pin":self.viewer.pin}, Origin="http://foreign.test")[0], 403)
        self.assertEqual(self.request("/", Host="other")[0], 403)
        self.login()
        for url in ("/desktop/close", "/start", "/mobile/status", "/mobile/stop", "/trash", "/video/delete"):
            self.assertEqual(self.request(url, {})[0],404)
        for url in ("/workspace", "/g/view/../queue.json", "/g/view/0001_42.png", "/g/view/%2e%2e%2f", "/g/view/secret.json"):
            self.assertEqual(self.request(url)[0],404)
        self.assertEqual(self.request("/g/logout",{})[0],200)
        self.assertEqual(self.request("/g/index")[0],401)

    def test_throttle(self):
        for i in range(5):
            self.assertEqual(self.request("/g/login",{"pin":"bad"})[0],401)
        self.assertEqual(self.request("/g/login",{"pin":self.viewer.pin})[0],429)

    def test_photo_and_trash(self):
        self.login()
        code, h, body = self.request("/g/index")
        self.assertEqual(code,200)
        self.assertEqual(json.loads(body)["items"][0][0],self.key)
        self.assertEqual(self.request("/g/index", **{"If-None-Match":h["ETag"]})[0],304)
        self.assertEqual(self.request("/g/thumb/"+self.key)[1]["Content-Type"],"image/jpeg")
        self.assertEqual(json.loads(self.request("/g/info/"+self.key)[2])["prompt"],"hills")
        self.assertEqual(self.request("/g/download/"+self.key)[2],self.file.read_bytes())
        (self.base/"_trash").mkdir()
        self.file.rename(self.base/"_trash"/self.file.name)
        self.assertEqual(self.request("/g/thumb/"+self.key)[0],404)
        self.viewer.expires = 0
        self.assertEqual(json.loads(self.request("/g/index")[2])["items"],[])

    def test_video_ranges_and_metadata(self):
        self.login()
        api.video.OUTPUT.mkdir()
        clip = api.video.OUTPUT/"clip_0123456789abcdef_00001_.mp4"
        clip.write_bytes(b"0123456789")
        self.assertEqual(json.loads(self.request("/g/index")[2])["items"][0][0],self.key)
        clip.with_suffix(".json").write_text('{"prompt":"Sea", "secret":"hidden"}')
        self.viewer.expires = 0
        self.request("/g/index")
        url = "/g/view/"+clip.name
        self.assertEqual(self.request(url, method="HEAD")[1]["Content-Length"],"10")
        self.assertEqual(self.request(url, Range="bytes=3-5")[2],b"345")
        self.assertEqual(self.request(url, Range="bytes=-3")[2],b"789")
        self.assertEqual(self.request(url, Range="bytes=20-")[0],416)
        self.assertNotIn(b"secret",self.request("/g/info/"+clip.name)[2])
