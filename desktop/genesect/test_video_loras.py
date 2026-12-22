"""Verify video LoRA discovery and ComfyUI wiring without loading model weights."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import comfy_backend as comfy
import genesect_server as server
import video_backend as video


class VideoLoraTests(unittest.TestCase):
    def test_separate_sources_preserve_comfy_names_and_builtin_dependencies(self):
        image = ["ink.safetensors", "portrait/cloud_low.safetensors", "VideoArt/paint.safetensors"]
        clips = [r"Video\sub\cloud_high.safetensors", r"Video\sub\cloud_low.safetensors",
                 "video/ink.safetensors", "legacy.safetensors"]
        files = image + clips + list(video.BUILTIN_LORAS)
        with tempfile.TemporaryDirectory() as folder, patch.object(comfy, "WAN_LORA_DIR", Path(folder)), \
                patch.object(comfy, "ID_FILE", Path(folder) / "ids.json"), \
                patch.object(comfy, "choices", return_value=files):
            (Path(folder) / "legacy.safetensors").touch()
            comfy.ID_FILE.write_text('{"ink.safetensors":"old-id"}', encoding="utf-8")
            images = comfy.catalog()
            self.assertEqual(set(images.values()), set(image))
            self.assertEqual(images["old-id"], image[0])
            info = video.catalog_info()
            rows = {item["file"]: item for item in info["loras"]}
            self.assertEqual(set(rows), set(clips))
            self.assertEqual(rows[clips[0]]["partner"], clips[1])
            self.assertFalse(any(f.startswith("loras/") for f in info["models"]["wan14b"]["missing"]))

    def test_pairs_keep_version_and_directory(self):
        for high, low in [("H", "L"), ("HIGH", "low"), ("HighNoise", "LowNoise"),
                          ("HIGH_noise", "low-noise"), ("H Noise", "L Noise")]:
            with self.subTest(high=high):
                a = f"sub/Clouds-{high}-e8.safetensors"
                b = f"sub/Clouds-{low}-e8.safetensors"
                files = [a, b, b.replace("e8", "e9"), a.replace("sub/", "other/")]
                catalog = {item["file"]: item for item in video.lora_catalog(files)}
                self.assertEqual(catalog[a], dict(file=a, stage="high", partner=b))
                self.assertEqual(catalog[b], dict(file=b, stage="low", partner=a))
                self.assertNotIn("partner", catalog[files[2]])
                self.assertNotIn("partner", catalog[files[3]])

    def test_unknown_and_ambiguous_names(self):
        files = ["Flower.safetensors", "Flight.safetensors", "cloud_H_L.safetensors"]
        rows = video.lora_catalog(files + list(video.BUILTIN_LORAS))
        self.assertEqual(len(rows), len(files))
        self.assertTrue(all(item["stage"] == "both" for item in rows))
        conflict = ["fog_h.safetensors", "fog_high.safetensors", "fog_low.safetensors"]
        self.assertFalse(any("partner" in item for item in video.lora_catalog(conflict)))

    def settings(self, profile, entries):
        return video.settings(dict(profile=profile, size="512x512", frames=33, fps=16, seed=7,
                                   mode="image", prompt="Clouds", loras=entries))

    def test_wan_both_chains_preserve_lightx2v_and_weights(self):
        params = self.settings("wan14b", [
            dict(file="fog-H.safetensors", stage="high", weight=.45),
            dict(file="fog-L.safetensors", stage="low", weight=.8),
            dict(file="wind.safetensors", stage="both", weight=1.1),
            dict(file="disabled.safetensors", weight=0),
        ])
        graph = video.build(params, "frame.png")
        for stage, index, weight in [("high", 0, .45), ("low", 1, .8)]:
            last = graph["shift_" + stage]["inputs"]["model"][0]
            self.assertEqual(graph[last]["inputs"]["lora_name"], "wind.safetensors")
            branch = graph[graph[last]["inputs"]["model"][0]]["inputs"]
            self.assertEqual(branch["lora_name"], params["loras"][index]["file"])
            self.assertEqual(branch["strength_model"], weight)
            self.assertEqual(branch["model"], ["lora_" + stage, 0])
            self.assertEqual(graph["lora_" + stage]["inputs"]["strength_model"], 1.0)
        self.assertEqual(sum(node["class_type"] == "LoraLoaderModelOnly" for node in graph.values()), 6)

    def test_single_stage_profiles_and_legacy_recipes(self):
        for profile in video.PROFILES:
            params = self.settings(profile, [])
            original = video.build(params, "frame.png")
            params.pop("loras")
            self.assertEqual(video.build(params, "frame.png"), original)
            if profile == "wan14b":
                continue
            params = self.settings(profile, [dict(file="clouds.safetensors", weight=.65)])
            graph = video.build(params, "frame.png")
            key = "shift" if profile in video.WAN5_PROFILES else "sample"
            model = graph[key]["inputs"]["model"][0]
            self.assertEqual(graph[model]["inputs"], dict(model=["base", 0],
                             lora_name="clouds.safetensors", strength_model=.65))

    def test_rejects_bad_inputs_and_unavailable_files(self):
        item = dict(file="fog.safetensors", weight=1)
        for entries in [None, [None], [item, item], [dict(item, stage="invalid")],
                        [dict(item, stage="high")], [dict(item, weight=True)],
                        [dict(item, weight=11)], [dict(item, weight=float("nan"))]]:
            with self.assertRaises(ValueError):
                self.settings("wan5b", entries)
        info = dict(models={"ltx2b": dict(missing=[])}, loras=[item])
        with patch.object(video, "catalog_info", return_value=info):
            data = dict(profile="ltx2b", size="512x512", frames=33, fps=16, mode="text",
                        prompt="Clouds", quality_prompt="", loras=[item])
            params = server.prepare_video(data)[0]
            item["weight"] = .1
            self.assertEqual(params["loras"][0]["weight"], 1)
            data["loras"] = [dict(item, file="../unknown.safetensors")]
            with self.assertRaisesRegex(ValueError, "LoRA недоступна"):
                server.prepare_video(data)
