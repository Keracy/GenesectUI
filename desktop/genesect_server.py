"""Local Genesect API and per-session rendering for the desktop webview."""
import datetime
from dataclasses import dataclass
from functools import lru_cache
import hashlib
import html
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer as ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
from PIL import Image
import random
import re
import secrets
import subprocess
import sys
import threading
import tempfile
import time
from urllib.parse import unquote
import zlib
import video_backend as video
import comfy_backend as comfy
import genesect_cards as cards
import genesect_gallery as gallery
from genesect_cards import LORA_MAX_WEIGHT, lora_fields
import genesect_openai
import genesect_adaptive
import genesect_retouch as retouch
import genesect_diagnostics as diagnostics
import genesect_storage as storage
from genesect_storage import atomic_write, save_json
from genesect_mobile import Sharing
from genesect_blocks import FINAL_CLIP_LIMIT
from genesect_prompt import Assistant
from genesect_models import Catalog
from genesect_contracts import (FramePlan, FrameRef, GenerationOptions, ImageJob, ImagePlan, Job,
                                JobInfo, JobKind, QueueSnapshot, TabResult, TaskSnapshot, VideoInput, VideoJob)
from genesect_queue import GenerationQueue, STARTS

ROOT = comfy.APP / "UnslothBatch"
UI = Path(__file__).with_name("genesect")
DEV = False
DESKTOP = False
TOKEN = secrets.token_hex(24)
LOCK = threading.RLock()
SESSION_LOCK = threading.RLock()
ASSISTANT = Assistant(comfy.APP, LOCK)
MODEL_CATALOG = Catalog(comfy.HOME / "models", loras=comfy.LORA_DIR, checkpoints=comfy.CHECKPOINT_DIR,
                        upscalers=comfy.UPSCALER_DIR)
MOBILE = Sharing()
THUMBNAILS = gallery.Thumbnails()
GALLERY_PAGES = gallery.GalleryPages()
RNG = random.SystemRandom()
JOBS = GenerationQueue()
SUBMISSIONS = threading.Lock()
CONTROL_LOCK = threading.Lock()
CONTROL_PREVIEWS = None


# Saved cards and generated pictures share immutable, content-addressed PNGs.
# Keep previously saved but unreferenced files recoverable for open drafts.
CONTROL_GRACE = 7 * 86400
CONTROL_GC = threading.Event()
CONTROL_FILES = threading.RLock()


def control_dirs():
    editor = ROOT / "_editor"
    saved, spare = editor / "controlnet", editor / "temp" / "controlnet"
    for path in (editor, saved, spare.parent, spare):
        if path.is_symlink() or path.resolve() != ROOT.resolve() / path.relative_to(ROOT):
            raise ValueError("Недоступен каталог карт ControlNet.")
    return saved, spare


def control_usage(scope="all"):
    """Series data is immutable for GC purposes. Mutable editor state needs LOCK."""
    editor = ROOT / "_editor"
    used = set()

    def collect(value):
        if isinstance(value, dict):
            for k, v in value.items():
                if k in ("source", "map") and isinstance(v, str) and re.fullmatch("[a-f0-9]{64}", v):
                    used.add(v)
                elif isinstance(v, (list, dict)):
                    collect(v)
        elif isinstance(value, list):
            for v in value:
                collect(v)

    def metadata(path):
        if path.is_symlink() or path.stat().st_size > 64000000:
            raise ValueError("Не удалось проверить " + str(path))
        data = json.loads(path.read_text(encoding="utf-8-sig"))
        if not isinstance(data, dict):
            raise ValueError("Повреждён файл " + str(path))
        return data

    if scope != "series":
        library = editor / "control_sets.json"
        if library.exists():
            collect(metadata(library))
        for directory in (editor / "projects", editor / "cards" / "scenes",
                          editor / "cards" / "references", editor / "sessions"):
            if directory.is_dir():
                for path in directory.iterdir():
                    if path.suffix == ".json":
                        collect(metadata(path))
        # A paused series can be resumed even if it has no finished pictures yet.
        if JOBS.folder and JOBS.series["done"] < len(JOBS.plan):
            collect(JOBS.series)
            collect(JOBS.plan)
        for job in JOBS.waiting:
            collect(job.get("data"))
    if scope == "editor":
        return used
    parents = set()
    for base in {base for trash in (False, True) for base, *_ in gallery_groups(trash)}:
        name = base.name
        path = series_file(base, "queue.json")
        if not path.exists():
            continue
        queue = metadata(path)
        if not isinstance(queue.get("images"), list) or not isinstance(queue.get("options"), dict):
            raise ValueError("Невозможно проверить очередь " + name)
        # Entire scene definitions are needed for "restore from series", including
        # variants that were not sampled. Upscale can refer back to the original.
        collect(queue)
        parent = queue.get("source_series")
        if isinstance(parent, str) and SERIES_DIR.fullmatch(parent):
            parents.add(parent)
    for name in parents:
        path = series_file(series_base(name), "queue.json")
        if path.is_file():
            collect(metadata(path))
    return used


def maintain_controls(*, expire=False):
    with LOCK:
        saved, spare = control_dirs()
        if JOBS.running() or not (saved.is_dir() or spare.is_dir()):
            return
    used = control_usage("series")
    with LOCK, CONTROL_FILES:
        # A newly finished series or a concurrent edit requests another scan.
        # Never move a map based on a snapshot taken before that change.
        if JOBS.running() or CONTROL_GC.is_set() or SUBMISSIONS.locked():
            CONTROL_GC.set()
            return
        used.update(control_usage("editor"))
        cutoff = time.time() - CONTROL_GRACE
        for base in (spare, saved):
            if not base.is_dir():
                continue
            for path in base.iterdir():
                if not re.fullmatch(r"[a-f0-9]{64}\.png", path.name) or path.is_symlink() or not path.is_file():
                    continue
                live = path.stem in used
                if (base == saved and live) or (base == spare and not live and
                                                (not expire or path.stat().st_mtime >= cutoff)):
                    continue
                if path.stat().st_size > 20000000:
                    continue
                raw = path.read_bytes()
                if not raw.startswith(b"\x89PNG\r\n\x1a\n") or hashlib.sha256(raw).hexdigest() != path.stem:
                    continue
                if base == spare and not live:
                    path.unlink()
                    continue
                dest = (saved if live else spare) / path.name
                if dest.exists() or dest.is_symlink():
                    if not dest.is_symlink() and dest.is_file() and dest.stat().st_size == len(raw) and dest.read_bytes() == raw:
                        if not live:
                            dest.touch()
                        path.unlink()
                    continue
                dest.parent.mkdir(parents=True, exist_ok=True)
                if not live:
                    path.touch()
                path.rename(dest)


def control_housekeeping():
    # Coalesce autosaves and gallery changes. Expire old files only at startup.
    startup = True
    while True:
        try:
            if startup:
                clean_video_inputs()
            maintain_controls(expire=startup)
        except (OSError, ValueError, KeyError, TypeError, RecursionError) as error:
            print("ControlNet · очистка отложена:", error, file=sys.stderr)
        startup = False
        CONTROL_GC.wait()
        time.sleep(1)
        CONTROL_GC.clear()




def control_file(key):
    if not isinstance(key, str) or not re.fullmatch("[a-f0-9]{64}",key):
        raise ValueError("Неверный идентификатор карты ControlNet.")
    saved, spare = control_dirs()
    path = saved / (key+".png")
    if not path.exists():
        path = spare / path.name
    if not path.exists() and CONTROL_PREVIEWS:
        path = Path(CONTROL_PREVIEWS.name)/(key+".png")
    if path.is_symlink() or not path.is_file() or path.stat().st_size>20000000:
        raise ValueError("Референс ControlNet недоступен. Загрузите его заново.")
    return path


