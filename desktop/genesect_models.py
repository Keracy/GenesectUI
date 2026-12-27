"""Model discovery and verified local installs for the bundled ComfyUI."""
import http.client
import concurrent.futures
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from contextlib import contextmanager, suppress
from urllib import error, parse, request

SERVICES = {"civitai": "civitai.com", "hf": "huggingface.co"}
TYPES = {"checkpoint": "Checkpoint", "lora": "LORA", "upscaler": "Upscaler"}
REPO = re.compile(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,95}/[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,95}")
MAX_JSON = 32 * 1024**2


def checked_url(url, host, redirect=False):
    parsed = parse.urlsplit(url)
    allowed = parsed.hostname == host
    if redirect and parsed.hostname:
        tails = (".huggingface.co", ".hf.co", ".xethub.hf.co") if host == SERVICES["hf"] else (
            ".civitai.com", ".civitai.net", ".r2.cloudflarestorage.com")
        allowed |= parsed.hostname.endswith(tails)
    if not allowed or parsed.scheme != "https" or parsed.username is not None or parsed.port not in (443, None):
        raise ValueError("Сервис вернул неподдерживаемый адрес файла.")
    return url


class Redirect(request.HTTPRedirectHandler):
    def __init__(self, host):
        self.host = host

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        checked_url(newurl, self.host, True)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def connect(provider, url, token, byte_range=None):
    host = SERVICES[provider]
    req = request.Request(checked_url(url, host), headers={"User-Agent": "Genesect/1.0", "Accept-Encoding": "identity"})
    if byte_range:
        req.add_header("Range", byte_range)
    if token:
        # Never pass an API key to the storage/CDN redirect.
        req.add_unredirected_header("Authorization", "Bearer " + token)
    try:
        return request.build_opener(Redirect(host)).open(req, timeout=30)
    except error.HTTPError as exc:
        exc.close()
        if exc.code in (401, 403):
            raise ValueError("Нет доступа. Проверьте токен и условия доступа на странице модели.") from None
        if exc.code == 429:
            raise ValueError("Сервис ограничил частоту запросов. Попробуйте позже.") from None
        if exc.code == 404:
            raise ValueError("Модель или версия не найдена.") from None
        raise ValueError(f"Ошибка сервиса · HTTP {exc.code}") from None
    except OSError:
        raise ValueError("Не удалось подключиться к сервису. Проверьте соединение.") from None


def api(provider, path, token, **query):
    url = "https://" + SERVICES[provider] + path
    if query:
        url += "?" + parse.urlencode(query)
    with connect(provider, url, token) as response:
        return read_json(response)


def read_json(response):
    raw = response.read(MAX_JSON+1)
    if len(raw) > MAX_JSON:
        raise ValueError("Слишком большой ответ каталога. Уточните запрос.")
    try:
        return json.loads(raw)
    except ValueError:
        raise ValueError("Сервис не вернул данные каталога. Проверьте доступ и токен.") from None


def repo_id(value):
    if not isinstance(value, str) or not REPO.fullmatch(value) or ".." in value:
        raise ValueError("Проверьте имя репозитория Hugging Face.")
    return value


def model_id(value):
    if not re.fullmatch(r"[1-9]\d{0,14}", str(value), re.ASCII):
        raise ValueError("Проверьте номер модели Civitai.")
    return str(value)


SORTS = {"downloads": ("Most Downloaded", "downloads"), "rating": ("Highest Rated", "likes"),
         "recent": ("Newest", "lastModified")}
PERIODS = {"AllTime": 0, "Year": 365, "Month": 30, "Week": 7, "Day": 1}
BASES = {"SD 1.5": "sd15", "SDXL 1.0": "sdxl", "Pony": "pony", "Illustrious": "illustrious",
         "NoobAI": "noobai", "Flux.1 D": "flux", "SD 3.5": "sd3.5"}
FORMATS = ("", "SafeTensor", "PickleTensor", "GGUF", "Diffusers", "Core ML", "ONNX", "Other")
HF_FORMAT_TAGS = {"GGUF": "gguf", "Core ML": "coreml", "ONNX": "onnx", "Diffusers": "diffusers"}
ENV_KEYS = {"civitai": "CIVITAI_API_KEY", "hf": "HF_TOKEN", "openai": "OPENAI_API_KEY"}


def protect(raw, decrypt=False):
    """Encrypt for this Windows user. No key is ever returned to the webview."""
    import ctypes as c
    from ctypes import wintypes as w

    class Blob(c.Structure):
        _fields_ = [("length", w.DWORD), ("data", c.c_void_p)]

    buffer = c.create_string_buffer(raw)
    src, dest = Blob(len(raw), c.addressof(buffer)), Blob()
    func = c.windll.crypt32.CryptUnprotectData if decrypt else c.windll.crypt32.CryptProtectData
    if not func(c.byref(src), None, None, None, None, 1, c.byref(dest)):
        raise ValueError("Windows не удалось прочитать или сохранить ключ. Введите его заново.")
    try:
        return c.string_at(dest.data, dest.length)
    finally:
        c.windll.kernel32.LocalFree(c.c_void_p(dest.data))


