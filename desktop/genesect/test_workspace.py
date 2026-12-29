"""Project and gallery regressions using temporary files, without ComfyUI."""
import json
import os
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import genesect_server as app
from PIL.PngImagePlugin import PngInfo


class StyleCatalogTest(unittest.TestCase):
    def test_presets_have_distinct_tags_and_local_previews(self):
        presets = json.loads((app.UI / "styles.json").read_text(encoding="utf-8"))
        self.assertTrue(25 <= len(presets) <= 30)
        for key in ("id", "name", "tags"):
            values = {row[key].strip().casefold() for row in presets}
            self.assertNotIn("", values)
            self.assertEqual(len(values), len(presets), key)
        for row in presets:
            with self.subTest(style=row["id"]):
                self.assertRegex(row["id"], r"^[a-z0-9-]+$")
                with app.Image.open(app.UI / "styles" / (row["id"] + ".webp")) as preview:
                    self.assertEqual(preview.format, "WEBP")
                    self.assertEqual(preview.width, preview.height)
                    self.assertGreaterEqual(preview.width, 400)
                    preview.load()


class WorkspaceTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        for key, value in dict(ROOT=Path(tmp.name), JOBS=app.GenerationQueue(), RESULTS={}).items():
            override = patch.object(app, key, value)
            override.start()
            self.addCleanup(override.stop)
        self.form = dict(scenes=[dict(count=1)])
        self.project = app.command("/project/save", dict(name="A", form=self.form))
        self.pid = self.project["id"]
        self.other = app.command("/project/save", dict(name="B", form=self.form))["id"]

    def request(self, action, **data):
        return app.command("/" + action, dict(project_id=self.pid, **data))

    def series(self, suffix, hires=False, project=None):
        parent = app.ROOT / ("2026-01-01_01-01-01_" + suffix)
        app.save_json(parent / "project.json", dict(id=project or self.pid))
        rows = [dict(seed=i, prompt="sample") for i in [1, 2]]
        app.save_json(parent / "queue.json", dict(options=dict(hires=hires), images=rows))
        for i in [1, 2]:
            path = parent / f"{i:04d}_{i}.png"
            path.write_bytes(b"frame")
            path.with_suffix(".txt").write_text("sample")
        return parent

    def test_editor_missing_frames(self):
        folder = self.series("0001")
        picture = dict(series=folder.name, file="0001_1.png")
        other = dict(series=folder.name, file="0002_2.png")
        key = app.store_preview(app.retouch.png(app.Image.new("RGB", (64, 64), "white")))
        frames = [picture, other, picture, dict(source=key), dict(source="0" * 64)]
        self.assertEqual(self.request("studio/missing", frames=frames)["missing"], [4])
        self.request("picture/trash", **picture)
        self.assertEqual(self.request("studio/missing", frames=frames)["missing"], [0, 2, 4])
        self.request("picture/restore", **picture)
        (folder / other["file"]).unlink()
        self.assertEqual(self.request("studio/missing", frames=frames)["missing"], [1, 4])
        with patch.object(app, "gallery_file", side_effect=PermissionError()):
            self.assertEqual(self.request("studio/missing", frames=[picture])["missing"], [])

    def test_gallery_settings_use_the_recorded_frame_and_preserve_zero(self):
        folder = self.series("0001")
        opts = dict(backend="comfy", checkpoint="old.safetensors", sampler="euler", scheduler="normal",
                    steps=28, guidance=5, size="512x512", hires=dict(scale=2, denoise=.32))
        control = dict(model="pose", strength=.8, start=0, end=90, first=True, hires=False, map="private")
        frame = dict(seed=1, prompt="sample", guidance=0, size="896x1024", controls=[control],
                     cast=["A", "B"], scene=1, environment="City")
        app.save_json(folder / "queue.json", dict(options=opts, images=[frame], scenes=[dict(name="Walk")]))
        data = self.request("picture", series=folder.name, file="0001_1.png")
        settings = data["settings"]
        self.assertEqual(settings["checkpoint"], "old.safetensors")
        self.assertEqual((settings["guidance"], settings["steps"], settings["size"]), (0, 28, "896x1024"))
        self.assertEqual((settings["cast"], settings["scene"], settings["environment"]), ("A, B", "Walk", "City"))
        self.assertEqual(settings["upscale"]["steps"], 15)
        self.assertEqual(settings["controls"][0]["start"], 0)
        self.assertNotIn("map", settings["controls"][0])
        self.assertEqual(self.request("picture", series=folder.name, file="0002_2.png"), {"prompt": "sample"})

    def test_face_reference_in_recipe_and_gallery_settings(self):
        folder = self.series("0001")
        face = dict(adapter="identity_v2", weight=.9, ref_boost=2,
                    images=[dict(source="b"*64, role="identity")])
        options = dict(backend="comfy", checkpoint="krea2_turbo.safetensors", architecture="krea2",
                       steps=8, guidance=1, size="832x1024", krea_face=face)
        frame = dict(seed=1, prompt="a portrait")
        app.save_json(folder / "queue.json", dict(options=options, manual=True, images=[frame]))
        ref = dict(series=folder.name, file="0001_1.png")
        self.assertEqual(self.request("picture/recipe", **ref)["krea_face"], face)
        settings = self.request("picture", **ref)["settings"]
        self.assertEqual(settings["krea_face"], dict(adapter="identity_v2", weight=.9, ref_boost=2))

        moss = dict(adapter="ref_fast_v2", weight=1.1, images=face["images"])
        options.pop("krea_face")
        options.update(checkpoint="moss_image_sft.safetensors", architecture="moss_image", moss_face=moss)
        app.save_json(folder / "queue.json", dict(options=options, manual=True, images=[frame]))
        self.assertEqual(self.request("picture/recipe", **ref)["moss_face"], moss)
        settings = self.request("picture", **ref)["settings"]
        self.assertEqual(settings["moss_face"], dict(adapter="ref_fast_v2", weight=1.1))

    def test_gallery_keeps_upscale_and_original_settings_separate(self):
        source, target = self.series("0001"), self.series("0002")
        app.save_json(source / "queue.json", dict(options=dict(checkpoint="base", steps=32, sampler="euler"),
                                                 images=[dict(seed=1, prompt="source")]))
        opts = dict(checkpoint="refiner", sampler="dpmpp_2m", steps=32, upscale=dict(steps=12, denoise=.4))
        frame = dict(seed=1, prompt="result", first_pass=dict(prompt="source", loras=[]))
        ref = dict(series=source.name, file="0001_1.png")
        app.save_json(target / "queue.json", dict(options=opts, images=[frame], upscale_source=ref))
        data = self.request("picture", series=target.name, file="0001_1.png")
        self.assertEqual(data["first_prompt"], "source")
        self.assertEqual(data["source_settings"]["steps"], 32)
        self.assertEqual(data["source_settings"]["checkpoint"], "base")
        self.assertEqual(data["settings"]["sampler"], "dpmpp_2m")
        self.assertEqual(data["settings"]["upscale"]["steps"], 12)
        self.assertNotIn("steps", data["settings"])

    def test_gallery_scan_does_not_block_status(self):
        entered, release, replied = threading.Event(), threading.Event(), threading.Event()

        def scan(*args, **kwargs):
            entered.set()
            release.wait(5)
            return []

        def status():
            app.command("/task", {})
            replied.set()

        with patch.object(app, "gallery_index", side_effect=scan):
            reader = threading.Thread(target=self.request, args=("gallery",))
            reader.start()
            self.assertTrue(entered.wait(2))
            poll = threading.Thread(target=status)
            poll.start()
            try:
                self.assertTrue(replied.wait(1))
            finally:
                release.set()
                reader.join()
                poll.join()

    def test_index_reuses_metadata_and_reconciles_external_changes(self):
        base = app.new_series(self.pid, "A")
        folder = app.image_directory(base.name)
        name = "0001_1.png"
        image = folder / (base.name + "_" + name)

        def draw(path, stamp):
            png = PngInfo()
            png.add_text("unsloth", '{"created_at":' + str(stamp) + '}')
            app.Image.new("RGB", (4, 4)).save(path, pnginfo=png)

        draw(image, 100)
        first = self.request("gallery")
        index = app.ROOT / "_editor/gallery-v1.sqlite3"
        self.assertTrue(index.is_file())
        with patch.object(app, "png_created_at", side_effect=AssertionError("uncached PNG")), \
                patch.object(app, "gallery_marker", side_effect=AssertionError("uncached marker")):
            self.assertEqual(self.request("gallery"), first)
        self.request("picture/favorite", series=base.name, file=name, favorite=True)
        draw(image, 12345)
        other = folder / (base.name + "_0002_2.png")
        draw(other, 12346)
        group = self.request("gallery")["groups"][0]
        self.assertEqual(group["created"], {name: 12345, "0002_2.png": 12346})
        self.assertEqual(group["favorites"], [name])
        other.unlink()
        renamed = self.request("project/save", **dict(self.project, name="Renamed"))
        updated = self.request("gallery")["groups"][0]
        self.assertEqual(updated["files"], [name])
        self.assertEqual(updated["project"], renamed["name"])
        self.request("project/delete", id=self.pid, revision=renamed["revision"])
        self.assertFalse(self.request("gallery")["groups"])
        self.assertEqual(app.command("/gallery", dict(project_id=""))["groups"][0]["files"], [name])

    def test_missing_and_unreadable_index_never_hides_originals(self):
        self.series("0001")
        expected = self.request("gallery")
        index = app.ROOT / "_editor/gallery-v1.sqlite3"
        index.unlink()
        self.assertEqual(self.request("gallery"), expected)
        self.assertTrue(index.is_file())
        index.write_bytes(b"not a database")
        self.assertEqual(self.request("gallery"), expected)

    def test_gallery_uses_frame_creation_instead_of_series_or_copy_time(self):
        source = self.series("0001")
        png = PngInfo()
        png.add_text("unsloth", '{"created_at":1700000000.125}')
        app.Image.new("RGB", (4, 4)).save(source / "0001_1.png", pnginfo=png)
        os.utime(source / "0002_2.png", (1600000000, 1600000000))
        group = self.request("gallery")["groups"][0]
        self.assertEqual(group["files"], ["0001_1.png", "0002_2.png"])
        self.assertEqual(group["created"], {"0001_1.png":1700000000.125, "0002_2.png":1600000000})
        ref = dict(series=source.name, file="0001_1.png")
        self.request("picture/trash", **ref)
        self.assertEqual(self.request("gallery", trash=True)["groups"][0]["created"]["0001_1.png"],1700000000.125)
        self.request("picture/restore", **ref)
        self.assertEqual(self.request("gallery")["groups"][0], group)

    def test_current_project_follows_selection_not_individual_tab_requests(self):
        def current():
            return app.command("/project/current", {})["project"]

        self.assertEqual(current()["id"], self.other)
        self.request("project/open", id=self.pid)
        app.command("/gallery", dict(project_id=self.other, tab_id="old-tab"))
        self.assertEqual(current(), self.project)
        self.request("project/new")
        self.assertIsNone(current())
        self.request("project/open", id=self.pid)
        self.request("project/delete", id=self.pid, revision=self.project["revision"])
        self.assertIsNone(current())

    def test_project_sessions_round_trip_and_explicit_empty_workspace(self):
        first = "a0000000-0000-4000-8000-000000000001"
        second = "a0000000-0000-4000-8000-000000000002"
        draft = dict(fields=dict(plainPrompt="Черновик", plainSeed="7"), form=self.form)
        session = dict(active=second, tabs=[dict(id=first, mode=1, draft=draft),
                                           dict(id=second, mode=0, draft=dict(form=self.form))])
        self.request("studio/save", session=session)
        self.assertEqual(self.request("studio/load")["session"], session)
        self.assertIsNone(app.command("/studio/load", dict(project_id=self.other))["session"])
        self.assertIsNone(app.command("/studio/load", {})["session"])
        self.assertEqual(app.read_project(self.pid), self.project)
        for bad in (dict(session, active="missing"), dict(session, tabs=session["tabs"] * 2),
                    dict(active="../", tabs=[dict(id="../", mode=1, draft={})])):
            with self.assertRaises(ValueError):
                self.request("studio/save", session=bad)
        self.assertEqual(self.request("studio/load")["session"], session)
        self.request("studio/save", session=dict(active=None, tabs=[]))
        self.assertEqual(self.request("studio/load")["session"]["tabs"], [])
        self.request("project/delete", id=self.pid, revision=self.project["revision"])
        self.assertFalse(app.session_path(self.pid).exists())

    def test_damaged_inactive_history_is_isolated_and_preserved(self):
        active, other = ("a0000000-0000-4000-8000-00000000000" + n for n in "12")
        session = dict(active=active, tabs=[dict(id=t, mode=1, draft={"prompt": t}) for t in (active, other)])
        self.request("studio/save", session=session)
        source = self.series("0021")
        frame = sorted(source.glob("*.png"))[0]
        app.save_tab_results(active, self.pid, dict(history={(source.name, frame.name): True}))
        path = app.result_path(other, self.pid)
        for raw in (b"{", b'[]', b'{"revision":null}', b'{"history":[["bad"]]}', b'{"history":{}}',
                    b'{"history":[["series",42]]}', b'{"kind":"lab","frames":[null]}'):
            with self.subTest(raw=raw):
                app.RESULTS.clear()
                path.write_bytes(raw)
                with self.assertLogs("genesect", level="WARNING"):
                    loaded = self.request("studio/load")
                self.assertEqual(loaded["session"], session)
                self.assertEqual(loaded["history_warnings"], [other])
                self.assertEqual(self.request("studio/frames", tab_id=active)["frames"], [app.frame_ref(frame)])
                self.assertEqual(self.request("studio/frames", tab_id=other)["frames"], [])
                self.assertTrue(any(f.read_bytes() == raw for f in path.parent.glob(path.name + ".*.invalid")))
                self.assertNotIn("history_warnings", self.request("studio/load"))

    def test_offline_tab_results_survive_restart_and_respect_trash(self):
        tab = "a0000000-0000-4000-8000-000000000003"
        self.request("studio/save", session=dict(active=tab, tabs=[dict(id=tab, mode=1, draft={})]))
        source = self.series("0021")
        app.JOBS.task.update(kind="manual", project_id=self.pid, job=dict(tab=tab))
        refs = []
        for path in sorted(source.glob("*.png"), reverse=True):
            app.record_result(path, b"frame")
            refs.append(app.frame_ref(path))
        app.RESULTS.clear()
        app.JOBS.task.clear()
        self.request("picture/trash", **refs[0])
        self.request("studio/load")
        self.assertEqual(self.request("studio/frames", tab_id=tab)["frames"], refs[1:])
        self.request("picture/restore", **refs[0])
        self.assertEqual(self.request("studio/frames", tab_id=tab)["frames"], refs)
        self.assertFalse(app.command("/studio/frames", dict(tab_id=tab, project_id=self.other))["frames"])
        self.request("studio/release", tab_id=tab)
        self.assertFalse(app.result_path(tab, self.pid).exists())
        self.assertTrue(app.gallery_file(source.name, refs[0]["file"]).is_file())

    def test_session_write_does_not_block_status(self):
        started, release = threading.Event(), threading.Event()
        session = dict(active=None, tabs=[])
        errors = []

        def blocked_write(path, data):
            started.set()
            release.wait(5)

        def save():
            try:
                self.request("studio/save", session=session)
            except Exception as exc:
                errors.append(exc)

        with patch.object(app, "atomic_write", side_effect=blocked_write):
            worker = threading.Thread(target=save)
            worker.start()
            try:
                self.assertTrue(started.wait(2))
                self.assertTrue(app.LOCK.acquire(timeout=1))
                try:
                    self.assertFalse(app.task_status()["queue"]["waiting"])
                finally:
                    app.LOCK.release()
            finally:
                release.set()
                worker.join(3)
            self.assertFalse(worker.is_alive())
            self.assertEqual(errors, [])

    def test_temporary_read_error_does_not_replace_saved_history(self):
        tab = "a0000000-0000-4000-8000-000000000003"
        self.request("studio/save", session=dict(active=tab, tabs=[dict(id=tab, mode=1, draft={})]))
        series = self.series("0021")
        app.JOBS.task.update(kind="manual", project_id=self.pid, job=dict(tab=tab))
        frames = [series / f"{i:04d}_{i}.png" for i in range(1, 6)]
        for frame in frames:
            frame.write_bytes(b"frame")
        for frame in frames[:3]:
            app.record_result(frame, b"frame")
        path = app.result_path(tab, self.pid)
        journal = app.storage.journal(path)
        original = path.read_bytes(), journal.read_bytes()
        app.RESULTS.clear()
        with patch.object(app.storage, "read_history", side_effect=PermissionError("busy")):
            self.assertEqual(self.request("studio/load")["history_warnings"], [tab])
            app.record_result(frames[3], b"frame")
            self.assertEqual((path.read_bytes(), journal.read_bytes()), original)
            self.assertIn("busy", self.request("studio/frames", tab_id=tab)["error"])
        app.record_result(frames[4], b"frame")
        app.RESULTS.clear()
        self.assertNotIn("history_warnings", self.request("studio/load"))
        results = self.request("studio/frames", tab_id=tab)
        self.assertFalse(results["error"])
        self.assertEqual([f["file"] for f in results["frames"]], [p.name for p in frames])

    def test_history_append_failure_is_repaired_on_next_save(self):
        tab = "a0000000-0000-4000-8000-000000000003"
        self.request("studio/save", session=dict(active=tab, tabs=[dict(id=tab, mode=1, draft={})]))
        series = self.series("0021")
        app.JOBS.task.update(kind="manual", project_id=self.pid, job=dict(tab=tab))
        for i in range(1, 4):
            path = series / f"{i:04d}_{i}.png"
            path.write_bytes(b"frame")
            app.record_result(path, b"frame")
        path = series / "0004_4.png"
        path.write_bytes(b"frame")
        with patch.object(app.storage, "save_history", side_effect=OSError("disk full")):
            app.record_result(path, b"frame")
        self.assertIn("disk full", self.request("studio/frames", tab_id=tab)["error"])
        data = app.RESULTS[tab, self.pid]
        app.save_tab_results(tab, self.pid, data, finished=True)
        app.RESULTS.clear()
        self.request("studio/load")
        results = self.request("studio/frames", tab_id=tab)
        self.assertFalse(results["error"])
        self.assertEqual(len(results["frames"]), 4)

    def test_history_journal_restarts_after_interruption(self):
        tab = "a0000000-0000-4000-8000-000000000003"
        self.request("studio/save", session=dict(active=tab, tabs=[dict(id=tab, mode=1, draft={})]))
        series = self.series("0021")
        app.JOBS.task.update(kind="manual", project_id=self.pid, job=dict(tab=tab))
        for i in range(1, 8):
            path = series / f"{i:04d}_{i}.png"
            path.write_bytes(b"frame")
            app.record_result(path, b"frame")
        path = app.result_path(tab, self.pid)
        self.assertEqual(len(json.loads(path.read_bytes())["history"]), 4)
        journal = app.storage.journal(path)
        with journal.open("ab") as stream:
            stream.write(b'{"add":[')
        app.RESULTS.clear()
        self.assertEqual(self.request("studio/load")["history_warnings"], [tab])
        self.assertFalse(journal.exists())
        for _ in range(2):
            app.RESULTS.clear()
            self.request("studio/load")
            frames = self.request("studio/frames", tab_id=tab)["frames"]
            self.assertEqual([f["file"] for f in frames], [f"{i:04d}_{i}.png" for i in range(1, 8)])

    def test_paged_gallery_order_scope_and_favorites(self):
        one, two = self.series("0021"), self.series("0022")
        self.request("picture/favorite", series=one.name, file="0001_1.png", favorite=True)
        dates = {(one.name, "0002_2.png"): 4, (two.name, "0002_2.png"): 3,
                 (one.name, "0001_1.png"): 2, (two.name, "0001_1.png"): 1}
        with patch.object(app, "frame_created_at", lambda path, stat: dates[path.parent.name, path.name]):
            first = self.request("gallery", limit=2)
            self.assertEqual(first["total"], 4)
            self.assertEqual([p["created"] for p in first["items"]], [4, 3])
            page = self.request("gallery", cursor=first["cursor"], offset=2, limit=2)
            self.assertEqual([p["created"] for p in page["items"]], [2, 1])
            with self.assertRaises(ValueError):
                app.command("/gallery", dict(project_id=self.other, cursor=first["cursor"], limit=1))
            self.assertEqual(self.request("gallery", mode="favorites", limit=2)["total"], 1)
            self.assertTrue(page["items"][0]["favorite"])
            with self.assertRaises(ValueError):
                self.request("gallery", limit=-1)

    def test_gallery_skips_other_project_directories(self):
        target = app.new_series(self.pid, "A")
        other = app.new_series(self.other, "B")
        for series in (target, other):
            (app.image_directory(series.name) / (series.name + "_0001_1.png")).write_bytes(b"frame")
        with patch.object(app.gallery, "files", wraps=app.gallery.files) as listing:
            self.assertEqual(len(self.request("gallery")["groups"]), 1)
            self.assertIsNone(app.JOBS.folder)
            self.assertNotIn(app.image_directory(other.name), [call.args[0] for call in listing.call_args_list])

    def test_control_cleanup_ignores_stale_scan_and_keeps_trash_references(self):
        saved, spare = app.control_dirs()
        raw = b"\x89PNG\r\n\x1a\n" + b"preview"
        key = app.hashlib.sha256(raw).hexdigest()
        filename = key + ".png"
        app.atomic_write(saved / filename, raw)
        event = threading.Event()
        scan = app.control_usage

        def changed(scope):
            self.assertEqual(scope, "series")
            event.set()
            return set()

        with patch.object(app, "CONTROL_GC", event):
            with patch.object(app, "control_usage", side_effect=changed):
                app.maintain_controls(expire=True)
            self.assertTrue((saved / filename).exists())
            event.clear()
            app.maintain_controls()
            self.assertTrue((spare / filename).exists())
            parent = self.series("0001")
            app.save_json(parent / "queue.json", dict(images=[], options=dict(controls=[dict(map=key)])))
            for name in ("0001_1.png", "0002_2.png"):
                self.request("picture/trash", series=parent.name, file=name)
            event.clear()
            self.assertIn(key, scan("series"))
            app.maintain_controls()
            self.assertEqual((saved / filename).read_bytes(), raw)

    def test_session_keeps_temporary_control_maps(self):
        tab = "a0000000-0000-4000-8000-000000000004"
        with tempfile.TemporaryDirectory() as tmp:
            raw = b"\x89PNG\r\n\x1a\n" + b"preview"
            key = app.hashlib.sha256(raw).hexdigest()
            (Path(tmp) / (key + ".png")).write_bytes(raw)
            asset = dict(source=key, map=key)
            with patch.object(app, "CONTROL_PREVIEWS") as preview:
                preview.name = tmp
                photo = raw + b"moss"
                photo_key = app.hashlib.sha256(photo).hexdigest()
                (Path(tmp) / (photo_key + ".png")).write_bytes(photo)
                draft = dict(controls=[[asset], []], mossEdit=dict(images=[dict(source=photo_key, role="identity")]))
                face = raw + b"krea"
                face_key = app.hashlib.sha256(face).hexdigest()
                (Path(tmp) / (face_key + ".png")).write_bytes(face)
                draft["kreaFace"] = dict(adapter="reid", images=[dict(source=face_key, role="identity")])
                moss_key = app.hashlib.sha256(raw + b"moss_face").hexdigest()
                (Path(tmp) / (moss_key + ".png")).write_bytes(raw + b"moss_face")
                draft["mossFace"] = dict(adapter="ref_fast_v2", images=[dict(source=moss_key, role="identity")])
                self.request("studio/save", session=dict(active=tab, tabs=[dict(id=tab, mode=1, draft=draft)]))
        self.assertEqual(app.control_file(key).read_bytes(), raw)
        self.assertIn(key, app.control_usage())
        self.assertEqual(app.control_file(photo_key).read_bytes(), photo)
        self.assertIn(photo_key, app.control_usage())
        self.assertEqual(app.control_file(face_key).read_bytes(), face)
        self.assertIn(face_key, app.control_usage())
        self.assertEqual(app.control_file(moss_key).read_bytes(), raw + b"moss_face")
        self.assertIn(moss_key, app.control_usage())

    def test_stage_and_gallery_share_all_frames(self):
        source = self.series("0001")
        def frames():
            return self.request("studio/frames", tab_id="tab")["frames"]
        self.assertFalse(frames())
        app.JOBS.task.update(kind="manual", project_id=self.pid, job=dict(tab="tab"))
        for path in sorted(source.glob("*.png")):
            app.record_result(path, b"frame")
        ref = dict(series=source.name, file="0001_1.png")
        self.assertFalse(app.command("/studio/frames", dict(project_id=self.other, tab_id="tab"))["frames"])
        self.assertFalse(app.command("/gallery", dict(project_id=self.other))["groups"])
        before = frames()
        self.assertEqual(len(before), 2)
        self.assertEqual(set(self.request("gallery")["groups"][0]["files"]), {p["file"] for p in before})
        self.request("picture/trash", **ref)
        self.assertEqual(frames(), before[1:])
        self.request("picture/restore", **ref)
        self.assertEqual(frames(), before)

    def test_preferences_merge_and_survive_reopening(self):
        self.request("layout/preferences", changes={"dockView":"cards", "fold.amount":True})
        self.request("layout/preferences", changes={"dockView":"list", "mode":2})
        self.assertEqual(app.interface_preferences(), {"dockView":"list","fold.amount":True,"mode":2})
        with self.assertRaises(ValueError):
            self.request("layout/preferences", changes={"../bad":True})
        self.assertEqual(app.interface_preferences()["mode"], 2)

    def test_existing_first_pass_images_visible_even_with_old_partial_selection(self):
        parent = self.series("0001")
        ref = dict(series=parent.name, file="0001_1.png")
        app.save_json(parent / "gallery.json", ["0002_2.png"])
        self.assertEqual(len(self.request("gallery")["groups"][0]["files"]), 2)
        self.request("picture/trash", **ref)
        self.assertEqual(self.request("gallery")["groups"][0]["files"], ["0002_2.png"])
        self.request("picture/restore", **ref)
        self.assertEqual(len(self.request("gallery")["groups"][0]["files"]), 2)
        with self.assertRaises(ValueError):
            app.command("/picture/trash", dict(project_id=self.other, **ref))

    def test_common_trash_restore_and_confirm(self):
        original, output = self.series("0001"), self.series("0002", True)
        other = self.series("0003", project=self.other)
        file = "0001_1.png"
        for parent in (original, output, other):
            app.command("/picture/trash", dict(series=parent.name, file=file))
        summary = self.request("trash/summary")
        self.assertEqual(summary["count"], 2)
        self.assertEqual(len(self.request("gallery", trash=True)["groups"]), 2)
        self.request("picture/restore", series=original.name, file=file)
        with self.assertRaises(ValueError):
            self.request("trash/empty", confirm=summary["token"])
        self.assertTrue((original / "0001_1.txt").is_file())
        result = self.request("trash/empty", confirm=self.request("trash/summary")["token"])
        self.assertEqual(result, dict(removed=1, failed=0))
        self.assertTrue((other / "_trash" / file).is_file())
        self.assertFalse((output / "_trash" / file).exists())

    def test_video_delete_removes_only_selected_clip_and_recipe(self):
        with patch.object(app.video, "OUTPUT", app.ROOT):
            first = app.ROOT / "clip_0123456789abcdef_00001_.mp4"
            second = app.ROOT / "clip_fedcba9876543210_00001_.mp4"
            for clip in (first, second):
                clip.write_bytes(b"mp4")
                clip.with_suffix(".json").write_text("{}")
            app.JOBS.task["clip"] = first.name
            app.RESULTS["tab", self.pid] = {"clip": first.name}
            self.request("video/delete", name=first.name)
            self.assertFalse(first.exists())
            self.assertFalse(first.with_suffix(".json").exists())
            self.assertNotIn("clip", app.JOBS.task)
            self.assertNotIn("clip", app.RESULTS["tab", self.pid])
            self.assertEqual([f["name"] for f in self.request("video/recent")["files"]], [second.name])
            self.assertEqual(self.request("trash/summary")["count"], 0)
            self.request("video/delete", name=second.name)
            self.assertEqual(self.request("video/recent")["files"], [])

    def test_video_delete_rejects_unfinished_and_invalid_paths(self):
        with patch.object(app.video, "OUTPUT", app.ROOT):
            clip = app.ROOT / "clip_0123456789abcdef_00001_.mp4"
            clip.write_bytes(b"in progress")
            for name in (clip.name, "../" + clip.name, "other.mp4", None):
                with self.assertRaises(ValueError):
                    self.request("video/delete", name=name)
            self.assertTrue(clip.exists())

    def test_flat_files_keep_project_identity_and_sidecars(self):
        series = app.new_series(self.pid, "A").name
        name = "0001_1.png"
        ref = dict(series=series, file=name)
        directory = app.image_directory(series)
        self.assertEqual(directory, app.ROOT / "Images" / "A")
        self.assertEqual(app.project_directory(self.pid, "Renamed"), directory)
        self.assertNotEqual(app.project_directory(self.other, "A"), directory)
        self.assertFalse((app.ROOT / series).exists())
        self.assertFalse(app.series_base(series).is_dir())
        path = directory / (series + "_" + name)
        path.write_bytes(b"frame")
        app.atomic_write(app.sidecar(path, ".txt"), b"prompt")
        app.atomic_write(app.sidecar(path, ".latent"), b"latent")
        self.request("picture/favorite", **ref, favorite=True)
        self.assertFalse(app.command("/gallery", dict(project_id=self.other))["groups"])
        self.request("picture/trash", **ref)
        self.assertFalse(self.request("gallery")["groups"])
        self.assertEqual(self.request("picture", **ref, trash=True)["prompt"], "prompt")
        self.request("picture/restore", **ref)
        self.assertEqual(self.request("gallery")["groups"][0]["favorites"], [name])
        self.assertEqual(app.saved_latent(path), b"latent")
        self.request("picture/trash", **ref)
        self.request("picture/erase", **ref, confirm=name)
        self.assertFalse(app.sidecar(path, ".txt").exists())
        self.assertFalse(app.sidecar(path, ".latent").exists())

    def test_pose_is_scoped_and_survives_form_save_and_copy(self):
        key = "a" * 64
        app.atomic_write(app.control_dirs()[0] / (key + ".png"), b"map")
        pose = dict(w=512, h=512, people=[], face=False, hands=False)
        with patch.object(app, "prepare_control", return_value=dict(map=key)):
            ref = self.request("library/create-pose", name="Pose", pose=pose)
        self.assertEqual(app.command("/library/list", dict(project_id=self.other))["items"], [])
        for action in ("pose", "delete", "rename", "load"):
            with self.assertRaises(ValueError):
                app.command("/library/" + action, dict(project_id=self.other, name="B",
                                                        ids=[ref["id"]], **ref))
        self.request("project/save", **self.project)
        self.assertEqual(self.request("library/pose", **ref)["pose"], pose)
        copy = self.request("project/save", name="Copy", form=self.form, copy_from=self.pid)
        self.request("library/delete", **ref)
        self.assertFalse(self.request("library/list")["items"])
        self.assertEqual(app.command("/library/pose", dict(project_id=copy["id"], **ref))["pose"], pose)
        self.assertIn(key, app.control_usage())

    def test_control_set_edits_keep_identity_and_existing_scene_snapshots(self):
        source, skeleton, depth = (letter * 64 for letter in "abc")
        for key in (source, skeleton, depth):
            app.atomic_write(app.control_dirs()[0] / (key + ".png"), b"map")
        base = dict(source=source, first=True, strength=.7, start=0, end=80)
        cards = [dict(base, kind="openpose", map=skeleton), dict(base, kind="depth", map=depth)]
        original = self.request("library/save", name="Pair", cards=cards)
        ref = dict(ids=[original["id"]])
        initial = self.request("library/load", **ref)["sets"][0]
        self.request("project/save", **dict(self.project, form=dict(scenes=[dict(count=1, controls=initial)])))
        cards[1].update(strength=.3, hires=True, enabled=False)
        with self.assertRaises(ValueError):
            app.command("/library/update", dict(original, project_id=self.other, name="Other", cards=cards))
        revised = self.request("library/update", **original, name="Updated", cards=cards)
        self.assertEqual(original["id"], revised["id"])
        self.assertNotEqual(original["revision"], revised["revision"])
        for action in ("library/delete", "library/update"):
            with self.assertRaisesRegex(ValueError, "изменился"):
                self.request(action, **original, name="Stale", cards=cards)
        self.assertEqual(len(self.request("library/list")["items"]), 1)
        self.assertEqual(self.request("library/load", **ref)["sets"][0][1]["strength"], .3)
        self.request("library/delete", **revised)
        self.assertFalse(self.request("library/list")["items"])
        scene = app.read_project(self.pid)["form"]["scenes"][0]
        self.assertEqual(scene["controls"][1]["strength"], .7)
        self.assertTrue({source, skeleton, depth}.issubset(app.control_usage()))

    def test_sdpose_detector_survives_library_scene_and_generation(self):
        source, skeleton = "a" * 64, "b" * 64
        for key in (source, skeleton):
            app.atomic_write(app.control_dirs()[0] / (key + ".png"), b"map")
        pose = dict(w=512, h=512, people=[], face=True, hands=True)
        with patch.object(app, "prepare_control", return_value=dict(map=skeleton)):
            ref = self.request("library/create-pose", name="SDPose", source=source,
                               pose=pose, detector="sdpose", model="union")
        cards = self.request("library/load", ids=[ref["id"]])["sets"][0]
        self.assertEqual(cards[0]["detector"], "sdpose")
        self.assertEqual(app.scene_controls(cards)[0]["detector"], "sdpose")
        self.assertEqual(app.control_settings(cards, models=["union"])[0]["detector"], "sdpose")
        for card in (dict(cards[0], kind="depth"), dict(cards[0], ready=True),
                     dict(cards[0], detector="auto")):
            self.assertNotIn("detector", app.scene_controls([card])[0])
            self.assertNotIn("detector", app.control_settings([card], models=["union"])[0])

    def test_manual_pose_map_round_trips_through_set_builder(self):
        import io
        import json
        from PIL import Image, PngImagePlugin

        def image(key, pose=None):
            info = PngImagePlugin.PngInfo()
            if pose:
                info.add_text("GenesectPose", json.dumps(pose), zip=True)
            buf = io.BytesIO()
            Image.new("RGB", (256, 256)).save(buf, "PNG", pnginfo=info)
            app.atomic_write(app.control_dirs()[0] / (key + ".png"), buf.getvalue())

        source, skeleton, depth = (letter * 64 for letter in "abc")
        pose = dict(w=256, h=256, face=False, hands=False, people=[[[128, 45], [128, 85]] + [None] * 132])
        image(source)
        image(skeleton, pose)
        image(depth)
        self.assertEqual(self.request("control/pose", map=skeleton)["pose"], pose)
        self.assertIsNone(self.request("control/pose", map=depth)["pose"])
        base = dict(source=source, first=True, strength=.7, start=0, end=80, model="union")
        pair = [dict(base, kind="openpose", map=skeleton), dict(base, kind="depth", map=depth)]
        ref = self.request("library/save", name="Manual", cards=pair)
        self.assertTrue(ref["editable"])
        self.assertEqual(self.request("library/pose", id=ref["id"])["pose"], pose)
        self.assertEqual(self.request("library/list")["items"][0]["cards"][1]["map"], depth)
        pair[0]["map"] = source
        ref = self.request("library/update", name="Manual", cards=pair, **ref)
        self.assertFalse(ref["editable"])
        pair[0]["map"] = skeleton
        ref = self.request("library/update", name="Manual", cards=pair, **ref)
        self.assertEqual(self.request("library/pose", id=ref["id"])["pose"], pose)

    def test_pose_edit_keeps_depth_and_model_settings(self):
        source, skeleton, depth, edited = (letter * 64 for letter in "abcd")
        for key in (source, skeleton, depth, edited):
            app.atomic_write(app.control_dirs()[0] / (key + ".png"), b"map")
        base = dict(source=source, first=True, strength=.65, start=5, end=80, model="union")
        pair = [dict(base, kind="openpose", map=skeleton), dict(base, kind="depth", map=depth)]
        ref = self.request("library/save", name="Pose", cards=pair)
        pose = dict(w=512, h=512, people=[], face=False, hands=False)
        with patch.object(app, "prepare_control", return_value=dict(map=edited)) as render:
            ref = self.request("library/create-pose", name="Pose", **ref, pose=pose, source=source)
            self.assertEqual(render.call_count, 1)
        saved = self.request("library/list")["items"][0]
        self.assertTrue(saved["editable"])
        self.assertEqual(saved["cards"][1], app.library_cards(pair)[1])
        self.assertEqual(saved["cards"][0], dict(app.library_cards(pair)[0], map=edited))
        saved["cards"][0]["strength"] = .9
        ref = self.request("library/update", name="Pose", **ref, cards=saved["cards"])
        self.assertEqual(self.request("library/pose", **ref)["pose"], pose)
        self.request("library/update", name="Pose", **ref, cards=pair)
        self.assertFalse(self.request("library/list")["items"][0]["editable"])

    def test_control_sets_are_project_local_including_depth_only(self):
        key = "b" * 64
        app.atomic_write(app.control_dirs()[0] / (key + ".png"), b"map")
        card = dict(source=key, map=key, first=True, strength=1, start=0, end=80)
        pair = [dict(card, kind=k) for k in ("openpose", "depth")]
        old = app.command("/library/save", dict(name="Old", cards=pair))
        self.assertFalse(self.request("library/list")["items"])
        copied = self.request("library/import", ids=[old["id"]])
        self.assertEqual(len(self.request("library/load", **copied)["sets"][0]), 2)
        self.request("library/rename", id=copied["ids"][0], name="New")
        self.assertEqual(app.command("/library/list", {})["items"][0]["name"], "Old")
        depth = self.request("library/save", name="Depth", cards=pair[1:])
        other = app.command("/library/list", dict(project_id=self.other))
        self.assertEqual(other["items"], [])
        self.assertEqual(len(app.command("/library/list", {})["items"]), 1)
        for action in ("load", "rename", "delete", "update"):
            with self.assertRaises(ValueError):
                app.command("/library/" + action, dict(project_id=self.other, name="Changed", cards=pair[1:],
                                                       ids=[depth["id"]], **depth))
        standalone = app.command("/library/save", dict(name="Other depth", cards=pair[1:]))
        self.assertEqual(len(self.request("library/list")["items"]), 2)
        self.request("library/import", ids=[standalone["id"]])
        self.assertEqual(len(self.request("library/list")["items"]), 3)
