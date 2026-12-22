"""Opt-in LAN viewer. No desktop handlers or command dispatch on this socket."""
import hashlib
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import ipaddress
import json
from functools import lru_cache
import re
import secrets
import socket
import threading
import time

from PIL import Image, ImageOps
import psutil


PRIVATE = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))


def interfaces():
    result = {}
    stats = psutil.net_if_stats()
    for name, addrs in psutil.net_if_addrs().items():
        if name not in stats or not stats[name].isup:
            continue
        for addr in addrs:
            if addr.family != socket.AF_INET or not addr.netmask:
                continue
            local = ipaddress.ip_interface(f"{addr.address}/{addr.netmask}")
            if any(local.network.subnet_of(block) for block in PRIVATE):
                result[addr.address] = (name, local.network)
    # Prefer physical adapters over virtual switches and VPNs.
    return dict(sorted(result.items(), key=lambda item: (
        bool(re.search(r"virtual|vpn|vethernet|vmware|wsl|hyper-v|tap|tun", item[1][0], re.I)),
        not item[0].startswith("192.168."))))


class Sharing:
    def __init__(self):
        self.lock = threading.Lock()
        self.server = None

    def close(self):
        with self.lock:
            self._stop()

    def _stop(self):
        if self.server:
            self.server.stop()
            self.server = None

    def command(self, api, action, data):
        with self.lock:
            if action == "stop":
                self._stop()
            adapters = interfaces()
            if self.server and adapters.get(self.server.ip) != self.server.adapter:
                self._stop()
            if action == "start" and not self.server:
                ip = data.get("ip")
                if ip not in adapters:
                    raise ValueError("Выберите доступный адрес домашней сети.")
                try:
                    server = Viewer(api, ip, adapters[ip])
                except OSError as exc:
                    raise ValueError("Не удалось открыть галерею. Проверьте подключение и порт 8080.") from exc
                threading.Thread(target=server.serve_forever, args=(.15,), daemon=True).start()
                self.server = server
            elif action not in ("status", "stop", "start"):
                raise ValueError("Неизвестная команда галереи.")
            s = self.server
            return dict(adapters=[dict(ip=ip, name=desc[0]) for ip, desc in adapters.items()],
                        ip=s.ip if s else "", url=s.url if s else "", pin=s.pin if s else "")


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def recipe(path):
    side = path.with_suffix(".json")
    if side.is_symlink() or not side.is_file() or side.stat().st_size > 1000000:
        raise ValueError()
    data = json.loads(side.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError()
    return data


def details(api, ref, path):
    if len(ref) == 1:
        row = recipe(path)
        prompt = api.describe(dict(prompt=row.get("prompt", ""), negative_prompt=row.get("negative")))
        params = dict(row)
        params["model"] = api.video.PROFILES.get(row.get("profile"), {}).get("label", row.get("profile"))
    else:
        series, file = ref
        params = {"seed": int(api.IMAGE_FILE.fullmatch(file)[2])}
        prompt = api.picture_text(path)
        with Image.open(path) as image:
            params["size"] = f"{image.width} × {image.height}"
        try:
            queue = api.series_queue(series)
            row = api.saved_frame(queue, file)
            if row:
                opts = queue["options"]
                if not prompt:
                    prompt = api.describe(api.with_quality(row, opts.get("quality_prompt")))
                params = {**opts, **row, **params}
        except (ValueError, KeyError, TypeError, OSError):
            pass
    fields = ("size", "seed", "model", "checkpoint", "steps", "guidance", "cfg",
              "sampler", "scheduler", "frames", "fps", "strength")
    return dict(prompt=prompt, params={k: str(params[k]) for k in fields
                if isinstance(params.get(k), (str, int, float))})


class Viewer(ThreadingHTTPServer):
    allow_reuse_address = False
    request_queue_size = 24

    def __init__(self, api, ip, adapter, port=8080):
        self.api, self.ip, self.adapter = api, ip, adapter
        self.pin = f"{secrets.randbelow(1000000):06d}"
        self.auth_lock = threading.Lock()
        self.sessions, self.failures = {}, []
        self.sockets, self.socket_lock = set(), threading.Lock()
        self.stopped = False
        self.index_lock = threading.Lock()
        self.expires, self.refs = 0, {}
        self.slots = threading.BoundedSemaphore(20)
        self.decoders = threading.BoundedSemaphore(2)
        self.thumbnail = lru_cache(maxsize=160)(self._thumbnail)
        super().__init__((ip, port), MobileHandler)
        self.host = f"{ip}:{self.server_port}"
        self.url = "http://" + self.host

    def verify_request(self, sock, addr):
        if ipaddress.ip_address(addr[0]) not in self.adapter[1]:
            return False
        sock.settimeout(12)
        with self.socket_lock:
            if self.stopped or not self.slots.acquire(False):
                return False
            self.sockets.add(sock)
        return True

    def shutdown_request(self, sock):
        with self.socket_lock:
            if sock in self.sockets:
                self.sockets.remove(sock)
                self.slots.release()
        super().shutdown_request(sock)

    def stop(self):
        with self.socket_lock:
            self.stopped = True
            for sock in self.sockets:
                try:
                    sock.shutdown(socket.SHUT_RDWR)
                except OSError:
                    pass
        self.shutdown()
        self.server_close()
        self.thumbnail.cache_clear()

    def login(self, pin, peer):
        with self.auth_lock:
            now = time.monotonic()
            self.failures = [(t, p) for t, p in self.failures if now-t < 60]
            if len(self.failures) >= 30 or sum(p == peer for t, p in self.failures) >= 5:
                return 429, ""
            if not isinstance(pin, str) or not re.fullmatch("[0-9]{6}", pin) or not secrets.compare_digest(pin, self.pin):
                self.failures.append((now, peer))
                return 401, ""
            token = secrets.token_urlsafe(32)
            if len(self.sessions) >= 32:
                self.sessions.pop(next(iter(self.sessions)))
            self.sessions[token] = (peer, now + 12*3600)
            return 200, token

    def catalog(self):
        with self.index_lock:
            if time.monotonic() < self.expires:
                return self.version, self.payload
            api = self.api
            refs, items, names = {}, [], {}
            for group in api.gallery_index(include_dates=True):
                pid = group["project_id"]
                if pid:
                    names[pid] = group["project"]
                for file in group["files"]:
                    key = f"{group['series']}_{file}"
                    refs[key] = (group["series"], file)
                    items.append([key, pid, int(group["created"][file] or 0)])
            for path in api.video.OUTPUT.glob("clip_*.mp4"):
                try:
                    path = api.video.video_file(path.name)
                    pid = recipe(path).get("project_id", "")
                    if pid and pid not in names:
                        try:
                            names[pid] = str(api.project_data(pid)["name"])
                        except (ValueError, KeyError, TypeError, OSError):
                            pid = ""
                    stamp = int(path.stat().st_mtime)
                except (ValueError, KeyError, TypeError, OSError):
                    continue
                refs[path.name] = (path.name,)
                items.append([path.name, pid, stamp])
            self.refs = refs
            items.sort(key=lambda i: i[2], reverse=True)
            self.payload = encoded(dict(items=items, projects=names))
            self.version = '"' + hashlib.sha256(self.payload).hexdigest() + '"'
            self.expires = time.monotonic() + 5
            return self.version, self.payload

    def _thumbnail(self, path, stamp):
        with self.decoders, Image.open(path) as image:
            image.thumbnail((440, 540))
            out = io.BytesIO()
            ImageOps.exif_transpose(image).convert("RGB").save(out, "JPEG", quality=83)
            return out.getvalue()


class MobileHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def handle(self):
        try:
            super().handle()
        except (ConnectionError, TimeoutError):
            pass

    def headers_for(self, code, mime, size, extra):
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Security-Policy", "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'")
        for key, value in extra.items():
            self.send_header(key, value)
        self.end_headers()

    def reply(self, code, body=b"", mime="application/json", **extra):
        self.headers_for(code, mime, len(body), extra)
        if self.command != "HEAD":
            self.wfile.write(body)

    def allowed(self):
        return (self.headers.get("Host") == self.server.host and
                self.headers.get("Origin", self.server.url) == self.server.url and
                self.headers.get("Sec-Fetch-Site", "none") in ("none", "same-origin"))

    def token(self):
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except CookieError:
            return ""
        return cookie["gallery"].value if "gallery" in cookie else ""

    def do_POST(self):
        s = self.server
        if not self.allowed() or self.headers.get("Content-Type") != "application/json":
            return self.reply(403)
        if self.path == "/g/logout":
            with s.auth_lock:
                s.sessions.pop(self.token(), None)
            return self.reply(200, **{"Set-Cookie":"gallery=; Max-Age=0; Path=/g/; HttpOnly; SameSite=Strict"})
        if self.path != "/g/login":
            return self.reply(404)
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size <= 100:
                return self.reply(400)
            pin = json.loads(self.rfile.read(size))["pin"]
        except (ValueError, KeyError, TypeError):
            return self.reply(400)
        code, token = s.login(pin, self.client_address[0])
        if not token:
            return self.reply(code)
        self.reply(200, **{"Set-Cookie":f"gallery={token}; Path=/g/; HttpOnly; SameSite=Strict"})

    def do_GET(self):
        if self.headers.get("Host") != self.server.host or (self.path != "/" and not self.allowed()):
            return self.reply(403)
        s, api = self.server, self.server.api
        public = {"/":("mobile.html","text/html; charset=utf-8"), "/mobile.css":("mobile.css","text/css"),
                  "/mobile.js":("mobile.js","text/javascript"), "/icon.svg":("icon.svg","image/svg+xml"),
                  "/manaphy.svg":("manaphy.svg","image/svg+xml")}
        if self.path in public:
            file, mime = public[self.path]
            return self.reply(200, (api.UI/file).read_bytes(), mime)
        with s.auth_lock:
            peer, expires = s.sessions.get(self.token(), (None, 0))
        if peer != self.client_address[0] or expires < time.monotonic():
            return self.reply(401)
        if self.path == "/g/index":
            version, payload = s.catalog()
            if self.headers.get("If-None-Match") == version:
                return self.reply(304)
            return self.reply(200, payload, ETag=version)
        try:
            _, prefix, op, key = self.path.split("/")
            if prefix != "g" or op not in ("thumb", "info", "view", "download"):
                return self.reply(404)
            ref = s.refs[key]
            path = api.video.video_file(*ref) if len(ref) == 1 else api.gallery_file(*ref)
            if op == "info":
                return self.reply(200, encoded(details(api, ref, path)))
            if op == "thumb":
                if len(ref) == 1:
                    return self.reply(404)
                return self.reply(200, s.thumbnail(path, path.stat().st_mtime_ns), "image/jpeg")
            stream = path.open("rb")
        except (KeyError, ValueError, OSError, TypeError, Image.DecompressionBombError):
            return self.reply(404)
        with stream:
            self.stream(stream, key, op == "download")

    do_HEAD = do_GET

    def stream(self, stream, key, download):
        size = stream.seek(0, 2)
        start, end, code = 0, size-1, 200
        extra = {"Accept-Ranges":"bytes"}
        if download:
            extra["Content-Disposition"] = f'attachment; filename="{key}"'
        if "Range" in self.headers:
            match = re.fullmatch(r"bytes=(\d{0,18})-(\d{0,18})", self.headers["Range"])
            if match and any(match.groups()):
                if match[1]:
                    start = int(match[1])
                    if match[2]:
                        end = min(end, int(match[2]))
                else:
                    start = max(0, size-int(match[2]))
            else:
                start = size
            if start > end:
                return self.reply(416, **{"Content-Range":f"bytes */{size}"})
            extra["Content-Range"] = f"bytes {start}-{end}/{size}"
            code = 206
        mime = {"jpg":"image/jpeg","png":"image/png","webp":"image/webp","mp4":"video/mp4"}[key.split(".")[-1]]
        left = end-start+1
        self.headers_for(code, mime, left, extra)
        if self.command != "HEAD":
            stream.seek(start)
            while left and not self.server.stopped:
                block = stream.read(min(left, 128*1024))
                if not block:
                    break
                self.wfile.write(block)
                left -= len(block)