def tag_image(raw):
    python = comfy.HOME.parent / "python_embeded" / "python.exe"
    worker = comfy.APP / "tagger_worker.py"
    # Serialize with pose processing to avoid simultaneous model loads.
    with CONTROL_LOCK:
        try:
            proc = subprocess.run([str(python), "-s", "-B", "-X", "utf8", str(worker)],
                                  input=raw, capture_output=True, timeout=300,
                                  creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except subprocess.TimeoutExpired:
            raise ValueError("Теггер не ответил за пять минут. Попробуйте ещё раз.")
    if proc.returncode:
        lines = proc.stderr.decode("utf8", "replace").strip().splitlines()
        raise ValueError(lines[-1][:500] if lines else "Не удалось запустить теггер.")
    return json.loads(proc.stdout)


def store_preview(png):
    global CONTROL_PREVIEWS
    if not png.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Не удалось получить PNG.")
    key = hashlib.sha256(png).hexdigest()
    with CONTROL_FILES:
        saved, spare = control_dirs()
        name = key+".png"
        if not (saved/name).exists():
            if (spare/name).is_file() and not (spare/name).is_symlink():
                (spare/name).touch()
            else:
                if CONTROL_PREVIEWS is None:
                    CONTROL_PREVIEWS = tempfile.TemporaryDirectory(prefix="pr-control-")
                atomic_write(Path(CONTROL_PREVIEWS.name)/name, png)
    return key


def prepare_control(method, raw):
    if method == "pose-render" and len(raw)>160000:
        raise ValueError("Слишком много данных позы.")
    if method not in ("openpose","depth","ready","pose-points","pose-render","sdpose","sdpose-points"):
        raise ValueError("Выберите способ обработки референса.")
    python = comfy.HOME.parent/"python_embeded"/"python.exe"
    worker = comfy.APP / "control_worker.py"
    timeout = 360 if method in ("sdpose", "sdpose-points") else 120
    with CONTROL_LOCK:
        try:
            proc = subprocess.run([str(python),"-s","-B","-X","utf8",str(worker),method],
                                  input=raw,capture_output=True,timeout=timeout,
                                  creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        except subprocess.TimeoutExpired:
            raise ValueError(f"Время обработки истекло ({timeout} с). Попробуйте обрезать референс.")
        if proc.returncode:
            error = proc.stderr.decode("utf8","replace").strip().splitlines()
            raise ValueError("ControlNet · "+(error[-1][:300] if error else "Не удалось обработать файл."))
        split = 4+int.from_bytes(proc.stdout[:4],"big")
        source = store_preview(proc.stdout[4:split])
        if method in ("pose-points","sdpose-points"):
            return dict(source=source,pose=json.loads(proc.stdout[split:]))
        return dict(source=source,map=source if method=="pose-render" else store_preview(proc.stdout[split:]))


def persist_controls(entries):
    # Previews live in a temporary directory until a project or queue needs them.
    for key in {entry[field] for entry in entries for field in ("source", "map") if entry.get(field)}:
        with CONTROL_FILES:
            src = control_file(key)
            saved, spare = control_dirs()
            dest = saved / src.name
            if not dest.exists():
                if src.parent == spare:
                    saved.mkdir(parents=True, exist_ok=True)
                    src.rename(dest)
                else:
                    atomic_write(dest, src.read_bytes())
                    if CONTROL_PREVIEWS and src.parent == Path(CONTROL_PREVIEWS.name):
                        try:
                            src.unlink()
                        except OSError:
                            pass  # The session's temporary directory remains the fallback.


SCENE_SET_LIMIT = 32


def library_cards(entries):
    """One portable pair, independent of the current ComfyUI model list."""
    if not isinstance(entries, list) or not 1 <= len(entries) <= 2:
        raise ValueError("Добавьте OpenPose, Depth или обе карты.")
    cards = scene_controls(entries)
    if len(cards) != len(entries) or len({c["kind"] for c in cards}) != len(cards):
        raise ValueError("Выберите по одной готовой карте каждого типа.")
    for card in cards:
        card.pop("group", None)
        if not card["first"] and not card["hires"]:
            raise ValueError("Выберите проход для каждой карты.")
        if not (0 < card["strength"] <= 10 and 0 <= card["start"] < card["end"] <= 100):
            raise ValueError("Проверьте силу и интервал карт.")
        for field in ("map", "source"):
            control_file(card[field])
    return cards


def map_pose(key):
    # Uploaded images are re-encoded without metadata. Only the local pose renderer
    # writes this field. Older maps and detector output contain just the pixels.
    with CONTROL_FILES:
        path = control_file(key)
        try:
            with Image.open(path, formats=["PNG"]) as image:
                data = image.info.get("GenesectPose")
                if data:
                    return json.loads(data)
        except (OSError, ValueError):
            return None


def create_pose(data):
    # Rendering and depth estimation must not hold the project/queue lock.
    pose = data["pose"]
    if not isinstance(pose,dict) or set(pose) != {"w","h","people","face","hands"}:
        raise ValueError("Проверьте данные позы.")
    edited = prepare_control("pose-render",json.dumps(pose,allow_nan=False).encode())["map"]
    source = data.get("source") or edited
    asset = dict(source=source, map=edited, ready=source == edited)
    if "detector" in data:
        asset["detector"] = data["detector"]
    if data.get("id"):
        # A joint edit replaces only the pose map. Keep Depth and both cards' settings.
        with LOCK:
            return library_command("/library/update", dict(data, pose_asset=asset), pose=pose)
    common = dict(source=source, first=True, hires=False, enabled=True, start=0,model=data.get("model",""))
    cards = [dict(common,kind="openpose",strength=.75,end=80,**asset)]
    if source!=edited and data.get("depth") is True:
        with CONTROL_FILES:
            raw = control_file(source).read_bytes()
        depth = prepare_control("depth",raw)
        cards.append(dict(common,kind="depth",model=data.get("depth_model", common["model"]),
                          map=depth["map"],ready=False,strength=.45,end=65))
    with LOCK:
        return library_command("/library/save", dict(name=data["name"], cards=cards,
                                                     project_id=data.get("project_id", "")), pose=pose)


def has_openpose(cards):
    return any(card["kind"] == "openpose" for card in cards)


def set_revision(item):
    return hashlib.sha256(json.dumps(item, sort_keys=True).encode()).hexdigest()[:24]


def library_command(action, data, *, pose=None):
    # Pose metadata belongs to the project. PNGs stay deduplicated across scenes and queues.
    pid = data.get("project_id", "")
    project = project_data(pid) if pid != "" else None
    path = ROOT / "_editor" / "control_sets.json"
    if path.is_symlink():
        raise ValueError("Неверный путь к библиотеке наборов.")
    read_default = project is None or action in ("/library/unassigned", "/library/import")
    unassigned = json.loads(path.read_text(encoding="utf-8")) if read_default and path.exists() else {}
    local = project.setdefault("pose_sets", {}) if project is not None else {}
    if not isinstance(unassigned, dict) or not isinstance(local, dict):
        raise ValueError("Не удалось прочитать библиотеку наборов.")
    # Older sets have no owner. Only an explicit import copies them into a project.
    items = unassigned if project is None else local
    if action in ("/library/list", "/library/unassigned"):
        if action == "/library/unassigned":
            items = unassigned
        return dict(items=[dict(id=k,name=v["name"],cards=v["cards"],editable="pose" in v,
                                revision=set_revision(v))
                           for k,v in reversed(items.items())])
    if action == "/library/import":
        ids = data.get("ids")
        if project is None or not isinstance(ids, list) or not 1 <= len(ids) <= SCENE_SET_LIMIT:
            raise ValueError(f"Выберите проект и от 1 до {SCENE_SET_LIMIT} наборов.")
        names = {v["name"].casefold() for v in items.values()}
        copied = []
        for source in ids:
            if not isinstance(source, str) or source not in unassigned:
                raise ValueError("Набор недоступен. Откройте библиотеку заново.")
            item = unassigned[source]
            name = item["name"]
            if name.casefold() in names:
                raise ValueError(f"В проекте уже есть «{name}». Снимите отметку или переименуйте набор.")
            library_cards(item["cards"])
            names.add(name.casefold())
            key = secrets.token_hex(12)
            local[key] = item
            copied.append(key)
        save_json(project_path(pid), project)
        return dict(ids=copied)
    if action == "/library/pose":
        pose = items.get(data.get("id"),{}).get("pose")
        if not pose:
            raise ValueError("Поза недоступна. Откройте библиотеку заново.")
        return dict(pose=pose)
    if action == "/library/load":
        ids = data.get("ids")
        if not isinstance(ids, list) or not 1 <= len(ids) <= SCENE_SET_LIMIT:
            raise ValueError("Проверьте количество выбранных наборов.")
        if any(not isinstance(k, str) or k not in items for k in ids):
            raise ValueError("Набор удалён. Откройте библиотеку заново.")
        return dict(sets=[library_cards(items[k]["cards"]) for k in ids])
    if action in ("/library/update", "/library/rename", "/library/delete"):
        key = data.get("id")
        if not isinstance(key, str) or key not in items:
            raise ValueError("Набор уже удалён. Откройте библиотеку заново.")
        previous = items[key]
        if (action == "/library/update" or "revision" in data) and data.get("revision") != set_revision(previous):
            raise ValueError("Набор изменился в другой вкладке. Откройте его заново.")
    if action in ("/library/save", "/library/update", "/library/rename"):
        name = data.get("name")
        if not isinstance(name,str) or not 1 <= len(name.strip()) <= 100 or not name.strip().isprintable():
            raise ValueError("Укажите название набора до 100 символов.")
        name = name.strip()
        current = data.get("id") if action != "/library/save" else None
        if any(v["name"].casefold() == name.casefold() and k != current for k,v in items.items()):
            raise ValueError("Такое название уже есть. Выберите другое.")
    if action == "/library/save":
        key = secrets.token_hex(12)
        cards = library_cards(data.get("cards"))
        persist_controls(cards)
        items[key] = dict(name=name, cards=cards)
        if pose is not None:
            items[key]["pose"] = pose
    elif action == "/library/update":
        if pose is not None:
            if not has_openpose(previous["cards"]):
                raise ValueError("В этом наборе нет OpenPose.")
            entries = [dict(c, **data["pose_asset"]) if c["kind"] == "openpose" else c
                       for c in previous["cards"]]
        else:
            entries = data.get("cards")
        cards = library_cards(entries)
        persist_controls(cards)
        updated = dict(name=name, cards=cards)
        if pose is not None:
            updated["pose"] = pose
        elif "pose" in previous:
            def pose_asset(entries):
                return next(((c["source"], c["map"]) for c in entries if c["kind"] == "openpose"), None)
            if pose_asset(cards) == pose_asset(previous["cards"]):
                updated["pose"] = previous["pose"]
        items[key] = updated
    elif action in ("/library/delete", "/library/rename"):
        if action == "/library/delete":
            del items[key]
        else:
            items[key]["name"] = name
    else:
        raise ValueError("Неизвестная команда библиотеки.")
    if action in ("/library/save", "/library/update") and "pose" not in items[key]:
        for card in items[key]["cards"]:
            if card["kind"] == "openpose":
                points = map_pose(card["map"])
                if points:
                    items[key]["pose"] = points
    if project is not None:
        save_json(project_path(pid), project)
    else:
        save_json(path, unassigned)
    CONTROL_GC.set()
    if key not in items:
        return dict(id=key)
    return dict(id=key, revision=set_revision(items[key]), editable="pose" in items[key])



def scene_controls(entries):
    """Keep disabled cards and drafts even when ComfyUI is offline."""
    if not isinstance(entries, list) or len(entries) > 2 * SCENE_SET_LIMIT:
        raise ValueError(f"В сцене может быть до {SCENE_SET_LIMIT} наборов ControlNet.")
    result = []
    for c in entries:
        if not isinstance(c, dict) or c.get("kind") not in ("openpose", "depth"):
            raise ValueError("Выберите OpenPose или Depth.")
        model = c.get("model", "")
        if not isinstance(model, str) or len(model) > 1024:
            raise ValueError("Проверьте модель ControlNet.")
        card = dict(kind=c["kind"], model=model, enabled=c.get("enabled") is not False,
                    first=c.get("first") is True, hires=c.get("hires") is True, ready=c.get("ready") is True)
        if card["kind"] == "openpose" and not card["ready"] and c.get("detector") == "sdpose":
            card["detector"] = "sdpose"
        if "group" in c:
            group = c["group"]
            if type(group) is not int or not 1 <= group <= SCENE_SET_LIMIT:
                raise ValueError("Проверьте номер набора ControlNet.")
            card["group"] = group
        for key in ("source", "map"):
            value = c.get(key, "")
            if not isinstance(value, str) or (value and not re.fullmatch("[a-f0-9]{64}", value)):
                raise ValueError("Проверьте карту ControlNet.")
            card[key] = value
        if not card["map"] and not card["source"]:
            continue
        for key in ("strength", "start", "end"):
            value = c.get(key)
            if type(value) not in (int, float) or not math.isfinite(value):
                raise ValueError("Проверьте силу и интервал ControlNet.")
            card[key] = value
        result.append(card)
    return group_scene_controls(result)


def group_scene_controls(cards):
    """Preserve existing pairs. Migrate unnumbered legacy cards once, on read."""
    sets = {}
    pending = []
    for card in cards:
        number = card.pop("group", None)
        if number is not None and card["kind"] not in sets.setdefault(number, {}):
            sets[number][card["kind"]] = card
        else:
            pending.append(card)
    # Never fill a deliberately empty slot in an existing numbered set.
    pairs = [sets[n] for n in sorted(sets)]
    legacy = [{"openpose": c} for c in pending if c["kind"] == "openpose"]
    depths = [c for c in pending if c["kind"] == "depth"]
    for pair in legacy:
        source = pair["openpose"]["source"]
        match = next((i for i, c in enumerate(depths) if c["source"] == source), None)
        if match is not None:
            pair["depth"] = depths.pop(match)
    for pair in legacy:
        if "depth" not in pair and depths:
            pair["depth"] = depths.pop(0)
    pairs.extend(legacy)
    pairs.extend({"depth": c} for c in depths)
    if len(pairs) > SCENE_SET_LIMIT:
        raise ValueError(f"В сцене может быть до {SCENE_SET_LIMIT} наборов ControlNet.")
    return [dict(pair[kind], group=i) for i, pair in enumerate(pairs, 1)
            for kind in ("openpose", "depth") if kind in pair]


def control_variants(scene):
    """One draw per frame. A disabled or missing slot never borrows from another set."""
    groups = {}
    for i, card in enumerate(scene.get("controls", [])):
        if card["enabled"]:
            groups.setdefault(card["group"], []).append(i)
    return [tuple(indices) for indices in groups.values()]


def control_reference_size(key):
    # Same sizing as cnFit. The stored source has already been converted to PNG.
    with control_file(key).open("rb") as stream:
        header = stream.read(24)
    if len(header) != 24 or header[12:16] != b"IHDR":
        raise ValueError("Не удалось прочитать размер референса ControlNet.")
    w, h = (int.from_bytes(header[i:i+4], "big") for i in (16, 20))
    if not w or not h:
        raise ValueError("Некорректный размер референса ControlNet.")
    ratio = w / h
    height = min(math.sqrt(1024 * 1024 / ratio), 1536, 1536 / ratio)
    return "x".join(str(max(256, int(side / 16 + .5) * 16)) for side in (height * ratio, height))


def control_settings(entries, *, models=None, arch="unknown"):
    if not isinstance(entries,list) or len(entries)>8:
        raise ValueError("Можно использовать до 8 карт ControlNet.")
    if models is None:
        models = comfy.control_models(arch)
    result = []
    for entry in entries:
        if not isinstance(entry, dict) or not entry.get("map") or not entry.get("source"):
            raise ValueError("Добавьте референс или отключите пустой блок ControlNet.")
        if entry.get("model") not in models:
            raise ValueError("Модель ControlNet недоступна. Обновите список моделей.")
        kind = entry.get("kind")
        if kind not in ("openpose","depth"):
            raise ValueError("Выберите OpenPose или Depth.")
        if arch == "anima" and comfy.control_kind(entry["model"]) != kind:
            raise ValueError("Для карты позы выберите Anima LLLite Pose, для глубины — Depth.")
        first, hires = entry.get("first") is True, entry.get("hires") is True
        if not (first or hires):
            raise ValueError("Выберите проход для ControlNet.")
        strength,start,end = (float(entry.get(key,-1)) for key in ("strength","start","end"))
        if not (0 < strength <= 10 and 0 <= start < end <= 100):
            raise ValueError("Укажите силу ControlNet до 10 и интервал от 0 до 100%, начало раньше конца.")
        for field in ("source","map"):
            control_file(entry.get(field))
        result.append(dict(model=entry["model"],kind=kind,ready=entry.get("ready") is True,
                           first=first,hires=hires,strength=strength,start=start,end=end,
                           source=entry["source"],map=entry["map"]))
        if kind == "openpose" and not result[-1]["ready"] and entry.get("detector") == "sdpose":
            result[-1]["detector"] = "sdpose"
    return result


ROLE = re.compile(r"\{\s*char([0-9]+)\s*\}")
TEMPLATE_TOKEN = re.compile(ROLE.pattern + r"|[{}|]|[^{}|]+")


def compile_template(template, *, role_count=0):
    """Parse once. A sequence contains literal text and lists of alternative sequences."""
    if not isinstance(template, str) or not template.strip() or len(template) > 16000:
        raise ValueError("Введите шаблон длиной от 1 до 16 000 символов.")
    tokens = TEMPLATE_TOKEN.finditer(template)

    def parse(depth):
        if depth > 32:
            raise ValueError("Слишком много вложенных групп. Максимум 32 уровня.")
        parts, combinations = [], 1
        for match in tokens:
            token = match[0]
            if match[1] is not None:
                # Check all branches now, even ones that won't be drawn in the preview.
                if not role_count:
                    raise ValueError("Роли {char1}, {char2} и {char3} доступны в основном промпте сцены.")
                if match[1] not in ("1", "2", "3") or int(match[1]) > role_count:
                    allowed = ", ".join(f"{{char{i}}}" for i in range(1, role_count + 1))
                    raise ValueError(f"Роль {token} недоступна. При выбранном количестве используйте {allowed}.")
                parts.append(token)
            elif token == "{":
                choices, ways = [], 0
                while True:
                    branch, n, end = parse(depth + 1)
                    choices.append(branch)
                    ways += n
                    if end == "}":
                        break
                if len(choices) < 2:
                    raise ValueError("В каждой группе нужны хотя бы два варианта через |.")
                parts.append(choices)
                combinations *= ways
            elif depth and token in ("|", "}"):
                if not parts or (len(parts) == 1 and isinstance(parts[0], str) and not parts[0].strip()):
                    raise ValueError("Между скобками и | не должно быть пустых вариантов.")
                return parts, combinations, token
            elif token == "}":
                raise ValueError("Лишняя закрывающая скобка }.")
            else:
                parts.append(token)
        if depth:
            raise ValueError("Не хватает закрывающей скобки }.")
        return parts, combinations, None

    tree, ways, _ = parse(0)
    return tree, ways


def draw(tree, *, fixed=False):
    return "".join(part if isinstance(part, str) else draw(part[0] if fixed else RNG.choice(part), fixed=fixed)
                   for part in tree).strip()


def read_variants(d):
    if "variants" not in d:  # Older callers submit a single template.
        return [dict(template=d["template"], negative=d.get("negative", ""))]
    variants = d["variants"]
    if not isinstance(variants, list) or not 1 <= len(variants) <= 3:
        raise ValueError("Выберите хотя бы один вариант количества персонажей.")
    result, seen = [], set()
    for v in variants:
        size = v.get("characters") if isinstance(v, dict) else None
        if type(size) is not int or size not in (1, 2, 3) or size in seen:
            raise ValueError("Выберите от 1 до 3 персонажей без повторов.")
        seen.add(size)
        result.append(dict(characters=size, template=v.get("template", ""),
                           negative=v.get("negative", "")))
    return result


def build_series(variants, count, preview=False):
    if not 1 <= count <= 1000:
        raise ValueError("Укажите от 1 до 1000 кадров.")
    compiled, combinations = [], 0
    for variant in variants:
        size = variant.get("characters")
        label = f"{size} персонаж" + ("" if size == 1 else "а") + ". " if size else ""
        trees, ways = {}, 1
        for field, key in (("template", "prompt"), ("negative", "negative_prompt")):
            source = variant[field]
            if field == "negative" and isinstance(source, str) and not source.strip():
                continue
            try:
                tree, n = compile_template(source)
                length = len(source)
                if length > 16000 or length * count > 4000000:
                    raise ValueError("Уменьшите число изображений или длину шаблона.")
            except ValueError as exc:
                name = "Негативный промпт. " if field == "negative" else ""
                raise ValueError(name + label + str(exc)) from exc
            trees[key] = tree
            ways *= n
        compiled.append((size, trees))
        combinations += ways

    rows = []
    for i, seed in enumerate(RNG.sample(range(1, 2147483647), count)):
        # Show every enabled size in previews. Real frames are independent draws.
        size, trees = compiled[i] if preview and i < len(compiled) else RNG.choice(compiled)
        row = {key: draw(tree) for key, tree in trees.items()}
        row["seed"] = seed
        if size:
            row["characters"] = size
        rows.append(row)
    return rows, min(combinations, 1000000001)


def cast_entries(text):
    """Split only at top-level commas/newlines. Preserve parentheses and tag weights."""
    start = depth = i = 0
    while i < len(text):
        ch = text[i]
        if ch == "\\" and text[i+1:i+2] in ("(", ")"):
            i += 2
            continue
        if ch == '"' and i == start:
            # Existing projects can use CSV-style double quotes, including doubled quotes.
            i += 1
            while i < len(text):
                if text[i] == '"':
                    if text[i+1:i+2] != '"':
                        break
                    i += 1
                i += 1
            if i >= len(text):
                raise ValueError("Список персонажей. Не хватает закрывающей кавычки.")
            yield text[start+1:i].replace('""', '"')
            i += 1
            while i < len(text) and text[i] in " \t":
                i += 1
            if i < len(text) and text[i] not in ",\r\n":
                raise ValueError("Список персонажей. После кавычек поставьте запятую или начните новую строку.")
            start = i + 1
        elif ch == "(":
            depth += 1
        elif ch == ")":
            if not depth:
                raise ValueError(f"Список персонажей. Лишняя закрывающая скобка в позиции {i+1}.")
            depth -= 1
        elif not depth and ch in ",\r\n":
            yield text[start:i]
            start = i + 1
        elif i == start and ch.isspace():
            start += 1
        i += 1
    if depth:
        raise ValueError("Список персонажей. Не хватает закрывающей скобки ).")
    yield text[start:]


def parse_cast(text):
    """Keep the original tags, but sample equivalent spellings only once."""
    if not isinstance(text, str) or len(text) > 16000:
        raise ValueError("Список персонажей. Допустимо до 16 000 знаков.")
    unique = {}
    for entry in cast_entries(text):
        tag = entry.strip()
        if not tag:
            continue
        if "{" in tag or "}" in tag:
            raise ValueError("Список персонажей. Укажите имена через запятую без групп {…}.")
        key = " ".join(tag.replace("_", " ").casefold().split())
        if not key.strip("(), "):
            raise ValueError("Список персонажей. Укажите непустое описание персонажа.")
        unique.setdefault(key, tag)
    if not unique:
        raise ValueError("Список персонажей. Введите имена через запятую.")
    return list(unique.values())


def join_tags(*parts):
    result = []
    for part in parts:
        text = part.strip(" \n\r\t,")
        if text:
            if result:
                result.append("\n" if result[-1].endswith((".", "!", "?")) else ", ")
            result.append(text)
    return "".join(result)


def normalize_quality_prompt(value):
    if not isinstance(value, str) or len(value) > 16000:
        raise ValueError("Проверьте общий базовый промпт. Максимум 16 000 знаков.")
    return value.strip(" \n\r\t,")


def quality_prompt(data):
    # The preference initializes editable fields in new tabs. Older clients may
    # still send an explicit prefix, and existing queued jobs keep their options.
    return normalize_quality_prompt(data.get("quality_prompt", ""))


@lru_cache(maxsize=1)
def clip_tokenizer():
    # Use the local SDXL vocabulary without importing ComfyUI or loading torch.
    from tokenizers import Regex, Tokenizer, models, normalizers, pre_tokenizers
    folder = comfy.HOME / "comfy" / "sd1_tokenizer"
    tokenizer = Tokenizer(models.BPE.from_file(
        str(folder / "vocab.json"), str(folder / "merges.txt"),
        end_of_word_suffix="</w>", unk_token="<|endoftext|>"))
    tokenizer.normalizer = normalizers.Sequence([
        normalizers.NFC(), normalizers.Replace(Regex(r"\s+"), " "), normalizers.Lowercase()])
    words = Regex(r"<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|\p{L}+|\p{N}|[^\s\p{L}\p{N}]+")
    tokenizer.pre_tokenizer = pre_tokenizers.Sequence([
        pre_tokenizers.Split(words, behavior="removed", invert=True),
        pre_tokenizers.ByteLevel(add_prefix_space=False)])
    return tokenizer


def clip_token_count(text):
    # ComfyUI interprets weighting syntax before tokenization. Escaped
    # parentheses in names, however, are literal CLIP input.
    text = text.replace(r"\(", "\x01").replace(r"\)", "\x02")
    text = re.sub(r":\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)\s*(?=\))", "", text)
    text = text.replace("(", " ").replace(")", " ").replace("\x01", "(").replace("\x02", ")")
    try:
        return len(clip_tokenizer().encode(text, add_special_tokens=False).ids)
    except Exception:
        # A missing optional tokenizer must not disable local prompt generation.
        return None


def with_quality(frame, prefix):
    """Keep editable prompts separate from the shared tags frozen in the job."""
    if not prefix:
        return frame
    text = frame["prompt"].strip()
    if text != prefix and not text.startswith(prefix + ","):
        text = join_tags(prefix, text)
    if len(text) > 16000:
        raise ValueError("Промпт вместе с тегами качества превышает 16 000 знаков.")
    result = dict(frame, prompt=text)
    if "first_pass" in frame:
        result["first_pass"] = with_quality(frame["first_pass"], prefix)
    return result


def fill_scene(text, names, looks, repeats=None):
    """Resolve roles after drawing alternatives. Keep unmentioned subjects in the usual prefix."""
    subjects = [join_tags(name, look) for name, look in zip(names, looks)]
    used = set()

    def replace(match):
        i = int(match[1]) - 1
        if i in used:
            return (repeats or names)[i]
        used.add(i)
        return subjects[i]

    # Bound expansion before allocating repeated, potentially long character descriptions.
    if sum(len((repeats or names)[int(m[1])-1]) for m in ROLE.finditer(text)) > 16000:
        raise ValueError("Повторные упоминания персонажей превышают лимит в 16 000 знаков.")
    scene = ROLE.sub(replace, text)
    prefix = [subject for i, subject in enumerate(subjects) if i not in used]
    return join_tags(*prefix, scene)


def parse_guidance(value):
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    try:
        number = float(str(value).strip().replace(",", "."))
        if 0 <= number <= 20:
            return number
    except ValueError:
        pass
    raise ValueError("Укажите для Guidance число от 0 до 20 или оставьте поле пустым.")


def series_loras(data, config, *, draft=False):
    refine = lora_fields(data.get("hires_loras", []))
    if refine:
        config["hires_loras"] = refine
    try:
        randomized = data.get("randomize_loras", False)
        if type(randomized) is not bool:
            raise ValueError("Проверьте переключатель случайного выбора.")
        if randomized:
            config["randomize_loras"] = True
        entries = lora_fields(data.get("global_loras", []), shared=True)
        if entries:
            config["global_loras"] = entries
        if not draft:
            # Keep raw percentages in the project even while randomization is off.
            return adapter_rules(entries, randomized)
    except ValueError as exc:
        raise ValueError(f"Общие LoRA. {exc}") from exc


def adapter_rules(entries, randomized=False):
    rules = {}
    for entry in entries:
        weight = cards.lora_weight(entry)
        chance = 100
        if randomized:
            try:
                chance = float(str(entry.get("chance", 50)).strip().replace(",", "."))
            except ValueError:
                chance = -1
            if not 0 <= chance <= 100:
                raise ValueError(f"Укажите шанс LoRA {entry['id']} от 0 до 100 %.")
        rules[entry["id"]] = dict(entry, weight=weight, chance=chance)
    return rules


def scene_adapters(common, overrides=(), *, style=()):
    # Explicit scene choices are fixed. They retain the original position and inherit blank triggers.
    merged = common.copy()
    for entries in (style, overrides):
        for name, rule in adapter_rules(entries).items():
            merged[name] = {**merged.get(name, {}), **rule}
    possible = [r for r in merged.values() if r["weight"] and r["chance"]]
    if len(possible) > 8:
        raise ValueError(f"С учётом общих LoRA могут одновременно включиться {len(possible)}. Лимит на кадр — 8.")
    return possible


def draw_adapters(rules):
    adapters, triggers = [], []
    for rule in rules:
        if rule["chance"] < 100 and RNG.random() * 100 >= rule["chance"]:
            continue
        adapters.append(dict(id=rule["id"], weight=rule["weight"]))
        triggers.append(rule.get("trigger", ""))
    return adapters, join_tags(*triggers)


def adapter_combinations(rules):
    return 2 ** sum(r["chance"] < 100 for r in rules)


def hires_frame(frame, filename, rules, *, replace=False):
    """Keep the original draw (including chance outcomes) and override only this pass."""
    row = dict(frame, source_file=filename)
    row["first_pass"] = {k: frame[k] for k in ("prompt", "loras") if k in frame}
    if replace:
        row["loras"] = []
    if not rules:
        return row
    active = {l["id"]: l["weight"] for l in row.get("loras", [])}
    tags = {t.strip().casefold() for t in frame["prompt"].split(",")}
    extra = []
    for name, rule in rules.items():
        if not rule["weight"]:
            active.pop(name, None)
            continue
        active[name] = rule["weight"]
        trigger = rule.get("trigger", "").strip(" ,\n\t")
        # Preserve grouped tags and phrases as entered, even if they contain commas.
        if trigger and not all(t.strip().casefold() in tags for t in trigger.split(",")):
            extra.append(trigger)
            tags.update(t.strip().casefold() for t in trigger.split(","))
    if len(active) > 8:
        raise ValueError(f"Кадр {filename} с учётом Upscale получит {len(active)} LoRA. Максимум — 8.")
    row["loras"] = [dict(id=name, weight=weight) for name, weight in active.items()]
    if extra:
        row["prompt"] = join_tags(frame["prompt"], *extra)
        if len(row["prompt"]) > 16000:
            raise ValueError("Сократите слова активации LoRA для Upscale.")
    return row


def scene_fields(scene):
    # Keep draft values as entered. Only enabled scenes are validated for generation.
    result = dict(count=scene["count"], enabled=scene.get("enabled") is not False,
                  prompt=str(scene.get("prompt", "")), negative=str(scene.get("negative", "")))
    if scene.get("cover"):
        result["cover"] = cards.key(scene["cover"], 64)
    name = scene.get("name")
    if isinstance(name, str) and name.strip():
        result["name"] = name.strip()
    value = scene.get("guidance")
    if value is not None and str(value).strip():
        result["guidance"] = str(value).strip()
    entries = lora_fields(scene.get("loras", []))
    if entries:
        result["loras"] = entries
    controls = scene_controls(scene.get("controls", []))
    if controls:
        result["controls"] = controls
        if scene.get("control_fit") is True or scene.get("control_size"):
            result["control_fit"] = True
    return result


def scene_snapshot(raw):
    if not isinstance(raw, dict) or type(raw.get("count")) is not int or raw["count"] not in (1, 2, 3):
        raise ValueError("Проверьте количество персонажей в сцене.")
    return scene_fields(raw)


def card_prefix(data):
    # Keep snapshots in the flat directory scanned by avatar and ControlNet cleanup.
    # Bare hashes belong only to the workspace without a project.
    pid = project_scope(data)
    if pid:
        project = project_path(pid)
        if project.is_symlink() or not project.is_file():
            raise ValueError("Не удалось найти проект.")
    return pid + "." if pid else ""


def reference_snapshot(raw, *, original=None):
    """Only a saved card or frame_recipe may supply the non-editable generation settings."""
    if not isinstance(raw, dict) or not isinstance(raw.get("recipe", {}), dict):
        raise ValueError("Проверьте данные референса.")
    name = cards.field(raw, "name", 160)
    source = cards.key(raw.get("source"), 64)
    fields = raw.get("recipe", {})
    if original is None:  # Reading a saved snapshot.
        original = fields
    recipe = {k: v for k, v in original.items() if k not in ("lab_source", "project_id")}
    values = {**original, **fields}
    for key, limit in (("prompt", 16000), ("negative", 16000), ("checkpoint", 512),
                       ("sampler", 256), ("scheduler", 256)):
        value = cards.field(values, key, limit)
        if value:
            recipe[key] = value
        else:
            recipe.pop(key, None)
    for key, field, limit in (("w", "Ширина", comfy.registry.MAX_SIDE),
                              ("h", "Высота", comfy.registry.MAX_SIDE), ("steps", "Число шагов", 100)):
        value = str(values.get(key, "")).strip()
        if not value:
            recipe.pop(key, None)
        elif not re.fullmatch("[0-9]{1,10}", value) or not 1 <= int(value) <= limit:
            raise ValueError(f"{field} — целое число от 1 до {limit}.")
        else:
            recipe[key] = int(value)
    for key, value in (("seed", first_seed(values)), ("guidance", parse_guidance(values.get("guidance")))):
        if value is None:
            recipe.pop(key, None)
        else:
            recipe[key] = value
    model_changed = recipe.get("checkpoint", "") != original.get("checkpoint", "")
    if model_changed:
        for key in ("architecture", "variant", "text_encoder", "vae", "shift", "prompt_profile",
                    "prompt_auto", "model", "loras", "hires_loras", "replace_loras", "controls",
                    "moss_face", "moss_edit", "krea_face"):
            recipe.pop(key, None)
    if model_changed or recipe.get("prompt", "") != original.get("prompt", "").strip():
        # Keep the final prompt as shown, without rebuilding it from old blocks or adding triggers twice.
        for key in ("prompt_parts", "manual_prompt", "base_prompt", "environment"):
            recipe.pop(key, None)
        if "loras" in recipe:
            recipe["loras"] = [dict(id=lora["id"], weight=lora["weight"]) for lora in lora_fields(recipe["loras"])]
    return dict(name=name, source=source, description=cards.field(raw, "description", 8000),
                notes=cards.field(raw, "notes", 8000), recipe=recipe)


def save_reference(data, previous):
    original = {}
    if previous:
        original = reference_snapshot(json.loads(previous.read_text(encoding="utf-8")))["recipe"]
    elif data.get("picture") is not None:
        picture = data["picture"]
        if not isinstance(picture, dict) or not picture.get("file"):
            raise ValueError("Выберите кадр из галереи.")
        pid = project_scope(data) or ""
        if series_project(series_base(picture.get("series")), {})[0] != pid:
            raise ValueError("Выберите кадр из текущего проекта.")
        original = frame_recipe(dict(series=picture["series"], file=picture["file"], project_id=pid))
    card = reference_snapshot(data.get("card"), original=original)
    recipe = card["recipe"]
    persist_controls([card, *recipe.get("controls", []), *comfy.reference_images(recipe)])
    return card


def snapshot_library(action, data):
    prefix = card_prefix(data)
    directory = safe_directory(ROOT / "_editor" / "cards" / data["kind"])
    references = data["kind"] == "references"
    snapshot = reference_snapshot if references else scene_snapshot
    if action in ("/cards/save", "/cards/update"):
        previous = None
        if action == "/cards/update":
            previous = directory / (prefix + cards.key(data.get("id"), 24) + ".json")
            if not previous.is_file() or previous.is_symlink():
                raise ValueError("Карточка изменилась. Откройте её заново из библиотеки.")
        if references:
            card = save_reference(data, previous)
        else:
            card = scene_snapshot(data.get("card"))
            if not card.get("name"):
                raise ValueError("Укажите название сцены.")
            if card.get("cover") and not cards.avatar_path(ROOT, card["cover"]).is_file():
                raise ValueError("Обложка недоступна. Выберите другую картинку.")
            persist_controls(card.get("controls", []))
        uid = hashlib.sha256(json.dumps(card, sort_keys=True).encode()).hexdigest()[:24]
        destination = directory / (prefix + uid + ".json")
        if destination.is_symlink():
            raise ValueError("Неверный путь к карточке.")
        if previous and previous != destination and destination.exists():
            raise ValueError("Такая карточка уже есть в библиотеке.")
        save_json(destination, card)
        if previous and previous != destination:
            previous.unlink()
            CONTROL_GC.set()
        return dict(id=uid, **card)
    if action == "/cards/list":
        items = []
        paths = (p for p in directory.glob(prefix + "?" * 24 + ".json") if not p.is_symlink() and p.is_file())
        for path in sorted(paths, key=lambda p: p.stat().st_mtime, reverse=True):
            try:
                uid = cards.key(path.stem.removeprefix(prefix), 24)
                card = snapshot(json.loads(path.read_text(encoding="utf-8")))
                items.append(dict(id=uid, **card))
            except (OSError, ValueError):
                continue
        return dict(items=items)
    uid = cards.key(data.get("id"), 24)
    path = directory / (prefix + uid + ".json")
    if path.is_symlink() or not path.is_file():
        raise ValueError("Карточки уже нет в библиотеке.")
    if action == "/cards/delete":
        # Images and maps can still belong to projects or unsaved tabs.
        path.unlink()
        CONTROL_GC.set()
        return dict(id=uid)
    if action == "/cards/load":
        return snapshot(json.loads(path.read_text(encoding="utf-8")))
    raise ValueError("Неизвестная команда библиотеки.")


def card_snapshot(data, draft=False):
    result = cards.snapshot(data)
    if draft:
        # A project may explicitly use a foreign style's text without changing its library binding.
        for item, source in zip(result["artists_cards"], data.get("artists_cards", [])):
            profile = source.get("prompt_for")
            if item.get("loras") and isinstance(profile, str) and profile in comfy.registry.PROMPTS:
                item["prompt_for"] = profile
    if "characters_cards" not in data:
        text = data.get("character_list", "")
        try:
            names = parse_cast(text)
        except ValueError:
            if not draft:
                raise
            # Keep even an unfinished legacy draft editable.
            names = [text] if text.strip(" ,\n\r\t") else []
        result["characters_cards"] = [cards.normalize(dict(name=name)) for name in names]
    return result


def compile_scenes(d):
    deck = card_snapshot(d)
    cast = [c for c in deck["characters_cards"] if c["enabled"]]
    if not cast:
        raise ValueError("Список персонажей. Перетащите хотя бы одного персонажа в блок «Для генерации».")
    scenes = d.get("scenes")
    if not isinstance(scenes, list) or not scenes:
        raise ValueError("Добавьте хотя бы одну сцену.")

    def compile_part(text, label, optional=False, role_count=0):
        if optional and isinstance(text, str) and not text.strip():
            return [], 1
        try:
            if isinstance(text, str) and not join_tags(text):
                raise ValueError("Введите текст промпта.")
            return compile_template(text, role_count=role_count)
        except ValueError as exc:
            raise ValueError(f"{label}. {exc}") from exc

    config = dict(template=d.get("template", ""), negative=d.get("negative", ""),
                  character_list=d.get("character_list") or ", ".join(c["name"] for c in cast),
                  **deck, scenes=[],
                  appearance=d.get("appearance", ""))
    common = series_loras(d, config)
    engine = d.get("engine")
    engine = engine if isinstance(engine, dict) else {}
    profile = d.get("prompt_profile") or engine.get("prompt_profile")
    arch = d.get("architecture") or engine.get("architecture")
    artists = [c for c in deck["artists_cards"] if c["enabled"] and
               (not c.get("family") or profile in cards.STYLE_PROFILES[c["family"]]
                or (c["family"] == "sdxl_all" and arch == "sdxl"))]
    base, base_ways = compile_part(config["template"], "Базовый промпт", optional=True)
    appearance, appearance_ways = compile_part(config["appearance"], "Внешность", optional=True)
    negative, neg_ways = compile_part(config["negative"], "Негативный промпт", optional=True)
    style_adapters = [artist for artist in artists if artist.get("loras")]
    plain_styles = max(1, len(artists)) - len(style_adapters)
    active, combinations = [], 0
    for index, scene in enumerate(scenes, 1):
        label = f"Сцена {index}"
        if not isinstance(scene, dict):
            raise ValueError(f"{label}. Проверьте параметры сцены.")
        size = scene.get("count")
        if type(size) is not int or not 1 <= size <= 3:
            raise ValueError(f"{label}. Укажите от 1 до 3 персонажей.")
        prompt, neg = scene.get("prompt", ""), scene.get("negative", "")
        enabled = scene.get("enabled", True)
        if not isinstance(prompt, str) or not isinstance(neg, str) or not isinstance(enabled, bool):
            raise ValueError(f"{label}. Проверьте параметры сцены.")
        try:
            fields = scene_fields(scene)
            config["scenes"].append(fields)
            if not enabled:
                continue
            variants = control_variants(fields)
            # A frame draws one style. Check each possible merge, never the union of all styles.
            overrides = fields.get("loras", [])
            rules = scene_adapters(common, overrides) if plain_styles else []
            style_ways = adapter_combinations(rules) * plain_styles
            for artist in style_adapters:
                try:
                    merged = scene_adapters(common, overrides, style=artist["loras"])
                except ValueError as exc:
                    raise ValueError(f"Стиль «{artist['name']}». {exc}") from exc
                style_ways += adapter_combinations(merged)
            guidance = parse_guidance(scene.get("guidance"))
        except ValueError as exc:
            raise ValueError(f"{label}. {exc}") from exc
        if size > len(cast):
            raise ValueError(f"{label}. Нужно разных персонажей — {size}, в списке — {len(cast)}. "
                             "Добавьте персонажей в блок «Для генерации» или уменьшите их число в сцене.")
        scene_tree, ways = compile_part(prompt, label, role_count=size)
        neg_tree, neg_count = compile_part(neg, label + " · негативный промпт", optional=True)
        ways *= max(1, len(variants))
        active.append((index, size, scene_tree, neg_tree, guidance, rules, variants))
        combinations += math.perm(len(cast), size) * (appearance_ways ** size) * ways * neg_count * style_ways
    if not active:
        raise ValueError("Перетащите хотя бы одну сцену в блок «Для генерации».")

    environments = sum(c["enabled"] for c in deck["environments_cards"])
    ways = min(combinations * base_ways * neg_ways * max(environments, 1), 1000000001)
    return cast, config, common, base, appearance, negative, active, ways, artists


def prepare_scenes(d, count, preview):
    if not 1 <= count <= 1000:
        raise ValueError("Укажите от 1 до 1000 кадров.")
    cast, config, common, base, appearance, negative, active, ways, artists = compile_scenes(d)
    environments = [c for c in config["environments_cards"] if c["enabled"]]
    scene_maps = {}
    reference_sizes = {}
    models = None
    arch = d.get("architecture", "unknown")
    for index, scene in enumerate(config["scenes"], 1):
        if not scene["enabled"]:
            continue
        for i, card in enumerate(scene.get("controls", [])):
            if not card["enabled"]:
                continue
            if preview:
                scene_maps[index, i] = card
                continue
            try:
                if models is None:
                    models = comfy.control_models(arch)
                scene_maps[index, i] = control_settings([card], models=models, arch=arch)[0]
                if scene.get("control_fit") and card["source"] not in reference_sizes:
                    reference_sizes[card["source"]] = control_reference_size(card["source"])
            except (ValueError, RuntimeError, OSError) as exc:
                kind = "OpenPose" if card["kind"] == "openpose" else "Depth"
                raise ValueError(f"Сцена {index}. Набор {card['group']} · {kind}. {exc}") from exc
    # Preview each scene once when possible, without biasing the real queue.
    use_loras = (bool(common or config.get("hires_loras")) or any(c.get("loras") for c in artists)
                 or any(s.get("loras") and s["enabled"] for s in config["scenes"]))
    examples = RNG.sample(active, count) if preview and len(active) > count else active
    rows = []
    length = neg_length = 0
    for i, seed in enumerate(RNG.sample(range(1, 2147483647), count)):
        choice = examples[i] if preview and i < len(examples) else RNG.choice(active)
        index, size, scene_tree, neg_tree, guidance, rules, variants = choice
        artist = RNG.choice(artists) if artists else None
        if artist and artist.get("loras"):
            rules = scene_adapters(common, config["scenes"][index - 1].get("loras", []), style=artist["loras"])
        adapters, triggers = draw_adapters(rules)
        chosen = RNG.sample(cast, size)
        names = [c["name"] for c in chosen]
        # Reuse the parsed template, never the first character's random choices.
        looks = [draw(appearance) for _ in names]
        scene_text = fill_scene(draw(scene_tree), [c[c["mode"]] for c in chosen], looks,
                                [c["base"] for c in chosen])
        environment = RNG.choice(environments) if environments else None
        scene_prompt = join_tags(scene_text, triggers, environment["full"] if environment else "")
        base_prompt = draw(base)
        if artist:
            base_prompt = join_tags(base_prompt, artist[artist["mode"]])
        prompt = "\n\n".join(part for part in (base_prompt, scene_prompt) if part)
        neg = join_tags(draw(negative), draw(neg_tree))
        length += len(prompt)
        neg_length += len(neg)
        if max(len(prompt), len(neg)) > 16000 or max(length, neg_length) > 4000000:
            raise ValueError(f"Сцена {index}. Сократите промпты или уменьшите число кадров.")
        row = dict(prompt=prompt, seed=seed, scene=index, characters=size, cast=names)
        if environment:
            row["environment"] = environment["name"]
        if variants:
            # Freeze the draw in the queue, including cards used only at Upscale.
            selection = RNG.choice(variants) if len(variants) > 1 else variants[0]
            row["controls"] = [scene_maps[index, j] for j in selection]
            scene = config["scenes"][index - 1]
            row["control_set"] = scene["controls"][selection[0]]["group"]
            if scene.get("control_fit") and not preview:
                row["size"] = reference_sizes[row["controls"][0]["source"]]
        if use_loras:
            row["loras"] = adapters
        if guidance is not None:
            row["guidance"] = guidance
        if appearance:
            row["appearances"] = looks
        if neg:
            row["negative_prompt"] = neg
        rows.append(row)
    return config, rows, ways


def prepare(d, count, preview=False):
    if "scenes" in d or "character_list" in d:
        return prepare_scenes(d, count, preview)
    variants = read_variants(d)
    rows, ways = build_series(variants, count, preview=preview)
    config = dict(template=variants[0]["template"], negative=variants[0]["negative"],
                  variants=variants if "variants" in d else [])
    common = series_loras(d, config)
    if common or config.get("hires_loras"):
        rules = scene_adapters(common)
        ways = min(ways * adapter_combinations(rules), 1000000001)
        total = 0
        for row in rows:
            adapters, triggers = draw_adapters(rules)
            row["loras"] = adapters
            row["prompt"] = join_tags(row["prompt"], triggers)
            total += len(row["prompt"])
            if len(row["prompt"]) > 16000 or total > 4000000:
                raise ValueError("Сократите промпт или слова активации общих LoRA.")
    return config, rows, ways


def series(d, count):
    return prepare(d, count)[1]


def make_plan(template, count):
    return series({"template": template}, count)


def describe(row):
    neg = row.get("negative_prompt")
    return row["prompt"] + ("\nNegative prompt: " + neg if neg else "")




def image_side(value):
    # Studio validates multiples of 16 before the model sees the request.
    if not re.fullmatch(r"[0-9]+", str(value).strip()) or int(value) < 1:
        raise ValueError("Введите ширину и высоту целыми положительными числами.")
    return max(256, (int(value) + 8) // 16 * 16)


def size_pool(data):
    pool = data.get("size_pool")
    if pool is None:
        return {}
    entries = pool.get("formats") if isinstance(pool, dict) else None
    if not isinstance(entries, list) or not 1 <= len(entries) <= 5 or not all(isinstance(e, dict) for e in entries):
        raise ValueError("Укажите до пяти форматов для серии.")
    return {"size_pool": dict(enabled=pool.get("enabled") is True, formats=[
        dict(enabled=e.get("enabled") is True, w=str(e.get("w", "")), h=str(e.get("h", ""))) for e in entries])}


def series_options(data, config, rows):
    config.update(size_pool(data))
    pool = config.get("size_pool", {})
    if not pool.get("enabled"):
        return options(data)
    positions = {}
    for i, entry in enumerate(pool["formats"], 1):
        if not entry["enabled"]:
            continue
        try:
            w, h = image_side(entry["w"]), image_side(entry["h"])
        except ValueError as exc:
            raise ValueError(f"Формат {i}. {exc}") from exc
        size = f"{w}x{h}"
        positions.setdefault(size, i)
    sizes = list(positions)
    if not sizes:
        raise ValueError("Отметьте хотя бы один формат для серии.")
    for row in rows:
        if "size" not in row:
            row["size"] = RNG.choice(sizes)
    # Keep a valid fallback for readers of single-size queues and the fixed-size controls.
    try:
        image_side(data.get("w"))
        image_side(data.get("h"))
    except ValueError:
        w, h = sizes[0].split("x")
        data = dict(data, w=w, h=h)
    opts = options(data)
    for size, i in positions.items():
        try:
            comfy.registry.output_size(opts["architecture"], *map(int, size.split("x")), opts.get("hires"))
        except ValueError as exc:
            raise ValueError(f"Формат {i}. {exc}") from exc
    return opts


def options(d: dict) -> GenerationOptions:
    w, h = image_side(d['w']), image_side(d['h'])
    engine = comfy.settings(d) if d.get("architecture") else comfy.resolve(d)
    opts = dict(size=f"{w}x{h}",steps=28,guidance=5.0,**engine)
    if d.get("steps"):
        opts["steps"] = int(d["steps"])
        if not 1 <= opts["steps"] <= 100:
            raise ValueError("Число шагов должно быть от 1 до 100.")
    guidance = parse_guidance(d.get("guidance"))
    if guidance is not None:
        opts["guidance"] = guidance
    if d.get("enabled") is True:
        scale, denoise = float(d["scale"]), float(d["denoise"])
        if not (1 < scale <= 4 and 0 <= denoise <= 1):
            raise ValueError("Масштаб должен быть больше 1 и не больше 4, denoise от 0 до 1.")
        spec = dict(scale=scale, denoise=denoise)
        if d.get("refine"):
            spec["steps"] = int(d["refine"])
            if not 1 <= spec["steps"] <= 100:
                raise ValueError("Укажите от 1 до 100 шагов второго прохода.")
        method = d.get("upscaler", "")
        if not isinstance(method, str):
            raise ValueError("Выберите апскейлер из списка.")
        if method.strip():
            spec["upscaler"] = comfy.upscale_method(method)
        opts["hires"] = spec
    return opts


def lora_catalog(arch="unknown"):
    items=[dict(id=k,display_name=Path(v).stem,source="local",filename=v) for k,v in comfy.catalog().items()]
    if arch in comfy.registry.PROFILES and arch != "unknown":
        dirs = comfy.model_dirs()
        for item in items:
            try:
                comfy.check_adapter(dirs, "loras", item["filename"], arch)
            except ValueError as exc:
                item["incompatible"] = str(exc)
    return dict(loras=items,online=True,note=f"ComfyUI · установлено {len(items)}",directory="")


def begin_task(kind: JobKind) -> None:
    ASSISTANT.cancel()  # Release GPU memory before launching a generation.
    JOBS.task.clear()
    JOBS.task.update(kind=kind, started=time.monotonic())
    if kind == "generation" and JOBS.last_image:
        JOBS.task.update(result=frame_ref(JOBS.last_image),
                    dimensions=JOBS.series.get("dimensions", ""))


def task_snapshot() -> TaskSnapshot:
    # Called under LOCK. Only expose display data, never the active connection.
    meta = dict(JOBS.task)
    if JOBS.manual_busy():
        meta["busy"] = True
    if meta:
        meta["elapsed"] = int(meta.pop("finished", time.monotonic()) - meta.pop("started"))
        for field in ("source", "result"):
            if field in meta:
                try:
                    gallery_file(meta[field]["series"], meta[field]["file"])
                except (ValueError, OSError):
                    meta.pop(field)
    generation = {k: JOBS.series.get(k) for k in ("busy", "stop", "cancelled", "done", "total", "error", "folder", "stop_at", "project_id")}
    return dict(meta=meta, generation=generation, queue=queue_snapshot())


def owns_live_frame(d):
    tab = JOBS.task.get("job", {}).get("tab")
    return (tab and tab == d.get("tab_id")
            and JOBS.task.get("project_id", "") == d.get("project_id", ""))


def finish_pass(d):
    with LOCK:
        progress = JOBS.live_request
        key = d.get("pass_id")
        if (not progress or not key or key != progress.get("pass_id") or not owns_live_frame(d)
                or JOBS.task.get("cancelled") or JOBS.task.get("kind") == "video"):
            raise ValueError("Этот этап уже завершён или недоступен.")
        if progress.get("finishing") == key:
            return {"ok": True}
        progress["finishing"] = key
    # A slow engine should never block status or cancellation. The pass ID is
    # unique even across two samplers in the same graph.
    try:
        result = comfy.api("/genesect/finish", {"pass_id": key}, timeout=3)
        if not result.get("accepted"):
            raise ValueError("Этот этап уже завершён.")
        return {"ok": True}
    except Exception:
        with LOCK:
            if progress.get("finishing") == key:
                progress.pop("finishing", None)
        raise


def task_status(d: dict | None = None) -> TaskSnapshot:
    with LOCK:
        request = JOBS.live_request
    step = None
    if request:
        # A slow or unsupported progress endpoint must never block pause/stop or fail a job.
        try:
            data = request.copy()
            if data.get("active") and not data.get("target"):
                total = max(0, int(data.get("total_steps", 0)))
                count = min(total, max(0, int(data.get("step", 0))))
                eta = data.get("eta_seconds")
                step = dict(phase=str(data.get("phase") or ""), done=count, total=total,
                            eta=max(1,round(eta)) if isinstance(eta, (int, float)) and 0 < eta < 86400 else None)
                if data.get("region_count"):
                    step.update(region=data["region_index"] + 1, regions=data["region_count"],
                                repairing=data.get("repairing", False))
        except Exception:
            pass
    with LOCK:
        snapshot = task_snapshot()
        if d:
            previous = RESULTS.get((str(d.get("tab_id",""))[:48],d.get("project_id","")), {})
            snapshot["tab_result"] = previous.get("result")
            snapshot["tab_revision"] = previous.get("revision", 0)
            snapshot["tab_clip"] = previous.get("clip")
            snapshot["tab_edit"] = previous.get("last_edit")
        if step and request is JOBS.live_request:
            if d and owns_live_frame(d):
                if data.get("preview"):
                    step["preview"] = data["preview"][0]
                if data.get("pass_id") and not JOBS.task.get("cancelled"):
                    step["pass_id"] = data["pass_id"]
                    step["finishing"] = data.get("finishing") == data["pass_id"]
            snapshot["meta"]["live"] = step
        if request is JOBS.live_request and request and request.get("reconnecting"):
            snapshot["meta"]["backend"]="Восстанавливаю связь с ComfyUI · жду результат"
        return snapshot


def verify_upscale(raw, size):
    # Check chunk boundaries, CRCs and the full zlib stream before publishing a replacement.
    error = ValueError("Повреждённый или неполный PNG. Исходник сохранён.")
    if not raw.startswith(b"\x89PNG\r\n\x1a\n"):
        raise error
    width, height = map(int, size.split("x"))
    offset = 8
    decoder = zlib.decompressobj()
    remaining = None
    while offset + 12 <= len(raw):
        length = int.from_bytes(raw[offset:offset+4], "big")
        end = offset + 8 + length
        kind = raw[offset+4:offset+8]
        if end+4 > len(raw) or zlib.crc32(raw[offset+4:end]) != int.from_bytes(raw[end:end+4], "big"):
            raise error
        data = raw[offset+8:end]
        if offset == 8:
            if kind != b"IHDR" or length != 13:
                raise error
            w, h = int.from_bytes(data[:4],"big"), int.from_bytes(data[4:8],"big")
            channels = {0:1, 2:3, 4:2, 6:4}.get(data[9])
            if (not width < w <= 8192 or not height < h <= 8192 or not channels
                    or data[8] not in (8,16) or data[10:] != bytes(3)):
                raise error
            stride = 1 + w * channels * (data[8] // 8)
            remaining = h * stride
        elif kind == b"IDAT":
            try:
                pixels = decoder.decompress(data, remaining+1)
            except zlib.error as exc:
                raise error from exc
            if len(pixels) > remaining or any(f > 4 for f in pixels[remaining % stride::stride]):
                raise error
            remaining -= len(pixels)
        elif kind == b"IEND":
            if length or end+4 != len(raw) or remaining or not decoder.eof or decoder.unused_data:
                raise error
            return
        elif kind == b"IHDR":
            raise error
        offset = end + 4
    raise error


def original_bytes(path):
    limit = 24 * 1024 * 1024
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    if not raw or len(raw) > limit:
        raise ValueError("Для Upscale нужен непустой файл размером до 24 МиБ.")
    return raw


def saved_latent(source):
    side = sidecar(source, ".latent")
    if side.is_file() and not side.is_symlink():
        return side.read_bytes()
    return None


@dataclass
class RenderedFrame:
    item: FramePlan
    raw: bytes | None
    latent: bytes | None
    finished_steps: dict
    decode_mode: str


def render_frame(target: Path, i: int, item: FramePlan, opts: GenerationOptions, *,
                 source=None, project="", frozen=None, defer=False, pending=None, previous=None) -> RenderedFrame:
    item = with_quality(item, opts.get("quality_prompt"))
    if "size" in item:
        opts = dict(opts, size=item["size"])
    if "controls" in item:
        opts = dict(opts, controls=item["controls"])
    payload = dict(opts)
    if refs := comfy.reference_images(opts):
        with CONTROL_FILES:
            payload["_references"] = {ref["source"]: control_file(ref["source"]).read_bytes()
                                      for ref in refs}
    if opts.get("controls"):
        payload["_maps"] = {c["map"]:control_file(c["map"]).read_bytes() for c in opts["controls"]
                            if (source is None and c["first"]) or c["hires"] and ("upscale" in opts or "hires" in opts)}
    payload.update({k: item[k] for k in ("prompt", "negative_prompt", "seed", "guidance", "loras") if k in item})
    with LOCK:
        JOBS.task.update(project=project, prompt=describe(item), seed=item["seed"], size=opts["size"], frame_number=i+1,
                    series=target.name, spec=opts.get("upscale") or opts.get("hires"), loras=item.get("loras"))
        if JOBS.task["kind"] == "generation":
            JOBS.series["current"] = describe(item)
        if source:
            JOBS.task["source"] = frame_ref(source)
        if JOBS.task.get("cancelled"):
            raise comfy.RenderCancelled()
        progress = {"active":True, "preview_enabled":True, "cancel_event":threading.Event()}
        JOBS.live_request = progress
        JOBS.task["backend"] = "ComfyUI"
    try:
        if pending is not None:
            pending.raw, _ = comfy.render(payload, progress, saved=pending.latent, decode_only=True)
            comfy.check_cancel(progress)
            pending.decode_mode = progress.get("decode_info", "standard")
            return pending
        original = saved = None
        finish_edit = None
        if edit := opts.get("retouch"):
            if edit["tool"] == "outpaint":
                def sample_region(size, pixels, mask, strength):
                    comfy.check_cancel(progress)
                    # Adjacent tiles need independent noise to avoid repeating the same motif.
                    seed = (payload["seed"] + progress["region_index"]) % (1 << 32)
                    region = dict(payload, size="%dx%d" % size, _edit_mask=mask,
                                  seed=seed, retouch=dict(edit, strength=strength))
                    raw, _ = comfy.render(region, progress, original=pixels)
                    comfy.check_cancel(progress)
                    return raw

                raw = retouch.outpaint(edit, control_file, sample_region, progress=progress)
                comfy.check_cancel(progress)
                return RenderedFrame(item, raw, None, progress.get("finished_steps", {}),
                                     progress.get("decode_info", "standard"))
            size = tuple(map(int, opts["size"].split("x")))
            original, mask, finish_edit = retouch.prepare(edit, size, control_file)
            if mask:
                payload["_edit_mask"] = mask
        elif "upscale" in opts:
            if frozen is not None:
                original, saved = frozen
            elif item.get("first_pass"):
                base = {k:v for k,v in payload.items() if k not in ("upscale","loras")}
                base.update(item["first_pass"])
                with LOCK:
                    JOBS.task.update(prompt=describe(base),loras=base.get("loras"),pass_number=1)
                method = opts["upscale"].get("upscaler") or "latent"
                original,saved = comfy.render(base,progress,latent_only=method.startswith("latent"))
                comfy.check_cancel(progress)
                with LOCK:
                    JOBS.task.update(prompt=describe(item),loras=item.get("loras"),pass_number=2)
            if original is None and saved is None:
                raise ValueError("Нет исходника для Upscale.")
        if defer:
            raw,latent = comfy.render(payload,progress,latent_only=True)
        elif previous is not None:
            raw,latent = comfy.render(payload,progress,previous=previous.latent)
            previous.raw = progress.pop("previous_png", None)
        else:
            raw,latent = comfy.render(payload,progress,original=original,saved=saved)
        comfy.check_cancel(progress)
        if "upscale" in opts or "hires" in opts:
            verify_upscale(raw,opts["size"])
        if finish_edit:
            raw = finish_edit(raw)
            latent = None
        return RenderedFrame(item, raw, latent, progress.get("finished_steps", {}), progress.get("decode_info", "standard"))
    finally:
        with LOCK:
            if progress.get("prompt_id"):
                JOBS.last_prompt_id = progress["prompt_id"]
            JOBS.live_request = None


def publish_frame(target, i, frame, source):
    item, raw, latent = frame.item, frame.raw, frame.latent
    if not raw:
        raise RuntimeError("Нет декодированного кадра.")
    path = image_directory(target.name, create=True) / f"{target.name}_{i+1:04d}_{item['seed']}.png"
    if frame.finished_steps:
        # Preserve the planned schedule for repeats and the other frames.
        queue = series_queue(target.name)
        queue["images"][i]["finished_steps"] = frame.finished_steps
        save_json(series_file(target, "queue.json"), queue)
    if latent is not None:
        atomic_write(sidecar(path, ".latent"),latent)
    atomic_write(sidecar(path, ".txt"), describe(item).encode("utf-8"))
    if source is not None:
        # A failed disk write must never make this entry count as a finished Upscale.
        with LOCK:
            atomic_write(path, raw, verify=True)
        return path, raw
    atomic_write(path, raw)
    return path, raw


def pair_compatible(opts, a, b):
    # Only plain SD series. Do not mix resolutions, adapters, references or passes.
    return (opts.get("architecture") in ("sdxl", "sd15") and opts.get("checkpoint")
            and not any(opts.get(k) for k in ("controls", "moss_edit", "moss_face", "krea_face", "hires", "upscale"))
            and not any(row.get("controls") or row.get("first_pass") for row in (a, b))
            and a.get("size", opts["size"]) == b.get("size", opts["size"])
            and a.get("loras", []) == b.get("loras", []))


def render_frames(target, plan, opts, state, stop_at, project, *, source=None, frozen=None):
    """Keep at most one latent pending. Both samplers still run at batch size one."""
    i = state["done"]
    pair_size = None

    def render(index, **kwargs):
        return render_frame(target, index, plan[index], opts, project=project,
                            source=source, frozen=frozen, **kwargs)

    while i < stop_at:
        with LOCK:
            if state.get("stop"):
                return
        size = plan[i].get("size", opts["size"])
        defer = (pair_size == size and i + 1 < stop_at and source is None
                 and JOBS.task["kind"] in ("generation", "manual")
                 and pair_compatible(opts, plan[i], plan[i+1]))
        first = render(i, defer=defer)
        second = None
        if defer:
            with LOCK:
                advance = not state.get("stop") and not first.finished_steps
            if advance:
                try:
                    second = render(i+1, previous=first)
                except comfy.RenderCancelled:
                    raise
                except Exception:
                    # Preserve a completed first sample if the following one failed.
                    first = render(i, pending=first)
                    yield i, publish_frame(target, i, first, source)
                    raise
            if first.raw is None:
                first = render(i, pending=first)
        pair_size = size if (second or first).decode_mode == "pair" else None
        yield i, publish_frame(target, i, first, source)
        i += 1
        if second is not None:
            yield i, publish_frame(target, i, second, source)
            i += 1


def record_result(path: Path, raw: bytes) -> None:
    # Publish the thumbnail and its completed-frame count in the same critical section.
    JOBS.task["result"] = ref = frame_ref(path)
    owner = JOBS.task.get("job", {}).get("tab")
    if owner:
        # Keep references in completion order, including resumed series and queued upscales.
        tab = RESULTS.setdefault((owner, JOBS.task["project_id"]), {})
        history = tab.setdefault("history", {})
        history[ref["series"], ref["file"]] = True
        tab["revision"] = tab.get("revision", 0) + 1
        save_tab_results(owner, JOBS.task["project_id"], tab, frame=(ref["series"], ref["file"]))
    JOBS.task["dimensions"] = (f'{int.from_bytes(raw[16:20],"big")} × {int.from_bytes(raw[20:24],"big")}'
                          if path.suffix == ".png" and len(raw) >= 24 else "")


def run(stop_at):
    try:
        for i, (path, raw) in render_frames(JOBS.folder, JOBS.plan, JOBS.series["options"], JOBS.series,
                                             stop_at, JOBS.series.get("project_name", "")):
            with LOCK:
                JOBS.last_image = path
                record_result(path, raw)
                JOBS.series.update(done=i+1, last=path.name, dimensions=JOBS.task["dimensions"])
    except comfy.RenderCancelled:
        pass
    except Exception as exc:
        diagnostics.report("render", exc, JOBS.task.get("job", {}).get("id", ""))
        with LOCK:
            JOBS.series["error"] = str(exc)[:900] or "Сбой запроса."
    finally:
        with LOCK:
            JOBS.series.update(busy=False, stop=False, current="", stop_at=None)
            if JOBS.series.get("cancelled"):
                del JOBS.plan[JOBS.series["done"]:]
            CONTROL_GC.set()
            release = finish_task()
        if release:
            comfy.release_cache(release)


def frame_number(value, label):
    if not re.fullmatch(r"[0-9]{1,4}", str(value)) or not 1 <= int(value) <= 1000:
        raise ValueError(f"{label}. Введите целое число от 1 до 1000.")
    return int(value)


PROJECT_FIELDS = ("template", "negative", "appearance", "character_list",
                  "w", "h", "count", "seed", "batchOverride", "model", "steps", "guidance", "scale",
                  "denoise", "refine", "upscaler", "port")


def project_form(raw):
    # Persist editable drafts, including incomplete and disabled scenes. Never store credentials.
    result = {field: str(raw.get(field, "")) for field in PROJECT_FIELDS}
    result.update(card_snapshot(raw, draft=True))
    result.update(size_pool(raw))
    if isinstance(raw.get("engine"), dict):
        result["engine"] = comfy.settings(raw["engine"])
    result["batchMode"] = raw.get("batchMode") or ("hires" if raw.get("enabled") is True else "base")
    if result["batchMode"] not in ("base", "hires", "upscale"):
        raise ValueError("Выберите режим обработки кадра.")
    result["enabled"] = result["batchMode"] == "hires"
    result["batchReplace"] = raw.get("batchReplace") is True
    series_loras(raw, result, draft=True)
    scenes = raw.get("scenes")
    if not isinstance(scenes, list):
        raise ValueError("Проверьте список сцен проекта.")
    result["scenes"] = [scene_snapshot(scene) for scene in scenes]
    return result


def remove_project_results(pid):
    session_path(pid).unlink(missing_ok=True)
    for pattern in (".*.json", ".*.jsonl"):
        for result in result_folder().glob(pid + pattern):
            result.unlink()
    for key in list(RESULTS):
        if key[1] == pid:
            del RESULTS[key]


def project_store():
    return storage.ProjectStore(ROOT, project_form, persist_controls, CONTROL_GC.set, remove_project_results)


def project_path(pid):
    return project_store().path(pid)


def project_data(pid):
    return project_store().data(pid)


def read_project(pid):
    return project_store().read(pid)


def project_command(action, d):
    if action == "/project/delete":
        pid = d.get("id", "")
        if any(j["info"]["project_id"] == pid for j in JOBS.waiting) or (
                unfinished() and JOBS.series.get("project_id")==pid) or (task_running() and JOBS.task.get("project_id")==pid):
            raise ValueError("Сначала завершите задания этого проекта.")
    return project_store().command(action, d)


SERIES_DIR = re.compile(r"\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d_[a-f0-9]{4}")
IMAGE_FILE = re.compile(r"(\d{4})_(\d{1,10})\.(png|jpg|webp)")


# Logical frame keys remain (series, filename), including for imported projects.
# New storage uses a flat prefix instead of a subdirectory per series.
FLAT_IMAGE = re.compile(f"({SERIES_DIR.pattern})_({IMAGE_FILE.pattern})")


def safe_directory(path, create=False):
    if path.resolve() != ROOT.resolve() / path.relative_to(ROOT) or path.is_symlink():
        raise ValueError("Недопустимый путь к папке результатов.")
    if create:
        path.mkdir(parents=True, exist_ok=True)
    return path


def series_base(name):
    if not isinstance(name, str) or not SERIES_DIR.fullmatch(name):
        raise ValueError("Неизвестная серия.")
    legacy = ROOT / name
    if legacy.is_dir():
        return safe_directory(legacy)
    return safe_directory(ROOT / "_editor" / "series") / name


def series_file(base, filename):
    return base / filename if base.parent == ROOT else base.with_suffix("." + filename)


def project_directory(pid, name):
    """Choose one stable Windows-safe folder, even after a project is renamed."""
    images = safe_directory(ROOT / "Images", True)
    mapping = safe_directory(ROOT / "_editor", True) / "image-folders.json"
    if mapping.is_symlink():
        raise ValueError("Недопустимый путь к списку папок.")
    folders = json.loads(mapping.read_text(encoding="utf-8")) if mapping.exists() else {}
    if pid not in folders:
        title = re.sub(r'[<>:"/\\|?*\x00-\x1f]', '_', name).strip(" .")[:60].rstrip(" .") or "Проект"
        if re.fullmatch(r"(?i)(?:con|nul|prn|aux|com[1-9]|lpt[1-9])(?:\..*)?", title):
            title = "_" + title
        if not pid:
            title = "Без проекта"
        if (pid and title.casefold() == "без проекта") or title.casefold() in {v.casefold() for v in folders.values()} or (images / title).exists():
            title += "-" + (pid or "default")
        folders[pid] = title
        save_json(mapping, folders)
    return named_directory(folders[pid], True)


def named_directory(name, create=False):
    if not isinstance(name, str) or not name.strip(" .") or re.search(r'[<>:"/\\|?*\x00-\x1f]', name):
        raise ValueError("Недопустимое имя папки проекта.")
    return safe_directory(ROOT / "Images" / name, create)


def image_directory(series, trash=False, create=False):
    base = series_base(series)
    if base.parent == ROOT:
        return safe_directory(base / "_trash", create) if trash else base
    if trash:
        return safe_directory(ROOT / "_trash", create)
    marker = series_file(base, "project.json")
    if marker.is_symlink() or not marker.is_file() or marker.stat().st_size > 50000:
        raise ValueError("Не найдена папка проекта.")
    return named_directory(json.loads(marker.read_text(encoding="utf-8")).get("directory"), create)


def frame_ref(path: Path) -> FrameRef:
    match = FLAT_IMAGE.fullmatch(path.name)
    if match:
        return dict(series=match[1], file=match[2])
    return dict(series=path.parent.name, file=path.name)


def sidecar(path, suffix):
    if FLAT_IMAGE.fullmatch(path.name):
        return safe_directory(ROOT / "_editor" / "frames") / path.with_suffix(suffix).name
    return path.with_suffix(suffix)


def gallery_file(series, filename, trash=False):
    if not isinstance(filename, str) or not IMAGE_FILE.fullmatch(filename):
        raise ValueError("Недопустимое имя файла.")
    parent = image_directory(series, trash)
    path = parent / (filename if series_base(series).parent == ROOT else series + "_" + filename)
    if not path.is_file() or path.is_symlink() or path.resolve().parent != parent.resolve():
        raise ValueError("Изображение не найдено.")
    return path


def frame_names(parent, filename):
    path = series_file(parent, filename)
    if path.is_symlink():
        raise ValueError("Недопустимый файл списка кадров.")
    if not path.exists():
        return set()
    data = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(data, list):
        raise ValueError("Не удалось прочитать список кадров.")
    return {f for f in data if isinstance(f, str) and IMAGE_FILE.fullmatch(f)}


def update_tab_frame(series, filename, action):
    key = (series, filename)
    for (owner, pid), tab in RESULTS.items():
        history = tab.get("history")
        if not history or key not in history:
            continue
        if action == "/picture/erase":
            del history[key]
        else:
            # Preserve the frame's position when it returns from the trash.
            history[key] = action == "/picture/restore"
        tab["revision"] += 1
        save_tab_results(owner, pid, tab)


def picture_action(action, d):
    series, filename = d["series"], d["file"]
    in_trash = action in ("/picture/restore", "/picture/erase")
    image = gallery_file(series, filename, in_trash)
    if action == "/picture/trash" and ((series, filename) in JOBS.active_sources or any(
            source_reference(j.get("data",{})) == dict(series=series,file=filename) for j in JOBS.waiting)):
        raise ValueError("Этот кадр в очереди Upscale. Дождитесь обработки или остановите очередь.")
    parent = series_base(series)
    if "project_id" in d and series_project(parent, {})[0] != project_scope(d):
        raise ValueError("Кадр относится к другому проекту. Обновите список.")
    if action == "/picture/favorite":
        favorites = frame_names(parent, "favorites.json")
        if type(d.get("favorite")) is not bool:
            raise ValueError("Не указано состояние избранного.")
        if d["favorite"]:
            favorites.add(filename)
        else:
            favorites.discard(filename)
        save_json(series_file(parent, "favorites.json"), sorted(favorites))
        return {"favorite": filename in favorites}

    note = sidecar(image, ".txt")
    if note.is_symlink() or (note.exists() and not note.is_file()):
        raise ValueError("Файл промпта недоступен. Изображение оставлено на месте.")
    if action == "/picture/erase":
        if d.get("confirm") != filename:
            raise ValueError("Подтвердите удаление файла из корзины.")
        favorites = frame_names(parent, "favorites.json")
        if filename in favorites:
            save_json(series_file(parent, "favorites.json"), sorted(favorites - {filename}))
        image.unlink()
        note.unlink(missing_ok=True)
        latent = sidecar(image, ".latent")
        (parent / latent.name if parent.parent == ROOT else latent).unlink(missing_ok=True)
        update_tab_frame(series, filename, action)
        CONTROL_GC.set()
        return {}

    destination = image_directory(series, not in_trash, create=True)
    target = destination / image.name
    target_note = destination / note.name if parent.parent == ROOT else note
    if target.exists() or target.is_symlink() or (note != target_note and (target_note.exists() or target_note.is_symlink())):
        raise ValueError("В папке уже есть файл с таким именем. Перезапись отменена.")
    moved_note = note != target_note and note.exists()
    if moved_note:
        note.rename(target_note)
    try:
        image.rename(target)
    except OSError:
        if moved_note:
            target_note.rename(note)
        raise
    update_tab_frame(series, filename, action)
    CONTROL_GC.set()
    if JOBS.last_image == image:
        JOBS.last_image = None
        JOBS.series.update(last="", dimensions="")
    elif in_trash and parent == JOBS.folder and JOBS.series["done"] and JOBS.plan:
        n = JOBS.series["done"]
        if Path(filename).stem == f"{n:04d}_{JOBS.plan[n-1]['seed']}":
            JOBS.last_image = target
            JOBS.series["last"] = target.name
    return {}


def project_scope(data):
    # Older local clients omit this field. The editor always supplies the active ID,
    # including the empty string for unassigned pictures.
    if "project_id" not in data:
        return None
    pid = data["project_id"]
    if pid != "":
        project_path(pid)
    return pid


def series_project(parent, labels, scoped=True):
    marker = series_file(parent, "project.json")
    if not marker.is_file() or marker.is_symlink():
        return "", ""
    try:
        meta = json.loads(marker.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return "", ""
    return project_label(meta, labels, scoped)


def project_label(meta, labels, scoped):
    if not isinstance(meta, dict):
        return "", ""
    label = str(meta.get("name", ""))[:100]
    pid = meta.get("id", "")
    if not isinstance(pid, str) or not re.fullmatch("[0-9a-f]{24}", pid):
        return "", label
    if pid not in labels:
        try:
            labels[pid] = read_project(pid)["name"] if project_path(pid).is_file() else None
        except (ValueError, TypeError, KeyError, OSError, AttributeError):
            labels[pid] = label
    if labels[pid] is None:
        # Keep original metadata on disk. Orphans are reachable under "Без проекта".
        return ("", "") if scoped else (pid, label)
    return pid, labels[pid]


def png_created_at(path):
    # Cache only the timestamp, not the prompt or the decoded image.
    try:
        with Image.open(path, formats=("PNG",)) as image:
            data = image.info.get("unsloth")
            if isinstance(data, str) and len(data) <= 500000:
                stamp = json.loads(data).get("created_at")
                if type(stamp) in (float, int) and 0 < stamp < 253402300800:
                    return stamp
    except (OSError, ValueError, AttributeError, RecursionError, SyntaxError, Image.DecompressionBombError):
        pass
    return None


def frame_created_at(path, stat):
    try:
        if path.suffix == ".png":
            stamp = png_created_at(path)
            if stamp is not None:
                return stamp
        # Windows assigns a new birth time to copied files. Keep the original
        # write time in that case, and the birth time for an edited original.
        return min(getattr(stat, "st_birthtime", stat.st_mtime), stat.st_mtime)
    except OSError:
        return None


def gallery_groups(trash, project_id=None, index=None, projects=None):
    """Discover both layouts without resolving the same directory for each series."""
    images = safe_directory(ROOT / "Images")
    series = safe_directory(ROOT / "_editor" / "series")
    legacy = {d.name: d for d in ROOT.iterdir() if SERIES_DIR.fullmatch(d.name) and d.is_dir()}
    if trash:
        directories = [safe_directory(ROOT / "_trash")]
    else:
        directories = list(images.iterdir()) if images.is_dir() else []
    markers = {name: stat for name, stat in gallery.files(series)
               if name.endswith((".project.json", ".favorites.json"))}
    if project_id and not trash:
        # Read the small series markers first. Older projects can own multiple folders.
        wanted = set()
        for filename in markers:
            if not filename.endswith(".project.json"):
                continue
            name = filename.removesuffix(".project.json")
            if not SERIES_DIR.fullmatch(name):
                continue
            meta = indexed_metadata(index, series / name, markers, "project.json", gallery_marker, {})
            if meta.get("id") == project_id and isinstance(meta.get("directory"), str):
                wanted.add(meta["directory"])
                projects[name] = meta
        directories = [folder for folder in directories if folder.name in wanted]
    for directory in directories:
        if not directory.is_dir() or directory.is_symlink() or directory.resolve() != ROOT.resolve() / directory.relative_to(ROOT):
            continue
        groups = {}
        for filename, stat in gallery.files(directory):
            match = FLAT_IMAGE.fullmatch(filename)
            if match and match[1] not in legacy and (not project_id or trash or match[1] in projects):
                groups.setdefault(match[1], {})[match[2]] = stat
        for name, files in groups.items():
            yield series / name, directory, files, markers
    for name, base in legacy.items():
        try:
            directory = image_directory(name, trash)
        except (ValueError, OSError):
            continue
        files = {f: stat for f, stat in gallery.files(directory) if IMAGE_FILE.fullmatch(f)}
        if files:
            yield base, directory, files, None


def indexed_metadata(index, base, markers, filename, load, default):
    path = series_file(base, filename)
    if markers is None:
        if path.is_symlink() or not path.is_file():
            return default
        stat = path.stat()
    else:
        stat = markers.get(path.name)
        if stat is None or (filename == "project.json" and stat.st_size > 50000):
            return default
    return index.read(base.name + "/" + filename, gallery.stamp(stat), lambda: load(path), type(default))


def gallery_marker(path):
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {k: data.get(k, "") for k in ("id", "name", "directory")}
    except (ValueError, OSError):
        pass
    return {}


def gallery_index(trash=False, project_id=None, *, include_dates=False):
    if not ROOT.is_dir():
        return []
    # Destructive operations always read the live metadata, never the display index.
    cache = safe_directory(ROOT / "_editor") / "gallery-v1.sqlite3" if include_dates else None
    index = gallery.GalleryIndex(cache, trash, project_id)
    result, labels, projects = [], {}, {}
    for base, directory, files, markers in gallery_groups(trash, project_id, index, projects):
        name = base.name
        prefix = "" if markers is None else name + "_"
        try:
            meta = projects.get(name) or indexed_metadata(index, base, markers, "project.json", gallery_marker, {})
            if prefix and not trash and meta.get("directory") != directory.name:
                continue
            pid, label = project_label(meta, labels, project_id is not None)
            if project_id is not None and pid != project_id:
                index.retain(name + "/favorites.json")
                for filename in files:
                    index.retain(name + "/" + filename)
                continue
            try:
                favorites = indexed_metadata(index, base, markers, "favorites.json",
                                              lambda _: sorted(frame_names(base, "favorites.json")), [])
            except (ValueError, OSError):
                favorites = []
            group = dict(series=name, files=sorted(files, reverse=True), project=label,
                         project_id=pid, favorites=sorted(f for f in favorites if isinstance(f, str) and f in files))
            if include_dates:
                created = {}
                for filename, stat in files.items():
                    path = directory / (prefix + filename)
                    created[filename] = index.read(name + "/" + filename, gallery.stamp(stat),
                                                   lambda: frame_created_at(path, stat), (float, int))
                group["created"] = created
                group["files"].sort(key=lambda f: created[f] or 0, reverse=True)
            result.append(group)
        except (ValueError, OSError):
            continue
    index.flush()
    result.sort(key=lambda g: g["series"], reverse=True)
    if include_dates:
        result.sort(key=lambda g: g["created"][g["files"][0]] or 0, reverse=True)
    return result


def trash_action(action, data):
    # Refuse stale clients that requested only a subset of the unified trash.
    if data.get("scope") not in (None, "all"):
        raise ValueError("Корзина теперь общая. Обновите страницу.")
    pid = project_scope(data)
    items = [(g["series"], name) for g in gallery_index(True, pid) for name in g["files"]]
    token = hashlib.sha256(json.dumps([pid, items]).encode()).hexdigest()
    if action == "/trash/summary":
        return dict(count=len(items), token=token)
    if data.get("confirm") != token:
        raise ValueError("Содержимое корзины изменилось. Проверьте список и повторите очистку.")
    failed = 0
    for series, name in items:
        try:
            picture_action("/picture/erase", dict(series=series, file=name, confirm=name))
        except (OSError, ValueError):
            failed += 1
    return dict(removed=len(items) - failed, failed=failed)


def series_queue(name):
    source = series_file(series_base(name), "queue.json")
    if not source.is_file() or source.is_symlink() or source.stat().st_size > 64000000:
        raise ValueError("Файл очереди недоступен.")
    queue = json.loads(source.read_text(encoding="utf-8"))
    if not isinstance(queue, dict) or not isinstance(queue.get("images"), list) or not isinstance(queue.get("options"), dict):
        raise ValueError("Неверный формат очереди.")
    return queue


def draft_from_series(name):
    queue = series_queue(name)
    if not queue.get("scenes") or not (queue.get("character_list") or queue.get("characters_cards")):
        raise ValueError("Серия создана до добавления сцен. Откройте нужный кадр и скопируйте его промпт.")
    opts = queue["options"]
    width, height = opts["size"].split("x")
    hires = opts.get("upscale") or opts.get("hires") or {}
    form = {k: queue[k] for k in ("template", "scenes", "global_loras", "randomize_loras", "hires_loras", "character_list",
                                  "negative", "appearance", "size_pool", "characters_cards", "artists_cards",
                                  "environments_cards") if k in queue}
    if opts.get("backend") == "comfy" and opts.get("checkpoint"):
        form["engine"] = comfy.settings(opts)
    form.update(w=width, h=height, count=len(queue["images"]), seed=queue.get("seed", ""),
                batchMode="upscale" if "upscale" in opts else "hires" if hires else "base",
                batchReplace=queue.get("replace_loras", False), batchOverride=queue.get("refine_prompt", ""),
                scale=hires.get("scale", 1.5), denoise=hires.get("denoise", 0.32),
                refine=hires.get("steps", ""), upscaler=hires.get("upscaler", ""))
    for key in ("model", "steps", "guidance"):
        form[key] = opts.get(key, "")
    return project_form(form)


def new_series(pid, project):
    directory = project_directory(pid, project)
    while True:
        name = datetime.datetime.now().strftime("%Y-%m-%d_%H-%M-%S_") + secrets.token_hex(2)
        base = series_base(name)
        marker = series_file(base, "project.json")
        if base.parent != ROOT and not marker.exists() and not series_file(base, "queue.json").exists():
            save_json(marker, dict(id=pid, name=project, directory=directory.name))
            return base


def saved_frame(queue, filename):
    match = IMAGE_FILE.fullmatch(filename)
    index = int(match[1]) - 1
    if 0 <= index < len(queue["images"]):
        row = queue["images"][index]
        if (isinstance(row, dict) and type(row.get("seed")) is int and row["seed"] == int(match[2])
                and isinstance(row.get("prompt"), str) and row["prompt"].strip()):
            return row
    return None


def picture_text(path):
    note = sidecar(path, ".txt")
    if note.is_file() and not note.is_symlink() and note.stat().st_size <= 500000:
        return note.read_text(encoding="utf-8", errors="replace")
    return ""


def recorded_loras(frame):
    # Missing means that the request left adapter selection to the model.
    # An explicit [] disables adapters. Never substitute today's project settings.
    if not isinstance(frame, dict) or "loras" not in frame:
        return None
    try:
        rules = adapter_rules(lora_fields(frame["loras"]))
    except ValueError:
        return None
    return [dict(id=name, weight=entry["weight"]) for name, entry in rules.items() if entry["weight"]]


def recorded_settings(queue, frame):
    """Only expose generation parameters from the saved job, never live preferences."""
    opts = queue["options"]
    def fields(data, keys):
        return {key: data[key] for key in keys if type(data.get(key)) in (str, int, float, bool)}

    params = fields(opts, ("checkpoint", "architecture", "variant", "text_encoder", "vae", "shift", "prompt_profile", "model", "sampler", "scheduler", "size", "steps", "guidance"))
    params.update(fields(frame, ("seed", "size", "guidance", "environment", "control_set")))
    if opts.get("retouch"):
        params["mode"] = "Редактор · " + opts["retouch"]["tool"]
    elif queue.get("lab"):
        params["mode"] = "Тест LoRA"
    elif queue.get("upscale_source") or queue.get("source_series"):
        params["mode"] = "Upscale"
    elif queue.get("manual"):
        params["mode"] = "Обычная генерация"
    elif "scene" in frame:
        params["mode"] = "Рандомайзер"
    scenes, index = queue.get("scenes"), frame.get("scene")
    if isinstance(scenes, list) and type(index) is int and 1 <= index <= len(scenes):
        scene = scenes[index - 1]
        if isinstance(scene, dict) and isinstance(scene.get("name"), str):
            params["scene"] = scene["name"]
    if isinstance(frame.get("cast"), list):
        params["cast"] = ", ".join(name for name in frame["cast"] if isinstance(name, str))
    spec = opts.get("upscale") or opts.get("hires")
    if isinstance(spec, dict):
        upscale = fields(spec, ("scale", "steps", "denoise", "upscaler"))
        if opts.get("backend") == "comfy":
            method = upscale.get("upscaler") or "latent"
            upscale["upscaler"] = comfy.METHODS.get(method, str(method).removeprefix("model:"))
            if upscale.get("denoise"):
                upscale.setdefault("steps", 15)
        if upscale.get("denoise") == 0:
            upscale.pop("steps", None)
        params["upscale"] = upscale
    finished = frame.get("finished_steps")
    if isinstance(finished, dict):
        for stage, settings in (("sample", params), ("refine", params.get("upscale", {}))):
            if type(finished.get(stage)) is int and "steps" in settings:
                settings["finished_steps"] = finished[stage]
    controls = frame.get("controls", opts.get("controls"))
    if isinstance(controls, list):
        params["controls"] = [fields(c, ("kind", "model", "strength", "start", "end", "first", "hires", "detector"))
                              for c in controls if isinstance(c, dict)]
    for key in ("krea_face", "moss_face"):
        if isinstance(opts.get(key), dict):
            params[key] = fields(opts[key], ("adapter", "weight", "ref_boost"))
    return params


def gallery_details(data):
    path = gallery_file(data["series"], data["file"], data.get("trash") is True)
    result = dict(prompt=picture_text(path))
    try:
        queue = series_queue(data["series"])
        frame = saved_frame(queue, data["file"])
    except (ValueError, OSError):
        return result
    if frame is None:
        return result
    opts = queue["options"]
    result["settings"] = recorded_settings(queue, frame)
    if not result["prompt"]:
        result["prompt"] = describe(with_quality(frame, opts.get("quality_prompt")))
    first = frame
    if "upscale" in opts:
        # The final frame already includes inherited, overridden and added adapters.
        result["hires_loras"] = recorded_loras(frame)
        first = frame.get("first_pass")
        ref = source_reference(queue)
        if not isinstance(ref, dict):
            ref = {}
        filename = ref.get("file", frame.get("source_file"))
        series = ref.get("series", queue.get("source_series"))
        if series and isinstance(filename, str) and IMAGE_FILE.fullmatch(filename):
            # The input came from a different job. Its sampler and step count may differ.
            result["settings"].pop("steps", None)
            try:
                source = series_queue(series)
                original = saved_frame(source, filename)
                if original:
                    result["source_settings"] = recorded_settings(source, original)
                    if original["prompt"] != frame["prompt"]:
                        result["first_prompt"] = with_quality(original, source["options"].get("quality_prompt"))["prompt"]
                    first = first or original
            except (ValueError, OSError):
                pass
        elif isinstance(first, dict) and isinstance(first.get("prompt"), str) and first["prompt"] != frame["prompt"]:
            result["first_prompt"] = with_quality(first, opts.get("quality_prompt"))["prompt"]
    elif isinstance(opts.get("hires"), dict):
        # Built-in Upscale runs both passes with the same adapters, except resize-only.
        result["hires_loras"] = [] if opts["hires"].get("denoise") == 0 else recorded_loras(frame)
    result["first_loras"] = recorded_loras(first)
    sources = []
    for group in (frame.get("controls",opts.get("controls")), first.get("controls") if isinstance(first,dict) else None):
        for c in group or []:
            if (isinstance(c,dict) and isinstance(c.get("source"),str)
                    and re.fullmatch("[a-f0-9]{64}",c["source"]) and c["source"]!=c.get("map")
                    and c["source"] not in sources):
                sources.append(c["source"])
    if sources:
        result["references"] = sources
    return result


TAB_ID = storage.TAB_ID


def session_path(pid):
    if pid != "":
        project_path(pid)
    return safe_directory(ROOT / "_editor" / "sessions") / ((pid or "default") + ".json")


def result_folder():
    return safe_directory(ROOT / "_editor" / "tab-results")


def video_inputs():
    return safe_directory(ROOT / "_editor" / "sessions" / "images")


def video_image_type(raw):
    if raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if raw.startswith(b"RIFF") and raw[8:12] == b"WEBP":
        return "image/webp"
    raise ValueError("Выберите PNG, JPEG или WebP.")


def clean_video_inputs():
    with LOCK:
        folder = video_inputs()
        if not folder.exists():
            return
        used = set()
        for path in folder.parent.glob("*.json"):
            if path.is_symlink():
                return
            for entry in json.loads(path.read_text(encoding="utf-8"))["tabs"]:
                still = entry["draft"].get("video", {}).get("still")
                if still:
                    used.add(still["key"])
        for path in folder.iterdir():
            if (not path.is_symlink() and path.is_file() and re.fullmatch("[a-f0-9]{64}", path.name)
                    and path.name not in used and path.stat().st_mtime < time.time() - CONTROL_GRACE):
                path.unlink()


def result_path(owner, pid):
    if pid != "":
        project_path(pid)
    if not TAB_ID.fullmatch(owner):
        raise ValueError("Неверный идентификатор вкладки.")
    return result_folder() / f"{pid or 'default'}.{owner}.json"


def save_tab_results(owner, pid, tab, *, frame=None, finished=False):
    # Jobs can finish while the editor is closed or showing a different project.
    # Keep their ordered references independent of the UI's draft writes.
    if not TAB_ID.fullmatch(owner):
        return
    try:
        path = result_path(owner, pid)
        if tab.get("_pending_restore"):
            # Never replace an unreadable snapshot with just the frames from this session.
            merge_saved_results(path, pid, tab)
            frame, finished = None, False
        storage.save_history(path, tab, atomic_write, frame=frame, finished=finished)
        tab.pop("save_error", None)
    except (OSError, ValueError, TypeError, RecursionError) as exc:
        # A failed history write must never interrupt a running series.
        diagnostics.report("save-history", exc)
        tab["save_error"] = str(exc)


def merge_saved_results(path, pid, tab):
    if path.is_symlink():
        raise ValueError("Недопустимый путь истории.")
    if not path.is_file():
        tab.pop("_pending_restore", None)
        return False
    data = storage.read_history(path)
    damaged = storage.replay_history(path, data)
    history, folders, labels = {}, {}, {}
    for series, name in data.get("history", []):
        if not IMAGE_FILE.fullmatch(name):
            continue
        try:
            if series not in folders:
                base = series_base(series)
                if series_project(base, labels)[0] != pid:
                    continue
                folders[series] = (image_directory(series), image_directory(series, True),
                                   "" if base.parent == ROOT else series + "_")
            gallery, trash, prefix = folders[series]
            visible = (gallery / (prefix + name)).is_file()
            if visible or (trash / (prefix + name)).is_file():
                history[series, name] = visible
        except (ValueError, OSError):
            continue
    if damaged:
        changes = storage.journal(path)
        # Keep a copy of the damaged journal before replacing it with a checkpoint.
        atomic_write(changes.with_name(f"{changes.name}.{secrets.token_hex(8)}.invalid"), changes.read_bytes())
    history.update(tab.get("history", {}))
    revision = max(data.get("revision", 0), tab.get("revision", 0)) + 1
    data.update(tab)
    tab.update(data, history=history, revision=revision)
    tab.pop("_pending_restore", None)
    return damaged


def restore_tab_results(owner, pid):
    key = owner, pid
    tab = RESULTS.get(key, {})
    if key in RESULTS and not tab.get("_pending_restore"):
        return
    retry_write = "save_error" in tab
    try:
        damaged = merge_saved_results(result_path(owner, pid), pid, tab)
    except OSError:
        tab["_pending_restore"] = True
        RESULTS[key] = tab
        raise
    if tab:
        RESULTS[key] = tab
    else:
        RESULTS.pop(key, None)
    if damaged or retry_write:
        save_tab_results(owner, pid, tab)
    if damaged:
        raise ValueError("Повреждён журнал истории.")


def studio_session(action, data):
    pid = project_scope(data) or ""
    if pid and not project_path(pid).is_file():
        raise ValueError("Не удалось найти проект.")
    def restore(owner, project):
        with LOCK:
            restore_tab_results(owner, project)

    def commit(path, tabs, encoded):
        with CONTROL_FILES:
            persist_session_controls(tabs)
            atomic_write(path, encoded)

    return storage.session_file(session_path(pid), pid, action, data, restore, commit)


def persist_session_controls(tabs):
    # Uploaded maps initially live only in this Python process's temp directory.
    if CONTROL_PREVIEWS:
        temporary = Path(CONTROL_PREVIEWS.name)
        keys = set()
        for tab in tabs:
            draft = tab["draft"]
            controls = [c for group in draft.get("controls", []) for c in group]
            controls.extend(draft.get("retouch", {}).get("entries", []))
            for key in ("mossEdit", "mossFace", "kreaFace"):
                controls.extend(draft.get(key, {}).get("images", []))
            controls.extend(c for scene in draft.get("form", {}).get("scenes", []) for c in scene.get("controls", []))
            keys.update(cards.key(c[k], 64) for c in controls for k in ("map", "source") if c.get(k))
        persist_controls({"map": key} for key in keys if (temporary / (key + ".png")).is_file())


def release_preview(tab):
    # Detach the preview only. Closed tabs' jobs still run and write their usual files.
    if not isinstance(tab, str) or not tab:
        raise ValueError("Не указана вкладка.")
    with LOCK:
        for key in list(RESULTS):
            if key[0] == tab:
                if TAB_ID.fullmatch(tab):
                    path = result_path(*key)
                    storage.journal(path).unlink(missing_ok=True)
                    path.unlink(missing_ok=True)
                del RESULTS[key]
        for job in [JOBS.task.get("job"), JOBS.series.get("job"), *(j["info"] for j in JOBS.waiting)]:
            if job and job["tab"] == tab:
                job["tab"] = ""
    return {}


def studio_frames(data):
    pid = project_scope(data) or ""
    tab = str(data.get("tab_id", ""))[:48]
    with LOCK:
        result = RESULTS.get((tab, pid), {})
        latest = result
        if JOBS.task.get("job", {}).get("tab") == tab and JOBS.task.get("project_id") == pid and JOBS.task.get("result"):
            latest = JOBS.task
        lab = None
        if latest.get("kind") == "lab":
            lab = {k: latest.get(k) for k in ("series","seed","size","done","total","frames","hires_only")}
        revision = result.get("revision", 0)
        history = result.get("history", {}).copy()
    frames = [dict(series=series, file=file) for (series, file), visible in history.items() if visible]
    return dict(frames=frames, revision=revision, lab=lab, error=result.get("save_error"))


def missing_editor_frames(frames):
    """Check editor references in place, without decoding images or loading the gallery."""
    if not isinstance(frames, list) or not all(isinstance(frame, dict) for frame in frames):
        raise ValueError("Некорректная история редактора.")
    missing = []
    for index, frame in enumerate(frames):
        try:
            if "source" in frame:
                with CONTROL_FILES:
                    control_file(frame["source"])
            else:
                gallery_file(frame.get("series"), frame.get("file"))
        except (json.JSONDecodeError, UnicodeError):
            # A temporarily unreadable project marker is not a missing image.
            continue
        except (ValueError, FileNotFoundError):
            missing.append(index)
        except OSError:
            # Keep the draft if storage is temporarily unavailable.
            continue
    return dict(missing=missing)


def source_reference(queue):
    return queue.get("upscale_source") or queue.get("lab_source")


def upscale_queue(d: dict) -> ImagePlan:
    """Use the exact selected image. Never repeat a draw or consume the source."""
    path = gallery_file(d.get("series"), d.get("file"))
    if series_project(series_base(d["series"]), {})[0] != (project_scope(d) or ""):
        raise ValueError("Выберите кадр текущего проекта.")
    source = series_queue(d["series"])
    frame = saved_frame(source, d["file"])
    if not frame:
        raise ValueError("Параметры выбранного кадра недоступны.")
    with path.open("rb") as stream:
        header = stream.read(24)
    if len(header) != 24 or not header.startswith(b"\x89PNG\r\n\x1a\n"):
        raise ValueError("Для Upscale нужен сохранённый PNG.")
    # An existing Upscale result can be larger than its original prompt dimensions.
    width, height = (int.from_bytes(header[i:i+4], "big") for i in (16,20))
    if max(width, height) >= comfy.registry.UPSCALE_LIMIT:
        raise ValueError(f"Кадр уже достиг лимита Upscale в {comfy.registry.UPSCALE_LIMIT} пикселей.")
    base = source["options"]
    opts = options(dict(w=width, h=height, steps=base.get("steps"),
                        guidance=frame.get("guidance", base.get("guidance")), **comfy.settings(d),
                        enabled=True, scale=d["scale"], denoise=d["denoise"],
                        refine=d.get("refine"), upscaler=d.get("upscaler", "")))
    spec = opts["upscale"] = opts.pop("hires")
    if spec["denoise"] <= 0:
        raise ValueError("Проверьте апскейлер и Denoise. Denoise должен быть больше нуля.")
    if controls := frame.get("controls", base.get("controls")):
        opts["controls"] = controls
    adapters = lora_fields(d.get("hires_loras", source.get("hires_loras", [])))
    row = hires_frame(frame, d["file"], adapter_rules(adapters))
    for field in ("sampler", "hires_loras", "size", "finished_steps"):
        row.pop(field, None)
    return dict(options=opts, images=[row], source_series=d["series"], hires_loras=adapters,
                upscale_source=frame_ref(path))


def editor_recipe(queue, row):
    """The editor starts from the rendered pass, including the actual random draw."""
    adapters = recorded_loras(row) or []
    prompt = row["prompt"]
    # Preserve trigger fields only when we can also recover the text without them.
    manual = queue.get("manual_prompt")
    triggers = queue.get("manual_triggers", {})
    if isinstance(manual, str) and isinstance(triggers, dict):
        words = [triggers.get(item["id"], "") for item in adapters]
        if all(isinstance(word, str) for word in words) and join_tags(manual, join_tags(*words)) == prompt:
            prompt = manual
            for item, word in zip(adapters, words):
                if word:
                    item["trigger"] = word
    opts = queue["options"]
    edit = opts.get("retouch", {})
    result = dict(prompt=prompt, negative=row.get("negative_prompt", ""), loras=adapters)
    # Older queues stored the model's full path. Only return its filename.
    checkpoint = opts.get("checkpoint")
    if not checkpoint and isinstance(opts.get("model"), str):
        filename = opts["model"].replace("\\", "/").rsplit("/", 1)[-1]
        if filename.lower().endswith((".safetensors", ".ckpt")):
            checkpoint = filename
    if isinstance(checkpoint, str) and checkpoint and len(checkpoint) <= 512:
        try:
            result["engine"] = comfy.settings(dict(opts, checkpoint=checkpoint,
                                                   sampler=row.get("sampler") or opts.get("sampler")))
        except (ValueError, TypeError):
            result["engine"] = dict(checkpoint=checkpoint)
    if edit.get("tool") == "inpaint" and "source_prompt" in edit:
        result.update(prompt=edit["source_prompt"], inpaint_prompt=prompt)
    return result


def uploaded_recipe(filename, body):
    # A renamed or edited file must never inherit an unrelated frame's adapters.
    match = FLAT_IMAGE.fullmatch(filename)
    if match:
        try:
            path = gallery_file(match[1], match[2])
            if path.stat().st_size == len(body) and path.read_bytes() == body:
                return frame_recipe(dict(series=match[1], file=match[2], for_editor=True))
        except (ValueError, OSError, KeyError):
            pass
    return None


def frame_recipe(d):
    """Read only parameters used for this image. Never return credentials or whole project files."""
    path = gallery_file(d["series"], d["file"], d.get("trash") is True)
    result = dict(seed=int(IMAGE_FILE.fullmatch(d["file"])[2]), project_id="", mode="base")
    try:
        marker_path = series_file(series_base(d["series"]), "project.json")
        if marker_path.is_symlink() or marker_path.stat().st_size>50000:
            raise ValueError("Неверная запись проекта.")
        marker = json.loads(marker_path.read_text(encoding="utf-8"))
        if isinstance(marker, dict) and re.fullmatch("[a-f0-9]{24}",str(marker.get("id",""))):
            result["project_id"] = marker["id"]
    except (OSError,ValueError):
        pass
    try:
        queue = series_queue(d["series"])
        row = saved_frame(queue,d["file"])
    except (OSError,ValueError):
        row = None
    if not row:
        text, _, neg = picture_text(path).partition("\nNegative prompt: ")
        if not text.strip():
            raise ValueError("Промпт этого кадра не сохранился.")
        return dict(result, prompt=text, negative=neg, warning="Сохранились только текст и seed. Проверьте остальные настройки.")
    if d.get("for_editor") is True:
        return editor_recipe(queue, row)
    opts = queue["options"]
    if opts.get("backend")=="comfy":
        result.update(comfy.settings(opts))
    if controls := row.get("controls", opts.get("controls")):
        result["controls"] = controls
    for key in ("moss_edit", "moss_face", "krea_face"):
        if key in opts:
            result[key] = opts[key]
    base = row
    model = opts.get("model","")
    if "upscale" in opts:
        result["mode"] = "upscale"
        model = queue.get("first_model",model)
        base = row.get("first_pass")
        if not base and row.get("source_file") and queue.get("source_series"):
            try:
                source = series_queue(queue["source_series"])
                base = saved_frame(source,row["source_file"])
                model = source["options"].get("model",model)
            except (OSError,ValueError,TypeError,AttributeError):
                pass
        if not base:
            base = row
            result["warning"] = "Исходная очередь недоступна. Для первого прохода взяты промпт и LoRA финального кадра."
        result["hires_loras"] = lora_fields(row.get("hires_loras",queue.get("hires_loras",[])))
        if queue.get("replace_loras"):
            result["replace_loras"] = True
        if queue.get("lab_source"):
            result["lab_prompt"] = queue["lab_prompt"]
            ref = queue["lab_source"]
            try:
                image = gallery_file(ref["series"],ref["file"])
                if project_scope(d) in (None,series_project(series_base(ref["series"]),{})[0]):
                    result["lab_source"] = frame_ref(image)
            except (OSError,ValueError):
                pass
        # Some older queues have final settings but no named preset.
        if not result.get("replace_loras") and not result["hires_loras"] and row.get("loras") != base.get("loras"):
            final = {l["id"]:l["weight"] for l in row.get("loras",[])}
            result["hires_loras"] = [dict(id=k,weight=v) for k,v in final.items()] + [
                dict(id=l["id"],weight=0) for l in base.get("loras",[]) if l["id"] not in final]
        predicted = hires_frame(base,d["file"],adapter_rules(result["hires_loras"]), replace=result.get("replace_loras"))
        if row["prompt"] != predicted["prompt"]:
            result["refine_prompt"] = row["prompt"]
    elif "hires" in opts:
        result["mode"] = "hires"
    elif not d.get("trash"):
        result["lab_source"] = frame_ref(path)
    spec = opts.get("upscale") or opts.get("hires") or {}
    w,h = row.get("size", opts["size"]).split("x")
    if "loras" in base:
        result["loras"] = lora_fields(base["loras"])
    if "prompt_parts" in queue:
        result["prompt_parts"] = queue["prompt_parts"]
        for key in ("base_prompt", "environment"):
            if key in queue:
                result[key] = queue[key]
        if "manual_prompt" in queue:
            result["manual_prompt"] = queue["manual_prompt"]
            triggers = queue.get("manual_triggers", {})
            for entry in result.get("loras", []):
                if entry["id"] in triggers:
                    entry["trigger"] = triggers[entry["id"]]
    return dict(result, prompt=base["prompt"], negative=row.get("negative_prompt",""),
                w=w,h=h,model=model,sampler=row.get("sampler",opts.get("sampler","")),steps=opts.get("steps",""),guidance=row.get("guidance",opts.get("guidance","")),
                scale=spec.get("scale",1.5),denoise=spec.get("denoise",.32),refine=spec.get("steps",""),
                upscaler=spec.get("upscaler",""))


def first_seed(d):
    value = str(d.get("seed","")).strip()
    if value and (not re.fullmatch("[0-9]{1,10}",value) or int(value)>4294967295):
        raise ValueError("Seed должен быть целым числом от 0 до 4294967295.")
    return int(value) if value else None


def separate_upscale(d, opts, config, rows):
    """Keep the original prompt and adapter draw for each first pass."""
    spec = opts.pop("hires")
    if spec["denoise"] <= 0:
        raise ValueError("Для отдельного Upscale нужен Denoise больше нуля.")
    opts["upscale"] = spec
    rules = adapter_rules(config.get("hires_loras", []))
    if d.get("replace_loras") is True:
        config["replace_loras"] = True
    override = d.get("refine_prompt", "")
    if not isinstance(override, str) or len(override)>16000:
        raise ValueError("Проверьте промпт Upscale.")
    if override.strip():
        config["refine_prompt"] = override
    for i, row in enumerate(rows):
        final = hires_frame(row, str(i+1), rules, replace=config.get("replace_loras"))
        final.pop("source_file")
        if "refine_prompt" in config:
            final["prompt"] = override
        rows[i] = final


def moss_edit_settings(edit, architecture):
    images = edit.get("images") if isinstance(edit, dict) else None
    if not isinstance(images, list) or not 1 <= len(images) <= 4:
        raise ValueError("Добавьте от одного до четырёх референсов MOSS-Image.")
    weight = edit.get("weight", 1)
    if type(weight) not in (int, float) or not 0.05 <= weight <= 2:
        raise ValueError("Вес Edit LoRA должен быть от 0,05 до 2.")
    refs = []
    with CONTROL_FILES:
        for ref in images:
            role = ref.get("role") if isinstance(ref, dict) else None
            if not isinstance(role, str) or role not in comfy.REFERENCE_ROLES:
                raise ValueError("Выберите назначение референса.")
            try:
                control_file(ref.get("source"))
            except ValueError:
                raise ValueError("Фото для MOSS-Image недоступно. Загрузите его заново.") from None
            refs.append(dict(source=ref["source"], role=role))
    comfy.moss_edit_adapter(architecture)
    return dict(weight=weight, images=refs)


def portrait_settings(face, label):
    images = face.get("images") if isinstance(face, dict) else None
    if (not isinstance(images, list) or len(images) != 1 or not isinstance(images[0], dict)
            or images[0].get("role") != "identity"):
        raise ValueError(f"Для {label} нужен один портрет.")
    source = images[0].get("source")
    with CONTROL_FILES:
        try:
            control_file(source)
        except ValueError:
            raise ValueError(f"Портрет для {label} недоступен. Загрузите его заново.") from None
    adapter, weight = face.get("adapter"), face.get("weight", 1)
    if type(weight) not in (int, float) or not 0.05 <= weight <= 2:
        raise ValueError("Вес адаптера лица должен быть от 0,05 до 2.")
    return dict(adapter=adapter, weight=weight, images=[dict(source=source, role="identity")])


def moss_face_settings(face, architecture):
    result = portrait_settings(face, "MOSS Ref Fast V2")
    comfy.moss_face_adapter(architecture, result["adapter"])
    return result


def krea_face_settings(face, architecture):
    result = portrait_settings(face, "Krea 2")
    adapter = result["adapter"]
    if adapter == "identity_v2":
        boost = face.get("ref_boost", 2)
        if type(boost) not in (int, float) or not 0.5 <= boost <= 6:
            raise ValueError("Сходство должно быть от 0,5 до 6.")
        result["ref_boost"] = boost
    comfy.krea_face_adapter(architecture, adapter)
    return result


def retouch_queue(d: dict) -> ImagePlan:
    with CONTROL_FILES:
        edit, (w, h) = retouch.plan(d["retouch"], control_file)
    upscale = edit["tool"] == "upscale"
    # Never inherit the hidden manual form's adapters or second pass.
    values = dict(d, w=w, h=h, count=1, mode="hires" if upscale else "base")
    for field in ("controls", "moss_face", "moss_edit", "krea_face"):
        values.pop(field, None)
    if edit["tool"] == "inpaint":
        local = d.get("inpaint_prompt", "")
        source = d.get("prompt", "")
        if any(not isinstance(text, str) or len(text) > 16000 for text in (source, local)):
            raise ValueError("Проверьте промпты Inpaint. Максимум 16 000 знаков в каждом.")
        if local.strip():
            edit["source_prompt"] = source
            values["prompt"] = local
    if upscale and float(values["denoise"]) == 0:
        values.pop("loras", None)
    if upscale and not str(values.get("prompt", "")).strip():
        values["prompt"] = "high detail"
    queue = manual_queue(values)
    if queue["images"][0]["prompt"] != values["prompt"]:
        queue["manual_prompt"] = values["prompt"]
        queue["manual_triggers"] = {item["id"]: item["trigger"] for item in values["loras"] if item.get("trigger")}
    # The editor handles nonstandard aspect ratios and aligns its own sampler input.
    queue["options"]["size"] = f"{w}x{h}"
    queue["options"]["retouch"] = edit
    return queue


def manual_queue(d: dict) -> ImagePlan:
    count = frame_number(d.get("count", 1), "Количество кадров")
    mode = d.get("mode","base")
    if mode not in ("base","hires","upscale"):
        raise ValueError("Выберите режим генерации.")
    prompt, neg = d.get("prompt"), d.get("negative","")
    if not isinstance(prompt,str) or not prompt.strip() or not isinstance(neg,str):
        raise ValueError("Введите промпт.")
    seed = first_seed(d)
    opts = options(dict(d,enabled=mode!="base"))
    if "moss_face" in d:
        if "moss_edit" in d or "krea_face" in d:
            raise ValueError("Выберите только один режим референсов.")
        opts["moss_face"] = moss_face_settings(d["moss_face"], opts["architecture"])
    if "moss_edit" in d:
        opts["moss_edit"] = moss_edit_settings(d["moss_edit"], opts["architecture"])
    if "krea_face" in d:
        opts["krea_face"] = krea_face_settings(d["krea_face"], opts["architecture"])
    if d.get("controls"):
        opts["controls"] = control_settings(d["controls"], arch=opts.get("architecture", "unknown"))
    row = dict(prompt=prompt,seed=seed if seed is not None else RNG.randrange(1,2147483647))
    if neg:
        row["negative_prompt"] = neg
    adapters = lora_fields(d.get("loras",[]))
    if "loras" in d or (mode=="upscale" and d.get("hires_loras")):
        row["loras"], words = draw_adapters(scene_adapters({},adapters))
        if words:
            row["prompt"] = join_tags(prompt,words)
    if max(len(row["prompt"]),len(neg))>16000:
        raise ValueError("Сократите каждый промпт до 16 000 символов.")
    queue = dict(manual=True,options=opts)
    parts = d.get("prompt_parts")
    # Older queues used a fourth entry for free text. Store new blocks by name.
    if (isinstance(parts, list) and len(parts) == 3
            and all(isinstance(part, str) and len(part) <= 16000 for part in parts)):
        queue["prompt_parts"] = parts
        for key in ("base_prompt", "environment"):
            value = d.get(key)
            if isinstance(value, str) and value.strip() and len(value) <= 16000:
                queue[key] = value
        if row["prompt"] != prompt:
            queue["manual_prompt"] = prompt
            queue["manual_triggers"] = {item["id"]: item["trigger"] for item in adapters if item.get("trigger")}
    queue["images"] = [row]
    if mode=="upscale":
        queue["hires_loras"] = lora_fields(d.get("hires_loras", []))
        separate_upscale(d, opts, queue, queue["images"])
        row = queue["images"][0]
    if count > 1:
        # Draw one spare so that removing the first seed always leaves enough unique values.
        seeds = RNG.sample(range(1, 2147483647), count)
        seeds = [seed for seed in seeds if seed != row["seed"]][:count-1]
        queue["images"].extend(dict(row, seed=seed) for seed in seeds)
    return queue


def lab_original(data):
    """Only a live first pass in this project can be reused. Never regenerate a missing source."""
    ref = data.get("lab_source")
    if not isinstance(ref, dict) or ref.get("trash"):
        raise ValueError("Выберите исходный кадр в галерее.")
    try:
        path = gallery_file(ref.get("series"), ref.get("file"))
        source = series_queue(ref["series"])
        opts = source["options"]
        row = saved_frame(source, ref["file"])
    except (OSError, ValueError, KeyError):
        raise ValueError("Исходник недоступен. Выберите другой кадр в галерее.") from None
    if not row or "hires" in opts or "upscale" in opts or series_project(series_base(ref["series"]),{})[0] != data.get("project_id",""):
        raise ValueError("Выберите кадр первого прохода из текущего проекта.")
    return path, row, opts


def comparison_queue(d: dict) -> ImagePlan:
    """Validate every variant before writing a queue or starting the first pass."""
    variants = d.get("variants")
    if not isinstance(variants, list) or not 2 <= len(variants) <= 1000:
        raise ValueError("Для сравнения нужно от 2 до 1000 кадров.")
    common = dict(d, count=1)
    hires_only = d.get("mode") == "hires_only"
    if hires_only:
        path, base, opts = lab_original(d)
        w,h = base.get("size",opts["size"]).split("x")
        common.update(mode="upscale",w=w,h=h,seed=base["seed"],steps=opts.get("steps",28),
                      refine_prompt="",replace_loras=True)
    # The reference maps and the optional second pass are shared by all variants.
    controls = common.pop("controls", [])
    if hires_only and isinstance(controls,list):
        controls = [dict(c,first=False) for c in controls if isinstance(c,dict) and c.get("hires") is True]
    maps = control_settings(controls, arch=d.get("architecture", "unknown")) if controls else []
    images, seen, length = [], {}, 0
    for i, entries in enumerate(variants, 1):
        try:
            # Always pass an explicit list, including [] for the reference image.
            if hires_only:
                frame = manual_queue(dict(common, loras=[], hires_loras=entries))
                item = frame["images"][0]
                item["hires_loras"] = frame.pop("hires_loras")
                item["first_pass"] = {k:base[k] for k in ("prompt","loras") if k in base}
            else:
                frame = manual_queue(dict(common, loras=entries))
        except ValueError as exc:
            raise ValueError(f"Кадр {i}. {exc}") from exc
        row = frame["images"][0]
        if not images:
            common["seed"] = row["seed"]
            queue = dict(frame, lab=True, images=images)
            if hires_only:
                queue["lab_source"] = frame_ref(path)
                queue["lab_prompt"] = common["prompt"]
            if maps:
                queue["options"]["controls"] = maps
        # A Upscale override can give two different first passes the same final adapters.
        signature = tuple((part["prompt"], tuple((item["id"], item["weight"]) for item in part.get("loras",[])))
                          for part in (row.get("first_pass", row), row))
        if signature in seen:
            raise ValueError(f"Кадры {seen[signature]} и {i} совпадают. Измените вес или набор LoRA.")
        seen[signature] = i
        length += len(row["prompt"]) + len(row.get("negative_prompt", "")) + len(row.get("first_pass", {}).get("prompt", ""))
        if length > 4000000:
            raise ValueError("Сократите текст или количество вариантов.")
        images.append(row)
    return queue


def run_manual(target: Path, queue: ImagePlan, project: str) -> None:
    ref = source_reference(queue)
    try:
        source = frozen = None
        if ref:
            source = gallery_file(ref["series"],ref["file"])
            method = queue["options"]["upscale"].get("upscaler") or "latent"
            reuse = method.lower().strip().startswith("latent")
            if reuse and queue["options"].get("architecture"):
                source_opts = series_queue(ref["series"])["options"]
                reuse = all(source_opts.get(k) == queue["options"].get(k) for k in ("checkpoint", "architecture", "vae"))
            frozen = (original_bytes(source), saved_latent(source) if reuse else None)
        rows = queue["images"]
        for i, (path, raw) in render_frames(target, rows, queue["options"], JOBS.task, len(rows), project,
                                             source=source, frozen=frozen):
            row = rows[i]
            with LOCK:
                record_result(path,raw)
                JOBS.task["done"] = i + 1
                if queue.get("lab"):
                    shown = row if ref else row.get("first_pass", row)
                    JOBS.task["frames"] = [*JOBS.task["frames"], dict(file=JOBS.task["result"]["file"], loras=shown["loras"])]
    except comfy.RenderCancelled:
        pass
    except Exception as exc:
        diagnostics.report("render", exc, JOBS.task.get("job", {}).get("id", ""))
        with LOCK:
            JOBS.task["error"]=str(exc)[:900] or "Сбой генерации."
    finally:
        with LOCK:
            if ref:
                JOBS.active_sources.discard((ref["series"],ref["file"]))
            CONTROL_GC.set()
            release = finish_task()
        if release:
            comfy.release_cache(release)


RESULTS: dict[tuple[str, str], TabResult] = {}


def task_running():
    return JOBS.running()


def unfinished():
    return JOBS.unfinished()


def queue_snapshot() -> QueueSnapshot:
    return JOBS.snapshot()


def finish_task() -> str | None:
    """Advance under LOCK. Return the last prompt to release outside the lock."""
    info = JOBS.task.get("job")
    if info and info.get("tab") and (JOBS.task.get("result") or JOBS.task.get("clip")):
        key = (info["tab"], info["project_id"])
        previous = RESULTS.pop(key, {})
        RESULTS[key] = {k:JOBS.task[k] for k in ("kind","result","series","frames","size","seed","done","total","hires_only","clip") if k in JOBS.task}
        if JOBS.task.get("editing") and JOBS.task.get("result"):
            RESULTS[key]["last_edit"] = dict(id=info["id"], picture=JOBS.task["result"])
        for field in ("result","clip","last_edit","history","revision","save_error","_pending_restore"):
            if field not in RESULTS[key] and field in previous:
                RESULTS[key][field] = previous[field]
        save_tab_results(*key, RESULTS[key], finished=True)
    JOBS.finish(launch_job)
    # A ready successor can reuse matching loader nodes, even in another tab.
    # Paused, stopped and failed series keep their plans on disk, not on the GPU.
    if not JOBS.running():
        last, JOBS.last_prompt_id = JOBS.last_prompt_id, None
        return last
    return None


def validate_adapters(data: ImagePlan, arch: str) -> None:
    if arch == "unknown":
        return
    loras, controls = set(), set()
    for row in data["images"]:
        for stage in (row, row.get("first_pass") or {}):
            loras.update(a["id"] for a in stage.get("loras", []) if a.get("weight"))
            controls.update(c["model"] for c in stage.get("controls", []))
    controls.update(c["model"] for c in data["options"].get("controls", []))
    if not controls and not loras:
        return
    dirs = comfy.model_dirs()
    if controls and not comfy.registry.PROFILES[arch]["features"]["control"]:
        raise ValueError("Отключите ControlNet. Он несовместим с выбранной архитектурой.")
    for name in controls:
        comfy.check_adapter(dirs, "controlnet", name, arch)
    if loras:
        adapters = comfy.catalog()
        for name in loras:
            comfy.check_adapter(dirs, "loras", comfy.adapter_filename(name, adapters), arch)


def prepare_job(action: str, d: dict, *, project: str | None = None) -> Job:
    kind = STARTS[action]
    if ("moss_edit" in d or "moss_face" in d) and kind != "manual":
        raise ValueError("Референсы MOSS-Image доступны только в обычной генерации.")
    if "krea_face" in d and kind != "manual":
        raise ValueError("Референс лица Krea 2 доступен только в обычной генерации.")
    pid = project_scope(d) or ""
    if project is None:
        project = read_project(pid)["name"] if pid else ""
    label = str(d.get("tab_name") or project or "Без проекта")[:100]
    info = JobInfo(id=secrets.token_hex(8), name=label, tab=str(d.get("tab_id", ""))[:48],
                   kind=kind, project_id=pid, total=1)
    if "retouch" in d and kind != "manual":
        raise ValueError("Откройте редактор для обработки изображения.")
    if kind == "video":
        video = prepare_video(d)
        return VideoJob(info=info, project=project, video=video, bytes=len(video[1] or b""))
    model = comfy.describe_model(comfy.settings(d)["checkpoint"], comfy.model_dirs())
    resolved = comfy.resolve(d, item=model)
    d = {**d, **resolved}
    defaults = model["defaults"]
    for field in ("steps", "guidance"):
        if d.get(field) in ("", None):
            d[field] = defaults[field]
    if kind == "generation":
        count = frame_number(d.get("count"), "Количество генераций")
        mode = d.get("mode", "hires" if d.get("enabled") is True else "base")
        if mode not in ("base", "hires", "upscale"):
            raise ValueError("Выберите режим обработки кадра.")
        seed = first_seed(d)
        config, rows, _ = prepare(d, count)
        if seed is not None:
            config["seed"] = seed
            # Preserve the unique random seeds already drawn for the rest of the series.
            for other in rows[1:]:
                if other["seed"] == seed:
                    other["seed"] = rows[0]["seed"]
                    break
            rows[0]["seed"] = seed
        opts = series_options(dict(d, enabled=mode!="base"), config, rows)
        if mode=="upscale":
            separate_upscale(d, opts, config, rows)
        data = dict(**config, options=opts, images=rows)
    elif kind == "upscale":
        data = upscale_queue(d)
    elif "retouch" in d:
        data = retouch_queue(d)
    else:
        data = comparison_queue(d) if kind == "lab" else manual_queue(d)
    opts = data["options"]
    upscale = opts.get("upscale") or opts.get("hires")
    for size in {row.get("size", opts["size"]) for row in data["images"]}:
        comfy.registry.output_size(resolved["architecture"], *map(int, size.split("x")), upscale)
    validate_adapters(data, resolved["architecture"])
    prefix = quality_prompt(d) if resolved["prompt_profile"] == "legacy" else ""
    if prefix:
        # Validate both passes before enqueueing. Resuming reuses the saved prefix.
        for row in data["images"]:
            with_quality(row, prefix)
        data["options"]["quality_prompt"] = prefix
    raw = json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8")
    if len(raw) > 64000000:
        raise ValueError("Слишком большая серия. Сократите промпт или количество кадров.")
    info["total"] = len(data["images"])
    job = ImageJob(info=info, project=project, data=data, raw=raw, bytes=len(raw))
    if kind == "generation":
        job["limit"] = 1 if d.get("single") is True else None
        job["config"] = config
    return job


def launch_job(job: Job) -> None:
    """Commit a launch only once Thread.start succeeds. Called with LOCK held."""
    info = job["info"]
    kind, pid, project = info["kind"], info["project_id"], job["project"]
    previous = JOBS.task, JOBS.series, JOBS.plan, JOBS.folder, JOBS.last_image
    target = ref = None
    try:
        JOBS.task = {}
        if "video" in job:
            params, raw, template, profile = job["video"]
            begin_task(kind)
            JOBS.task.update(job=info, total=1, done=0, error="", size=params["size"], seed=params["seed"],
                        prompt=params["prompt"], project_id=pid, backend=profile["label"],
                        frames=params["frames"], fps=params["fps"])
            threading.Thread(target=run_video, args=(dict(params, project_id=pid), raw, template), daemon=True).start()
            return
        queue = job["data"]
        ref = source_reference(queue)
        if ref:
            gallery_file(ref["series"], ref["file"])
        persist_controls(queue["options"].get("controls", []))
        persist_controls(comfy.reference_images(queue["options"]))
        if edit := queue["options"].get("retouch"):
            persist_controls([edit])
        persist_controls(c for scene in queue.get("scenes", []) for c in scene.get("controls", []))
        target = new_series(pid, project)
        atomic_write(series_file(target, "queue.json"), job["raw"])
        if kind == "generation":
            JOBS.plan, JOBS.folder, JOBS.last_image = queue["images"], target, None
            JOBS.series = dict(done=0, total=len(JOBS.plan), **job["config"], options=queue["options"],
                               project_id=pid, project_name=project, folder=str(image_directory(JOBS.folder.name)),
                               last="", dimensions="", job=info, busy=False)
            run_series(job["limit"])
            return
        begin_task(kind)
        JOBS.task.update(job=info, series=target.name, project=project, project_id=pid, total=len(queue["images"]), done=0,
                    seed=queue["images"][0]["seed"], size=queue["options"]["size"],
                    spec=queue["options"].get("upscale") or queue["options"].get("hires"))
        if queue["options"].get("retouch"):
            JOBS.task["editing"] = True
        if kind == "lab":
            JOBS.task["frames"] = []
        if ref:
            JOBS.task.update(hires_only=True, source=ref)
            JOBS.active_sources.add((ref["series"], ref["file"]))
        threading.Thread(target=run_manual, args=(target, queue, project), daemon=True).start()
    except Exception:
        JOBS.task, JOBS.series, JOBS.plan, JOBS.folder, JOBS.last_image = previous
        if ref:
            JOBS.active_sources.discard((ref["series"], ref["file"]))
        if target is not None:
            # Only the two metadata files reserved for this attempt belong to us.
            for name in ("queue.json", "project.json"):
                try:
                    series_file(target, name).unlink(missing_ok=True)
                except OSError as exc:
                    print("Не удалось убрать метаданные серии:", exc, file=sys.stderr)
        raise


def run_series(limit):
    stop_at = min(len(JOBS.plan), JOBS.series["done"] + limit) if limit else len(JOBS.plan)
    JOBS.series.update(busy=True, stop=False, error="", stop_at=stop_at)
    begin_task("generation")
    JOBS.task.update(job=JOBS.series["job"],project_id=JOBS.series["project_id"],series=JOBS.folder.name)
    try:
        threading.Thread(target=run,args=(stop_at,),daemon=True).start()
    except Exception as exc:
        JOBS.series.update(busy=False, error=str(exc))
        JOBS.task["finished"] = time.monotonic()
        raise


def discard_series():
    del JOBS.plan[JOBS.series["done"]:]
    CONTROL_GC.set()


def submit_job(action, data):
    # Serialize submissions, but let status, cancellation and the active worker run
    # while we query ComfyUI, parse model headers and build the frozen plan.
    with SUBMISSIONS:
        with LOCK:
            pid = project_scope(data)
            project = read_project(pid)["name"] if pid else ""
        job = prepare_job(action, data, project=project)
        with LOCK:
            pid = job["info"]["project_id"]
            if pid:
                job["project"] = project_data(pid)["name"]
            ref = source_reference(job.get("data", {}))
            if ref:
                gallery_file(ref["series"], ref["file"])
                if series_project(series_base(ref["series"]), {})[0] != pid:
                    raise ValueError("Выберите кадр текущего проекта.")
            JOBS.submit(job, launch_job, start_if_empty=data.get("start_if_empty") is True)
            snap = task_snapshot()
            snap["accepted"] = job["info"]
            if action == "/lab/start":
                snap["accepted"]["seed"] = job["data"]["images"][0]["seed"]
            return dict(JOBS.series, task=snap) if action == "/start" else snap


def interface_theme():
    try:
        stored = (ROOT / "_editor" / "theme-v3.json").read_text(encoding="utf-8")
        if json.loads(stored) == "light":
            return "light"
    except (ValueError, OSError):
        pass
    return "dark"


# Only these fixed switches may be passed to a Genesect-managed ComfyUI process.
GPU_PROFILES = {
    "standard": ("--cache-classic", "--disable-async-offload", "--disable-pinned-memory", "--reserve-vram", "2"),
    "reserve": ("--cache-classic", "--disable-async-offload", "--disable-pinned-memory", "--reserve-vram", "4"),
    "none": ("--cache-none", "--disable-async-offload", "--disable-pinned-memory", "--reserve-vram", "2"),
    "cache": ("--cache-lru", "4", "--disable-async-offload", "--disable-pinned-memory", "--reserve-vram", "2"),
}


def gpu_options():
    profile = interface_preferences().get("gpuProfile")
    return GPU_PROFILES.get(profile, GPU_PROFILES["standard"]) if isinstance(profile, str) else GPU_PROFILES["standard"]


def interface_preferences():
    try:
        data = json.loads((ROOT / "_editor" / "preferences.json").read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (ValueError, OSError):
        return {}


def interface_widths():
    try:
        data = json.loads((ROOT / "_editor" / "panel-widths.json").read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {k:v for k,v in data.items() if k in ("left","right") and type(v) is int and 280 <= v <= 3200}
    except (ValueError, OSError):
        pass
    return {}


def valid_height(key, value):
    return (isinstance(key, str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,128}", key)
            and type(value) is int and 48 <= value <= 3200)


def interface_heights():
    try:
        data = json.loads((ROOT / "_editor" / "heights-v3.json").read_text(encoding="utf-8"))
        if isinstance(data, dict):
            return {k: v for k, v in data.items() if valid_height(k, v)}
    except (ValueError, OSError):
        pass
    return {}


def engine_settings():
    try:
        data=json.loads((ROOT/"_editor"/"engine-v3.json").read_text(encoding="utf-8"))
        return comfy.settings(data)
    except (ValueError,OSError,AttributeError):
        return comfy.settings({})


def run_video(params, raw, template):
    try:
        with LOCK:
            JOBS.live_request = {}
        path = video.render(dict(params,template=template), raw, JOBS.live_request)
        with LOCK:
            JOBS.task.update(done=1,clip=path.name)
    except Exception as exc:
        diagnostics.report("render", exc, JOBS.task.get("job", {}).get("id", ""))
        with LOCK:
            JOBS.task["error"] = str(exc)[:950] or "Сбой генерации видео."
    finally:
        with LOCK:
            if JOBS.live_request and JOBS.live_request.get("prompt_id"):
                JOBS.last_prompt_id = JOBS.live_request["prompt_id"]
            JOBS.live_request = None
            release = finish_task()
        if release:
            comfy.release_cache(release)


def video_command(action,d):
    if action=="/video/info":
        return video.catalog_info()
    if action=="/video/recent":
        return dict(files=video.recent())
    if action=="/video/delete":
        name = d.get("name")
        if not isinstance(name, str):
            raise ValueError("Выберите ролик.")
        with LOCK:
            path = video.video_file(name)
            recipe = path.with_suffix(".json")
            if recipe.is_symlink() or not recipe.is_file():
                raise ValueError("Удалить можно только готовый ролик.")
            path.unlink()
            recipe.unlink()
            if JOBS.task.get("clip") == name:
                JOBS.task.pop("clip")
            for key, result in RESULTS.items():
                if result.get("clip") == name:
                    result.pop("clip")
                    save_tab_results(*key, result)
        return {}
    if action=="/video/recipe":
        return json.loads(video.video_file(d["name"]).with_suffix(".json").read_text(encoding="utf-8"))
    if action=="/video/folder":
        video.OUTPUT.mkdir(exist_ok=True,parents=True)
        os.startfile(str(video.OUTPUT))
        return {}
    raise ValueError("Неизвестная команда видео.")


def prepare_video(d: dict) -> VideoInput:
    params=video.settings(d)
    template=params["prompt"]
    params["prompt"]=draw(compile_template(template)[0])
    if not params["prompt"]:
        raise ValueError("После выбора вариантов получился пустой промпт.")
    raw=video.read_frame(d,params)
    if params.get("loras"):
        info=video.catalog_info()
        available = {item["file"] for item in info["loras"]}
        for item in params["loras"]:
            if item["file"] not in available:
                raise ValueError("LoRA недоступна. Обновите список или уберите файл из выбора — " + item["file"])
        profile=info["models"][params["profile"]]
    else:
        profile=video.catalog()[params["profile"]]
    if profile["missing"]:
        raise ValueError("Проверьте компоненты ComfyUI. " + ", ".join(profile["missing"]))
    return with_quality(params, quality_prompt(d)),raw,template,profile


def stream_video(handler,name):
    try:
        path=video.video_file(name)
        size=path.stat().st_size
        src=path.open("rb")
    except (OSError,ValueError):
        return handler.send_error(404)
    with src:
        partial=handler.headers.get("Range")
        start,end=0,size-1
        if partial:
            match=re.fullmatch(r"bytes=(\d*)-(\d*)",partial)
            if not match or not any(match.groups()):
                return handler.send_error(416)
            a,b=match.groups()
            if a:
                start=int(a)
                if b:
                    end=min(end,int(b))
            else:
                start=max(0,size-int(b))
            if start>end:
                return handler.send_error(416)
        handler.send_response(206 if partial else 200)
        handler.send_header("Content-Type","video/mp4")
        handler.send_header("Cache-Control","private, no-store")
        handler.send_header("Accept-Ranges","bytes")
        if partial:
            handler.send_header("Content-Range",f"bytes {start}-{end}/{size}")
        remaining=end-start+1
        handler.send_header("Content-Length",str(remaining))
        handler.end_headers()
        src.seek(start)
        try:
            while remaining:
                data=src.read(min(remaining,256*1024))
                if not data:
                    break
                handler.wfile.write(data)
                remaining-=len(data)
        except (ConnectionResetError,BrokenPipeError,ConnectionAbortedError):
            pass



def negative_presets(data):
    """Named negative prompts are shared across projects, independently of tab drafts."""
    path = ROOT / "_editor" / "negative-presets.json"
    with LOCK:
        presets = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
        if not isinstance(presets, dict) or not all(isinstance(v, str) for v in presets.values()):
            raise ValueError("Проверьте файл пресетов негативного промпта.")
        op = data.get("op", "list")
        if op != "list":
            name = data.get("name")
            if not isinstance(name, str) or not name.strip() or len(name) > 80:
                raise ValueError("Укажите название пресета до 80 символов.")
            name = name.strip()
            if presets.get(name) != data.get("previous"):
                raise ValueError("Пресет изменился. Откройте окно заново.")
            if op == "save":
                text = data.get("text")
                if not isinstance(text, str) or not text.strip() or len(text) > 16000:
                    raise ValueError("Укажите негативный промпт до 16 000 знаков.")
                presets[name] = text.strip()
            elif op == "delete" and name in presets:
                del presets[name]
            else:
                raise ValueError("Неизвестный пресет или действие.")
            save_json(path, presets)
        return {"items": [dict(name=k, text=presets[k]) for k in sorted(presets, key=str.casefold)]}


def command(action, d):
    if DESKTOP and action.startswith("/mobile/"):
        return MOBILE.command(sys.modules[__name__], action.removeprefix("/mobile/"), d)
    if action == "/model-catalog/header":
        tensors = d.get("tensors")
        if not isinstance(tensors, dict):
            raise ValueError("Нет заголовка SafeTensors.")
        arch = comfy.registry.detect(tensors)
        return dict(architecture=arch, label=comfy.registry.PROFILES[arch]["label"])
    if action.startswith("/model-catalog/"):
        return MODEL_CATALOG.command(action.removeprefix("/model-catalog/"), d, ROOT / "_editor" / "model-keys")
    if action == "/prompt/presets":
        return negative_presets(d)
    if action.startswith("/prompt/openai/"):
        return genesect_openai.settings(ROOT / "_editor" / "model-keys", action.removeprefix("/prompt/openai/"), d)
    if action in ("/prompt/improve", "/prompt/negative") and d.get("prompt_profile") in genesect_adaptive.STYLES:
        return genesect_adaptive.improve(ASSISTANT, d, task_running, action.endswith("/negative"),
                                         ROOT / "_editor" / "model-keys")
    if action == "/prompt/negative":
        return ASSISTANT.improve(d, task_running, negative=True, key_folder=ROOT / "_editor" / "model-keys")
    if action == "/prompt/models":
        sizes = ASSISTANT.model_catalog()
        return {"models": list(sizes), "sizes": sizes}
    if action == "/prompt/folder":
        directory = ASSISTANT.folder
        directory.mkdir(parents=True, exist_ok=True)
        if sys.platform == "win32":
            os.startfile(str(directory))
        else:
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(directory)])
        return {"ok": True}
    if action == "/prompt/tokens":
        text = d.get("prompt")
        if not isinstance(text, str) or len(text) > 16000:
            raise ValueError("Проверьте длину промпта.")
        if d.get("prompt_profile") in genesect_adaptive.STYLES:
            words = genesect_adaptive.STYLES[d["prompt_profile"]][0]
            return dict(count=len(text.split()), soft_limit=words, block_count=len(str(d.get("block_prompt","")).split()))
        result = {"count": clip_token_count(with_quality({"prompt": text}, quality_prompt(d))["prompt"]),
                  "soft_limit": FINAL_CLIP_LIMIT}
        if "block_prompt" in d:
            block = d["block_prompt"]
            if not isinstance(block, str) or len(block) > 16000:
                raise ValueError("Проверьте длину блока.")
            result["block_count"] = clip_token_count(block)
        return result
    if action == "/prompt/improve":
        key_folder = ROOT / "_editor" / "model-keys"
        if d.get("field") == "prompt_tags":
            prefix = quality_prompt(d)
            return ASSISTANT.improve(d, task_running, quality=prefix, key_folder=key_folder,
                                     token_count=lambda text: clip_token_count(with_quality({"prompt": text}, prefix)["prompt"]))
        if d.get("field") in ("base_tags", "character_tags", "scene_tags", "environment"):
            return ASSISTANT.improve(d, task_running, quality=quality_prompt(d), token_count=clip_token_count,
                                     key_folder=key_folder)
        return ASSISTANT.improve(d, task_running, key_folder=key_folder)
    if action == "/prompt/cancel":
        if isinstance(d.get("request"), str) and d["request"]:
            ASSISTANT.cancel(d["request"])
        return {"ok": True}
    if action.startswith("/cards/") and d.get("kind") in ("scenes", "references"):
        # Serialize writes with control housekeeping and avatar cleanup.
        with LOCK, cards.LOCK:
            return snapshot_library(action, d)
    if action == "/cards/cover":
        with cards.LOCK:
            return dict(cover=cards.save_avatar(ROOT, d.get("image"), atomic_write))
    if action == "/cards/delete":
        if d.get("kind") not in cards.KINDS:
            raise ValueError("Выберите карточку.")
        with LOCK:
            pinned = set()
            for form in [JOBS.series, *(job.get("data") or {} for job in JOBS.waiting)]:
                for kind in cards.KINDS:
                    pinned.update(c.get("avatar") for c in form.get(kind + "_cards", []))
                pinned.update(scene.get("cover") for scene in form.get("scenes", []))
            if d.get("keep_avatar") is True:
                pinned.add(cards.key(d.get("avatar"), 64))
            return cards.delete_card(ROOT, d, pinned, prefix=card_prefix(d))
    if action.startswith("/cards/"):
        return cards.library(ROOT, action, d, atomic_write, prefix=card_prefix(d), ui=UI)
    if action == "/library/create-pose":
        return create_pose(d)
    if action.startswith("/library/"):
        with LOCK:
            return library_command(action, d)
    if action.startswith("/video/") and action!="/video/start":
        return video_command(action,d)
    if action=="/control/models":
        arch = d.get("architecture", "unknown")
        models = comfy.control_models(arch if arch in comfy.registry.PROFILES else "unknown")
        return dict(models=models, kinds={name: comfy.control_kind(name) for name in models})
    if action == "/control/pose":
        return dict(pose=map_pose(d.get("map")))
    if action in ("/start","/resume","/manual/start","/lab/start","/upscale/start"):
        # Use the submitting tab’s setting. Older clients may omit the sampler.
        sampler=d.get("sampler") or engine_settings()["sampler"]
        if action == "/resume" and JOBS.series.get("options", {}).get("architecture"):
            sampler=JOBS.series["options"]["sampler"]
        if sampler not in comfy.choices("KSampler","sampler_name"):
            raise ValueError(f"Сэмплер {sampler} недоступен. Выберите другой в настройках ComfyUI.")
        d=dict(d,sampler=sampler)
    if action in STARTS:
        return submit_job(action, d)
    if action.startswith("/queue/"):
        with LOCK:
            JOBS.command(action, d, launch=launch_job, resume=run_series, discard=discard_series)
            return task_snapshot()
    if action == "/system/resources":
        from genesect_resources import monitor
        return monitor.sample()
    if action=="/engine/upscalers":
        return dict(methods=comfy.upscale_methods())
    if action=="/engine/info":
        info=comfy.info()
        info["moss_edit"] = comfy.moss_edit_status()
        info["moss_face"] = dict(status=comfy.moss_face_status(), name=comfy.registry.MOSS_FACE_NAME,
                                 size=comfy.registry.MOSS_FACE["size"])
        info["krea_face"] = {key: dict(status=comfy.krea_face_status(key), name=Path(item["path"]).name,
                                      size=item["size"]) for key, item in comfy.registry.KREA_FACE.items()}
        info["checkpoints"]=[m for m in info["checkpoints"] if not Path(m).name.lower().startswith(("ltxv-","ltx-video-"))]
        return info
    if action in ("/engine/get","/engine/save"):
        path=ROOT/"_editor"/"engine-v3.json"
        with LOCK:
            if action=="/engine/save":
                prefs=comfy.settings(d)
                save_json(path,prefs)
                return prefs
            prefs = engine_settings()
            if "architecture" not in prefs:
                item = comfy.describe_model(prefs["checkpoint"], comfy.model_dirs())
                prefs.update({k:item[k] for k in ("architecture", "variant", "prompt_profile")})
                prefs["prompt_auto"] = True
                prefs["defaults"] = item["defaults"]
            return prefs
    if action == "/layout/preferences":
        changes = d.get("changes")
        if not isinstance(changes, dict) or len(changes) > 160:
            raise ValueError("Проверьте настройки интерфейса.")
        with LOCK:
            prefs = interface_preferences()
            for key, value in changes.items():
                if not re.fullmatch(r"[a-zA-Z0-9._:-]{1,140}", key) or len(json.dumps(value, ensure_ascii=False)) > 48000:
                    raise ValueError("Недопустимый параметр интерфейса.")
                if key == "gpuProfile" and value is not None and (not isinstance(value, str) or value not in GPU_PROFILES):
                    raise ValueError("Неизвестный профиль видеопамяти.")
                if key == "qualityPrompt" and value is not None:
                    normalize_quality_prompt(value)
                if value is None:
                    prefs.pop(key, None)
                else:
                    prefs[key] = value
            save_json(ROOT / "_editor" / "preferences.json", prefs)
        return {"ok": True}
    if action == "/layout/width":
        side, value = d.get("side"), d.get("width")
        if (side not in ("left","right") or "width" not in d or
                value is not None and (type(value) is not int or not 280 <= value <= 3200)):
            raise ValueError("Некорректная ширина панели")
        with LOCK:
            widths = interface_widths()
            if value is None:
                widths.pop(side, None)
            else:
                widths[side] = value
            save_json(ROOT / "_editor" / "panel-widths.json", widths)
        return {"ok": True}
    if action == "/layout/height":
        key, value = d.get("key"), d.get("height")
        if "height" not in d or not valid_height(key, 48 if value is None else value):
            raise ValueError("Некорректная высота блока")
        with LOCK:
            heights = interface_heights()
            heights.pop(key, None)
            if value is not None:
                heights[key] = value
            save_json(ROOT / "_editor" / "heights-v3.json", dict(list(heights.items())[-2000:]))
        return {"ok": True}
    if action == "/theme":
        theme = d.get("theme")
        if theme not in ("light", "dark"):
            raise ValueError("Неизвестная тема")
        with LOCK:
            save_json(ROOT / "_editor" / "theme-v3.json", theme)
            if DESKTOP:
                print("THEME " + theme, flush=True)
        return {"theme": theme}
    if action == "/picture/recipe":
        return frame_recipe(d)
    if action in ("/lab/stop", "/manual/stop"):
        with LOCK:
            if JOBS.manual_busy() and JOBS.task.get("kind")!="video" and action == f"/{JOBS.task['kind']}/stop" and JOBS.task["series"] == d.get("series"):
                JOBS.task["stop"] = True
            return task_snapshot()
    if action == "/task":
        return task_status(d)
    if action == "/task/finish-pass":
        return finish_pass(d)
    if action == "/gallery":
        pid, trash = project_scope(d), d.get("trash") is True
        if "limit" in d:
            scope = (ROOT, pid, trash, d.get("mode") == "favorites")
            return GALLERY_PAGES.page(scope, d, lambda: gallery_index(trash, pid, include_dates=True))
        return dict(groups=gallery_index(trash, pid, include_dates=True))
    if action == "/trash/summary":
        return trash_action(action, d)
    if action == "/trash/empty":
        with LOCK:
            return trash_action(action, d)
    if action in ("/picture/favorite", "/picture/trash", "/picture/restore", "/picture/erase"):
        with LOCK:
            return picture_action(action, d)
    if action == "/series/draft":
        return draft_from_series(d["series"])
    if action in ("/studio/load", "/studio/save"):
        with SESSION_LOCK:
            return studio_session(action, d)
    if action == "/studio/frames":
        return studio_frames(d)
    if action == "/studio/missing":
        return missing_editor_frames(d.get("frames"))
    if action == "/studio/release":
        with SUBMISSIONS:
            return release_preview(d.get("tab_id"))
    if action == "/picture":
        return gallery_details(d)
    if action in ("/projects", "/project/current", "/project/open", "/project/save", "/project/new", "/project/delete"):
        with SESSION_LOCK, LOCK:
            return project_command(action, d)
    if action == "/loras":
        arch = d.get("architecture", "unknown")
        if "style_family" in d:
            arch = cards.style_architecture(d["style_family"])
        return lora_catalog(arch)
    with LOCK:
        if action == "/validate":
            cast, *_ = compile_scenes(d)
            return {"cast_size": len(cast)}
        if action == "/preview":
            _, rows, ways = prepare(d, 3, preview=True)
            prefix = quality_prompt(d)
            return {"samples": [describe(with_quality(row, prefix)) for row in rows],
                    "cast_size": sum(c["enabled"] for c in card_snapshot(d)["characters_cards"]) if "scenes" in d else None,
                    "roles": [row.get("cast", []) if "scene" in row and
                              ROLE.search(d["scenes"][row["scene"]-1]["prompt"]) else [] for row in rows],
                    "looks": [list(zip(row.get("cast", []), row.get("appearances", []))) for row in rows],
                    "scenes": [row.get("scene") for row in rows],
                    "scene_guidance": [row.get("guidance") for row in rows],
                    "scene_loras": [row.get("loras") for row in rows],
                    "characters": [row.get("characters") for row in rows], "combinations": ways}
        if action == "/pause":
            if d.get("job_id") and d["job_id"] != JOBS.series.get("job",{}).get("id"):
                raise ValueError("Активная серия уже сменилась.")
            if JOBS.series["busy"]:
                JOBS.series["stop"] = True
        elif action == "/folder" and (JOBS.folder or JOBS.task.get("series")):
            series = JOBS.task.get("result", {}).get("series") or JOBS.task.get("series")
            directory = image_directory(series or JOBS.folder.name)
            if sys.platform == "win32":
                os.startfile(str(directory))
            else:
                subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open",str(directory)])
        elif action == "/resume":
            if task_running() or not unfinished():
                raise ValueError("Нет приостановленной серии.")
            if "project_id" in d and d["project_id"] != JOBS.series.get("project_id", ""):
                raise ValueError("Для продолжения выберите проект, в котором запущена генерация.")
            if JOBS.series["options"]["sampler"]!=sampler:
                # Preserve the actual sampler for completed images when resuming with new settings.
                queue=series_queue(JOBS.folder.name)
                for row in queue["images"][:JOBS.series["done"]]:
                    row.setdefault("sampler",JOBS.series["options"]["sampler"])
                queue["options"]["sampler"]=sampler
                save_json(series_file(JOBS.folder, "queue.json"),queue)
                JOBS.series["options"]["sampler"]=sampler
            run_series(None)
        elif action != "/state":
            raise ValueError("Неизвестная команда.")
        return dict(JOBS.series, task=task_snapshot())


EDITOR_MODULES = ("api", "dom", "hints", "layout", "sizes", "scenes", "gallery", "controls", "references",
                  "reference-library", "pose", "lab", "video", "retouch", "mask-preview")
EDITOR_FEATURES = ("editor.js", "workspace.js", "cards.js", "animadex.js", "tagger.js", "assistant.js",
                   "prompt-tags.js", "model-catalog.js", "mobile-share.js")
EDITOR_SCRIPTS = tuple("editor/" + name + ".js" for name in EDITOR_MODULES)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send_data(self, data, mime, status=200):
        self.send_response(status)
        self.send_header("Content-Type",mime)
        self.send_header("Content-Length",str(len(data)))
        self.send_header("Cache-Control","no-store")
        embedded = self.path == "/workspace"
        self.send_header("X-Frame-Options","SAMEORIGIN" if embedded else "DENY")
        self.send_header("X-Content-Type-Options","nosniff")
        scripts = "'unsafe-inline' 'self'" if embedded else "'unsafe-inline'"
        self.send_header("Content-Security-Policy","default-src 'self'; img-src 'self' blob:; style-src 'unsafe-inline'; script-src " + scripts + "; frame-ancestors " + ("'self'" if embedded else "'none'") + "; form-action 'none'")
        try:
            self.end_headers()
            self.wfile.write(data)
        except (ConnectionAbortedError, ConnectionResetError, BrokenPipeError):
            # Closing a tab may cancel its in-flight preview and task requests.
            return

    def valid_host(self):
        return self.headers.get("Host") == "127.0.0.1:"+str(self.server.server_port)

    def do_GET(self):
        if not self.valid_host():
            return self.send_error(403)
        if self.path.startswith("/model-cover/"+TOKEN+"/"):
            try:
                body, mime = MODEL_CATALOG.cover(self.path.rsplit("/", 1)[-1])
            except (OSError, ValueError, http.client.HTTPException):
                return self.send_data(b"", "image/jpeg", 404)
            return self.send_data(body, mime)
        ui = UI
        def read(name):
            return (ui / name).read_text(encoding="utf-8")

        if self.path[1:] in EDITOR_SCRIPTS or (DEV and self.path[1:] in EDITOR_FEATURES):
            return self.send_data(read(self.path[1:]).encode(), "text/javascript; charset=utf-8")
        if DEV and self.path == "/__dev":
            names = ("shell.css","editor.css","workspace.css","cards.css","animadex.css","tagger.css","assistant.css","prompt-tags.css","model-catalog.css","updates.css","model-catalog.js","shell.js","editor.js",
                     "workspace.js","cards.js","animadex.js","tagger.js","assistant.js","prompt-tags.js","index.html","workspace.html","icon.svg","manaphy.svg","styles.json","mobile-share.js","qr.js") + EDITOR_SCRIPTS
            stamps = [str((ui / name).stat().st_mtime_ns) for name in names]
            return self.send_data(json.dumps(stamps).encode(), "application/json")
        if DEV and self.path in ("/__shell.css", "/__editor.css"):
            css = read("shell.css") if self.path == "/__shell.css" else read("editor.css")+"\n"+read("workspace.css")+"\n"+read("cards.css")+"\n"+read("animadex.css")+"\n"+read("tagger.css")+"\n"+read("assistant.css")+"\n"+read("prompt-tags.css")+"\n"+read("model-catalog.css")
            return self.send_data((css+"\n"+read("updates.css")).encode(), "text/css; charset=utf-8")
        if self.path == "/":
            shell = read("index.html").replace("SHELL_CSS", read("shell.css")+"\n"+read("updates.css"))
            script = "const desktop=" + json.dumps(DESKTOP) + ";\n" + read("shell.js")
            script = script.replace("PANEL_WIDTHS_HERE", json.dumps(interface_widths()))
            if DEV:
                script += "\n" + read("dev.js")
            shell = shell.replace("SHELL_JS", script).replace("THEME_HERE",interface_theme()).replace("TOKEN_HERE", TOKEN)
            prefs = json.dumps(interface_preferences()).replace("<", "\\u003c")
            shell = shell.replace("PREFERENCES_HERE", prefs)
            return self.send_data(shell.encode(),"text/html; charset=utf-8")
        if self.path in ("/icon.svg", "/manaphy.svg"):
            return self.send_data((ui/self.path[1:]).read_bytes(),"image/svg+xml")
        if re.fullmatch(r"/styles/[a-z0-9-]+\.webp", self.path):
            try:
                preview = (ui / self.path[1:]).read_bytes()
            except OSError:
                return self.send_error(404)
            return self.send_data(preview, "image/webp")
        if self.path == "/workspace":
            page = read("workspace.html").replace("EDITOR_CSS", read("editor.css")+"\n"+read("workspace.css")+"\n"+read("cards.css")+"\n"+read("animadex.css")+"\n"+read("tagger.css")+"\n"+read("assistant.css")+"\n"+read("prompt-tags.css")+"\n"+read("model-catalog.css")+"\n"+read("updates.css"))
            entry = "import '/editor.js';" if DEV else read("editor.js")
            page = page.replace("EDITOR_JS", entry).replace("QR_JS", read("qr.js"))
            groups = []
            for title, families in cards.STYLE_GROUPS.items():
                options = "".join(
                    f'<option value="{key}" data-profiles="{" ".join(cards.STYLE_PROFILES[key])}">{html.escape(label)}</option>'
                    for key, label in families.items())
                groups.append(f'<optgroup label="{html.escape(title)}">{options}</optgroup>')
            page = page.replace("STYLE_FAMILIES_HERE", "".join(groups))
            page = page.replace("STYLE_PRESETS_HERE", read("styles.json").replace("<", "\\u003c"))
            page = page.replace("TOKEN_HERE", TOKEN).replace("THEME_HERE", interface_theme())
            page = page.replace("WAN5_NEGATIVE_HERE", html.escape(video.WAN5_NEGATIVE))
            page = page.replace("WAN5_CFG_HERE", str(video.WAN5_CFG))
            page = page.replace("UPSCALERS_HERE", "".join(
                f'<option value="{html.escape(key)}">{html.escape(label)}</option>'
                for key, label in comfy.upscale_methods().items()))
            page = page.replace("VIDEO_PROFILES_HERE", "".join(
                f'<option value="{key}" data-cfg="{p.get("cfg", "")}" data-steps="{p.get("steps", "")}">{html.escape(p["label"])}</option>'
                for key, p in video.PROFILES.items()))
            page = page.replace("PRO_STEPS_HERE", str(video.PROFILES["wan5b_pro"]["steps"]))
            page = page.replace("LORA_MAX_HERE", str(LORA_MAX_WEIGHT))
            page = page.replace("SCENE_SET_LIMIT_HERE", str(SCENE_SET_LIMIT))
            return self.send_data(page.replace("HEIGHTS_HERE", json.dumps(interface_heights()).replace("<", "\\u003c")).encode(),"text/html; charset=utf-8")
        if self.path.startswith(("/avatar/"+TOKEN+"/", "/animadex/"+TOKEN+"/")):
            try:
                digest = self.path.split("/", 3)[3]
                blob = (cards.thumbnail(digest) if self.path.startswith("/animadex/")
                        else cards.avatar_path(ROOT, digest).read_bytes())
            except (ValueError, OSError):
                blob = None
            try:
                return self.send_data(blob, "image/webp") if blob else self.send_error(404)
            except ConnectionError:
                # The catalogue may have changed pages while the thumbnail was in flight.
                return
        if self.path.startswith("/preview/"+TOKEN+"/"):
            with LOCK:
                preview = JOBS.live_request and JOBS.live_request.get("preview")
            if not preview or self.path.split("/", 3)[3] != preview[0]:
                return self.send_data(b"", "application/octet-stream", 204)
            return self.send_data(preview[2], preview[1])
        if self.path.startswith("/video/"+TOKEN+"/"):
            return stream_video(self,self.path.split("/",3)[3])
        if self.path.startswith("/studio/video-image/"+TOKEN+"/"):
            try:
                path = video_inputs() / cards.key(self.path.split("/", 4)[4], 64)
                if path.is_symlink() or path.stat().st_size > 32*1024*1024:
                    return self.send_error(404)
                raw = path.read_bytes()
                return self.send_data(raw, video_image_type(raw))
            except (OSError, ValueError):
                return self.send_error(404)
        if self.path.startswith("/control/"+TOKEN+"/"):
            try:
                with CONTROL_FILES:
                    raw = control_file(self.path.split("/",3)[3]).read_bytes()
                return self.send_data(raw,"image/png")
            except (ValueError,OSError):
                return self.send_error(404)
        if self.path.startswith(("/thumb/gallery/" + TOKEN + "/", "/thumb/trash/" + TOKEN + "/",
                                 "/thumb/control/" + TOKEN + "/")):
            try:
                if self.path.startswith("/thumb/control/"):
                    with CONTROL_FILES:
                        path = control_file(self.path.split("/", 4)[4])
                else:
                    _, _, area, _, series, filename = self.path.split("/")
                    path = gallery_file(series, filename, area == "trash")
                blob = THUMBNAILS.get(path)
            except (ValueError, OSError, SyntaxError, Image.DecompressionBombError):
                return self.send_error(404)
            return self.send_data(blob, "image/webp")
        if self.path.startswith(("/gallery/" + TOKEN + "/", "/trash/" + TOKEN + "/")):
            try:
                _, area, _, series, filename = self.path.split("/")
                path = gallery_file(series, filename, area == "trash")
                blob = path.read_bytes()
            except (ValueError, OSError):
                return self.send_error(404)
            return self.send_data(blob, "image/" + ("jpeg" if path.suffix==".jpg" else path.suffix[1:]))
        with LOCK:
            p = JOBS.last_image
            if p and self.path == "/last/"+p.name and p.is_file():
                blob = p.read_bytes()
            else:
                blob = None
        if blob is not None:
            return self.send_data(blob, "image/"+("jpeg" if p.suffix==".jpg" else p.suffix[1:]))
        self.send_error(404)

    def do_POST(self):
        if not self.valid_host() or self.headers.get("X-Session") != TOKEN:
            return self.send_error(403)
        try:
            n = int(self.headers.get("Content-Length", "0"))
            if self.path.startswith("/model-catalog/import/"):
                name = unquote(self.headers.get("X-Model-Name", ""), errors="strict")
                target = self.path.removeprefix("/model-catalog/import/")
                data = MODEL_CATALOG.import_model(self.rfile, n, name, target)
                return self.send_data(json.dumps(data).encode(), "application/json")
            upload = self.path.startswith("/control/process/") or self.path in ("/tagger", "/studio/video-image")
            limit = 4000000 if self.path in ("/model-catalog/header", "/cards/save", "/cards/update", "/cards/cover", "/project/save", "/validate", "/preview", "/start") else 500000
            if self.path == "/studio/save":
                limit = 64000000
            if not 0 < n <= (32*1024*1024 if upload else 9*1024*1024 if self.path=="/video/start" else limit):
                raise ValueError("Слишком большой запрос.")
            body = self.rfile.read(n)
            if self.path == "/tagger":
                data = tag_image(body)
            elif self.path == "/studio/video-image":
                video_image_type(body)
                key = hashlib.sha256(body).hexdigest()
                with LOCK:
                    atomic_write(video_inputs() / key, body)
                data = {"key": key}
            elif self.path == "/control/process/retouch":
                data = dict(source=store_preview(retouch.normalize(body)))
                if recipe := uploaded_recipe(self.headers.get("X-Genesect-File", ""), body):
                    data["recipe"] = recipe
            elif upload:
                data = prepare_control(self.path.split("/")[-1], body)
            else:
                request = json.loads(body)
                if not isinstance(request, dict):
                    raise ValueError("Ожидается объект JSON.")
                data = command(self.path, request)
            code = 200
        except Exception as ex:
            code, data = diagnostics.response(ex, self.path.split("/", 2)[1].split("?")[0])
        self.send_data(json.dumps(data).encode(), "application/json", code)