def access(folder, provider, action, data):
    path = folder / (provider + ".dpapi")
    variable = ENV_KEYS[provider]
    if action == "save-key":
        value = validate_token(data.get("token", ""))
        if not value:
            raise ValueError("Введите ключ.")
        encrypted = protect(value.encode("ascii"))
        folder.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=folder, delete=False) as out:
            out.write(encrypted)
        try:
            os.replace(out.name, path)
        finally:
            Path(out.name).unlink(missing_ok=True)
    if action == "forget-key":
        path.unlink(missing_ok=True)
    return dict(saved=path.is_file(), env=bool(os.environ.get(variable, "").strip()), variable=variable)


def validate_token(token):
    if not isinstance(token, str) or not re.fullmatch(r"[!-~]{0,512}", token):
        raise ValueError("Проверьте токен доступа.")
    return token


def resolve_key(folder, provider, data):
    if data.get("token"):
        return validate_token(data["token"])
    source = data.get("access", "public")
    if source == "env":
        token = os.environ.get(ENV_KEYS[provider], "").strip()
    elif source == "saved" and folder is not None:
        path = folder / (provider + ".dpapi")
        token = protect(path.read_bytes(), True).decode("ascii") if path.is_file() else ""
    elif source == "public":
        return ""
    else:
        raise ValueError("Проверьте источник ключа.")
    if not token:
        raise ValueError("Ключ недоступен. Обновите способ доступа.")
    return validate_token(token)


def page(provider, token, params):
    path = "/api/v1/models" if provider == "civitai" else "/api/models"
    url = "https://" + SERVICES[provider] + path + "?" + parse.urlencode(params, doseq=True)
    with connect(provider, url, token) as response:
        payload = read_json(response)
        if provider == "civitai":
            meta = payload.get("metadata") or {}
            cursor = meta.get("nextCursor")
            if not cursor and meta.get("nextPage"):
                cursor = parse.parse_qs(parse.urlsplit(meta["nextPage"]).query).get("cursor", [""])[0]
            return payload["items"], str(cursor or "")
        link = re.search(r'<([^>]+)>;\s*rel="next"', response.headers.get("Link", ""))
        cursor = parse.parse_qs(parse.urlsplit(link[1]).query).get("cursor", [""])[0] if link else ""
        return payload, cursor


def file_format(path):
    path = path.lower()
    if path.endswith(".safetensors"):
        return "SafeTensor"
    if path.endswith((".ckpt", ".pt", ".pth", ".bin", ".pkl", ".pickle")):
        return "PickleTensor"
    if path.endswith(".gguf"):
        return "GGUF"
    if path.endswith(".onnx"):
        return "ONNX"
    if path.endswith((".mlmodel", ".mlpackage", ".mlmodelc", ".mlpackage.zip", ".mlmodelc.zip")):
        return "Core ML"
    if path.endswith((".ggml", ".npz", ".msgpack", ".h5", ".tflite", ".ot", ".pdparams", ".sft")):
        return "Other"
    return ""


def civ_format(f):
    if f.get("type") != "Model" or any(f.get(k) == "Danger" for k in ("pickleScanResult", "virusScanResult")):
        return ""
    declared = (f.get("metadata") or {}).get("format")
    if declared:
        return declared if declared in FORMATS else "Other"
    return file_format(f.get("name", "")) or "Other"


def civ_images(version, nsfw, width):
    for image in version.get("images") or []:
        if not isinstance(image, dict) or image.get("type", "image") != "image":
            continue
        if not nsfw and (image.get("nsfwLevel", 99) != 1 or image.get("nsfw") is True):
            continue
        url = image.get("url")
        if isinstance(url, str) and url.startswith("https://image.civitai.com/"):
            yield re.sub(r"/(?:original=true|width=\d+[^/]*)/", f"/width={width}/", url)


def civ_cover(versions, base, nsfw):
    # A release can have no samples even when earlier releases for this base do.
    for version in versions:
        if version.get("baseModel") != base:
            continue
        cover = next(civ_images(version, nsfw, 450), "")
        if cover:
            return cover
    return ""


def civ_item(model, data):
    if model.get("nsfw") and not data.get("nsfw"):
        return
    kind = str(model.get("type", "")).lower()
    if kind not in TYPES or data["kind"] not in ("all", kind):
        return
    base, fmt = data.get("base"), data.get("format", "")
    versions = model.get("modelVersions", [])
    for version in versions:
        if base and base != version.get("baseModel"):
            continue
        if not any(actual and (not fmt or actual == fmt) for actual in map(civ_format, version.get("files", []))):
            continue
        cover = civ_cover([version, *(v for v in versions if v is not version)], version.get("baseModel"), data.get("nsfw"))
        return dict(id=model_id(model["id"]), kind=kind, name=model["name"],
                    author=(model.get("creator") or {}).get("username", ""), cover=cover,
                    base=version.get("baseModel", ""), version_id=version.get("id"),
                    downloads=(model.get("stats") or {}).get("downloadCount", 0))


