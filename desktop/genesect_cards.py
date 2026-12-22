"""Local card libraries. Projects contain snapshots, never remote URLs."""
import base64
from functools import lru_cache
import hashlib
import io
import json
import re
import secrets
import threading
from urllib.parse import urlencode, urlsplit
from urllib.request import build_opener, HTTPRedirectHandler, Request
from urllib.error import HTTPError, URLError

from PIL import Image, ImageOps

from genesect_profiles import PROFILES, PROMPTS


LOCK = threading.Lock()
NETWORK = threading.BoundedSemaphore(4)
KINDS = ("characters", "artists", "environments")

SDXL_PROFILES = PROFILES["sdxl"]["prompts"]
STYLE_GROUPS = {
    "Семейство SDXL": {
        "sdxl_all": "SDXL — все модели",
        "legacy": "Только Illustrious / NoobAI",
        "pony": "Только Pony",
    },
    "Другие семейства": {key: label for key, label in PROMPTS.items() if key not in SDXL_PROFILES},
}
STYLE_PROFILES = {key: [key] for group in STYLE_GROUPS.values() for key in group}
STYLE_PROFILES["sdxl_all"] = SDXL_PROFILES
FACETS = {"characters": ("copyright", "hair_color", "hair_length", "eye_color", "gender"),
          "artists": ("category", "score")}


def style_architecture(family):
    if family == "sdxl_all":
        return "sdxl"
    return next((name for name, spec in PROFILES.items() if family in spec["prompts"]), "unknown")


def field(data, key, limit):
    value = data.get(key, "")
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError(f"Слишком длинное поле карточки. Максимум {limit} знаков.")
    return value.strip()


def key(value, length):
    if not isinstance(value, str) or len(value) != length or not re.fullmatch("[a-f0-9]+", value):
        raise ValueError("Неверный идентификатор карточки или изображения.")
    return value


LORA_MAX_WEIGHT = 10


def lora_fields(entries, *, shared=False):
    if not isinstance(entries, list) or len(entries) > 8:
        raise ValueError("В одном списке можно выбрать до 8 LoRA.")
    result, seen = [], set()
    for entry in entries:
        name = entry.get("id") if isinstance(entry, dict) else None
        if not isinstance(name, str) or not name.strip() or len(name) > 512 or not name.isprintable():
            raise ValueError("Проверьте название LoRA.")
        if name in seen:
            raise ValueError(f"LoRA {name} уже выбрана.")
        seen.add(name)
        weight = entry.get("weight", 1)
        trigger = entry.get("trigger", "")
        if type(weight) not in (str, int, float) or not isinstance(trigger, str):
            raise ValueError("Проверьте вес и слова активации LoRA.")
        item = dict(id=name, weight=weight)
        if trigger:
            item["trigger"] = trigger
        if shared and "chance" in entry:
            if type(entry["chance"]) not in (str, int, float):
                raise ValueError(f"Проверьте шанс LoRA {name}.")
            item["chance"] = entry["chance"]
        result.append(item)
    return result


def lora_weight(entry):
    try:
        weight = float(str(entry["weight"]).strip().replace(",", "."))
    except ValueError:
        weight = -1
    if not 0 <= weight <= LORA_MAX_WEIGHT:
        raise ValueError(f"Укажите вес LoRA {entry['id']} от 0 до {LORA_MAX_WEIGHT}.")
    return weight


def normalize(raw, kind=None):
    if not isinstance(raw, dict):
        raise ValueError("Проверьте данные карточки.")
    name = field(raw, "name", 16000)
    base = field(raw, "base", 16000) or name
    full = field(raw, "full", 16000) or base
    if not name or not base.strip(", \n\t") or not full.strip(", \n\t"):
        raise ValueError("Укажите имя и промпт карточки.")
    card = dict(id=key(raw["id"], 24) if raw.get("id") else "",
                revision=key(raw["revision"], 24) if raw.get("revision") else "",
                name=name, base=base, full=full,
                avatar=key(raw["avatar"], 64) if raw.get("avatar") else "",
                source=field(raw, "source", 250), enabled=raw.get("enabled") is not False,
                mode="base" if raw.get("mode") == "base" else "full")
    if kind == "artists":
        family = field(raw, "family", 64)
        if family == "sdxl":  # Previous generic-only binding.
            family = "sdxl_all"
        if family:
            if family not in STYLE_PROFILES:
                raise ValueError("Выберите семейство моделей для стиля.")
            card["family"] = family
        entries = lora_fields(raw.get("loras", []))
        for entry in entries:
            lora_weight(entry)
            field(entry, "trigger", 16000)
        if entries:
            card["loras"] = entries
    return card


