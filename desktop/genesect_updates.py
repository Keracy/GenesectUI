"""Signed Windows updates. This file also runs in a separate process after Genesect exits."""
import base64
import ctypes
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
from urllib import error, parse, request
import zipfile

HERE = Path(__file__).resolve().parent
APP = ("Genesect.exe", "comfy_backend.py", "control_worker.py", "tagger_worker.py",
       "video_backend.py", "desktop/host.py")
REQUIRED = (*APP, "desktop/dist/genesect/index.html", "desktop/dist/genesect_server.py",
            "desktop/dist/genesect_updates.py", "desktop/dist/ReleaseSignature.exe", "desktop/dist/update.json")
CHANNELS = ("stable", "beta")
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
MIB = 1024**2


def version(value):
    match = re.fullmatch(r"(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})(?:-beta\.([1-9]\d{0,7}))?", str(value), re.ASCII)
    if not match:
        raise ValueError("Ожидается версия вида 1.2.3 или 1.2.3-beta.1.")
    return (*map(int, match.groups()[:3]), match[4] is None, int(match[4] or 0))


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, mode="w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False, indent=2)
    os.replace(f.name, path)


def read_json(path, default=None):
    if not path.exists():
        return default
    return json.loads(path.read_text(encoding="utf-8-sig"))


def local_state(path):
    try:
        value = read_json(path)
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError):
        return {}


def verify(envelope, config, tool):
    payload = envelope["payload"]
    sig = envelope["signature"]
    body = base64.b64decode(payload, validate=True)
    base64.b64decode(sig, validate=True)
    wire = "\n".join((config["public_key"], sig, payload)) + "\n"
    check = subprocess.run([tool, "verify"], input=wire.encode("ascii"), creationflags=FLAGS, timeout=15)
    if check.returncode:
        raise ValueError("Не удалось подтвердить подпись обновления.")
    release = json.loads(body)
    if release["repository"] != config["repository"] or release["schema"] != 1:
        raise ValueError("Обновление предназначено для другой сборки.")
    v = version(release["version"])
    if release["channel"] != ("stable" if v[3] else "beta"):
        raise ValueError("Некорректный канал обновления.")
    for package in (release["app"], release.get("runtime")):
        if package is None:
            continue
        if version(package["version"]) > v or not re.fullmatch("[a-f0-9]{64}", package["sha256"]):
            raise ValueError("Некорректное описание пакета.")
        if not 0 < package["size"] < 2048*MIB:
            raise ValueError("Недопустимый размер обновления.")
    if release["app"]["version"] != release["version"]:
        raise ValueError("Версии пакета и релиза не совпадают.")
    return release


def download_repo(config):
    # Older clients compare "repository" in both the signed feed and app.zip.
    # Keep that identity stable when the GitHub project is renamed.
    return config.get("download_repository", config["repository"])


def open_asset(repo, tag, name):
    url = f"https://github.com/{repo}/releases/download/{tag}/{name}"
    req = request.Request(url, headers={"User-Agent": "Genesect-Updater", "Cache-Control":"no-cache"})
    response = request.urlopen(req, timeout=35)
    target = parse.urlsplit(response.geturl())
    if target.scheme != "https" or not (target.hostname == "github.com" or target.hostname.endswith(".githubusercontent.com")):
        response.close()
        raise ValueError("Неожиданный адрес загрузки обновления.")
    return response


def fetch_feed(config, channel, tool):
    if channel not in CHANNELS:
        raise ValueError("Неизвестный канал.")
    try:
        with open_asset(download_repo(config), "updates", channel+".json") as stream:
            raw = stream.read(512*1024+1)
    except error.HTTPError as ex:
        if ex.code == 404:
            return None
        raise
    if len(raw) > 512*1024:
        raise ValueError("Слишком большой файл описания.")
    envelope = json.loads(raw)
    release = verify(envelope, config, tool)
    if release["channel"] != channel:
        raise ValueError("Канал релиза не совпадает с запрошенным.")
    return release