def hf_format(path):
    path = path.lower()
    parts = path.split("/")
    if any(p in {"", ".", ".."} for p in parts):
        return ""
    if parts[-1] == "model_index.json":
        return "Diffusers"
    if path.endswith((".onnx", ".mlmodel")) or any(p.endswith(".mlmodelc") for p in parts) and parts[-1] == "model.mil":
        return "ONNX" if path.endswith(".onnx") else "Core ML"
    if any(p.endswith((".mlpackage", ".mlmodelc")) for p in parts):
        return ""
    if set(parts[:-1]) & {"unet", "vae", "text_encoder", "text_encoder_2", "transformer", "safety_checker",
                          "diffusion_models", "text_encoders", "controlnet", "scheduler"}:
        return ""
    if re.search(r"-\d+-of-\d+\.(safetensors|bin)$", path) or parts[-1] in {"optimizer.pt", "training_args.bin", "scheduler.pt"}:
        return ""
    return file_format(path)


def hf_kind(path, tags, repo):
    name = (repo.split("/")[-1] + "/" + path).lower()
    if "lora" in tags or "lora" in path.lower() or "adapter_model" in path.lower() or re.search(r"\blora\b", name):
        return "lora"
    if (path.lower().endswith((".safetensors", ".pth", ".pt"))
            and not re.search(r"latent|diffusion|controlnet|(?:^|[-_ /])(?:vae|wan|ltx|unet|clip|flux|sdxl)[-_. /0-9]", name)
            and not {"latent-upscaler", "video-super-resolution", "diffusers"}.intersection(tags)
            and ({"upscaler", "upscaling", "esrgan"}.intersection(tags)
                 or re.search(r"upscal|esrgan|ultrasharp|animesharp|remacri|real[-_]?cugan|swinir|(?:^|/)[248]x[-_ ]", name)
                 or "super-resolution" in tags and path.lower().endswith((".pth", ".pt")))):
        return "upscaler"
    return "checkpoint"


def hf_images(repo, revision, files):
    for path in files:
        if (path.lower().endswith((".jpg", ".jpeg", ".png", ".webp")) and ".." not in path
                and not path.startswith("/") and "\\" not in path):
            yield f"https://huggingface.co/{repo}/resolve/{revision}/" + parse.quote(path)


def hf_adult(repo, tags):
    return re.search("nsfw|porn|xxx", repo, re.I) or any(
        t.casefold() in {"nsfw", "adult", "explicit", "not-for-all-audiences"} for t in tags)


def hf_item(model, data):
    repo = model.get("id", "")
    if not REPO.fullmatch(repo):
        return
    tags = model.get("tags", [])
    if not data.get("nsfw") and hf_adult(repo, tags):
        return
    days = PERIODS[data.get("period", "AllTime")]
    if days and model.get("lastModified", "") < time.strftime("%Y-%m-%d", time.gmtime(time.time()-days*86400)):
        return
    files = [s["rfilename"] for s in model.get("siblings", [])]
    fmt = data.get("format")
    kinds = {hf_kind(p, tags, repo) for p in files if (actual := hf_format(p)) and (not fmt or actual == fmt)}
    if not kinds or data["kind"] != "all" and data["kind"] not in kinds:
        return
    kind = data["kind"] if data["kind"] != "all" else next(k for k in ("upscaler","checkpoint","lora") if k in kinds)
    author, name = repo.split("/")
    base = next((t.split(":", 1)[1] for t in tags if t.startswith("base_model:") and "/" in t), "")
    cover = next(hf_images(repo, "main", files), "")
    return dict(id=repo, kind=kind, name=name, author=author, base=base or data.get("base", ""),
                cover=cover,
                downloads=model.get("downloads", 0))