def snapshot(data):
    result = {}
    for kind in KINDS:
        items = data.get(kind + "_cards", [])
        if not isinstance(items, list):
            raise ValueError("Проверьте список карточек.")
        result[kind + "_cards"] = [normalize(item, kind) for item in items]
    return result


def avatar_path(root, digest):
    return root / "_editor" / "cards" / "avatars" / (key(digest, 64) + ".webp")


def save_avatar(root, encoded, write):
    if not isinstance(encoded, str) or len(encoded) > 1600000:
        raise ValueError("Слишком большой аватар.")
    try:
        raw = base64.b64decode(encoded, validate=True)
        with Image.open(io.BytesIO(raw), formats=("JPEG", "PNG", "WEBP")) as img:
            if max(img.size) > 2048:
                raise ValueError("Слишком большой аватар.")
            image = ImageOps.exif_transpose(img).convert("RGBA")
            image.thumbnail((640, 640), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            image.save(buf, format="WEBP", quality=92)
    except (OSError, ValueError, Image.DecompressionBombError) as exc:
        raise ValueError("Не удалось прочитать изображение карточки.") from exc
    raw = buf.getvalue()
    digest = hashlib.sha256(raw).hexdigest()
    write(avatar_path(root, digest), raw)
    return digest


def avatar_referenced(root, digest):
    """Avatars are content-addressed and shared by cards, projects and saved series."""
    editor = root / "_editor"
    needle = digest.encode("ascii")
    for folder in (editor / "projects", editor / "sessions", *(editor / "cards" / kind for kind in (*KINDS, "scenes"))):
        if folder.is_dir():
            for path in folder.iterdir():
                if path.suffix == ".json" and needle in path.read_bytes():
                    return True
    paths = [series / "queue.json" for series in root.iterdir() if series.is_dir() and not series.is_symlink()]
    archive = editor / "series"
    if archive.is_dir() and not archive.is_symlink():
        paths.extend(archive.glob("*.queue.json"))
    for path in paths:
        if path.is_file() and not path.is_symlink():
            with path.open("rb") as stream:
                if any(needle in line for line in stream):
                    return True
    return False


def delete_card(root, data, pinned, *, prefix):
    uid = key(data.get("id"), 24)
    revision = key(data.get("revision"), 24)
    path = root / "_editor" / "cards" / data["kind"] / (prefix + uid + ".json")
    with LOCK:
        if path.parent.is_symlink() or not path.is_file() or path.is_symlink():
            raise ValueError("Карточки уже нет в библиотеке.")
        stored = normalize(json.loads(path.read_text(encoding="utf-8")))
        if stored["id"] != uid or stored["revision"] != revision:
            raise ValueError("Карточка изменилась. Откройте её заново из библиотеки.")
        path.unlink()
        digest = stored["avatar"]
        if digest and digest not in pinned:
            try:
                if not avatar_referenced(root, digest):
                    avatar_path(root, digest).unlink(missing_ok=True)
            except OSError:
                # Keep the image if another reference cannot safely be ruled out.
                return dict(id=uid, cleanup_failed=True)
        return dict(id=uid)


def seed_styles(root, directory, prefix, items, ui, write):
    # A cleared library must stay empty. Mark completion only after all cards
    # are on disk so an interrupted first load can resume without duplicates.
    marker = directory / (prefix + "styles.seeded")
    if marker.exists():
        return
    names = {card["name"].casefold() for card in items}
    prompts = {card[card["mode"]].strip(", ").casefold() for card in items}
    presets = json.loads((ui / "styles.json").read_text(encoding="utf-8"))
    added = []
    for preset in reversed(presets):
        name, tags, slug = preset["name"], preset["tags"], preset["id"]
        if name.casefold() in names or tags.casefold() in prompts:
            continue
        image = (ui / "styles" / (slug + ".webp")).read_bytes()
        digest = hashlib.sha256(image).hexdigest()
        avatar = avatar_path(root, digest)
        if not avatar.is_file():
            write(avatar, image)
        card = normalize(dict(id=secrets.token_hex(12), revision=secrets.token_hex(12),
                              name=name, base=tags, avatar=digest, source="preset:" + slug))
        path = directory / (prefix + card["id"] + ".json")
        write(path, json.dumps(card, ensure_ascii=False, indent=2).encode("utf-8"))
        added.append(card)
    write(marker, b"1")
    items.extend(reversed(added))


def library(root, action, data, write, *, prefix, ui):
    kind = data.get("kind")
    if kind not in KINDS:
        raise ValueError("Выберите тип карточки.")
    if kind not in FACETS and action in ("/cards/search", "/cards/facets"):
        raise ValueError("Для этого типа карточек нет каталога Animadex.")
    if action == "/cards/search":
        return search(kind, field(data, "query", 160), data.get("page", 1), data)
    if action == "/cards/facets":
        return facets(kind, field(data, "facet", 40), field(data, "query", 160))
    directory = root / "_editor" / "cards" / kind
    if directory.is_symlink():
        raise ValueError("Неверный путь к библиотеке карточек.")
    with LOCK:
        if action == "/cards/exists":
            path = directory / (prefix + key(data.get("id"), 24) + ".json")
            return dict(exists=path.is_file() and not path.is_symlink())
        if action == "/cards/list":
            items = []
            paths = directory.glob(prefix + "?" * 24 + ".json")
            for path in sorted(paths, key=lambda p: p.stat().st_mtime, reverse=True):
                try:
                    if path.is_symlink():
                        continue
                    card = normalize(json.loads(path.read_text(encoding="utf-8")), kind)
                    if card["id"] and path.stem == prefix + card["id"]:
                        items.append(card)
                except (ValueError, OSError):
                    continue
            if kind == "artists":
                seed_styles(root, directory, prefix, items, ui, write)
                items.sort(key=lambda card: card["source"].startswith("preset:"))
            return dict(items=items)
        if action != "/cards/save":
            raise ValueError("Неизвестная команда карточек.")
        card = normalize(data.get("card"), kind)
        uid = card["id"] or secrets.token_hex(12)
        path = directory / (prefix + uid + ".json")
        if card["id"]:
            if path.is_symlink() or not path.is_file() or json.loads(path.read_text(encoding="utf-8"))["revision"] != card["revision"]:
                raise ValueError("Карточка изменилась в библиотеке. Откройте свежую версию или сохраните копию.")
        if data.get("image"):
            card["avatar"] = save_avatar(root, data["image"], write)
        elif card["avatar"] and not avatar_path(root, card["avatar"]).is_file():
            raise ValueError("Аватар недоступен. Выберите другой файл.")
        card.update(id=uid, revision=secrets.token_hex(12))
        write(path, json.dumps(card, ensure_ascii=False, indent=2).encode("utf-8"))
        return card


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def fetch(url, limit, mime):
    # Never carry a session cookie, project text or a client-supplied target to the catalogue.
    request = Request(url, headers={"Accept": mime, "User-Agent": "Genesect/1.0"})
    try:
        with NETWORK, build_opener(NoRedirect).open(request, timeout=12) as response:
            if not response.headers.get_content_type().startswith(mime.split("*")[0]):
                raise ValueError("Animadex вернул неожиданный формат данных.")
            raw = response.read(limit + 1)
            if len(raw) > limit:
                raise ValueError("Ответ Animadex слишком большой.")
            return raw
    except HTTPError as exc:
        if exc.code == 429:
            raise ValueError("Animadex ограничил частоту запросов. Повторите поиск позже.") from exc
        raise ValueError(f"Animadex недоступен (HTTP {exc.code}). Попробуйте позже.") from exc
    except (URLError, OSError) as exc:
        raise ValueError("Нет связи с Animadex. Проверьте подключение и повторите поиск.") from exc


THUMBS = {}


def preview_token(url):
    if not isinstance(url, str) or len(url) > 2000:
        return ""
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or parsed.netloc != "blobs.animadex.net"
            or not parsed.path.startswith(("/Outputs/thumbs/", "/ArtistOutputs/thumbs/"))
            or not parsed.path.endswith(".webp")):
        return ""
    digest = hashlib.sha256(url.encode()).hexdigest()
    with LOCK:
        THUMBS[digest] = url
        if len(THUMBS) > 2048:
            THUMBS.pop(next(iter(THUMBS)))
    return digest


