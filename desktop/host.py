"""Private loopback server owned by the Tauri window. stdout is a control pipe."""
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading
import time
import tempfile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
DEV = "--dev" in sys.argv
SMOKE = "--smoke-test" in sys.argv
sys.path[:0] = [str(HERE if DEV else HERE / "dist"), str(ROOT)]
import genesect_server as api
from genesect_updates import Updater

updates = Updater(ROOT, enabled=not DEV and not SMOKE)
update_stage = os.environ.pop("GENESECT_UPDATE_STAGE", "")


def update_busy():
    return busy() or bool(api.ASSISTANT.active)


def busy():
    with api.LOCK:
        return bool(api.SUBMISSIONS.locked() or api.task_running() or api.unfinished()
                    or api.JOBS.waiting or api.MODEL_CATALOG.active())


class Handler(api.Handler):
    def update_action(self):
        if not self.valid_host() or self.headers.get("X-Session") != api.TOKEN:
            return self.send_error(403)
        exiting = False
        try:
            size = int(self.headers.get("Content-Length", 0))
            if not 0 < size < 4096:
                raise ValueError("Неверный запрос.")
            data = json.loads(self.rfile.read(size))
            action = self.path.removeprefix("/updates/")
            if action == "settings":
                updates.set_settings(data)
            elif action in ("check", "download"):
                updates.start(action)
            elif action == "restart":
                with api.LOCK:
                    if not update_busy():
                        updates.launch(os.getppid())
                        exiting = True
            elif action != "status":
                raise ValueError("Неизвестная операция обновления.")
            state = dict(updates.state(), busy=update_busy())
        except Exception as exc:
            return self.send_data(json.dumps({"message":str(exc)}).encode(),"application/json",400)
        try:
            self.send_data(json.dumps(state).encode(),"application/json")
        finally:
            if exiting:
                print("EXIT", flush=True)

    def do_POST(self):
        if self.path.startswith("/updates/"):
            return self.update_action()
        if updates.phase == "restarting":
            return self.send_data(b'{"message":"Restarting"}', "application/json", 409)
        if self.path not in ("/desktop/close", "/desktop/ready", "/desktop/tools"):
            return super().do_POST()
        if not self.valid_host() or self.headers.get("X-Session") != api.TOKEN:
            return self.send_error(403)
        if self.path == "/desktop/tools":
            if DEV:
                print("TOOLS", flush=True)
        elif self.path == "/desktop/ready":
            if update_stage.startswith("stage-") and Path(update_stage).name == update_stage:
                marker = ROOT / ".genesect-updates" / update_stage / "confirmed"
                if marker.parent.is_dir():
                    marker.touch()
            print("LOADED", flush=True)
        elif busy():
            print("BACKGROUND", flush=True)
        else:
            print("EXIT", flush=True)
        self.send_data(b"{}", "application/json")


def port_open():
    try:
        with socket.create_connection(("127.0.0.1", api.comfy.PORT), timeout=0.5):
            return True
    except OSError:
        return False


def ensure_model_paths(root):
    """Upgrade existing installations without rewriting custom ComfyUI paths."""
    import yaml

    home = root / "Backend" / "ComfyUI"
    folders = {"checkpoints": "checkpoints", "upscale_models": "upscalers", "loras": "References",
               "diffusion_models": "checkpoints", "text_encoders": "text_encoders", "vae": "vae"}
    for folder in folders.values():
        (root / "AI_Models" / folder).mkdir(parents=True, exist_ok=True)
    path = home / "extra_model_paths.yaml"
    if path.is_symlink():
        return
    raw = path.read_bytes() if path.exists() else b""
    try:
        config = yaml.safe_load(raw) or {}
        if not isinstance(config, dict):
            return
        for section in config.values():
            if not isinstance(section, dict):
                continue
            base = home / (section.get("base_path") or "")
            for kind, folder in list(folders.items()):
                target = (root / "AI_Models" / folder).resolve()
                if any(entry and (base / entry).resolve() == target for entry in section.get(kind, "").splitlines()):
                    del folders[kind]
        if not folders:
            return
        key = "genesect_models"
        while key in config:
            key += "_"
        suffix = f"{key}:\n  base_path: ../../AI_Models\n" + "".join(
            f"  {kind}: {folder}\n" for kind, folder in folders.items())
        updated = raw + (b"\n" if raw else b"") + suffix.encode()
        if yaml.safe_load(updated) != {**config, **yaml.safe_load(suffix)}:
            return
    except (yaml.YAMLError, TypeError, AttributeError):
        return
    api.atomic_write(path, updated)


def start_engine():
    try:
        ensure_model_paths(ROOT)
    except OSError as exc:
        print(f"Не удалось подключить папки AI_Models: {exc}", file=sys.stderr)
    # Never take ownership of an already running ComfyUI.
    if port_open() or os.environ.get("GENESECT_EXTERNAL_COMFY") == "1":
        return None
    backend = ROOT / "Backend"
    with (ROOT / "logs" / "desktop-comfy.log").open("ab") as log:
        return subprocess.Popen([
            sys.executable, "-s", "ComfyUI/main.py", "--windows-standalone-build",
            "--extra-model-paths-config", str(Path(api.__file__).with_name("genesect_nodes.yaml")),
            "--disable-auto-launch", "--listen", "127.0.0.1", "--port", str(api.comfy.PORT),
            "--offline", "--disable-metadata", *api.gpu_options()
        ], cwd=backend, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
           creationflags=subprocess.CREATE_NO_WINDOW)


def release_engine(process):
    if process is None or process.poll() is not None:
        return
    # External workflows might have started on the shared port during this session.
    conn = http.client.HTTPConnection("127.0.0.1", api.comfy.PORT, timeout=2)
    try:
        if port_open():
            conn.request("GET", "/queue")
            queue = json.load(conn.getresponse())
            if queue["queue_running"] or queue["queue_pending"]:
                return
        process.terminate()
        process.wait(timeout=5)
    except (OSError, ValueError, KeyError, http.client.HTTPException, subprocess.TimeoutExpired):
        pass
    finally:
        conn.close()


def main():
    # On Windows the first NumPy import can block behind watch_parent's stdin
    # read. SafeTensors needs it when inspecting a LoRA in a request thread.
    import numpy  # noqa: F401

    api.DEV = DEV
    api.DESKTOP = True
    if SMOKE:
        scratch = tempfile.TemporaryDirectory()
        api.ROOT = Path(scratch.name)
        api.video.OUTPUT = api.ROOT / "video"
        api.comfy.PORT = 0
    (ROOT / "logs").mkdir(exist_ok=True)
    api.diagnostics.configure(ROOT / "logs")
    engine = None
    with api.ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
        if SMOKE:
            # Wait for the initial preference writes before removing the temporary project.
            server.daemon_threads = False

        def watch_parent():
            # EOF also detects an unexpected exit of the desktop window.
            sys.stdin.readline()
            server.shutdown()

        threading.Thread(target=watch_parent, daemon=True).start()
        threading.Thread(target=api.control_housekeeping, daemon=True).start()
        print(f"PORT {server.server_port}", flush=True)
        print("THEME " + api.interface_theme(), flush=True)
        try:
            if not SMOKE:
                engine = start_engine()
            server.serve_forever(poll_interval=0.2)
        finally:
            api.MOBILE.close()
            if api.MODEL_CATALOG.active():
                api.MODEL_CATALOG.stop.set()
                api.MODEL_CATALOG.worker.join(timeout=35)
            while api.task_running():
                time.sleep(0.5)
            release_engine(engine)


if __name__ == "__main__":
    main()
