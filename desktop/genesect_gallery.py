"""Rebuildable display metadata. The filesystem remains authoritative for every operation."""

from collections import OrderedDict
from contextlib import closing
import io
import json
import os
from pathlib import Path
import sqlite3
import secrets
import threading

from PIL import Image, ImageOps


class GalleryIndex:
    """Reconcile a live directory listing with the last successful scan."""

    def __init__(self, path, trash, project=None):
        self.path = path
        self.trash = trash
        self.prefix = (project if project is not None else "all") + "/"
        self.rows = {}
        self.changes = []
        if path is None:
            return
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            if path.is_symlink() or any(
                Path(str(path) + s).is_symlink() for s in ("-journal", "-wal", "-shm")
            ):
                raise ValueError("Invalid gallery index path")
            with closing(sqlite3.connect(path, timeout=0.1)) as db:
                db.execute("""CREATE TABLE IF NOT EXISTS entries (
                    trash INTEGER, name TEXT, stamp TEXT, value TEXT, PRIMARY KEY(trash, name))""")
                self.rows = {
                    k[len(self.prefix) :]: (stamp, data)
                    for k, stamp, data in db.execute(
                        "SELECT name, stamp, value FROM entries WHERE trash=? AND name GLOB ?",
                        (trash, self.prefix + "*"),
                    )
                }
        except (OSError, sqlite3.Error, ValueError):
            self.path = None

    def retain(self, key):
        """A different project still owns this file, so don't evict its cached data."""
        self.rows.pop(key, None)

    def read(self, key, stamp, load, expected):
        if self.path is None:
            return load()
        previous = self.rows.pop(key, None)
        if previous and previous[0] == stamp:
            try:
                value = json.loads(previous[1])
                if isinstance(value, expected):
                    return value
            except (ValueError, TypeError, RecursionError):
                pass
        value = load()
        self.changes.append((self.trash, self.prefix + key, stamp, json.dumps(value, ensure_ascii=False)))
        return value

    def flush(self):
        if self.path is None or not (self.changes or self.rows):
            return
        try:
            with closing(sqlite3.connect(self.path, timeout=0.1)) as db, db:
                db.executemany(
                    "DELETE FROM entries WHERE trash=? AND name=?",
                    ((self.trash, self.prefix + name) for name in self.rows),
                )
                db.executemany("INSERT OR REPLACE INTO entries VALUES (?,?,?,?)", self.changes)
        except sqlite3.Error:
            pass  # A busy or read-only cache must never prevent browsing.


def stamp(stat):
    return f"{stat.st_size}:{stat.st_mtime_ns}:{getattr(stat, 'st_birthtime_ns', stat.st_ctime_ns)}"


def files(directory):
    # On Windows DirEntry.stat reuses metadata from FindFirstFile/FindNextFile.
    try:
        with os.scandir(directory) as entries:
            for entry in entries:
                try:
                    if entry.is_file(follow_symlinks=False):
                        yield entry.name, entry.stat(follow_symlinks=False)
                except FileNotFoundError:
                    continue
    except FileNotFoundError:
        return


class Thumbnails:
    """Keep only encoded previews in memory. Never leave a second copy on disk."""

    def __init__(self, budget=48 * 1024 * 1024):
        self.budget = budget
        self.size = 0
        self.items = OrderedDict()
        self.lock = threading.Lock()
        self.decoders = threading.BoundedSemaphore(2)

    def get(self, path):
        stat = path.stat()
        key = (path, stamp(stat), stat.st_ino)
        with self.decoders:
            with self.lock:
                if key in self.items:
                    self.items.move_to_end(key)
                    return self.items[key]
            with Image.open(path, formats=("PNG", "JPEG", "WEBP")) as image:
                image.thumbnail((448, 448), Image.Resampling.LANCZOS)
                preview = ImageOps.exif_transpose(image)
                if "transparency" in preview.info:
                    preview = preview.convert("RGBA")
                preview.info.clear()
                buf = io.BytesIO()
                preview.save(buf, "WEBP", quality=82, method=3)
                data = buf.getvalue()
            with self.lock:
                self.size -= len(self.items.pop(key, b""))
                self.items[key] = data
                self.size += len(data)
                while self.size > self.budget or len(self.items) > 1024:
                    self.size -= len(self.items.popitem(last=False)[1])
            return data


class GalleryPages:
    """Bounded, immutable lists keep paging stable when another tab renders more frames."""

    def __init__(self):
        self.lock = threading.Lock()
        self.pages = OrderedDict()

    def page(self, scope, request, load):
        limit = request.get("limit")
        offset = request.get("offset", 0)
        if type(limit) is not int or not 1 <= limit <= 512 or type(offset) is not int or offset < 0:
            raise ValueError("Проверьте размер страницы.")
        cursor = request.get("cursor")
        if cursor:
            with self.lock:
                key = (scope, cursor)
                if not isinstance(cursor, str) or key not in self.pages:
                    raise ValueError("Список кадров изменился. Обновите галерею.")
                rows = self.pages[key]
                self.pages.move_to_end(key)
        else:
            rows = []
            for group in load():
                favorites = set(group["favorites"])
                for name in group["files"]:
                    if request.get("mode") != "favorites" or name in favorites:
                        rows.append((group["created"][name], group["series"], name, name in favorites))
            rows.sort(key=lambda row: row[0] or 0, reverse=True)
            cursor = secrets.token_hex(16)
            if len(rows) > limit:
                with self.lock:
                    self.pages[scope, cursor] = rows
                    while len(self.pages) > 1 and (
                        len(self.pages) > 8 or sum(map(len, self.pages.values())) > 100000
                    ):
                        self.pages.popitem(last=False)
            offset = min(offset, max(0, len(rows) - limit))
        items = [
            dict(created=date, series=series, file=file, favorite=favorite, number=i + 1)
            for i, (date, series, file, favorite) in enumerate(rows[offset : offset + limit], offset)
        ]
        return dict(total=len(rows), cursor=cursor, offset=offset, items=items)