@lru_cache(maxsize=128)
def thumbnail(digest):
    with LOCK:
        url = THUMBS.get(digest)
    if not url:
        raise ValueError("Повторите поиск в Animadex.")
    raw = fetch(url, 3000000, "image/*")
    if raw[:4] != b"RIFF" or raw[8:12] != b"WEBP":
        raise ValueError("Неверное изображение Animadex.")
    return raw


def facets(kind, facet, query):
    if facet and facet not in FACETS[kind]:
        raise ValueError("Неизвестный фильтр Animadex.")
    route = "facet/" + facet + "?" + urlencode({"q": query}) if facet else "facets"
    raw = fetch(f"https://animadex.net/api/{kind}/{route}", 4000000, "application/json")
    try:
        result = json.loads(raw)
        groups = {facet: result} if facet else result["facets"]
        return {key: [dict(value=str(v["value"]), label=str(v["label"]), count=int(v["count"]))
                      for v in group["values"]] for key, group in groups.items() if key in FACETS[kind]}
    except (KeyError, TypeError, AttributeError, ValueError) as exc:
        raise ValueError("Не удалось прочитать фильтры Animadex.") from exc


def search(kind, query, page, options=None):
    if type(page) is not int or not 1 <= page <= 10000:
        raise ValueError("Проверьте номер страницы Animadex.")
    options = options or {}
    sort = options.get("sort", "count")
    if sort not in ("count", "az", "random") and not (kind == "artists" and sort == "score"):
        raise ValueError("Неизвестный порядок сортировки.")
    params = dict(sort=sort, page=page)
    if query:
        params["q"] = query
    if sort == "random":
        seed = options.get("seed")
        if type(seed) is not int or not 1 <= seed <= 2147483647:
            raise ValueError("Повторите перемешивание каталога.")
        params["seed"] = seed
    if kind == "characters" and options.get("loras") is True:
        params["loras"] = 1
    filters = options.get("filters", {})
    if not isinstance(filters, dict):
        raise ValueError("Проверьте фильтры Animadex.")
    for key, values in filters.items():
        if (key not in FACETS[kind] or not isinstance(values, list) or len(values) > 60
                or any(not isinstance(v, str) or not 0 < len(v) <= 250 for v in values)):
            raise ValueError("Проверьте фильтры Animadex.")
        params[key] = values
    params = urlencode(params, doseq=True)
    if len(params) > 7000:
        raise ValueError("Сократите число выбранных фильтров.")
    raw = fetch(f"https://animadex.net/api/{kind}/search?{params}", 4000000, "application/json")
    try:
        result = json.loads(raw)
        items = []
        for row in result["results"]:
            if row.get("is_hidden") or not row.get("trigger"):
                continue
            # Match Animadex's copy buttons, including literal parentheses for ComfyUI.
            trigger = row["trigger"].strip()
            tags = row.get("tags") or []
            if kind == "artists":
                trigger = "@" + trigger.lstrip("@")
            prompts = [re.sub(r"(?<!\\)([()])", r"\\\1", t) for t in [trigger, *tags] if t]
            items.append(dict(name=row["name"], base=prompts[0], full=", ".join(prompts),
                              source=row["slug"], subtitle=row.get("copyright_name", ""),
                              count=int(row.get("count", 0)), loras=bool(row.get("loras")),
                              score=row.get("score"),
                              thumb=preview_token(row.get("thumb_url"))))
        return dict(items=items, pages=int(result["pages"]), total=int(result["total"]))
    except (KeyError, TypeError, IndexError, AttributeError, ValueError) as exc:
        raise ValueError("Не удалось прочитать каталог Animadex. Повторите поиск позже.") from exc
