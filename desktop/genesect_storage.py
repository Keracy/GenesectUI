"""Validation of local editor data. A preview failure must never discard a working draft."""

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
import secrets
import genesect_diagnostics as diagnostics
from collections.abc import Callable


def validate_history(data: object) -> dict:
    if not isinstance(data, dict):
        raise ValueError("Invalid tab metadata")
    revision = data.get("revision", 0)
    if type(revision) is not int or revision < 0:
        raise ValueError("Invalid history revision")
    entries = data.get("history", [])
    if not isinstance(entries, list) or not all(
        isinstance(row, list) and len(row) == 2 and all(isinstance(v, str) for v in row) for row in entries
    ):
        raise ValueError("Invalid frame references")
    if "result" in data and not (
        isinstance(data["result"], dict)
        and all(isinstance(data["result"].get(k), str) for k in ("series", "file"))
    ):
        raise ValueError("Invalid preview")
    if "clip" in data and not isinstance(data["clip"], str):
        raise ValueError("Invalid clip")
    if data.get("kind") == "lab":
        frames = data.get("frames", [])
        if not isinstance(frames, list) or any(
            not isinstance(f, dict)
            or not isinstance(f.get("file"), str)
            or not isinstance(f.get("loras", []), list)
            for f in frames
        ):
            raise ValueError("Invalid comparison frames")
    return data


def read_history(path: Path) -> dict:
    try:
        return validate_history(json.loads(path.read_bytes()))
    except (ValueError, RecursionError):
        # Only move structurally invalid data. Never move a temporarily unreadable file.
        suffix = f".{secrets.token_hex(8)}.invalid"
        path.rename(path.with_name(path.name + suffix))
        changes = journal(path)
        if changes.is_file() and not changes.is_symlink():
            changes.rename(changes.with_name(changes.name + suffix))
        raise


def journal(path: Path) -> Path:
    return path.with_suffix(".jsonl")


def save_history(path: Path, tab: dict, write: Callable, *, frame=None, finished=False) -> None:
    """Checkpoint at powers of two. A run of n frames writes O(n) references in total."""
    changes = journal(path)
    if path.is_symlink() or changes.is_symlink():
        raise ValueError("Недопустимый путь истории.")
    count = len(tab.get("history", {}))
    metadata = {k: v for k, v in tab.items() if k not in ("history", "save_error")}
    checkpoint = (
        not count or (frame is None and not finished) or (frame is not None and count & (count - 1) == 0)
    )
    if checkpoint or tab.get("save_error") or not path.is_file():
        snapshot = dict(metadata, history=list(tab.get("history", {})))
        write(path, json.dumps(snapshot, ensure_ascii=False).encode())
        changes.unlink(missing_ok=True)
        return
    # Extra newline isolates a truncated last record after an interrupted write.
    record = {"add": frame, "revision": tab["revision"]} if frame else {"meta": metadata}
    raw = b"\n" + json.dumps(record, ensure_ascii=False).encode() + b"\n"
    with changes.open("ab") as stream:
        if stream.write(raw) != len(raw):
            raise OSError("Не удалось сохранить ленту кадров.")


def replay_history(path: Path, data: dict) -> bool:
    """Replay only complete records newer than the atomic snapshot."""
    changes = journal(path)
    if changes.is_symlink() or not changes.is_file():
        return False
    malformed = False
    entries = data.setdefault("history", [])
    with changes.open("rb") as stream:
        for line in stream:
            if not line.strip():
                continue
            try:
                entry = json.loads(line)
                if not isinstance(entry, dict):
                    raise ValueError()
                if "meta" in entry:
                    meta = validate_history(entry["meta"])
                    if meta.get("revision", 0) >= data.get("revision", 0):
                        data.clear()
                        data.update(meta, history=entries)
                else:
                    stamp = entry["revision"]
                    validate_history({"history": [entry["add"]], "revision": stamp})
                    if stamp > data.get("revision", 0):
                        entries.append(entry["add"])
                        data["revision"] = stamp
            except (ValueError, KeyError, RecursionError):
                malformed = True
    return malformed


def atomic_write(path, data, *, verify=False):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix("." + secrets.token_hex(8) + ".tmp")
    try:
        with tmp.open("xb") as stream:
            if stream.write(data) != len(data):
                raise OSError("Не удалось полностью записать файл.")
            if verify:
                stream.flush()
                os.fsync(stream.fileno())
        if verify and tmp.read_bytes() != data:
            raise OSError("Проверка записи Upscale не пройдена. Исходник сохранён.")
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def save_json(path, data):
    atomic_write(path, json.dumps(data, ensure_ascii=False, indent=2).encode("utf-8"))


