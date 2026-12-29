"""Isolated queue tests. No ComfyUI server or project data required."""
from concurrent.futures import ThreadPoolExecutor
import struct
import zlib
import tempfile
import threading
import time
import unittest
from pathlib import Path
from unittest.mock import patch

import genesect_server as app
import genesect_contracts as contracts
from comfy_backend import render as real_render


class UpscalerTest(unittest.TestCase):
    def test_comfy_choices_support_both_node_schemas(self):
        names = ["4x-Sharp.pt"]
        for field in ([names, {}], ["COMBO", {"options": names, "multiselect": False}]):
            data = {"UpscaleModelLoader": {"input": {"required": {"model_name": field}}}}
            with patch.object(app.comfy, "api", return_value=data):
                self.assertEqual(app.comfy.choices("UpscaleModelLoader", "model_name"), names)

    def test_upscale_graph_and_missing_model(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            path = root / "Anime/Sharp.pth"
            path.parent.mkdir()
            path.touch()
            (root / "transfer.pth.part").touch()
            choices = lambda node, key: ["base"] if node == "CheckpointLoaderSimple" else [r"Anime\Sharp.pth"]
            with patch.multiple(app.comfy, HOME=root, UPSCALER_DIR=root, choices=choices):
                methods = app.comfy.upscale_methods()
                self.assertEqual(len(methods), len(app.comfy.METHODS)+1)
                key = "model:Anime/Sharp.pth"
                self.assertEqual(methods[key], "Anime/Sharp.pth")
                options = app.options(dict(w=1024, h=768, checkpoint="base", enabled=True,
                                           scale=1.5, denoise=.35, upscaler=key))
                params = dict(options, prompt="sample", seed=1)
                graph, size = app.comfy.build(params, "token", None, {})
                self.assertEqual(size, (1536, 1152))
                self.assertEqual(graph["upscaler"]["inputs"]["model_name"], r"Anime\Sharp.pth")
                self.assertEqual(graph["enlarge"]["class_type"], "ImageUpscaleWithModel")
                self.assertEqual(graph["enlarge"]["inputs"]["image"], ["decodeBase", 0])
                self.assertEqual(graph["scale"]["inputs"]["image"], ["enlarge", 0])
                self.assertEqual(graph["refine"]["inputs"]["latent_image"], ["encode", 0])
                params["upscale"] = params.pop("hires")
                graph, _ = app.comfy.build(params, "token", "frame.png", {})
                self.assertEqual(graph["enlarge"]["inputs"]["image"], ["input", 0])
                params["upscale"]["denoise"] = 0
                graph, _ = app.comfy.build(params, "token", "frame.png", {})
                self.assertEqual(graph["image"]["inputs"]["images"], ["scale", 0])
                self.assertNotIn("refine", graph)
                path.unlink()
                with self.assertRaisesRegex(ValueError, "Sharp.pth"):
                    app.comfy.build(params, "token", "frame.png", {})


class QueueTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.calls = []
        self.gate = threading.Event()
        self.gate.set()
        # Exercise the actual SDXL preflight without relying on an installed checkpoint.
        home = Path(temp.name) / "ComfyUI"
        model = home / "models/checkpoints" / app.comfy.DEFAULT
        model.parent.mkdir(parents=True)
        header = b'{"a.attn2.to_k.weight":{"shape":[640,2048]},"a.conv_in.weight":{"shape":[320,4,3,3]}}'
        model.write_bytes(len(header).to_bytes(8, "little") + header)
        for target, name, value in [
            (app.comfy, "HOME", home),
            (app, "ROOT", Path(temp.name)),
            (app, "JOBS", app.GenerationQueue()), (app, "RESULTS", {}),
            (app.comfy, "choices", lambda *_: ["euler_ancestral", "second"]),
            (app.comfy, "catalog", lambda: {k:k + "_sdxl.safetensors" for k in ("adapter", "base", "detail", "style")}),
            (app.comfy, "render", self.fake_render),
            (app.video, "render", self.fake_video),
            (app.video, "catalog", lambda: {"ltx2b": {"missing": [], "label": "test"}}),
        ]:
            mock = patch.object(target, name, value)
            mock.start()
            self.addCleanup(mock.stop)

    def tearDown(self):
        self.gate.set()
        self.wait_idle()

    def fake_render(self, data, progress, **kwargs):
        self.gate.wait(3)
        self.calls.append((data["prompt"], data["sampler"]))
        if data["prompt"] == "error":
            raise ValueError("renderer offline")
        return b"temporary test result", None

    def fake_video(self, params, raw, progress):
        self.calls.append((params["prompt"], params["profile"]))
        return app.ROOT / "test.mp4"

    def wait_idle(self):
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            with app.LOCK:
                if not app.task_running():
                    return
            time.sleep(.01)
        self.fail("queue stalled")

    def submit(self, prompt, **kwargs):
        data = dict(w=1024, h=1024, prompt=prompt, tab_id=prompt, sampler="euler_ancestral")
        return app.command("/manual/start", {**data, **kwargs})

    def test_editor_adapters_follow_the_sampling_pass(self):
        image = app.Image.new("RGB", (512, 512), "white")
        key = app.store_preview(app.retouch.png(image))
        adapters = [dict(id="base", weight="0.7", trigger="ink"), dict(id="detail", weight="0.3")]
        for tool in app.retouch.TOOLS:
            with self.subTest(tool=tool):
                edit = dict(tool=tool, source=key, map=key, feather=31, strength=.6,
                            left=64, top=0, right=0, bottom=0)
                data = dict(prompt="fox", architecture="sdxl", retouch=edit, loras=adapters,
                            denoise=.2, scale=1.5, upscaler="lanczos")
                queue = app.retouch_queue(data)
                row = queue["images"][0]
                self.assertEqual(row["loras"], [dict(id="base", weight=.7), dict(id="detail", weight=.3)])
                self.assertEqual(row["prompt"], "fox, ink")
                self.assertEqual(queue["options"]["retouch"].get("feather"), 31 if tool == "inpaint" else None)
                if tool == "upscale":
                    plain = app.retouch_queue(dict(data, denoise=0))["images"][0]
                    self.assertFalse(plain.get("loras"))
                    self.assertEqual(plain["prompt"], "fox")

    def test_outpaint_masks_each_region_and_exports_only_one_frame(self):
        image = app.Image.new("RGB", (1728, 1024), "navy")
        key = app.store_preview(app.retouch.png(image))
        edit = dict(tool="outpaint", source=key, strength=.95, left=128, top=0, right=128, bottom=0)
        regions = []

        def fake_region(data, progress, *, original):
            size = tuple(map(int, data["size"].split("x")))
            regions.append((size, data["seed"], data["retouch"]["strength"], bool(data["_edit_mask"])))
            return app.retouch.png(app.Image.new("RGB", size, "navy")), None

        with patch.object(app.comfy, "render", side_effect=fake_region):
            self.submit("garden", retouch=edit, architecture="sdxl", seed=102)
            self.wait_idle()
        self.assertEqual(len(regions), 2)
        self.assertEqual(regions[0], ((1280, 1024), 102, .95, True))
        self.assertEqual(regions[1], ((1280, 1024), 103, .95, True))
        images = list((app.ROOT / "Images").rglob("*.png"))
        self.assertEqual(len(images), 1)
        with app.Image.open(images[0]) as result:
            self.assertEqual(result.size, (1984, 1024))

    def test_editor_result_survives_other_jobs_on_the_same_tab(self):
        image = app.Image.new("RGB", (333, 445), "green")
        key = app.store_preview(app.retouch.png(image))
        edit = dict(tool="img2img", source=key, strength=.42)
        with patch.object(app.comfy, "render", return_value=(app.retouch.png(image), None)) as render:
            job = self.submit("garden", count=3, retouch=edit, architecture="sdxl")["accepted"]
            self.wait_idle()
            self.assertEqual(job["total"], 1)
            self.assertIn("original", render.call_args.kwargs)
        self.submit("garden")
        self.wait_idle()
        state = app.task_status(dict(tab_id="garden"))
        self.assertEqual(state["tab_edit"]["id"], job["id"])
        self.assertNotEqual(state["tab_edit"]["picture"], state["tab_result"])
        self.assertIsNone(app.task_status(dict(tab_id="other"))["tab_edit"])

    def test_pair_decodes_once_per_frame_in_gallery_order(self):
        steps = []
        def render(data, progress, **kwargs):
            seed = data["seed"]
            progress["decode_info"] = "pair"
            action = "decode" if kwargs.get("decode_only") else "sample" if kwargs.get("latent_only") else "both"
            steps.append((seed, action))
            latent = str(seed).encode()
            if action == "decode":
                self.assertEqual(kwargs["saved"], latent)
            if kwargs.get("previous"):
                progress["previous_png"] = b"png" + kwargs["previous"]
            return (None if action == "sample" else b"png" + latent), latent

        with patch.object(app.comfy, "render", render):
            self.submit("garden", count=6, architecture="sdxl")
            self.wait_idle()
        self.assertFalse(app.JOBS.task.get("error"))
        self.assertEqual([s for _,s in steps], ["both","sample","both","sample","both","both"])
        frames = app.command("/studio/frames", dict(tab_id="garden"))["frames"]
        expected = [seed for seed, _ in steps]
        for ref, seed in zip(frames, expected, strict=True):
            path = app.gallery_file(ref["series"],ref["file"])
            self.assertEqual(path.read_bytes(), b"png"+str(seed).encode())
            self.assertEqual(app.saved_latent(path), str(seed).encode())

    def test_stop_after_deferred_sample_flushes_only_current_frame(self):
        def render(data, progress, **kwargs):
            progress["decode_info"] = "pair"
            self.calls.append(data["seed"])
            if kwargs.get("latent_only"):
                app.command("/manual/stop", {"series":app.JOBS.task["series"]})
                return None, b"saved"
            return b"png", b"saved"
        with patch.object(app.comfy, "render", render):
            self.submit("garden", count=4, architecture="sdxl")
            self.wait_idle()
        self.assertEqual(app.JOBS.task["done"], 2)
        self.assertEqual(len(self.calls), 3)
        self.assertEqual(self.calls[1], self.calls[2])

    def test_pair_failure_keeps_first_and_early_finish_is_not_deferred(self):
        def render(data, progress, **kwargs):
            progress["decode_info"] = "pair"
            if not kwargs.get("decode_only"):
                self.calls.append(data["seed"])
                if len(self.calls) == 2:
                    progress["finished_steps"] = {"sample": 4}
                if len(self.calls) == 4:
                    raise ValueError("sample failed")
            return (None if kwargs.get("latent_only") else b"png"), b"saved"
        with patch.object(app.comfy, "render", render):
            self.submit("garden", count=4, architecture="sdxl")
            self.wait_idle()
        self.assertEqual(app.JOBS.task["error"], "sample failed")
        self.assertEqual(app.JOBS.task["done"], 3)
        rows = app.series_queue(app.JOBS.task["series"])["images"]
        self.assertEqual(rows[1]["finished_steps"], {"sample":4})
        self.assertNotIn("finished_steps", rows[2])

    def test_pair_requires_compatible_simple_frames(self):
        opts = dict(architecture="sdxl", size="1024x1024", checkpoint="base")
        self.assertTrue(app.pair_compatible(opts, {}, {}))
        for other in (dict(size="512x512"), dict(controls=[{}]), dict(loras=[dict(id="new")])):
            self.assertFalse(app.pair_compatible(opts, {}, other))
        for change in (dict(architecture="anima"), dict(hires=dict(scale=2)), dict(controls=[{}])):
            self.assertFalse(app.pair_compatible(dict(opts, **change), {}, {}))

    def test_separate_upscale_skips_intermediate_png_only_for_latent(self):
        for method in ("latent", "latent-nearest", "lanczos"):
            latent = method.startswith("latent")
            with patch.object(app.comfy, "render", side_effect=[
                    (None if latent else b"png", b"saved"), (b"output", None)]) as renderer, \
                    patch.object(app, "verify_upscale"):
                self.submit("garden", mode="upscale", upscaler=method, scale=1.5, denoise=.35)
                self.wait_idle()
            self.assertFalse(app.JOBS.task.get("error"))
            self.assertEqual(renderer.call_args_list[0].kwargs["latent_only"], latent)
            self.assertEqual(renderer.call_args.kwargs, dict(original=None if latent else b"png", saved=b"saved"))

    def test_early_finish_only_changes_recorded_steps_for_one_frame(self):
        def finish_first(data, progress, **kwargs):
            if not self.calls:
                progress["finished_steps"] = {"sample": 7, "refine": 4}
            return self.fake_render(data, progress, **kwargs)

        with patch.object(app.comfy, "render", finish_first), patch.object(app, "verify_upscale"):
            self.submit("garden", count=2, mode="hires", scale=1.5, denoise=.35, steps=20, refine=12)
            self.wait_idle()
        self.assertEqual(app.JOBS.task["done"], 2)
        frames = app.command("/studio/frames", dict(tab_id="garden"))["frames"]
        settings = [app.gallery_details(frame)["settings"] for frame in frames]
        self.assertEqual(settings[0]["finished_steps"], 7)
        self.assertEqual(settings[0]["upscale"]["finished_steps"], 4)
        self.assertNotIn("finished_steps", settings[1])
        self.assertNotIn("finished_steps", settings[1]["upscale"])
        self.assertEqual(app.frame_recipe(frames[0])["steps"], 20)

    def test_queue_contracts_keep_private_payloads_out_of_snapshots(self):
        app.command("/queue/hold", dict(hold=True))
        self.submit("garden")
        app.command("/video/start", dict(mode="text", profile="ltx2b", size="768x512",
                                         frames=9, fps=8, prompt="waves"))
        image, video = app.JOBS.waiting
        self.assertEqual(set(video), contracts.VideoJob.__required_keys__)
        self.assertEqual(set(image), contracts.ImageJob.__required_keys__)
        self.assertLessEqual(contracts.ImagePlan.__required_keys__, image["data"].keys())
        self.assertLessEqual(contracts.GenerationOptions.__required_keys__, image["data"]["options"].keys())
        self.assertLessEqual(contracts.FramePlan.__required_keys__, image["data"]["images"][0].keys())
        snapshot = app.task_snapshot()
        self.assertEqual(set(snapshot), contracts.TaskSnapshot.__required_keys__)
        self.assertEqual(set(snapshot["queue"]), contracts.QueueSnapshot.__required_keys__)
        for entry in snapshot["queue"]["waiting"]:
            self.assertEqual(set(entry), contracts.JobInfo.__required_keys__)
        self.assertEqual(set(app.frame_ref(Path("folder/frame.png"))), contracts.FrameRef.__required_keys__)

    def test_loader_cache_spans_frames_and_ready_jobs_then_releases_once(self):
        released = threading.Event()
        def render(data, progress, **kwargs):
            progress["prompt_id"] = f"prompt-{len(self.calls)}"
            return self.fake_render(data, progress, **kwargs)

        with patch.object(app.comfy, "render", render), \
                patch.object(app.comfy, "release_cache", side_effect=lambda _: released.set()) as release:
            app.command("/queue/hold", dict(hold=True))
            self.submit("garden", count=20)
            self.submit("sky", count=2)
            app.command("/queue/hold", dict(hold=False))
            self.wait_idle()
            self.assertTrue(released.wait(1))
            self.assertEqual(len(self.calls), 22)
            release.assert_called_once_with("prompt-21")
            self.assertIsNone(app.JOBS.last_prompt_id)

    def test_paused_or_failed_worker_releases_cache(self):
        released = threading.Event()
        def render(data, progress, **kwargs):
            progress["prompt_id"] = data["prompt"]
            return self.fake_render(data, progress, **kwargs)

        with patch.object(app.comfy, "render", render), \
                patch.object(app.comfy, "release_cache", side_effect=lambda _: released.set()) as release:
            job = app.command("/start", dict(template="series", count=2, w=1024, h=1024,
                                             single=True, sampler="second"))["task"]["accepted"]
            self.assertTrue(released.wait(3))
            release.assert_called_once_with("series")
            self.assertTrue(app.queue_snapshot()["paused"])
            app.command("/queue/discard", job)
            released.clear()
            self.submit("error")
            self.assertTrue(released.wait(3))
            release.assert_called_with("error")
            self.assertTrue(app.JOBS.task["error"])

    def test_default_prompt_does_not_change_submissions_or_repeats(self):
        app.command("/layout/preferences", dict(changes={"qualityPrompt": "  best quality, highres, "}))
        self.submit("garden", tab_id="manual", negative="blur", prompt_parts=["", "", "garden"])
        self.wait_idle()
        frame = app.command("/studio/frames", dict(tab_id="manual"))["frames"][0]
        self.assertEqual(app.gallery_details(frame)["prompt"], "garden\nNegative prompt: blur")
        recipe = app.frame_recipe(frame)
        self.assertEqual(recipe["prompt"], "garden")
        self.assertEqual(recipe["negative"], "blur")
        self.submit(recipe["prompt"])
        self.wait_idle()
        app.command("/layout/preferences", dict(changes={"qualityPrompt": "new tags"}))
        self.submit(recipe["prompt"])
        self.wait_idle()
        self.submit("new tags, garden")
        self.wait_idle()
        app.command("/layout/preferences", dict(changes={"qualityPrompt": ""}))
        self.submit(recipe["prompt"])
        self.wait_idle()
        self.assertEqual([prompt for prompt, _ in self.calls],
                         ["garden"] * 3 + ["new tags, garden", "garden"])

    def test_default_prompt_is_not_a_hidden_prefix_for_randomizer_lab_and_video(self):
        app.command("/layout/preferences", dict(changes={"qualityPrompt": "highres"}))
        self.assertEqual(app.command("/preview", dict(template="sky"))["samples"], ["sky"] * 3)
        app.command("/queue/hold", dict(hold=True))
        app.command("/start", dict(template="sky", count=2, w=1024, h=1024, sampler="second"))
        app.command("/lab/start", dict(w=1024, h=1024, prompt="lab", sampler="second", seed=17,
                                       variants=[[], [dict(id="adapter", weight="0.5", trigger="ink")]]))
        app.command("/video/start", dict(mode="text", profile="ltx2b", size="768x512",
                                         frames=9, fps=8, prompt="waves"))
        app.command("/layout/preferences", dict(changes={"qualityPrompt": "different"}))
        app.command("/queue/hold", dict(hold=False))
        self.wait_idle()
        self.assertEqual([prompt for prompt, _ in self.calls],
                         ["sky"] * 2 + ["lab", "lab, ink", "waves"])

    def test_quality_tags_cover_both_passes_and_validate_before_queueing(self):
        options = dict(mode="upscale", scale=1.5, denoise=.35, quality_prompt="highres")
        with self.assertRaisesRegex(ValueError, "16 000"):
            self.submit("x" * 16000, refine_prompt="detail", **options)
        with self.assertRaisesRegex(ValueError, "16 000"):
            self.submit("garden", refine_prompt="x" * 16000, **options)
        self.assertFalse(self.calls)
        with patch.object(app, "verify_upscale"):
            self.submit("garden", refine_prompt="detail", **options)
            self.wait_idle()
        self.assertEqual([prompt for prompt, _ in self.calls], ["highres, garden", "highres, detail"])

    def test_randomizer_processing_and_first_seed(self):
        data = dict(template="sky", w=1216, h=1024, count=3, sampler="second", seed="0",
                    steps=23, guidance="4.25", scale=1.5, denoise=.32, refine=12)
        for mode in ("base", "hires", "upscale"):
            with self.subTest(mode=mode):
                job = app.prepare_job("/start", dict(data, mode=mode, pause_after=1))
                self.assertIsNone(job["limit"])
                queue = job["data"]
                manual = app.manual_queue(dict(data, prompt="sky", mode=mode))
                self.assertEqual(queue["options"], manual["options"])
                seeds = [row["seed"] for row in queue["images"]]
                self.assertEqual(seeds[0], 0)
                self.assertEqual(len(set(seeds)), 3)
        self.assertIn("hires", app.prepare_job("/start", dict(data, enabled=True))["data"]["options"])
        for seed in (-1, 4294967296, "1.5"):
            with self.assertRaisesRegex(ValueError, "Seed"):
                app.prepare_job("/start", dict(data, seed=seed))
        with self.assertRaisesRegex(ValueError, "Denoise"):
            app.prepare_job("/start", dict(data, mode="upscale", denoise=0))

    def test_randomizer_separate_pass_preserves_scene_and_series_on_resume(self):
        data = dict(template="sky", w=1216, h=1024, count=2, seed="4294967295", single=True,
                    sampler="second", mode="upscale", scale=1.5, denoise=.32, refine=12,
                    characters_cards=[dict(name="Nora", base="archer", full="archer")],
                    scenes=[dict(count=1, prompt="garden", guidance="3.5")],
                    size_pool=dict(enabled=True, formats=[dict(enabled=True,w=768,h=1024)]),
                    global_loras=[dict(id="base", weight=".7", chance="100"),
                                  dict(id="off", weight=".4", chance="0")], randomize_loras=True,
                    hires_loras=[dict(id="detail", weight=".5", trigger="ink")],
                    replace_loras=True, refine_prompt="fine lines")
        with patch.object(app, "verify_upscale"):
            job = app.command("/start", data)["task"]["accepted"]
            self.wait_idle()
            self.assertEqual(app.JOBS.series["done"], 1)
            self.assertEqual(len(self.calls), 2)
            self.assertIn("garden", self.calls[0][0])
            self.assertEqual(self.calls[1][0], "fine lines")
            for row in app.JOBS.plan:
                self.assertEqual(row["size"], "768x1024")
                self.assertEqual(row["guidance"], 3.5)
                self.assertEqual(row["first_pass"]["loras"], [dict(id="base", weight=.7)])
                self.assertEqual(row["loras"], [dict(id="detail", weight=.5)])
            draft = app.draft_from_series(app.JOBS.folder.name)
            self.assertEqual(draft["batchMode"], "upscale")
            self.assertEqual(draft["engine"], app.comfy.settings(app.JOBS.series["options"]))
            self.assertEqual(draft["seed"], "4294967295")
            self.assertEqual(draft["batchOverride"], "fine lines")
            self.assertTrue(draft["batchReplace"])
            app.command("/queue/resume", job)
            self.wait_idle()
            self.assertEqual(app.JOBS.series["done"], 2)
            self.assertEqual(len(self.calls), 4)

    def test_randomizer_project_migrates_old_upscale_switch(self):
        for enabled, mode in [(False, "base"), (True, "hires")]:
            form = app.project_form(dict(scenes=[], enabled=enabled, pauseAfter="3"))
            self.assertEqual(form["batchMode"], mode)
            self.assertNotIn("pauseAfter", form)
        form = dict(scenes=[], batchMode="upscale", seed="0", batchReplace=True, batchOverride="detail")
        project = app.command("/project/save", dict(name="Series", form=form))
        saved = app.read_project(project["id"])["form"]
        for key, value in form.items():
            self.assertEqual(saved[key], value)

    def test_gallery_upscale_uses_current_quality_tags_once(self):
        header = b"\x89PNG\r\n\x1a\n" + struct.pack(">I4sII", 13, b"IHDR", 512, 512)
        with patch.object(app.comfy, "render", return_value=(header, b"saved")):
            self.submit("garden", tab_id="quality", quality_prompt="old tags", w=512, h=512)
            self.wait_idle()
        ref = app.command("/studio/frames", dict(tab_id="quality"))["frames"][0]
        with patch.object(app, "verify_upscale"):
            app.command("/upscale/start", dict(**ref, scale=1.5, denoise=.35, sampler="second",
                                                quality_prompt="new tags"))
            self.wait_idle()
        self.assertEqual(self.calls, [("new tags, garden", "second")])

    def test_manual_prompt_parts_survive_repeat(self):
        parts = ["ink, ", "Ada, red hair", "garden"]
        prompt = "highres, ink, Ada, red hair, garden, rain"
        self.submit(prompt, tab_id="manual", base_prompt="highres", prompt_parts=parts, environment="rain", count=2)
        self.wait_idle()
        frames = app.command("/studio/frames", dict(tab_id="manual"))["frames"]
        self.assertEqual(len(frames), 2)
        for frame in frames:
            recipe = app.frame_recipe(frame)
            self.assertEqual(recipe["prompt"], prompt)
            self.assertEqual(recipe["base_prompt"], "highres")
            self.assertEqual(recipe["prompt_parts"], parts)
            self.assertEqual(recipe["environment"], "rain")

    def test_edited_final_prompt_and_lora_trigger_repeat_once(self):
        parts = ["ink", "", "garden"]
        self.submit("garden, sky", tab_id="manual", prompt_parts=parts,
                    loras=[dict(id="style", weight=1, trigger="sunlight")])
        self.wait_idle()
        frame = app.command("/studio/frames", dict(tab_id="manual"))["frames"][0]
        recipe = app.frame_recipe(frame)
        self.assertEqual(recipe["prompt"], "garden, sky, sunlight")
        self.assertEqual(recipe["manual_prompt"], "garden, sky")
        self.assertEqual(recipe["loras"][0]["trigger"], "sunlight")
        editor = app.frame_recipe(dict(frame, for_editor=True))
        self.assertEqual(editor["prompt"], "garden, sky")
        self.assertEqual(editor["loras"], [dict(id="style", weight=1, trigger="sunlight")])
        self.assertEqual(recipe["prompt_parts"], parts)

    def test_editor_imports_only_the_rendered_pass_and_matches_files(self):
        with patch.object(app, "verify_upscale"):
            self.submit("garden", tab_id="manual", mode="upscale", scale=1.5, denoise=.3,
                        loras=[dict(id="base", weight=.7)], replace_loras=True,
                        hires_loras=[dict(id="detail", weight=.4)], refine_prompt="sunlit garden")
            self.wait_idle()
        frame = app.command("/studio/frames", dict(tab_id="manual"))["frames"][0]
        recipe = app.frame_recipe(dict(frame, for_editor=True))
        self.assertEqual(recipe["prompt"], "sunlit garden")
        self.assertEqual(recipe["engine"]["checkpoint"], app.comfy.DEFAULT)
        self.assertEqual(recipe["engine"]["sampler"], "euler_ancestral")
        self.assertEqual(recipe["loras"], [dict(id="detail", weight=.4)])
        self.assertEqual(app.frame_recipe(frame)["loras"], [dict(id="base", weight=.7)])
        path = app.gallery_file(frame["series"], frame["file"])
        self.assertEqual(app.uploaded_recipe(path.name, path.read_bytes()), recipe)
        self.assertIsNone(app.uploaded_recipe(path.name, b"x" * path.stat().st_size))

    def test_editor_model_metadata(self):
        row = dict(prompt="snow", sampler="euler")
        opts = dict(checkpoint="garden.safetensors", architecture="anima", sampler="second",
                    vae="a.safetensors", text_encoder="b.safetensors", unrelated="private")
        engine = app.editor_recipe(dict(options=opts), row)["engine"]
        self.assertEqual(engine["checkpoint"], opts["checkpoint"])
        self.assertEqual(engine["sampler"], "euler")
        self.assertEqual(engine["text_encoder"], "b.safetensors")
        self.assertEqual(engine["vae"], "a.safetensors")
        self.assertNotIn("unrelated", engine)
        legacy = app.editor_recipe(dict(options=dict(model=r"D:\old\models\tree.safetensors")), row)
        self.assertEqual(legacy["engine"]["checkpoint"], "tree.safetensors")
        self.assertNotIn("engine", app.editor_recipe(dict(options={}), row))

    def test_editor_inpaint_prompt_roundtrip(self):
        key = app.store_preview(app.retouch.png(app.Image.new("RGB", (512, 512), "white")))
        edit = dict(tool="inpaint", source=key, map=key, strength=.6)
        data = dict(prompt="red flowers", negative="blur", architecture="sdxl", retouch=edit,
                    loras=[dict(id="style", weight=.5, trigger="ink")])
        for local in ("blue flowers", "", "  "):
            queue = app.retouch_queue(dict(data, inpaint_prompt=local))
            row = queue["images"][0]
            self.assertEqual(row["prompt"], ("blue flowers" if local.strip() else "red flowers") + ", ink")
            recipe = app.editor_recipe(queue, row)
            self.assertEqual(recipe["prompt"], "red flowers")
            self.assertEqual(recipe.get("inpaint_prompt", ""), local.strip())
            self.assertEqual(recipe["loras"], data["loras"])
            self.assertEqual(recipe["negative"], "blur")
        queue = app.retouch_queue(dict(data, retouch=dict(edit, tool="img2img"), inpaint_prompt="blue flowers"))
        self.assertEqual(queue["images"][0]["prompt"], "red flowers, ink")

    def test_manual_repeat_ignores_obsolete_four_part_input(self):
        queue = app.manual_queue(dict(w=1024, h=1024, prompt="garden", prompt_parts=["", "Ada", "garden", ""]))
        self.assertNotIn("prompt_parts", queue)

    def test_fifo_and_tab_results(self):
        self.gate.clear()
        self.submit("first")
        self.submit("second", sampler="second", count=2)
        app.command("/video/start", dict(mode="text", profile="ltx2b", size="768x512",
                                         frames=9, fps=8, prompt="third", tab_id="video"))
        self.assertEqual(len(app.JOBS.waiting), 2)
        self.gate.set()
        self.wait_idle()
        self.assertEqual(self.calls, [("first","euler_ancestral"),("second","second"),
                                     ("second","second"),("third","ltx2b")])
        for tab, n in [("first",1),("second",2)]:
            group = app.command("/studio/frames", dict(tab_id=tab))
            self.assertEqual(len(group["frames"]), n)
            self.assertEqual(app.task_status(dict(tab_id=tab))["tab_result"]["series"], group["frames"][-1]["series"])
        self.assertEqual(app.task_status(dict(tab_id="video"))["tab_clip"], "test.mp4")

    def test_tab_frames_accumulate_across_jobs_even_with_identical_filenames(self):
        self.submit("first", tab_id="same", seed=9)
        self.submit("other", tab_id="other", seed=9)
        self.submit("last", tab_id="same", seed=9)
        self.wait_idle()
        frames = app.command("/studio/frames", dict(tab_id="same"))["frames"]
        self.assertEqual(len(frames), 2)
        self.assertEqual(frames[0]["file"], frames[1]["file"])
        self.assertNotEqual(frames[0]["series"], frames[1]["series"])
        self.assertEqual([app.series_queue(f["series"])["images"][0]["prompt"] for f in frames],
                         ["first", "last"])
        self.assertFalse(app.command("/studio/frames", dict(tab_id="fresh", show_recent=True))["frames"])
        self.assertEqual(len(app.command("/studio/frames", dict(tab_id="other"))["frames"]), 1)

    def test_closing_tab_releases_strip_without_cancelling_queued_jobs(self):
        self.submit("first", tab_id="closed")
        self.wait_idle()
        self.gate.clear()
        self.submit("active", tab_id="closed")
        self.submit("later", tab_id="closed")
        self.submit("visible", tab_id="other")
        app.command("/studio/release", dict(tab_id="closed"))
        self.gate.set()
        self.wait_idle()
        self.assertNotIn(("closed", ""), app.RESULTS)
        self.assertEqual(len(app.command("/studio/frames", dict(tab_id="other"))["frames"]), 1)
        self.assertEqual(len(list(app.ROOT.rglob("*.png"))), 4)

    def test_paused_series_continues_the_same_strip(self):
        self.submit("plain", tab_id="tab")
        job = app.command("/start", dict(template="series", count=3, w=1024, h=1024,
                                         tab_id="tab", single=True, sampler="second"))["task"]["accepted"]
        self.wait_idle()
        before = app.command("/studio/frames", dict(tab_id="tab"))
        self.assertEqual(len(before["frames"]), 2)
        app.command("/queue/resume", job)
        self.wait_idle()
        after = app.command("/studio/frames", dict(tab_id="tab"))
        self.assertEqual(len(after["frames"]), 4)
        self.assertEqual(before["frames"], after["frames"][:2])
        self.assertGreater(after["revision"], before["revision"])

    def test_hold_remove_and_validation(self):
        app.command("/queue/hold", dict(hold=True))
        job = self.submit("unwanted")["accepted"]
        with self.assertRaises(ValueError):
            self.submit("")
        self.submit("wanted")
        self.assertEqual(self.calls, [])
        app.command("/queue/remove", job)
        app.command("/queue/hold", dict(hold=False))
        self.wait_idle()
        self.assertEqual(self.calls, [("wanted", "euler_ancestral")])

    def test_start_if_empty_keeps_hold_and_waiting_order(self):
        app.command("/queue/hold", dict(hold=True))
        self.gate.clear()
        first = self.submit("first", start_if_empty=True)
        self.assertEqual(first["queue"]["current"]["id"], first["accepted"]["id"])
        self.submit("second", start_if_empty=True)
        self.gate.set()
        self.wait_idle()
        self.assertTrue(app.JOBS.hold)
        self.submit("third", start_if_empty=True)
        self.assertEqual([name for name, _ in self.calls], ["first"])
        app.command("/queue/hold", dict(hold=False))
        self.wait_idle()
        self.assertEqual([name for name, _ in self.calls], ["first", "second", "third"])

    def test_paused_random_series_keeps_plan(self):
        job = app.command("/start", dict(template="series", count=3, w=1024, h=1024,
                                        single=True, sampler="second"))["task"]["accepted"]
        self.wait_idle()
        original = app.JOBS.folder
        self.submit("next")
        self.assertTrue(app.queue_snapshot()["paused"])
        self.assertEqual(app.JOBS.series["done"], 1)
        with self.assertRaises(ValueError):
            app.command("/queue/discard", dict(id="stale"))
        app.command("/queue/resume", job)
        self.wait_idle()
        self.assertEqual(len(list(app.image_directory(original.name).glob(original.name + "_*.png"))), 3)
        self.assertEqual(self.calls, [("series","second")]*3 + [("next","euler_ancestral")])

    def test_cancel_active_series_preserves_finished_frames_and_advances(self):
        started = threading.Event()
        def partial(data, progress, **kwargs):
            if data["prompt"] == "series" and self.calls:
                started.set()
                self.assertTrue(progress["cancel_event"].wait(3))
                app.comfy.check_cancel(progress)
            return self.fake_render(data, progress, **kwargs)
        with patch.object(app.comfy, "render", partial):
            job = app.command("/start", dict(template="series", count=4, w=1024, h=1024,
                                             sampler="second"))["task"]["accepted"]
            self.assertTrue(started.wait(3))
            original = app.JOBS.folder
            self.submit("another")
            app.command("/pause", dict(job_id=job["id"]))
            snap = app.command("/queue/cancel", job)
            self.assertTrue(snap["queue"]["cancelling"])
            self.wait_idle()
        self.assertEqual(self.calls, [("series","second"),("another","euler_ancestral")])
        self.assertEqual(len(list(app.image_directory(original.name).glob(original.name + "_*.png"))), 1)
        self.assertEqual(len(app.JOBS.plan), 1)
        self.assertFalse(app.unfinished())
        self.assertFalse(app.queue_snapshot()["paused"])
        self.assertFalse(app.JOBS.hold)
        with self.assertRaises(ValueError):
            app.command("/resume", {})

    def test_cancel_paused_series_respects_hold(self):
        job = app.command("/start", dict(template="series", count=4, single=True,
                                         w=1024, h=1024, sampler="second"))["task"]["accepted"]
        self.wait_idle()
        app.command("/queue/hold", dict(hold=True))
        self.submit("next")
        snap = app.command("/queue/cancel", job)
        self.assertTrue(snap["generation"]["cancelled"])
        self.assertIsNone(snap["queue"]["current"])
        self.assertEqual(len(app.JOBS.waiting), 1)
        self.assertEqual(len(app.JOBS.plan), 1)
        with self.assertRaises(ValueError):
            app.command("/queue/resume", job)

    def test_cancel_manual_on_first_frame_rejects_stale_request(self):
        self.gate.clear()
        job = self.submit("first", count=3)["accepted"]
        with self.assertRaises(ValueError):
            app.command("/queue/cancel", dict(id="old"))
        app.command("/queue/cancel", job)
        self.gate.set()
        self.wait_idle()
        self.assertEqual(app.JOBS.task["done"], 0)
        self.assertTrue(app.JOBS.task["cancelled"])
        self.assertFalse(app.JOBS.task.get("error"))
        self.assertIsNone(app.queue_snapshot()["current"])
        self.assertFalse(list(app.ROOT.rglob("*.png")))

    def test_comfy_cancel_targets_only_submitted_prompt(self):
        event = threading.Event()
        event.set()
        with patch.object(app.comfy, "api", return_value={"cancelled":True}) as api:
            with self.assertRaises(app.comfy.RenderCancelled):
                app.comfy.wait_result("ours", None, {"cancel_event":event})
            api.assert_called_once_with("/api/jobs/ours/cancel", {}, timeout=5)

    def test_cancel_during_submission_even_if_receipt_is_lost(self):
        for lost in (True, False):
            event = threading.Event()
            sent = []
            def api(path, body, timeout):
                if path == "/prompt":
                    sent.append(body["prompt_id"])
                    event.set()
                    if lost:
                        raise app.comfy.ConnectionUnavailable()
                    return dict(prompt_id=sent[0])
                if path != "/history":
                    sent.append(path)
                return {}
            with patch.object(app.comfy, "api", api), patch.object(app.comfy, "HOME", app.ROOT), \
                    patch.object(app.comfy, "build", return_value=({}, (64,64))), \
                    patch.object(app.comfy, "connect", return_value=("test",None)):
                with self.assertRaises(app.comfy.RenderCancelled):
                    real_render({}, {"cancel_event":event})
            self.assertEqual(sent, [sent[0], f"/api/jobs/{sent[0]}/cancel"])

    def test_upscale_uses_selected_original_and_preserves_both_in_flat_gallery(self):
        def png(n):
            def chunk(key, data):
                return struct.pack(">I", len(data)) + key + data + struct.pack(">I", zlib.crc32(key + data))
            return (bytes.fromhex("89504e470d0a1a0a") + chunk(b"IHDR", struct.pack(">IIBBBBB",n,n,8,2,0,0,0))
                    + chunk(b"IDAT", zlib.compress(bytes(n*(n*3+1)))) + chunk(b"IEND", b""))
        raw = png(512)
        with patch.object(app.comfy, "render", return_value=(raw, b"saved")):
            self.submit("garden", tab_id="tab", seed=17, w=512, h=512)
            self.wait_idle()
        ref = app.command("/studio/frames", dict(tab_id="tab"))["frames"][0]
        self.assertEqual(app.command("/gallery", {})["groups"][0]["files"], [ref["file"]])
        app.command("/queue/hold", dict(hold=True))
        app.command("/upscale/start", dict(**ref, tab_id="tab", scale=1.5, denoise=.35, sampler="second"))
        with self.assertRaises(ValueError):
            app.command("/picture/trash", ref)
        with patch.object(app.comfy, "render", return_value=(png(768), None)) as render:
            app.command("/queue/hold", dict(hold=False))
            self.wait_idle()
            render.assert_called_once()
            self.assertEqual(render.call_args.kwargs, dict(original=raw, saved=b"saved"))
            self.assertEqual(render.call_args.args[0]["prompt"], "garden")
        first, second = app.command("/studio/frames", dict(tab_id="tab"))["frames"]
        self.assertEqual(first, ref)
        self.assertNotEqual(first["series"], second["series"])
        self.assertEqual(first["file"], second["file"])
        self.assertEqual(app.gallery_file(first["series"], first["file"]).read_bytes(), raw)
        self.assertEqual(app.frame_recipe(second)["seed"], 17)
        self.assertEqual(len(app.gallery_index()), 2)
        folder = app.ROOT / "Images" / "Без проекта"
        self.assertEqual(len(list(folder.iterdir())), 2)
        self.assertEqual(len(list(folder.glob("*.png"))), 2)
        self.assertEqual(app.upscale_queue(dict(**second, scale=1.2, denoise=.3))["options"]["size"], "768x768")

    def test_preparing_model_does_not_block_status_or_hold(self):
        entered, release = threading.Event(), threading.Event()
        resolve = app.comfy.resolve

        def delayed(*args, **kwargs):
            entered.set()
            release.wait(5)
            return resolve(*args, **kwargs)

        with patch.object(app.comfy, "resolve", side_effect=delayed), ThreadPoolExecutor(2) as pool:
            submit = pool.submit(self.submit, "first")
            try:
                self.assertTrue(entered.wait(2))
                snapshot = pool.submit(app.command, "/task", {}).result(timeout=1)
                self.assertIsNone(snapshot["queue"]["current"])
                pool.submit(app.command, "/queue/hold", dict(hold=True)).result(timeout=1)
            finally:
                release.set()
            first = submit.result(timeout=3)["accepted"]
        self.assertEqual(app.queue_snapshot()["waiting"], [first])
        self.assertFalse(self.calls)

    def test_rejected_direct_start_leaves_no_partial_job(self):
        with patch.object(threading.Thread, "start", side_effect=RuntimeError("thread unavailable")):
            with self.assertRaisesRegex(RuntimeError, "thread unavailable"):
                self.submit("first")
        self.assertFalse(app.task_running())
        self.assertFalse(app.JOBS.waiting)
        self.assertFalse(list(app.ROOT.rglob("*.queue.json")))
        self.submit("retry")
        self.wait_idle()
        self.assertEqual(self.calls, [("retry", "euler_ancestral")])

    def test_failed_launch_keeps_order_and_retries_original_job_once(self):
        app.command("/queue/hold", dict(hold=True))
        first = self.submit("first", seed=7)["accepted"]
        second = self.submit("second")["accepted"]
        write = app.atomic_write

        def disk_full(path, data, **kwargs):
            if path.name.endswith(".queue.json"):
                raise OSError("disk full")
            return write(path, data, **kwargs)

        with patch.object(app, "atomic_write", side_effect=disk_full):
            queue = app.command("/queue/hold", dict(hold=False))["queue"]
        self.assertEqual(queue["waiting"], [first, second])
        self.assertTrue(queue["hold"])
        self.assertIn("disk full", queue["error"])
        self.assertIsNone(queue["current"])
        self.assertFalse(list(app.ROOT.rglob("*.project.json")))
        app.command("/queue/hold", dict(hold=False))
        self.wait_idle()
        self.assertEqual([p for p, _ in self.calls], ["first", "second"])
        self.assertTrue(list(app.ROOT.rglob("*_0001_7.png")))
        self.assertFalse(app.queue_snapshot()["waiting"])

    def test_failed_series_thread_start_does_not_create_phantom_pause(self):
        app.command("/queue/hold", dict(hold=True))
        accepted = app.command("/start", dict(template="sky", count=2, w=512, h=512))["task"]["accepted"]
        with patch.object(threading.Thread, "start", side_effect=RuntimeError("thread unavailable")):
            queue = app.command("/queue/hold", dict(hold=False))["queue"]
        self.assertEqual(queue["waiting"], [accepted])
        self.assertFalse(queue["paused"])
        self.assertIsNone(queue["current"])
        self.assertFalse(list(app.ROOT.rglob("*.queue.json")))
        app.command("/queue/remove", accepted)
        self.assertFalse(app.queue_snapshot()["waiting"])

    def test_error_holds_next_task(self):
        self.gate.clear()
        self.submit("error")
        self.submit("after")
        self.gate.set()
        self.wait_idle()
        self.assertEqual(len(app.JOBS.waiting), 1)
        self.assertTrue(app.JOBS.hold)
        self.assertIn("offline",app.JOBS.error)
        app.command("/queue/hold",dict(hold=False))
        self.wait_idle()
        self.assertEqual(self.calls[-1][0], "after")

    def test_lab_has_its_own_results_and_fixed_seed(self):
        app.command("/queue/hold", dict(hold=True))
        submitted = app.command("/lab/start", dict(
            w=1024, h=1024, prompt="test", sampler="second", seed=17, tab_id="lab",
            variants=[[], [dict(id="adapter", weight="0.5")]]))
        self.assertEqual(submitted["accepted"]["seed"], 17)
        self.submit("another tab")
        app.command("/queue/hold", dict(hold=False))
        self.wait_idle()
        lab = app.command("/studio/frames", dict(tab_id="lab"))["lab"]
        self.assertEqual(lab["done"], 2)
        self.assertEqual(lab["seed"], 17)
        self.assertEqual(len(lab["frames"]), 2)


if __name__ == "__main__":
    unittest.main()