def search(provider, data, token):
    value = data.get("query", "")
    if not isinstance(value, str) or len(value) > 400:
        raise ValueError("Сократите запрос поиска.")
    value = value.strip()
    if "://" in value:
        raise ValueError("Ищите по названию модели, автору или тегу.")
    sort, period, base = data.get("sort", "downloads"), data.get("period", "AllTime"), data.get("base", "")
    cursor, kind = data.get("cursor", ""), data["kind"]
    if (sort not in SORTS or period not in PERIODS or base and base not in BASES
            or not isinstance(cursor, str) or len(cursor) > 4096 or type(data.get("nsfw", False)) is not bool):
        raise ValueError("Проверьте фильтры каталога.")
    fmt = data.get("format", "")
    params = dict(limit=24)
    if cursor:
        params["cursor"] = cursor
    if provider == "civitai":
        params.update(types=list(TYPES.values()) if kind == "all" else TYPES[kind],
                      sort=SORTS[sort][0], period=period)
        if not data.get("nsfw"):
            params["nsfw"] = "false"
        if base:
            params["baseModels"] = base
        if fmt:
            # Civitai parses a single fileFormats value as a string and rejects it.
            params["fileFormats"] = [fmt, fmt]
        if value:
            key = {"@": "username", "#": "tag"}.get(value[0], "query")
            params[key] = value if key == "query" else value[1:]
        convert = civ_item
    else:
        params.update(full="true", sort=SORTS[sort][1], direction=-1, limit=40)
        if kind != "upscaler" and (kind != "all" or not value):
            params["pipeline_tag"] = "text-to-image"
        filters = ["lora"] if kind == "lora" else []
        if kind == "upscaler" and not value:
            params["search"] = "upscaler"
        if fmt in HF_FORMAT_TAGS:
            filters.append(HF_FORMAT_TAGS[fmt])
        if base:
            filters.append(BASES[base])
        if value.startswith("#"):
            filters.append(value[1:])
        elif value:
            params["author" if value.startswith("@") else "search"] = value.removeprefix("@")
        if filters:
            params["filter"] = filters
        convert = hf_item
    raw, next_cursor = page(provider, token, params)
    return dict(items=[item for m in raw if (item := convert(m, data))], cursor=next_cursor if next_cursor != cursor else "")


def candidates(provider, kind, ident, token, fmt="", base="", nsfw=False):
    if provider == "civitai":
        model = api(provider, "/api/v1/models/" + model_id(ident), token)
        if model.get("type") != TYPES[kind]:
            raise ValueError("Выберите соответствующий тип модели.")
        for version in model.get("modelVersions", []):
            if base and base != version.get("baseModel"):
                continue
            samples = gallery(civ_images(version, nsfw, 1024)) if nsfw or not model.get("nsfw") else []
            for f in version.get("files", []):
                actual = civ_format(f)
                if not actual or (fmt and fmt != actual) or not f.get("name"):
                    continue
                yield dict(name=f["name"], format=actual, url=f.get("downloadUrl", ""), version=version["name"], version_id=version.get("id"),
                           base=version.get("baseModel", ""), triggers=version.get("trainedWords") or [], samples=samples,
                           sha=(f.get("hashes") or {}).get("SHA256"), size=round((f.get("sizeKB") or 0)*1024))
        return
    repo = repo_id(ident)
    model = api(provider, "/api/models/"+repo, token, blobs="true")
    revision = model["sha"]
    if not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("Не удалось определить версию репозитория.")
    samples = []
    if nsfw or not hf_adult(repo, model.get("tags", [])):
        samples = gallery(hf_images(repo, revision, (s["rfilename"] for s in model["siblings"])))
    for f in model["siblings"]:
        path = f["rfilename"]
        actual = hf_format(path)
        if not actual or (fmt and fmt != actual):
            continue
        if hf_kind(path, model.get("tags", []), repo) != kind:
            continue
        lfs = f.get("lfs") or {}
        name = path.split("/")[-1]
        if name.lower() in ("pytorch_lora_weights.safetensors", "model.safetensors", "adapter_model.safetensors"):
            name = repo.split("/")[1] + "-" + name
        yield dict(name=name, format=actual, version=path, url=f"https://huggingface.co/{repo}/resolve/{revision}/"+parse.quote(path),
                   base="", triggers=[], samples=samples, size=0 if actual=="Diffusers" else f.get("size") or 0, sha=lfs.get("sha256"))


def gallery(urls):
    samples = []
    for url in urls:
        if url not in samples:
            samples.append(url)
            if len(samples) == 16:
                break
    return samples


def filename(name, kind=None):
    if (not isinstance(name, str) or not re.fullmatch(r'[^<>:"/\\|?*\x00-\x1f]{1,170}\.(?:safetensors|pth|pt)', name, re.I)
            or kind != "upscaler" and not name.lower().endswith(".safetensors")
            or name.startswith(".") or name.strip() != name
            or re.fullmatch(r"CON|PRN|AUX|NUL|COM\d|LPT\d", name.split(".")[0].strip(), re.I)):
        raise ValueError("Неподдерживаемое имя файла модели.")
    return name


def import_destination(target):
    if target not in ("image", "video", "checkpoint", "upscaler"):
        raise ValueError("Выберите тип модели.")
    return ("lora" if target in ("image", "video") else target), target == "video"


def verify_upscaler_weights(path, extension):
    import torch
    from spandrel import ImageModelDescriptor, ModelLoader
    torch.set_num_threads(1)
    if extension == ".safetensors":
        from safetensors.torch import load_file
        state = load_file(path, device="cpu")
    else:
        state = torch.load(path, map_location="cpu", weights_only=True)
    if "state_dict" in state:
        state = state["state_dict"]
    if "module.layers.0.residual_group.blocks.0.norm1.weight" in state:
        state = {k.removeprefix("module."): v for k, v in state.items()}
    model = ModelLoader().load_from_state_dict(state)
    if not isinstance(model, ImageModelDescriptor) or model.scale <= 1:
        raise ValueError("Not a single image upscaler")


