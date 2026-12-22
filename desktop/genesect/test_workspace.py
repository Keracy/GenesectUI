"""Project and gallery regressions using temporary files, without ComfyUI."""
import json
import os
import tempfile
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
        for key, value in dict(ROOT=Path(tmp.name), TASK={}, RESULTS={}, WAITING=[], active_sources=set(),
                               folder=None, last_image=None).items():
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

    def test_offline_tab_results_survive_restart_and_respect_trash(self):
        tab = "a0000000-0000-4000-8000-000000000003"
        self.request("studio/save", session=dict(active=tab, tabs=[dict(id=tab, mode=1, draft={})]))
        source = self.series("0021")
        app.TASK.update(kind="manual", project_id=self.pid, job=dict(tab=tab))
        refs = []
        for path in sorted(source.glob("*.png"), reverse=True):
            app.record_result(path, b"frame")
            refs.append(app.frame_ref(path))
        app.RESULTS.clear()
        app.TASK.clear()
        self.request("picture/trash", **refs[0])
        self.request("studio/load")
        self.assertEqual(self.request("studio/frames", tab_id=tab)["frames"], refs[1:])
        self.request("picture/restore", **refs[0])
        self.assertEqual(self.request("studio/frames", tab_id=tab)["frames"], refs)
        self.assertFalse(app.command("/studio/frames", dict(tab_id=tab, project_id=self.other))["frames"])
        self.request("studio/release", tab_id=tab)
        self.assertFalse(app.result_path(tab, self.pid).exists())
        self.assertTrue(app.gallery_file(source.name, refs[0]["file"]).is_file())

    def test_session_keeps_temporary_control_maps(self):
        tab = "a0000000-0000-4000-8000-000000000004"
        with tempfile.TemporaryDirectory() as tmp:
            raw = b"\x89PNG\r\n\x1a\n" + b"preview"
            key = app.hashlib.sha256(raw).hexdigest()
            (Path(tmp) / (key + ".png")).write_bytes(raw)
            asset = dict(source=key, map=key)
            with patch.object(app, "CONTROL_PREVIEWS") as preview:
                preview.name = tmp
                draft = dict(controls=[[asset], []])
                self.request("studio/save", session=dict(active=tab, tabs=[dict(id=tab, mode=1, draft=draft)]))
        self.assertEqual(app.control_file(key).read_bytes(), raw)
        self.assertIn(key, app.control_usage())

    def test_stage_and_gallery_share_all_frames(self):
        source = self.series("0001")
        def frames():
            return self.request("studio/frames", tab_id="tab")["frames"]
        self.assertFalse(frames())
        app.TASK.update(kind="manual", project_id=self.pid, job=dict(tab="tab"))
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
            app.TASK["clip"] = first.name
            app.RESULTS["tab", self.pid] = {"clip": first.name}
            self.request("video/delete", name=first.name)
            self.assertFalse(first.exists())
            self.assertFalse(first.with_suffix(".json").exists())
            self.assertNotIn("clip", app.TASK)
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