def last_project(marker):
    try:
        return json.loads(marker.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return ""


@dataclass
class ProjectStore:
    root: Path
    normalize: Callable
    persist_controls: Callable
    changed: Callable
    on_delete: Callable

    def path(self, pid):
        if not isinstance(pid, str) or not re.fullmatch("[0-9a-f]{24}", pid):
            raise ValueError("Выберите проект.")
        return self.root / "_editor" / "projects" / (pid + ".json")

    def data(self, pid):
        path = self.path(pid)
        if not path.is_file() or path.is_symlink():
            raise ValueError("Не удалось найти проект.")
        return json.loads(path.read_text(encoding="utf-8"))

    def read(self, pid):
        raw = self.data(pid)
        return dict(
            id=pid, name=str(raw["name"]), form=self.normalize(raw["form"]), revision=str(raw["revision"])
        )

    def command(self, action: str, d: dict) -> dict:
        directory = self.root / "_editor" / "projects"
        marker = self.root / "_editor" / "last.json"
        if action == "/project/current":
            pid = last_project(marker)
            return dict(project=self.read(pid) if pid and self.path(pid).is_file() else None)
        if action == "/projects":
            items = []
            for path in directory.glob("*.json"):
                try:
                    record = self.read(path.stem)
                    items.append(dict(id=path.stem, name=record["name"], modified=path.stat().st_mtime))
                except (ValueError, KeyError, OSError, TypeError, AttributeError):
                    continue
            items.sort(key=lambda item: item["modified"], reverse=True)
            return dict(projects=items, last=last_project(marker))
        pid = d.get("id", "")
        if action == "/project/open":
            record = self.read(pid)
        elif action == "/project/delete":
            path = self.path(pid)
            if path.resolve().parent != self.root.resolve() / "_editor" / "projects":
                raise ValueError("Папка проектов недоступна.")
            if self.read(pid)["revision"] != d.get("revision"):
                raise ValueError("Проект изменился в другом окне. Откройте его заново перед удалением.")
            if last_project(marker) == pid:
                save_json(marker, "")
            path.unlink()
            self.on_delete(pid)
            self.changed()
            return {}
        elif action == "/project/new":
            save_json(marker, "")
            return {}
        else:
            name = str(d.get("name", "")).strip()
            if not 1 <= len(name) <= 100:
                raise ValueError("Укажите название проекта до 100 знаков.")
            original = self.data(pid) if pid else None
            if original is not None:
                if str(original["revision"]) != d.get("revision"):
                    raise ValueError(
                        "Проект изменился в другом окне. Сохраните копию или откройте его заново."
                    )
            else:
                pid = secrets.token_hex(12)
            if any(
                p["id"] != pid and p["name"].casefold() == name.casefold()
                for p in self.command("/projects", {})["projects"]
            ):
                raise ValueError("Такое название уже занято. Укажите другое.")
            form = self.normalize(d["form"])
            if original is not None:
                previous = original["form"]
                for field in ("port", "model"):
                    if field not in d["form"]:
                        form[field] = previous.get(field, "")
            record = dict(id=pid, name=name, form=form, revision=secrets.token_hex(8))
            self.persist_controls(c for scene in form["scenes"] for c in scene.get("controls", []))
            # Library changes and form saves share LOCK. Always keep the latest saved poses,
            # even when this tab opened the form before a pose was edited in another tab.
            if original is None and d.get("copy_from"):
                original = self.data(d["copy_from"])
            poses = original.get("pose_sets", {}) if original is not None else {}
            save_json(self.path(pid), dict(record, pose_sets=poses) if poses else record)
            self.changed()
        save_json(marker, pid)
        return record


TAB_ID = re.compile(r"[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")


def session_file(path: Path, pid: str, action: str, data: dict, restore: Callable, commit: Callable) -> dict:
    if path.is_symlink():
        raise ValueError("Папка вкладок недоступна.")
    loading = action == "/studio/load"
    if loading and not path.exists():
        return {"session": None}
    session = json.loads(path.read_text(encoding="utf-8")) if loading else data.get("session")
    tabs = session.get("tabs") if isinstance(session, dict) else None
    if not isinstance(session, dict) or not isinstance(tabs, list):
        raise ValueError("Не удалось прочитать список вкладок.")
    ids = set()
    for tab in tabs:
        if (
            not isinstance(tab, dict)
            or not isinstance(tab.get("id"), str)
            or not TAB_ID.fullmatch(tab["id"])
            or tab["id"] in ids
            or type(tab.get("mode")) is not int
            or tab["mode"] not in range(4)
            or not isinstance(tab.get("draft"), dict)
        ):
            raise ValueError("Некорректные данные вкладки.")
        ids.add(tab["id"])
    if session.get("active") not in (ids or {None}):
        raise ValueError("Не найдена активная вкладка.")
    if loading:
        warnings = []
        for owner in ids:
            try:
                restore(owner, pid)
            except (OSError, ValueError, RecursionError) as exc:
                diagnostics.report("restore-tab", exc)
                warnings.append(owner)
        return {"session": session, **({"history_warnings": warnings} if warnings else {})}
    encoded = json.dumps(session, ensure_ascii=False, separators=(",", ":")).encode()
    if len(encoded) > 64000000:
        raise ValueError("Слишком большой объём данных вкладок.")
    commit(path, tabs, encoded)
    return {}