def required_packages(config, release):
    yield "app", release["app"]
    runtime = release.get("runtime")
    if runtime and runtime != config.get("runtime"):
        yield "runtime", runtime


def download(repo, kind, package, path, progress):
    digest = hashlib.sha256()
    received = 0
    with open_asset(repo, "v"+package["version"], kind+".zip") as stream, path.open("xb") as dest:
        while chunk := stream.read(MIB):
            received += len(chunk)
            if received > package["size"]:
                raise ValueError("Размер пакета превышает указанный в релизе.")
            digest.update(chunk)
            dest.write(chunk)
            progress(len(chunk))
    if received != package["size"] or digest.hexdigest() != package["sha256"]:
        raise ValueError("Пакет повреждён. Файлы приложения не изменены.")


def eligible(name, kind):
    parts = name.split("/")
    if any(not p or p in (".", "..") or p.endswith((" ", ".")) or re.search(r'[\\:<>"|?*\x00-\x1f]', p)
           or re.fullmatch(r"(CON|PRN|AUX|NUL|COM\d|LPT\d)(\..*)?", p, re.I) for p in parts):
        return False
    if kind == "app":
        return name in APP or name.startswith("desktop/dist/")
    if name.startswith(("Backend/ComfyUI/models/", "Backend/ComfyUI/user/", "Backend/ComfyUI/input/",
                        "Backend/ComfyUI/output/", "control_runtime/models/")):
        return False
    return name.startswith(("Backend/ComfyUI/", "Backend/python_embeded/", "Backend/client/",
                            "control_runtime/packages/", "control_runtime/llama-"))


def unpack(archive, stage, kind):
    names = set()
    with zipfile.ZipFile(archive) as z:
        size = sum(f.file_size for f in z.infolist())
        if size > (256 if kind == "app" else 8192)*MIB or shutil.disk_usage(stage).free < size+64*MIB:
            raise ValueError("Для распаковки обновления недостаточно места или пакет слишком большой.")
        for f in z.infolist():
            name = f.orig_filename
            if (not eligible(name, kind) or name.casefold() in names or stat.S_ISLNK(f.external_attr >> 16)
                    or name != f.filename):
                raise ValueError("Недопустимый путь в пакете обновления.")
            names.add(name.casefold())
            output = stage / name
            output.parent.mkdir(parents=True, exist_ok=True)
            with z.open(f) as src, output.open("xb") as dst:
                shutil.copyfileobj(src, dst, MIB)
    if kind == "app" and not all((stage / p).is_file() for p in REQUIRED):
        raise ValueError("Обновление содержит не все файлы приложения.")


def destination(root, name):
    if not (eligible(name, "app") or eligible(name, "runtime")):
        raise ValueError("Путь за пределами обновляемых компонентов.")
    path = root / name
    if path.resolve() != path or (path.exists() and not path.is_file()):
        raise ValueError("Обновление не может заменить ссылку или каталог.")
    return path


def replace_files(root, work, validate):
    """Keep the original files on the same volume until startup has succeeded."""
    stage, backup = work / "new", work / "previous"
    changes = []
    try:
        for src in sorted(stage.rglob("*")):
            if not src.is_file():
                continue
            name = src.relative_to(stage).as_posix()
            dest = destination(root, name)
            old = backup / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            saved = dest.exists()
            if saved:
                old.parent.mkdir(parents=True, exist_ok=True)
                os.replace(dest, old)
            changes.append((dest, old if saved else None))
            os.replace(src, dest)
        validate()
    except Exception:
        for dest, old in reversed(changes):
            if old:
                os.replace(old, dest)
            else:
                dest.unlink(missing_ok=True)
        raise

def wait_exit(pid):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = ctypes.c_void_p
    handle = kernel.OpenProcess(0x100000, False, pid)
    if not handle:
        if ctypes.get_last_error() == 87:
            return
        raise OSError("Не удалось дождаться выхода приложения.")
    try:
        if kernel.WaitForSingleObject(ctypes.c_void_p(handle), 180000) != 0:
            raise TimeoutError("Genesect ещё работает.")
    finally:
        kernel.CloseHandle(ctypes.c_void_p(handle))