def check_weights(path, kind, extension=""):
    if kind == "upscaler":
        # Keep PyTorch out of the desktop host. Never retry with unrestricted pickle loading.
        try:
            result = subprocess.run([sys.executable, "-I", "-B", __file__, "--check-upscaler", str(path), extension],
                                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                                    timeout=120, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except (OSError, subprocess.TimeoutExpired):
            raise ValueError("Не удалось запустить или завершить проверку апскейлера.") from None
        if result.returncode:
            raise ValueError("Не удалось прочитать апскейлер. Нужна поддерживаемая ComfyUI модель увеличения изображений.")
        return
    from safetensors import safe_open
    try:
        with safe_open(str(path), framework="numpy") as sf:
            keys = sf.keys()
    except Exception:
        raise ValueError("Файл не является корректной моделью SafeTensors.") from None
    adapter = any("lora" in k.lower() or "lokr_" in k or "hada_" in k for k in keys)
    if not keys or (kind == "checkpoint" and adapter) or (kind == "lora" and not adapter):
        raise ValueError("Содержимое файла не соответствует выбранному типу модели.")


def publish(temp, target):
    # Never overwrite a file created while a transfer was in progress.
    if os.name == "nt":
        os.rename(temp, target)
    else:
        os.link(temp, target)


class Catalog:
    def __init__(self, models, *, loras=None, checkpoints=None, upscalers=None):
        self.models = Path(models)
        self.checkpoints = Path(checkpoints) if checkpoints else self.models / "checkpoints"
        self.upscalers = Path(upscalers) if upscalers else self.models / "upscale_models"
        self.loras = Path(loras) if loras else self.models / "loras"
        self.lock = threading.Lock()
        self.offers = {}
        self.covers = {}
        self.samples = {}
        self.state = {"phase": "idle"}
        self.stop = threading.Event()
        self.worker = None

    def destination(self, kind, name, video=False):
        if kind in ("text_encoders", "vae"):
            return self.checkpoints.parent / kind / filename(name)
        if kind == "upscaler":
            return self.upscalers / filename(name, kind)
        if kind == "checkpoint":
            return self.checkpoints / filename(name)
        folder = self.loras / "Video" if video else self.loras
        return folder / filename(name)

    def installed(self, kind, name, video=False):
        path = self.destination(kind, name, video)
        if kind in ("text_encoders", "vae"):
            return path.exists() or (self.models / kind / path.name).exists()
        if kind == "checkpoint" and (self.models / "diffusion_models" / path.name).is_file():
            return True
        if kind == "upscaler":
            return path.exists() or (self.models / "upscale_models" / path.name).exists()
        # Older versions installed both kinds in ComfyUI's own model directories.
        legacy = (self.models / "checkpoints" / path.name if kind == "checkpoint" else
                  self.models / "loras" / path.relative_to(self.loras))
        return path.exists() or legacy.exists()

    def check_destination(self, kind, name, video, size):
        target = self.destination(kind, name, video)
        target.parent.mkdir(parents=True, exist_ok=True)
        if self.installed(kind, name, video):
            raise ValueError("Файл с таким именем уже установлен.")
        if shutil.disk_usage(target.parent).free < size:
            raise ValueError("Недостаточно места на диске.")
        return target

    @contextmanager
    def stage(self, kind, name, video, size):
        target = self.check_destination(kind, name, video, size)
        out = tempfile.NamedTemporaryFile(dir=target.parent, suffix=".part", delete=False)
        try:
            yield out, target
        finally:
            out.close()
            with suppress(OSError):
                Path(out.name).unlink(missing_ok=True)

    def import_model(self, stream, size, name, destination):
        kind, video = import_destination(destination)
        if size <= 0:
            raise ValueError("Файл модели пуст.")
        try:
            with self.stage(kind, name, video, size) as (out, target):
                with out:
                    remaining = size
                    while remaining:
                        chunk = stream.read(min(remaining, 1024*1024))
                        if not chunk:
                            raise ValueError("Файл передан не полностью.")
                        out.write(chunk)
                        remaining -= len(chunk)
                check_weights(out.name, kind, target.suffix.lower())
                publish(out.name, target)
        except FileExistsError:
            raise ValueError("Файл с таким именем уже установлен.") from None
        except OSError:
            raise ValueError("Не удалось скопировать модель. Проверьте доступ к файлу и свободное место.") from None
        return dict(name=name, video=video)

    def active(self):
        return self.state["phase"] in ("running", "stopping")

    def image_key(self, url, *, sample=False):
        key = hashlib.sha256(url.encode()).hexdigest()
        # A long version list must not evict covers still waiting to load in the grid.
        registry, limit = (self.samples, 8192) if sample else (self.covers, 1600)
        with self.lock:
            registry.pop(key, None)
            registry[key] = url
            if len(registry) > limit:
                registry.pop(next(iter(registry)))
        return key

    def cover(self, key):
        with self.lock:
            url = self.covers.get(key) or self.samples.get(key)
        if not url:
            raise ValueError("Нет обложки.")
        # Only catalog-issued image handles are accepted. Images are always anonymous.
        host = "image.civitai.com" if url.startswith("https://image.civitai.com/") else SERVICES["hf"]
        req = request.Request(checked_url(url, host), headers={"User-Agent": "Genesect/1.0"})
        with request.build_opener(Redirect(host)).open(req, timeout=14) as response:
            data = response.read(8*1024**2+1)
        if len(data) <= 8*1024**2:
            for prefix, mime in ((b"\xff\xd8\xff", "image/jpeg"), (b"\x89PNG", "image/png"), (b"RIFF", "image/webp")):
                if data.startswith(prefix):
                    return data, mime
        raise ValueError("Неизвестный формат обложки.")

    def command(self, action, data, keys=None):
        if action == "check-import":
            size = data.get("size")
            if type(size) is not int or size <= 0:
                raise ValueError("Проверьте размер файла модели.")
            kind, video = import_destination(data.get("target"))
            self.check_destination(kind, data.get("name"), video, size)
            return {}
        if action in ("status", "cancel"):
            with self.lock:
                if action == "cancel" and self.active() and data.get("job") == self.state["job"]:
                    self.state.update(phase="stopping")
                    self.stop.set()
                return self.state.copy()
        if action == "install-krea-face":
            import genesect_profiles as registry
            adapter = data.get("adapter")
            if not isinstance(adapter, str) or adapter not in registry.KREA_FACE:
                raise ValueError("Выберите адаптер лица Krea 2.")
            item = registry.KREA_FACE[adapter]
            target = self.checkpoints.parent / "References" / item["path"]
            if target.exists():
                raise ValueError("Адаптер уже существует. Проверьте папку References/Krea2.")
            return self.start_install([(target, item)])
        if action == "install-moss-face":
            import genesect_profiles as registry
            item = registry.MOSS_FACE
            target = self.checkpoints.parent / "References" / item["path"]
            if target.exists():
                raise ValueError("MOSS Ref Fast V2 уже существует. Проверьте папку References/MOSS-Image.")
            return self.start_install([(target, item)])
        if action == "install-moss-edit":
            import genesect_profiles as registry
            target = self.checkpoints.parent / "References" / registry.MOSS_EDIT
            if target.exists():
                raise ValueError("Файл MOSS-Image Edit уже существует. Проверьте папку References.")
            return self.start_install([(target, registry.MOSS_EDIT_FILE)])
        if action in ("packs", "install"):
            import genesect_profiles as registry
            packs = registry.inventory(self.models.parent, self.checkpoints.parent)
            if action == "packs":
                return dict(packs=packs)
            ids = data.get("ids")
            pack = packs.get(data.get("architecture"))
            if not pack or not isinstance(ids, list) or not 1 <= len(ids) <= len(pack):
                raise ValueError("Проверьте комплект.")
            allowed = {entry["id"] for entries in pack.values() for entry in entries}
            if not all(isinstance(key, str) and key in allowed for key in ids) or len(set(ids)) != len(ids):
                raise ValueError("Неизвестный или повторный компонент.")
            items = []
            for key, entries in pack.items():
                selected = [i for i in entries if i["id"] in ids]
                if len(selected) > 1:
                    raise ValueError("Выберите один вариант компонента.")
                if selected and not selected[0]["installed"]:
                    item = selected[0]
                    kind = "checkpoint" if key == "checkpoint" else registry.KINDS[key]
                    target = self.destination(kind, item["name"])
                    items.append((target, registry.FILES[item["id"]]))
            if not items:
                raise ValueError("Нет новых файлов для установки.")
            return self.start_install(items)
        provider, kind = data.get("provider"), data.get("kind")
        if provider not in SERVICES:
            raise ValueError("Выберите сервис.")
        if action in ("access", "save-key", "forget-key"):
            return access(keys, provider, action, data)
        if kind not in TYPES and not (kind == "all" and action == "search"):
            raise ValueError("Выберите тип модели.")
        token = resolve_key(keys, provider, data)
        fmt = data.get("format", "")
        if fmt not in FORMATS:
            raise ValueError("Выберите формат файла.")
        if action == "search":
            result = search(provider, data, token)
            for item in result["items"]:
                if item.get("cover"):
                    item["cover"] = self.image_key(item["cover"])
            return result
        if action == "files":
            items, previews = [], []
            for item in candidates(provider, kind, data.get("id"), token, fmt, data.get("base", ""), data.get("nsfw") is True):
                samples = item.pop("samples")
                supported = item["format"] == "SafeTensor" or (
                    kind == "upscaler" and item["name"].lower().endswith((".pth", ".pt", ".safetensors")))
                verified = (supported and item["size"] > 0
                            and re.fullmatch("[0-9a-fA-F]{64}", item["sha"] or ""))
                if not verified:
                    # A release without a checksum can still show examples, never issue a download ticket.
                    if len(previews) < 200:
                        preview = {k:item[k] for k in ("name", "format", "version", "base", "triggers", "size")}
                        preview["samples"] = [self.image_key(url, sample=True) for url in samples]
                        previews.append(preview)
                    continue
                try:
                    filename(item["name"], kind)
                    checked_url(item["url"], SERVICES[provider])
                except ValueError:
                    continue
                ticket = secrets.token_hex(16)
                with self.lock:
                    if len(self.offers) >= 1024:
                        self.offers.pop(next(iter(self.offers)))
                    self.offers[ticket] = (provider, kind, item, time.monotonic())
                entry = dict(ticket=ticket, installed=self.installed(kind, item["name"]),
                             samples=[self.image_key(url, sample=True) for url in samples],
                             **{k:v for k,v in item.items() if k != "url"})
                if kind == "lora":
                    entry["installed_video"] = self.installed(kind, item["name"], True)
                items.append(entry)
                if len(items) >= 200:
                    break
            return dict(items=items, previews=previews)
        if action != "download":
            raise ValueError("Неизвестное действие каталога.")
        with self.lock:
            if self.active():
                raise ValueError("Дождитесь загрузки текущей модели или отмените её.")
            offer = self.offers.get(data.get("ticket"))
            if not offer or offer[:2] != (provider, kind) or time.monotonic()-offer[3] > 3600:
                raise ValueError("Откройте список файлов модели заново.")
            item = offer[2]
            video = data.get("video", False)
            if not isinstance(video, bool) or (video and kind != "lora"):
                raise ValueError("Проверьте назначение LoRA.")
            self.stop.clear()
            self.state = dict(job=secrets.token_hex(12), phase="running", name=item["name"], kind=kind, video=video,
                              total=item["size"], done=0, message="Подключение…")
            self.worker = threading.Thread(target=self.download, args=(provider, kind, item, token, video), daemon=True)
            self.worker.start()
            return self.state.copy()

    @staticmethod
    def remember_source(target, item):
        with suppress(OSError):
            stat = target.stat()
            with target.with_suffix(".genesect.json").open("x", encoding="utf8") as record:
                json.dump(dict(base=str(item.get("base") or "")[:256], modified=stat.st_mtime_ns,
                               size=stat.st_size, sha=item["sha"]), record)

    def start_install(self, items):
        with self.lock:
            if self.active():
                raise ValueError("Дождитесь завершения загрузки.")
            self.stop.clear()
            self.state = dict(job=secrets.token_hex(12), phase="running", name=items[0][0].name,
                              kind="pack", total=sum(i["size"] for _,i in items), done=0, message="Подключение…")
            self.worker = threading.Thread(target=self.install, args=(items,), daemon=True)
            self.worker.start()
            return self.state.copy()

    def install(self, items):
        phase, message = "error", "Не удалось установить комплект."
        try:
            for target, item in items:
                if self.stop.is_set():
                    return
                with self.lock:
                    self.state.update(name=target.name, message="Подключение…")
                self.transfer(target, item)
            phase, message = "done", "Установлено"
        except ValueError as exc:
            message = str(exc)
        except FileExistsError:
            message = "Файл с таким именем уже существует."
        except (OSError, http.client.HTTPException):
            message = "Загрузка прервана. Повторите для продолжения."
        finally:
            with self.lock:
                if self.stop.is_set():
                    phase, message = "cancelled", "Приостановлено. Повторите для продолжения."
                self.state.update(phase=phase, message=message, speed=0)

    def transfer(self, target, item):
        # Only pinned HF assets. Resume complete ranges and verify the assembled file before publication.
        target.parent.mkdir(parents=True, exist_ok=True)
        if target.exists():
            raise FileExistsError()
        # Keep each adapter's notices next to its weights, even on a resumed install.
        for name, digest in item.get("licenses", {}).items():
            if self.stop.is_set():
                return
            path = target.with_name(name)
            if path.is_symlink():
                raise ValueError("Проверьте папку лицензий адаптера.")
            if path.exists():
                with path.open("rb") as stream:
                    if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                        raise ValueError(f"Проверьте файл {name} в папке адаптера.")
                continue
            with connect("hf", item["url"].rsplit("/", 1)[0] + "/" + name, None) as response:
                raw = response.read(1024**2)
            if hashlib.sha256(raw).hexdigest() != digest:
                raise ValueError(f"Не удалось проверить файл {name} для адаптера.")
            with path.open("xb") as stream:
                stream.write(raw)
        size = item["size"]
        partial = target.with_name(target.name + ".genesect-pack.part")
        log = partial.with_suffix(".ranges")
        if partial.is_symlink() or log.is_symlink():
            raise ValueError("Проверьте временные файлы модели.")
        block = 32 * 1024**2
        ranges = [(n, min(n + block, size)) for n in range(0, size, block)]
        ready = set()
        if partial.exists() and log.exists() and partial.stat().st_size == size:
            lines = log.read_text("ascii").splitlines()
            if lines and lines[0] == item["sha"]:
                ready = {int(n) for n in lines[1:] if n.isdecimal()}
        if not ready:
            allocated = partial.stat().st_size if partial.exists() else 0
            if shutil.disk_usage(target.parent).free + allocated < size:
                raise ValueError("Недостаточно места на диске.")
            with partial.open("wb") as stream:
                stream.truncate(size)
            log.write_text(item["sha"] + "\n", encoding="ascii")
        with self.lock:
            self.state["done"] += sum(b-a for a,b in ranges if a in ready)
            baseline = self.state["done"]
        started = time.monotonic()
        failed = threading.Event()

        def fetch(bounds):
            start, end = bounds
            for attempt in range(4):
                if failed.is_set() or self.stop.is_set():
                    return
                written = 0
                try:
                    with connect("hf", item["url"], None, f"bytes={start}-{end-1}") as response, partial.open("r+b") as out:
                        if response.status != 206 or response.headers.get("Content-Range") != f"bytes {start}-{end-1}/{size}":
                            raise ValueError("Сервер не подтвердил диапазон загрузки.")
                        out.seek(start)
                        while out.tell() < end:
                            if failed.is_set() or self.stop.is_set():
                                return
                            chunk = response.read(min(1024**2, end-out.tell()))
                            if not chunk:
                                raise OSError("Неполный ответ")
                            out.write(chunk)
                            written += len(chunk)
                            with self.lock:
                                self.state["done"] += len(chunk)
                                self.state.update(message="Скачивание", speed=int(
                                    (self.state["done"] - baseline)/max(.1, time.monotonic()-started)))
                    with self.lock, log.open("a", encoding="ascii") as index:
                        index.write(str(bounds[0]) + "\n")
                    return
                except (OSError, ValueError, http.client.HTTPException):
                    if attempt == 3:
                        failed.set()
                        raise
                    with self.lock:
                        self.state["done"] -= written
                    self.stop.wait(2**attempt)

        with concurrent.futures.ThreadPoolExecutor(max_workers=12) as pool:
            list(pool.map(fetch, (pair for pair in ranges if pair[0] not in ready)))
        if self.stop.is_set():
            return
        with self.lock:
            self.state.update(message="Проверка SHA-256", speed=0)
        with partial.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        if digest != item["sha"]:
            log.unlink(missing_ok=True)
            partial.unlink(missing_ok=True)
            raise ValueError("SHA-256 не совпадает. Файл не установлен.")
        check_weights(partial, "component")
        if not self.stop.is_set():
            publish(partial, target)
            if target.parent == self.checkpoints:
                self.remember_source(target, item)
            partial.unlink(missing_ok=True)
            log.unlink(missing_ok=True)

    def download(self, provider, kind, item, token, video):
        phase, message = "error", "Не удалось загрузить модель."
        try:
            with self.stage(kind, item["name"], video, item["size"]) as (out, target):
                digest = hashlib.sha256()
                with connect(provider, item["url"], token) as stream, out:
                    size = int(stream.headers.get("Content-Length", item["size"]))
                    if abs(size-item["size"]) > 1024 or stream.status != 200:
                        raise ValueError("Размер ответа отличается от указанного в каталоге.")
                    total = 0
                    while not self.stop.is_set():
                        chunk = stream.read(1024*1024)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > item["size"]+1024:
                            raise ValueError("Файл превышает указанный размер.")
                        digest.update(chunk)
                        out.write(chunk)
                        with self.lock:
                            self.state.update(done=total, total=size, message="Скачивание")
                if self.stop.is_set():
                    return
                if digest.hexdigest() != item["sha"].lower():
                    raise ValueError("SHA-256 не совпадает. Файл не установлен.")
                with self.lock:
                    self.state.update(message="Проверка модели")
                check_weights(out.name, kind, target.suffix.lower())
                with self.lock:
                    if self.stop.is_set():
                        return
                    publish(out.name, target)
                    if kind in ("checkpoint", "lora"):
                        self.remember_source(target, item)
                    self.state.update(phase="done", message="Установлено", total=total)
                    phase = "done"
        except FileExistsError:
            message = "Файл с таким именем уже установлен."
        except ValueError as exc:
            message = str(exc)
        except OSError:
            message = "Ошибка соединения или записи файла. Проверьте сеть и свободное место."
        finally:
            if phase != "done":
                with self.lock:
                    if self.stop.is_set():
                        phase, message = "cancelled", "Загрузка отменена."
                    self.state.update(phase=phase, message=message)


if __name__ == "__main__" and sys.argv[1:2] == ["--check-upscaler"]:
    verify_upscaler_weights(*sys.argv[2:])