def worker(root, work, pid):
    result = root / ".genesect-updates" / "result.json"
    try:
        wait_exit(pid)
    except OSError as exc:
        write_json(result, {"message":str(exc)})
        return
    exe = root / "Genesect.exe"
    release = read_json(work / "release.json")
    def validate():
        subprocess.run([exe, "--smoke-test"], cwd=root, check=True, timeout=70, creationflags=FLAGS)
        env = dict(os.environ, GENESECT_UPDATE_STAGE=work.name)
        process = subprocess.Popen([exe], cwd=root, env=env)
        while not (work / "confirmed").is_file():
            if process.poll() is not None:
                raise RuntimeError("Приложение завершилось при запуске.")
            time.sleep(.2)
    try:
        replace_files(root, work, validate)
    except Exception as exc:
        write_json(result, {"message":"Обновление не запустилось. Выполнен откат. "+str(exc)[:280],"rollback":True})
        subprocess.Popen([exe], cwd=root)
    else:
        write_json(result, {"message":"Установлена версия "+release["version"], "version":release["version"]})
    (work / "finished").touch()


class Updater:
    def __init__(self, root, enabled=True):
        self.root = Path(root).resolve()
        self.folder = self.root / ".genesect-updates"
        self.tool = self.root / "desktop/dist/ReleaseSignature.exe"
        self.config = read_json(self.root / "desktop/dist/update.json", {"version":"0.1.0"})
        self.enabled = enabled and bool(self.config.get("public_key") and self.tool.is_file())
        self.settings = local_state(self.folder / "settings.json") if self.enabled else {}
        self.lock = threading.Lock()
        result = local_state(self.folder / "result.json") if self.enabled else {}
        self.phase, self.message = "idle", result.get("message","")
        self.rollback = result.get("rollback", False)
        self.done = self.total = 0
        self.release = self.work = None
        self.history = self.settings.get("history", [])
        if self.enabled and self.folder.is_dir() and self.folder.resolve()==self.folder:
            for old in self.folder.glob("stage-*"):
                if old.resolve()!=old or not old.is_dir():
                    continue
                try:
                    age = time.time()-old.stat().st_mtime
                    if ((old / "finished").exists() and age>60) or (age>86400 and not (old / "previous").exists()):
                        shutil.rmtree(old, ignore_errors=True)
                except OSError:
                    pass

    def state(self):
        with self.lock:
            r = self.release or {}
            return dict(version=self.config["version"], enabled=self.enabled, phase=self.phase, message=self.message,
                        channel=self.settings.get("channel","stable"), auto=self.settings.get("auto", True),
                        last=self.settings.get("last"), history=self.history, latest=r.get("version"), notes=r.get("notes",""),
                        done=self.done, total=self.total, rollback=self.rollback)

    def set_settings(self, data):
        with self.lock:
            if self.phase not in ("idle", "available", "error"):
                raise ValueError("Дождитесь окончания операции.")
            if data.get("channel") not in CHANNELS or type(data.get("auto")) is not bool:
                raise ValueError("Неверные настройки обновлений.")
            if self.settings.get("channel","stable") != data["channel"]:
                self.phase, self.release, self.message = "idle", None, ""
                self.settings.pop("last", None)
                self.history = []
            self.settings.update(channel=data["channel"], auto=data["auto"], history=self.history)
            write_json(self.folder / "settings.json", self.settings)

    def check(self):
        channel = self.settings.get("channel","stable")
        feeds = [fetch_feed(self.config, c, self.tool) for c in CHANNELS if c == "stable" or c == channel]
        releases = [r for r in feeds if r]
        newest = max(releases, key=lambda x:version(x["version"]), default=None)
        history = {}
        for r in releases:
            for entry in [r, *r.get("history",[])]:
                history[entry["version"]] = dict(version=entry["version"], notes=entry["notes"], date=entry["date"])
        with self.lock:
            self.history = [history[k] for k in sorted(history, key=version, reverse=True)[:30]]
            self.settings.update(last=int(time.time()), history=self.history)
            write_json(self.folder / "settings.json", self.settings)
            self.release = None
            self.done = self.total = 0
            self.phase = "idle"
            self.rollback = False
            self.message = "Установлена актуальная версия." if newest else "На этом канале пока нет опубликованных обновлений."
            if newest and version(newest["version"]) > version(self.config["version"]):
                self.phase, self.release = "available", newest
                self.total = sum(p["size"] for _,p in required_packages(self.config,newest))
                self.message = "Доступна версия "+newest["version"]

    def prepare(self):
        def progress(n):
            with self.lock:
                self.done += n
        self.folder.mkdir(parents=True, exist_ok=True)
        if self.folder.resolve() != self.folder or shutil.disk_usage(self.folder).free < self.total+64*MIB:
            raise ValueError("Проверьте папку обновлений и свободное место на диске.")
        work = Path(tempfile.mkdtemp(prefix="stage-", dir=self.folder))
        try:
            stage = work / "new"
            stage.mkdir()
            for kind, package in required_packages(self.config,self.release):
                path = work / (kind+".zip")
                download(download_repo(self.config), kind, package, path, progress)
                unpack(path, stage, kind)
                path.unlink()
            next_config = read_json(stage / "desktop/dist/update.json")
            if (next_config.get("version") != self.release["version"]
                or next_config.get("runtime") != self.release.get("runtime")
                or any(next_config.get(k) != self.config[k] for k in ("public_key","repository"))):
                raise ValueError("Конфигурация пакета не соответствует релизу.")
            write_json(work / "release.json", self.release)
            # Run from an isolated interpreter, so even Python DLLs can be replaced.
            runtime = self.root / "Backend/python_embeded"
            runner = work / "runner"
            runner.mkdir()
            for f in runtime.iterdir():
                if f.is_file() and f.suffix.lower() in (".exe",".dll",".pyd",".zip","._pth"):
                    shutil.copyfile(f,runner / f.name)
            shutil.copyfile(self.root / "desktop/dist/genesect_updates.py", runner / "worker.py")
            with self.lock:
                self.work, self.phase, self.message = work, "ready", "Готово к перезапуску."
        except Exception:
            shutil.rmtree(work, ignore_errors=True)
            raise

    def start(self, action):
        with self.lock:
            if not self.enabled:
                raise ValueError("Обновления доступны в установленной версии Genesect.")
            if action == "check" and self.phase in ("idle","available","error"):
                self.phase, self.message = "checking","Проверка обновлений…"
                func = self.check
            elif action == "download" and self.phase == "available":
                self.phase, self.message, self.done = "downloading","Загрузка обновления…",0
                func = self.prepare
            else:
                raise ValueError("Операция сейчас недоступна.")
        def run():
            try:
                func()
            except Exception as exc:
                with self.lock:
                    self.phase = "error" if action=="check" else "available"
                    self.message = ("Не удалось проверить обновления. " if action=="check" else "Не удалось подготовить обновление. ")
                    self.message += str(exc)[:320] if isinstance(exc, (ValueError, OSError)) else "Проверьте файл релиза."
        threading.Thread(target=run, daemon=True).start()

    def launch(self, pid):
        with self.lock:
            if self.phase != "ready":
                raise ValueError("Обновление ещё не готово.")
            runner = self.work / "runner"
            subprocess.Popen([runner / "python.exe","-I","-B",runner / "worker.py",str(pid)],
                             cwd=runner, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                             creationflags=FLAGS, close_fds=True)
            self.phase = "restarting"


if __name__ == "__main__":
    stage_dir = HERE.parent
    worker(stage_dir.parent.parent, stage_dir, int(sys.argv[1]))
