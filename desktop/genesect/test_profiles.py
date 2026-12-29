"""Small, offline SafeTensors and HTTP fixtures. No GPU or installed weights needed."""
import hashlib
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import MagicMock, patch

import comfy_backend as comfy
import genesect_adaptive as adaptive
import genesect_models as models
import genesect_profiles as profiles
import genesect_server as app


def weights(tensors, meta=None):
    header = {"__metadata__": meta or {}}
    offset = 0
    for name, shape in tensors.items():
        end = offset + 4
        header[name] = dict(dtype="F32", shape=shape, data_offsets=[offset, end])
        offset = end
    raw = json.dumps(header).encode()
    raw += b" " * (-len(raw) % 8)
    return len(raw).to_bytes(8, "little") + raw + bytes(offset)


ANIMA = {"prefix.blocks.0.mlp.layer1.weight":[1], "prefix.llm_adapter.blocks.0.cross_attn.q_proj.weight":[1]}
MOSS = {"shared_block_modulation.weight":[1], "layers.0.proj.ffn_up_gate.weight":[1]}
KREA = {"txtfusion.projector.weight":[1], "first.weight":[1]}
SD = {"model.diffusion_model.input_blocks.0.0.weight":[320,4,3,3]}


class ImageProfileTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home = self.root / "Backend/ComfyUI"
        self.checkpoints = self.root / "AI_Models/checkpoints"
        self.home.mkdir(parents=True)
        self.checkpoints.mkdir(parents=True)
        self.loaders = dict(CheckpointLoaderSimple=[], UNETLoader=[], CLIPLoader=[], VAELoader=[])
        for target in [patch.multiple(comfy, HOME=self.home, CHECKPOINT_DIR=self.checkpoints,
                                      choices=lambda node, field:self.loaders[node]),
                       patch.object(app, "ROOT", self.root / "projects")]:
            target.start()
            self.addCleanup(target.stop)
        self.catalog = models.Catalog(self.home/"models", checkpoints=self.checkpoints)

    def model(self, name, tensors, meta=None):
        path = self.checkpoints / (name+".safetensors")
        path.write_bytes(weights(tensors, meta))
        self.loaders["CheckpointLoaderSimple"].append(path.name)
        self.loaders["UNETLoader"].append(path.name)
        return path

    def enable(self, arch):
        pack = profiles.PACKS[arch]
        for kind, node in (("text_encoder","CLIPLoader"), ("vae","VAELoader")):
            self.loaders[node] += [Path(profiles.FILES[k]["path"]).name for k in pack[kind]]

    def test_header_cache_rename_and_replacement(self):
        data = weights(ANIMA)
        self.catalog.import_model(io.BytesIO(data), len(data), "disguised.safetensors", "checkpoint")
        path = self.checkpoints/"disguised.safetensors"
        with patch.object(profiles, "read_header", wraps=profiles.read_header) as reader:
            for _ in range(3):
                self.assertEqual(profiles.inspect(path)[0], "anima")
            reader.assert_called_once()
            path.write_bytes(weights(MOSS))
            self.assertEqual(profiles.inspect(path)[0], "moss_image")
            self.assertEqual(reader.call_count, 2)
        path.write_bytes((10**12).to_bytes(8,"little"))
        self.assertEqual(profiles.inspect(path)[0], "unknown")

    def test_context_metadata_and_prompt_override(self):
        for width, arch in [(768,"sd15"), (2048,"sdxl"), (1024,"unknown")]:
            file = self.model(str(width), dict(SD, **{"x.attn2.to_k.weight":[640,width]}))
            self.assertEqual(profiles.inspect(file)[0], arch)
        file = self.model("noobai", dict(SD, **{"x.attn2.to_k.weight":[640,2048]}), {"modelspec.title":"Pony V6"})
        self.assertEqual(comfy.resolve(dict(checkpoint=file.name))["prompt_profile"], "pony")
        opts = comfy.resolve(dict(checkpoint=file.name, prompt_profile="legacy", prompt_auto=False))
        self.assertEqual(opts["architecture"], "sdxl")
        self.assertEqual(opts["prompt_profile"], "legacy")
        graph, _ = comfy.build(dict(opts, size="1024x1024", seed=1, prompt="lamp"), "test", None, {})
        self.assertEqual(graph["base"]["class_type"], "CheckpointLoaderSimple")
        self.assertNotIn("encoder", graph)

    def test_title_alone_cannot_choose_a_special_loader(self):
        path = self.model("anima",{"foo":[1]},{"modelspec.title":"Anima aesthetic"})
        self.assertEqual(profiles.describe(path,path.name)["architecture"],"unknown")
        path = self.model("foo",{"foo":[1]},{"modelspec.architecture":"stable-diffusion-xl-v1-base"})
        self.assertEqual(profiles.inspect(path)[0],"sdxl")

    def test_merged_lora_architecture_in_catalog(self):
        folder = self.checkpoints.parent / "LoRA"
        folder.mkdir()
        tensors = {"diffusion_model.blocks.0.attn.wq.lora_down.weight": [80, 6144]}
        merged = folder / "Merged style.safetensors"
        merged.write_bytes(weights(tensors, {"merge_architecture": "krea2"}))
        self.loaders["LoraLoader"] = [merged.name]
        self.assertNotIn("incompatible", app.lora_catalog("krea2")["loras"][0])
        for arch in ("anima", "sdxl"):
            self.assertIn("incompatible", app.lora_catalog(arch)["loras"][0])
        merged.write_bytes(weights(tensors, {"modelspec.architecture": "krea2/lora",
                                             "merge_architecture": "anima"}))
        self.assertEqual(profiles.inspect(merged)[0], "krea2")

    def test_krea_lora_without_metadata_in_catalog(self):
        folder = self.checkpoints.parent / "LoRA"
        folder.mkdir()
        for prefix, down, up, rank in (("diffusion_model.blocks.0.attn.", "lora_A", "lora_B", 128),
                                        ("blocks.7.attn.", "lora_down", "lora_up", 80),
                                        ("lora_unet_blocks_2_attn_", "lora_down", "lora_up", 32)):
            with self.subTest(prefix=prefix):
                tensors = {
                    f"{prefix}gate.{down}.weight": [rank, 6144],
                    f"{prefix}gate.{up}.weight": [6144, rank],
                    f"{prefix}wk.{down}.weight": [rank, 6144],
                    f"{prefix}wk.{up}.weight": [1536, rank],
                }
                file = folder / f"Style {rank}.safetensors"
                file.write_bytes(weights(tensors))
                self.loaders["LoraLoader"] = [file.name]
                self.assertNotIn("incompatible", app.lora_catalog("krea2")["loras"][0])
                for arch in ("sdxl", "anima", "moss_image"):
                    self.assertIn("incompatible", app.lora_catalog(arch)["loras"][0])
                self.assertEqual(profiles.detect(tensors), "unknown")  # Not a checkpoint.

    def test_krea_lora_requires_matching_pairs_and_respects_metadata(self):
        tensors = {"blocks.0.attn.gate.lora_A.weight": [32, 6144],
                   "blocks.0.attn.gate.lora_B.weight": [6144, 32],
                   "blocks.0.attn.wk.lora_A.weight": [32, 6144]}
        key = "blocks.0.attn.wk.lora_B.weight"
        self.assertEqual(profiles.inspect(self.model("partial", tensors))[0], "unknown")
        for i, shape in enumerate(([6144, 32], [1536, 8], [1536])):
            file = self.model(f"wrong{i}", {**tensors, key: shape})
            self.assertEqual(profiles.inspect(file)[0], "unknown")
        tensors[key] = [1536, 32]
        file = self.model("explicit", tensors, {"ss_base_model_version": "anima"})
        self.assertEqual(profiles.inspect(file)[0], "anima")

    def test_project_switch_and_legacy_project(self):
        original = app.project_command("/project/save",dict(name="Old",form=dict(scenes=[],template="first")))
        for key in ("anima","moss_image"):
            file = self.model(key,ANIMA if key=="anima" else MOSS)
            self.enable(key)
            settings = comfy.resolve(dict(checkpoint=file.name,shift=4.5))
            saved = app.project_command("/project/save",dict(name=key,form=dict(scenes=[],engine=settings)))
            loaded = app.project_command("/project/open",dict(id=saved["id"]))
            self.assertEqual(loaded["form"]["engine"],settings)
        old = app.project_command("/project/open",dict(id=original["id"]))
        self.assertNotIn("engine",old["form"])
        self.assertEqual(old["form"]["template"],"first")

    def test_header_drop_and_verified_profile(self):
        for tensors, arch in [(ANIMA,"anima"), (MOSS,"moss_image"), ({},"unknown")]:
            raw = weights(tensors)
            header = json.loads(raw[8:8+int.from_bytes(raw[:8],"little")])
            self.assertEqual(app.command("/model-catalog/header",dict(tensors=header))["architecture"],arch)
        path = self.model("pony", dict(SD, **{"x.attn2.to_k.weight":[640,2048]}))
        self.catalog.remember_source(path,profiles.FILES["m1"])
        self.assertEqual(profiles.describe(path,path.name)["confidence"],"sha256")
        self.assertEqual(profiles.describe(path,path.name)["prompt_profile"],"legacy")
        path.write_bytes(weights(MOSS))
        self.assertEqual(profiles.describe(path,path.name)["prompt_profile"],"moss_image")

    def test_extra_paths_and_renamed_encoder(self):
        folder = self.root / "external"
        folder.mkdir()
        (self.home/"extra_model_paths.yaml").write_text("extra:\n  text_encoders: ../../external\n")
        file = folder/"other.safetensors"
        file.write_bytes(weights({"model.layers.0.self_attn.q_norm.weight":[1],
                                  "model.layers.0.post_attention_layernorm.weight":[1024]}))
        available = dict(text_encoder=[file.name], vae=[])
        self.assertEqual(comfy.components("anima",comfy.model_dirs(),available)["text_encoder"], [file.name])
        self.assertFalse(comfy.components("moss_image",comfy.model_dirs(),available)["text_encoder"])

    def test_krea_turbo_and_raw(self):
        self.enable("krea2")
        for variant, steps, cfg in [("turbo",8,1), ("raw",52,3.5)]:
            file = self.model("krea2_"+variant+"_custom", KREA)
            data = dict(checkpoint=file.name, size="1024x1024", prompt="p", negative_prompt="blur",
                        seed=7, shift=4.5, loras=[dict(id="ink",weight=1)])
            self.assertNotIn("shift", comfy.resolve(data))
            graph, size = comfy.build(data, "test", None, {"ink":"krea2_ink.safetensors"})
            self.assertEqual(size,(1024,1024))
            self.assertEqual(graph["base"]["class_type"], "UNETLoader")
            self.assertEqual(graph["encoder"]["inputs"]["type"], "krea2")
            self.assertEqual(graph["empty"]["class_type"], "EmptyLatentImage")
            self.assertNotIn("shift",graph)
            self.assertIn("LoraLoaderModelOnly", [n["class_type"] for n in graph.values()])
            self.assertEqual(graph["neg"]["class_type"], "ConditioningZeroOut" if cfg == 1 else "CLIPTextEncode")
            sample = graph["sample"]["inputs"]
            self.assertEqual((sample["steps"],sample["cfg"],sample["sampler_name"],sample["scheduler"]),
                             (steps,cfg,"euler","simple"))
            with self.assertRaisesRegex(ValueError, "ControlNet"):
                comfy.build(dict(data,controls=[{"model":"test"}]), "test", None, {})

    def test_krea_amd_is_negotiated_and_preserves_conditioning(self):
        self.enable("krea2")
        file = self.model("krea2_turbo", KREA)
        data = dict(checkpoint=file.name, size="1024x1024", prompt="teapot", negative_prompt="blur",
                    seed=7, loras=[dict(id="ink", weight=.7)])

        def graph(guidance=1):
            return comfy.build(dict(data, guidance=guidance), "test", None,
                               {"ink": "krea2_ink.safetensors"}, optimize=True)[0]

        for replies in ([{}, {}], [RuntimeError("offline")], [{}, RuntimeError("offline")]):
            with patch.object(comfy, "api", side_effect=replies):
                stock = graph()
                self.assertEqual(stock["encoder"]["class_type"], "CLIPLoader")
                self.assertNotIn("amd", stock)
                self.assertNotIn("sampleCuda", stock)
        with patch.object(comfy, "api", return_value={"GenesectKreaAMD": {}}):
            turbo = graph()
            guided = graph(3)
        self.assertNotIn("encoder", turbo)
        self.assertEqual(turbo["amd"]["inputs"]["model"], ["base", 0])
        self.assertEqual(turbo["lora0"]["inputs"]["model"], ["amd", 0])
        self.assertEqual(turbo["sample"]["inputs"]["model"], ["lora0", 0])
        self.assertEqual(turbo["pos"]["class_type"], "GenesectKreaText")
        self.assertEqual(turbo["pos"]["inputs"]["text"], "teapot")
        self.assertNotIn("negative", turbo["pos"]["inputs"])
        self.assertEqual(turbo["neg"]["class_type"], "ConditioningZeroOut")
        self.assertEqual(guided["pos"]["inputs"]["negative"], "blur")
        self.assertEqual(guided["sample"]["inputs"]["negative"], ["pos", 1])
        self.assertEqual(guided["sample"]["inputs"]["cfg"], 3)

    def assert_cuda_graph(self, data, adapters, stock):
        with patch.object(comfy, "memory_node", return_value="GenesectCudaConditioning"):
            graph, _ = comfy.build(data, "test", None, adapters, optimize=True)
        for stage in ("sample", "refine"):
            if stage not in stock:
                continue
            name = stage + "Cuda"
            sample = graph[stage]["inputs"]
            original = stock[stage]["inputs"]
            self.assertEqual(graph.pop(name), dict(class_type="GenesectCudaConditioning", inputs=dict(
                model=original["model"], clip=["encoder", 0], latent=original["latent_image"],
                positive=original["positive"], negative=original["negative"])))
            self.assertEqual((sample["positive"], sample["negative"]), ([name, 0], [name, 1]))
            sample.update(positive=original["positive"], negative=original["negative"])
        self.assertEqual(graph, stock)

    def test_cuda_keeps_prompts_loras_and_both_sampling_passes(self):
        for arch, name, tensors, cfg in (("krea2", "krea2_turbo", KREA, 1),
                                         ("krea2", "krea2_raw", KREA, 3.5),
                                         ("moss_image", "moss_sft", MOSS, 2.5)):
            with self.subTest(name=name):
                self.enable(arch)
                model = self.model(name, tensors)
                data = dict(checkpoint=model.name, size="1024x1024", prompt="teapot", seed=7,
                            negative_prompt="blur", guidance=cfg, loras=[dict(id="ink", weight=.7)],
                            hires=dict(scale=1.5, denoise=.3))
                adapters = {"ink": arch + "_ink.safetensors"}
                stock, _ = comfy.build(data, "test", None, adapters)
                self.assert_cuda_graph(data, adapters, stock)

    def test_cuda_memory_node_negotiation(self):
        required = dict.fromkeys(("clip", "model", "positive", "negative", "latent"))
        spec = {"input": {"required": required}, "output": ["CONDITIONING", "CONDITIONING"]}

        def info(path, timeout):
            return {"GenesectCudaConditioning": spec} if path == "/object_info/GenesectCudaConditioning" else {}

        with patch.object(comfy, "api", side_effect=info) as api:
            for arch in ("sdxl", "sd15", "anima"):
                self.assertIsNone(comfy.memory_node(arch))
            api.assert_not_called()
            for arch in ("krea2", "moss_image"):
                self.assertEqual(comfy.memory_node(arch), "GenesectCudaConditioning")
            del required["latent"]
            self.assertIsNone(comfy.memory_node("krea2"))

    def test_krea_face_graphs_use_one_portrait_and_preserve_the_prompt(self):
        self.enable("krea2")
        model = self.model("krea2_turbo", KREA)
        ref = dict(source="c"*64, role="identity")
        saved, _ = app.control_dirs()
        saved.mkdir(parents=True)
        (saved / (ref["source"] + ".png")).write_bytes(b"photo")
        request = dict(checkpoint=model.name, prompt="at the pier", w=832, h=1024, mode="hires",
                       scale=1.5, denoise=.4)
        files = [item["path"].replace("/", "\\") for item in profiles.KREA_FACE.values()]
        self.loaders["LoraLoaderModelOnly"] = files
        self.loaders["LoraLoader"] = files + ["krea2_style.safetensors"]
        self.assertEqual(list(comfy.catalog().values()), ["krea2_style.safetensors"])
        def node_info(path, timeout=8):
            return {path.split("/")[-1]: {"input": {"optional": dict.fromkeys(("ref_position", "image", "image1")),
                                                     "required": {"kv_cache": []}}}}
        for key, filename in zip(profiles.KREA_FACE, files):
            face = dict(adapter=key, images=[ref], weight=.95)
            if key == "identity_v2":
                face["ref_boost"] = 2.5
            with self.subTest(key=key), patch.object(comfy, "api", side_effect=node_info), \
                    patch.object(comfy, "krea_face_status", return_value="installed"):
                job = app.prepare_job("/manual/start", dict(request, krea_face=face))
                data = job["data"]
                self.assertEqual(json.loads(job["raw"])["options"]["krea_face"], face)
                self.assertEqual(comfy.reference_images(data["options"]), [ref])
                payload = {**data["options"], **data["images"][0], "loras":[dict(id="style", weight=.7)]}
                stock, _ = comfy.build(payload, "test", None, {"style":"krea2_style.safetensors"})
                self.assert_cuda_graph(payload, {"style":"krea2_style.safetensors"}, stock)
                graph, _ = comfy.build(payload, "test", None, {"style":"krea2_style.safetensors"}, optimize=True)
                self.assertEqual(graph["encoder"]["class_type"], "CLIPLoader")
                self.assertEqual(graph["editLora"]["inputs"]["model"], ["amd", 0])
                self.assertEqual(graph["editLora"]["inputs"]["lora_name"], filename)
                self.assertEqual(graph["editLora"]["inputs"]["strength_model"], .95)
                self.assertEqual(graph["lora0"]["inputs"]["model"], ["editLora", 0])
                self.assertEqual(graph["ref0"]["inputs"]["image"], "test_ref0.png")
                self.assertNotIn("ref1", graph)
                self.assertEqual(graph["sample"]["inputs"]["latent_image"], ["empty",0])
                self.assertEqual(graph["sample"]["inputs"]["positive"], ["pos",0])
                self.assertEqual(graph["refine"]["inputs"]["negative"], ["neg",0])
                for name, prompt in (("pos","at the pier"), ("neg","")):
                    if key == "identity_v2":
                        self.assertEqual(graph[name]["class_type"], "Krea2EditGroundedEncode")
                        self.assertEqual(graph[name]["inputs"]["prompt"], prompt)
                        self.assertEqual(graph[name]["inputs"]["image"], ["refSize0",0])
                    else:
                        self.assertEqual(graph[name]["inputs"]["reference_latents_method"], "index_timestep_zero")
                        self.assertEqual(graph[name+"Encode"]["inputs"]["image1"], ["refSize0",0])
                        self.assertEqual(graph[name+"Encode"]["inputs"]["prompt"], prompt)
                if key == "identity_v2":
                    self.assertEqual(graph["empty"]["class_type"], "EmptySD3LatentImage")
                    for stage in ("sample", "refine"):
                        patch_inputs = graph[stage+"Face"]["inputs"]
                        self.assertEqual(patch_inputs["ref_position"], "beside (right of target)")
                        self.assertEqual(patch_inputs["ref_boost"], 2.5)
                        self.assertEqual(patch_inputs["target_latent"], graph[stage]["inputs"]["latent_image"])
                        self.assertEqual(patch_inputs["source_image"], ["refSize0",0])
                        self.assertEqual(graph[stage]["inputs"]["model"], [stage+"Face",0])
                else:
                    self.assertEqual(graph["refSize0"]["inputs"]["megapixels"], .140625)
                    self.assertIs(graph["reid"]["inputs"]["kv_cache"], True)
                    self.assertEqual(graph["sample"]["inputs"]["model"], ["reid",0])

    def test_krea_face_rejects_bad_inputs_before_queueing(self):
        ref = dict(source="a"*64, role="identity")
        saved, _ = app.control_dirs()
        saved.mkdir(parents=True)
        (saved / (ref["source"] + ".png")).write_bytes(b"photo")
        face = dict(adapter="identity_v2", images=[ref])
        for changes in (dict(images=[]), dict(images=[ref,ref]), dict(images=[dict(ref, role="source")]),
                        dict(images=[dict(ref, source="../a")]), dict(adapter="../other"), dict(weight=True),
                        dict(weight=float("nan")), dict(ref_boost=0), dict(ref_boost=7)):
            with self.assertRaises(ValueError):
                app.krea_face_settings(dict(face, **changes), "krea2")
        with self.assertRaisesRegex(ValueError, "Krea 2"):
            app.krea_face_settings(face, "moss_image")
        with self.assertRaisesRegex(ValueError, "адаптер"):
            app.krea_face_settings(face, "krea2")
        with patch.object(comfy, "krea_face_status", return_value="installed"), patch.object(comfy, "api", return_value={}):
            with self.assertRaisesRegex(ValueError, "Перезапустите"):
                app.krea_face_settings(face, "krea2")
        with self.assertRaisesRegex(ValueError, "обычной"):
            app.prepare_job("/lab/start", dict(krea_face=face))
        with self.assertRaises(ValueError):
            self.catalog.command("install-krea-face", dict(adapter="other"))
        with patch.object(self.catalog, "start_install", side_effect=lambda items:items):
            for key, item in profiles.KREA_FACE.items():
                [(path, entry)] = self.catalog.command("install-krea-face", dict(adapter=key))
                self.assertEqual(path, self.checkpoints.parent / "References" / item["path"])
                self.assertEqual(entry, item)

    def test_krea_components_and_pack(self):
        pack = profiles.inventory(self.home, self.checkpoints.parent)["krea2"]
        self.assertEqual(len(pack["checkpoint"]), 9)
        self.assertEqual(len(pack["text_encoder"]), 3)
        self.assertEqual(pack["vae"][0]["id"], "vae")
        vae = self.model("qwen_image_vae", {"conv2.weight":[16,16,1,1,1], "decoder.conv1.weight":[1]})
        for arch in ("krea2", "anima"):
            self.assertTrue(profiles.compatible(vae, arch, "vae"))
        for width in (2560,4096):
            encoder = self.model(str(width), {"model.visual.deepstack_merger_list.0.norm.weight":[1],
                                              "model.visual.merger.linear_fc2.weight":[width,4096]})
            self.assertEqual(profiles.compatible(encoder, "krea2", "text_encoder"), width==2560)
            self.assertFalse(profiles.compatible(encoder, "anima", "text_encoder"))

    def test_krea_preset_reuses_vae_and_queues_selected_variant(self):
        vae = self.checkpoints.parent / "vae/qwen_image_vae.safetensors"
        vae.parent.mkdir()
        vae.write_bytes(weights({"conv2.weight":[16,16,1,1,1], "decoder.conv1.weight":[1]}))
        ids = ["krea2_turbo_mxfp8", "qwen3vl_4b_fp8_scaled"]
        with patch.dict(profiles.FILES["vae"], size=vae.stat().st_size), patch.object(self.catalog,"start_install") as install:
            self.catalog.command("install", dict(architecture="krea2", ids=ids+["vae"]), self.root)
            self.assertEqual(install.call_args.args[0], [(self.root / profiles.FILES[key]["path"],profiles.FILES[key])
                                                        for key in ids])
        model = self.model("renamed", KREA)
        self.catalog.remember_source(model, profiles.FILES[ids[0]])
        self.enable("krea2")
        for action in ("/manual/start", "/start"):
            request = dict(checkpoint=model.name, prompt="lamp", template="lamp", w=1024, h=1024, count=2)
            opts = app.prepare_job(action, request)["data"]["options"]
            self.assertEqual((opts["architecture"],opts["variant"],opts["steps"],opts["guidance"]),
                             ("krea2","turbo",8,1))
            self.assertEqual(opts["vae"], vae.name)
            self.assertEqual(opts["text_encoder"], Path(profiles.FILES[ids[1]]["path"]).name)

    def test_anima_missing_and_turbo(self):
        file = self.model("renamed", ANIMA, {"modelspec.title":"Turbo"})
        d = dict(checkpoint=file.name, size="768x768", prompt="p", seed=7)
        with self.assertRaisesRegex(ValueError, "энкодер"):
            comfy.resolve(d)
        self.enable("anima")
        self.assertEqual(comfy.describe_model(file.name,comfy.model_dirs())["defaults"]["guidance"],1)
        graph, _ = comfy.build(d, "test", None, {})
        self.assertEqual(graph["sample"]["inputs"]["cfg"],1)
        self.assertEqual(graph["sample"]["inputs"]["steps"],10)
        self.assertEqual(graph["encoder"]["inputs"]["type"],"stable_diffusion")
        self.assertEqual(graph["decode"]["inputs"]["vae"],["vae",0])
        with self.assertRaisesRegex(ValueError, "ControlNet"):
            comfy.build(dict(d,controls=[{"model":"test"}]), "test", None, {})
        with self.assertRaisesRegex(ValueError, "совместимость"):
            comfy.build(dict(d,loras=[dict(id="ink",weight=1)]),"test",None,{"ink":"ink_sdxl.safetensors"})

    def test_anima_lllite_catalog_queue_and_passes(self):
        file = self.model("anima", ANIMA)
        self.enable("anima")
        folder = self.home / "models/model_patches"
        folder.mkdir(parents=True)
        pose, depth = "anima-lllite-pose-1.safetensors", "anima-lllite-depth-1.safetensors"
        wrong = "other-depth.safetensors"
        tensors = {"lllite_conditioning1.conv1.weight":[16,3,4,4],
                   "lllite_dit_blocks_0_self_attn_q_proj.down.weight":[1]}
        for name in (pose, depth, "anima-lllite-lineart-1.safetensors"):
            (folder/name).write_bytes(weights(tensors))
        (folder/wrong).write_bytes(weights(SD))
        self.loaders["ModelPatchLoader"] = [p.name for p in folder.iterdir()]
        union = "xinsir-union-sdxl-promax.safetensors"
        self.loaders["ControlNetLoader"] = [union]
        result = app.command("/control/models", dict(architecture="anima"))
        self.assertCountEqual(result["models"], [pose, depth])
        self.assertEqual(result["kinds"], {pose:"openpose", depth:"depth"})
        self.assertEqual(comfy.control_models("sdxl"), [union])
        self.assertEqual(comfy.control_models("moss_image"), [])
        saved, _ = app.control_dirs()
        saved.mkdir(parents=True)
        key = "a"*64
        (saved/(key+".png")).write_bytes(b"map")
        card = dict(kind="openpose", model=pose, first=True, hires=False, strength=.7, start=5, end=80,
                    source=key, map=key)
        request = dict(checkpoint=file.name, prompt="lamp", w=768, h=768, mode="hires", scale=1.5,
                       denoise=.4, controls=[card, dict(card, kind="depth", model=depth, hires=True)])
        data = app.prepare_job("/manual/start", request)["data"]
        payload = {**data["options"], **data["images"][0]}
        graph, _ = comfy.build(payload, "test", None, {})
        self.assertEqual(graph["control0"], dict(class_type="ModelPatchLoader", inputs=dict(name=pose)))
        self.assertEqual(graph["sampleControl0"]["class_type"], "AnimaLLLiteApply")
        self.assertEqual(graph["sampleControl0"]["inputs"], dict(model=["base",0], model_patch=["control0",0],
                         image=["map0",0], strength=.7, start_percent=.05, end_percent=.8))
        self.assertEqual(graph["sampleControl1"]["inputs"]["model"], ["sampleControl0",0])
        self.assertEqual(graph["sample"]["inputs"]["model"], ["sampleControl1",0])
        self.assertEqual(graph["sample"]["inputs"]["positive"], ["pos",0])
        self.assertNotIn("refineControl0", graph)
        self.assertEqual(graph["refineControl1"]["inputs"]["model"], ["base",0])
        self.assertEqual(graph["refineControl1"]["inputs"]["model_patch"], ["control1",0])
        self.assertEqual(graph["refine"]["inputs"]["model"], ["refineControl1",0])
        for name in (union, depth, wrong):
            with self.assertRaises(ValueError):
                app.prepare_job("/manual/start", dict(request, controls=[dict(card, model=name)]))

    def test_editor_graph_uses_uploaded_pixels_and_only_masks_local_edits(self):
        file = self.model("sdxl", dict(SD, **{"x.attn2.to_k.weight":[640,2048]}))
        for tool in app.retouch.TOOLS:
            with self.subTest(tool=tool):
                p = dict(checkpoint=file.name, size="768x512", prompt="lamp", seed=1,
                         retouch=dict(tool=tool, strength=.53))
                if tool == "upscale":
                    p["hires"] = dict(scale=2, upscaler="lanczos", denoise=0)
                graph, size = comfy.build(p, "test", "source.png", {})
                self.assertEqual(graph["input"]["inputs"]["image"], "source.png")
                self.assertNotIn("empty", graph)
                self.assertNotIn("latent", graph)
                if tool == "upscale":
                    self.assertEqual(size, (1536, 1024))
                    self.assertEqual(graph["image"]["inputs"]["images"], ["scale", 0])
                    self.assertNotIn("sample", graph)
                    continue
                self.assertEqual(graph["sample"]["inputs"]["denoise"], .53)
                self.assertEqual(graph["encode"]["inputs"]["pixels"], ["input", 0])
                if tool == "img2img":
                    self.assertNotIn("mask", graph)
                    self.assertEqual(graph["sample"]["inputs"]["latent_image"], ["encode", 0])
                else:
                    self.assertEqual(graph["mask"]["inputs"], dict(image="test_mask.png", channel="red"))
                    self.assertEqual(graph["masked"]["class_type"], "SetLatentNoiseMask")
                    self.assertEqual(graph["sample"]["inputs"]["latent_image"], ["masked", 0])

    def test_sdxl_union_still_applies_conditioning(self):
        file = self.model("sdxl", dict(SD, **{"x.attn2.to_k.weight":[640,2048]}))
        card = dict(kind="depth", model="xinsir-union-sdxl-promax.safetensors", first=True, hires=False,
                    strength=.5, start=0, end=100)
        graph, _ = comfy.build(dict(checkpoint=file.name, size="768x768", prompt="lamp", seed=1,
                                    controls=[card]), "test", None, {})
        self.assertEqual(graph["control0"]["class_type"], "ControlNetLoader")
        self.assertEqual(graph["union0"]["inputs"]["type"], "depth")
        self.assertEqual(graph["sampleControl0"]["class_type"], "ControlNetApplyAdvanced")
        self.assertEqual(graph["sample"]["inputs"]["model"], ["base",0])
        self.assertEqual(graph["sample"]["inputs"]["negative"], ["sampleControl0",1])

    def test_moss_graph_and_both_upscale_passes(self):
        file = self.model("x", MOSS)
        self.enable("moss_image")
        d = dict(checkpoint=file.name, size="1024x1024", prompt="p", seed=33, shift=4.2,
                 hires=dict(scale=1.5, denoise=.3))
        graph, size = comfy.build(d, "test", None, {})
        self.assertEqual(size,(1536,1536))
        self.assertEqual(graph["base"]["class_type"], "UNETLoader")
        self.assertEqual(graph["encoder"]["inputs"]["type"],"moss_image")
        self.assertEqual(graph["empty"]["class_type"],"EmptyFlux2LatentImage")
        self.assertEqual(graph["shift"]["class_type"], "ModelSamplingAuraFlow")
        self.assertEqual(graph["slg"]["inputs"]["single_layers"],"22")
        self.assertEqual(graph["scale"]["inputs"]["width"],768)
        for stage in ("sample","refine"):
            self.assertEqual(graph[stage]["inputs"]["model"],["slg",0])
        graph, _ = comfy.build(d,"test","original.png",{})
        self.assertIn("encode",graph)
        self.assertNotIn("empty",graph)

    def test_moss_amd_keeps_both_prompts_and_reuses_them_for_refine(self):
        self.enable("moss_image")
        model = self.model("moss_sft", MOSS)
        data = dict(checkpoint=model.name, size="1024x1024", prompt="teapot", seed=7,
                    hires=dict(scale=1.5, denoise=.3))
        stock, _ = comfy.build(data, "test", None, {})
        for replies in ([{}, {}], [RuntimeError("offline")], [{}, RuntimeError("offline")]):
            with patch.object(comfy, "api", side_effect=replies):
                graph, _ = comfy.build(data, "test", None, {}, optimize=True)
                self.assertEqual(graph, stock)
        for negative in ("", "blur"):
            with patch.object(comfy, "api", return_value={"GenesectMossConditioning": {}}):
                graph, _ = comfy.build(dict(data, negative_prompt=negative), "test", None, {}, optimize=True)
            self.assertEqual(graph["encoder"], stock["encoder"])
            self.assertEqual(graph["pos"], stock["pos"])
            self.assertEqual(graph["neg"]["class_type"], "CLIPTextEncode")
            self.assertEqual(graph["neg"]["inputs"]["text"], negative)
            self.assertEqual(graph["mossText"]["inputs"], dict(
                clip=["encoder", 0], positive=["pos", 0], negative=["neg", 0]))
            for stage in ("sample", "refine"):
                self.assertEqual(graph[stage]["inputs"], dict(stock[stage]["inputs"],
                                 positive=["mossText", 0], negative=["mossText", 1]))

    def test_moss_portrait_adapter_on_both_passes(self):
        self.enable("moss_image")
        model = self.model("moss_sft", MOSS)
        item = profiles.MOSS_FACE
        filename = item["path"].replace("/", "\\")
        with patch.object(self.catalog, "start_install", side_effect=lambda items: items):
            [(target, entry)] = self.catalog.command("install-moss-face", {})
        self.assertEqual(target, self.checkpoints.parent / "References" / item["path"])
        self.assertEqual(entry, item)
        self.assertEqual(comfy.moss_face_status(), "missing")
        target.parent.mkdir(parents=True)
        target.write_bytes(b"partial")
        self.assertEqual(comfy.moss_face_status(), "invalid")
        with self.assertRaises(ValueError):
            self.catalog.command("install-moss-face", {})
        self.loaders["LoraLoaderModelOnly"] = [filename]
        self.loaders["LoraLoader"] = [filename, "portrait.safetensors"]
        self.assertEqual(list(comfy.catalog().values()), ["portrait.safetensors"])
        ref = dict(source="c"*64, role="identity")
        saved, _ = app.control_dirs()
        saved.mkdir(parents=True)
        (saved / (ref["source"] + ".png")).write_bytes(b"photo")
        face = dict(adapter="ref_fast_v2", weight=.9, images=[ref])
        request = dict(checkpoint=model.name, prompt="a portrait", negative="blur", w=1024, h=1024,
                       moss_face=face, mode="hires", scale=1.5, denoise=.4)
        with self.assertRaisesRegex(ValueError, "MOSS Ref Fast V2"):
            app.prepare_job("/manual/start", request)
        spec = {"GenesectMossRefFast": {"input": {"required": dict.fromkeys(
            ("model", "image", "vae", "adapter", "strength"))}}}
        with patch.object(comfy, "moss_face_status", return_value="installed"), patch.object(comfy, "api", return_value=spec):
            job = app.prepare_job("/manual/start", request)
            self.assertEqual(json.loads(job["raw"])["options"]["moss_face"], face)
            data = job["data"]
            payload = {**data["options"], **data["images"][0]}
            self.assertEqual(comfy.reference_images(payload), [ref])
            graph, _ = comfy.build(payload, "test", None, {})
            self.assertEqual(graph["mossFace"]["class_type"], "GenesectMossRefFast")
            self.assertEqual(graph["mossFace"]["inputs"], dict(
                model=["slg", 0], vae=["vae", 0], image=["ref0", 0], adapter=filename, strength=.9))
            self.assertEqual(graph["ref0"]["inputs"]["image"], "test_ref0.png")
            self.assertNotIn("editLora", graph)
            self.assertEqual(graph["pos"]["class_type"], "CLIPTextEncode")
            self.assertEqual(graph["pos"]["inputs"]["text"], "a portrait")
            self.assertEqual(graph["neg"]["inputs"]["text"], "blur")
            self.assertEqual(graph["empty"]["class_type"], "EmptyFlux2LatentImage")
            with patch.object(comfy, "api", return_value={**spec, "GenesectMossConditioning": {}}):
                optimized, _ = comfy.build(payload, "test", None, {}, optimize=True)
            self.assert_cuda_graph(payload, {}, graph)
            self.assertEqual(optimized["mossFace"], graph["mossFace"])
            for stage in ("sample", "refine"):
                self.assertEqual(graph[stage]["inputs"]["model"], ["mossFace", 0])
                self.assertEqual(optimized[stage]["inputs"]["model"], ["mossFace", 0])
                self.assertEqual(optimized[stage]["inputs"]["positive"], ["mossText", 0])
            for key in ("moss_edit", "krea_face"):
                with self.assertRaisesRegex(ValueError, "один режим"):
                    app.prepare_job("/manual/start", {**request, key: face})
            with self.assertRaisesRegex(ValueError, "обычной"):
                app.prepare_job("/lab/start", request)
            with self.assertRaisesRegex(ValueError, "MOSS-Image"):
                app.moss_face_settings(face, "krea2")
            for changes in (dict(images=[]), dict(images=[ref, ref]), dict(images=[dict(ref, role="source")]),
                            dict(images=[dict(ref, source="../a")]), dict(adapter="reid"), dict(weight=True),
                            dict(weight=float("nan")), dict(weight=0), dict(weight=2.1)):
                with self.subTest(changes=changes), self.assertRaises(ValueError):
                    app.moss_face_settings(dict(face, **changes), "moss_image")
            with patch.object(comfy, "api", return_value={}):
                with self.assertRaisesRegex(ValueError, "Перезапустите"):
                    app.moss_face_settings(face, "moss_image")

    def test_moss_edit_graph_and_reserved_adapter(self):
        model = self.model("moss_sft", MOSS)
        self.enable("moss_image")
        filename = profiles.MOSS_EDIT.replace("/", "\\")
        self.loaders["LoraLoaderModelOnly"] = [filename]
        self.loaders["LoraLoader"] = [filename, "portrait.safetensors"]
        self.assertEqual(list(comfy.catalog().values()), ["portrait.safetensors"])
        ref = dict(source="a"*64, role="identity")
        edit = dict(weight=.85, images=[ref, dict(ref, role="outfit")])
        request = dict(checkpoint=model.name, prompt="a portrait", negative="blur", w=1024, h=1024,
                       moss_edit=edit)
        saved, _ = app.control_dirs()
        saved.mkdir(parents=True)
        (saved / (ref["source"] + ".png")).write_bytes(b"photo")
        with self.assertRaisesRegex(ValueError, "Edit LoRA"):
            app.prepare_job("/manual/start", request)
        with patch.object(comfy, "moss_edit_status", return_value="installed"):
            data = app.prepare_job("/manual/start", request)["data"]
            payload = {**data["options"], **data["images"][0]}
            graph, _ = comfy.build(payload, "test", None, {})
            self.assertEqual(graph["editLora"]["inputs"]["lora_name"], filename)
            self.assertEqual(graph["editLora"]["inputs"]["strength_model"], .85)
            self.assertEqual(graph["slg"]["inputs"]["model"], ["editLora", 0])
            self.assertEqual(graph["ref1"]["inputs"]["image"], "test_ref1.png")
            for name in ("pos", "neg"):
                self.assertEqual(graph[name]["class_type"], "TextEncodeMOSSImageEdit")
                inputs = graph[name]["inputs"]
                self.assertEqual(inputs["edit_format"], "Moss-Image-Edit")
                self.assertEqual(inputs["vae"], ["vae", 0])
                self.assertEqual(inputs["images.image_0"], ["refSize0", 0])
                self.assertEqual(inputs["images.image_1"], ["refSize1", 0])
            self.assertIn("image 2", graph["pos"]["inputs"]["prompt"])
            self.assertIn("clothing", graph["pos"]["inputs"]["prompt"])
            self.assertEqual(graph["neg"]["inputs"]["prompt"], "blur")
            with patch.object(comfy, "api", return_value={"GenesectMossConditioning": {}}):
                optimized, _ = comfy.build(payload, "test", None, {}, optimize=True)
            self.assert_cuda_graph(payload, {}, graph)
            for name in ("pos", "neg", "encoder", "editLora", "slg"):
                self.assertEqual(optimized[name], graph[name])
            self.assertEqual(optimized["sample"]["inputs"]["negative"], ["mossText", 1])
            self.assertEqual(payload["prompt"], "a portrait")
            with self.assertRaisesRegex(ValueError, "только для MOSS"):
                app.moss_edit_settings(edit, "sdxl")
            for bad in [dict(images=[]), dict(images=[ref]*5), dict(edit, weight=0),
                        dict(images=[dict(ref, role="bad")]), dict(images=[dict(ref, source="../a")])]:
                with self.assertRaises(ValueError):
                    app.moss_edit_settings(bad, "moss_image")
            payload.pop("moss_edit")
            graph, _ = comfy.build(payload, "test", None, {})
            self.assertNotIn("editLora", graph)
            self.assertEqual(graph["pos"]["class_type"], "CLIPTextEncode")

    def test_preflight_and_graph_agree_on_limits_and_recommendations(self):
        file = self.model("first", ANIMA)
        self.enable("anima")
        d = dict(w=2048, h=1024, checkpoint=file.name, prompt="lamp", seed=5)
        job = app.prepare_job("/manual/start", d)
        opts = job["data"]["options"]
        self.assertEqual(opts["size"], "2048x1024")
        self.assertEqual(comfy.build(dict(opts, prompt="lamp", seed=5), "test", None, {})[1], (2048, 1024))
        for width, mode, scale, message in [(20000, "base", 1.5, "16384"), (2048, "hires", 2, "Upscale"),
                                             (1024, "upscale", 1.001, "Upscale")]:
            with self.subTest(width=width, mode=mode):
                with self.assertRaisesRegex(ValueError, message):
                    app.prepare_job("/manual/start", dict(d, w=width, mode=mode, scale=scale, denoise=.4))
                params = dict(opts, size=f"{width}x1024", prompt="lamp", seed=5)
                if mode != "base":
                    params[mode] = dict(scale=scale, denoise=.4)
                with self.assertRaisesRegex(ValueError, message):
                    comfy.build(params, "test", None, {})

    def test_all_enabled_random_sizes_checked_before_submission(self):
        file = self.model("first", ANIMA)
        self.enable("anima")
        formats = [dict(enabled=False, w=20000, h=512), dict(enabled=True, w=768, h=512),
                   dict(enabled=True, w=20000, h=512)]
        d = dict(w=1024, h=1024, checkpoint=file.name, template="lamp", count=1,
                 size_pool=dict(enabled=True, formats=formats))
        with patch.object(app.RNG, "choice", side_effect=lambda seq: seq[0]):
            with self.assertRaisesRegex(ValueError, "Формат 3"):
                app.prepare_job("/start", d)
        formats[2]["enabled"] = False
        self.assertEqual(app.prepare_job("/start", d)["data"]["images"][0]["size"], "768x512")

    def test_preflight_rejects_mismatched_adapter_before_enqueue(self):
        file = self.model("first",MOSS)
        self.enable("moss_image")
        d = dict(w=1024,h=1024,count=1,checkpoint=file.name,prompt="lamp",loras=[dict(id="ink",weight=1)])
        with patch.object(comfy,"catalog",return_value={"ink":"ink_sdxl.safetensors"}):
            with self.assertRaisesRegex(ValueError,"совместимость"):
                app.prepare_job("/manual/start",d)

    def test_job_freezes_model_components_and_profile(self):
        moss, anima = self.model("first",MOSS), self.model("second",ANIMA)
        self.enable("moss_image")
        self.enable("anima")
        request = dict(w=1024,h=1024,count=1,checkpoint=moss.name,shift=5.5,prompt="lamp",
                       text_encoder=self.loaders["CLIPLoader"][1], quality_prompt="highres")
        original = app.prepare_job("/manual/start",request)
        request.update(checkpoint=anima.name,template="paint",shift=3,text_encoder=self.loaders["CLIPLoader"][-1])
        second = app.prepare_job("/start",request)["data"]
        first = json.loads(original["raw"])
        self.assertEqual(first["options"]["text_encoder"],self.loaders["CLIPLoader"][1])
        self.assertNotIn("quality_prompt",first["options"])
        self.assertEqual(second["options"]["architecture"],"anima")
        saved = app.recorded_settings(first, first["images"][0])
        self.assertEqual((saved["shift"],saved["prompt_profile"]),(5.5,"moss_image"))
        self.assertEqual(app.project_form(dict(scenes=[],engine=saved))["engine"]["vae"],saved["vae"])
        self.loaders["CLIPLoader"].remove(saved["text_encoder"])
        with self.assertRaisesRegex(ValueError,"энкодер"):
            comfy.build({**first["options"],**first["images"][0]}, "test", None, {})

    def test_face_install_verifies_notices_and_resumes(self):
        notice = b"adapter notice"
        target = self.checkpoints.parent / "References/Krea2/test/model.safetensors"
        raw = weights({"blocks.0.lora_A.weight": [1]})
        item = dict(size=len(raw), sha=hashlib.sha256(raw).hexdigest(),
                    url="https://huggingface.co/example/model.safetensors",
                    licenses={"NOTICE":hashlib.sha256(notice).hexdigest()})
        self.catalog.state.update(done=0)
        with patch.object(models, "connect", return_value=io.BytesIO(b"wrong notice")):
            self.catalog.install([(target, item)])
        self.assertIn("NOTICE", self.catalog.state["message"])
        self.assertFalse(target.exists())
        self.assertFalse(target.with_name("NOTICE").exists())
        def download(provider, url, token, *args):
            if url.endswith("/NOTICE"):
                return io.BytesIO(notice)
            response = io.BytesIO(raw)
            response.headers = {"Content-Range":f"bytes 0-{len(raw)-1}/{len(raw)}"}
            response.status = 206
            return response
        with patch.object(models, "connect", side_effect=download) as network:
            self.catalog.install([(target, dict(item, sha="a"*64))])
            self.assertFalse(target.exists())
            self.assertEqual(target.with_name("NOTICE").read_bytes(), notice)
            network.reset_mock()
            self.catalog.install([(target, item)])
            self.assertEqual(network.call_count, 1)
            self.assertEqual(target.read_bytes(), raw)

    def test_cancelled_pack_is_resumable(self):
        raw = weights(ANIMA)
        target = self.checkpoints / "example.safetensors"
        item = dict(size=len(raw), sha=hashlib.sha256(raw).hexdigest(), url="https://huggingface.co/example")
        def stream(*args):
            response = io.BytesIO(raw)
            response.headers = {"Content-Range":f"bytes 0-{len(raw)-1}/{len(raw)}"}
            response.status = 206
            self.catalog.command("cancel", {"job":"trial"}, self.root)
            return response
        self.catalog.state.update(phase="running",job="trial",done=0)
        with patch.object(models,"connect",side_effect=stream):
            self.catalog.install([(target,item)])
        self.assertEqual(self.catalog.state["phase"], "cancelled")
        self.assertFalse(target.exists())
        self.assertTrue(target.with_name(target.name+".genesect-pack.part").exists())
        with self.assertRaises(ValueError):
            self.catalog.command("install",dict(architecture="anima",ids=["encoder","bogus"]),self.root)

    def test_pack_checksum_and_resume(self):
        raw = weights(ANIMA)
        target = self.checkpoints / "example.safetensors"
        item = dict(size=len(raw), sha=hashlib.sha256(raw).hexdigest(), url="https://huggingface.co/example")
        def stream(*args):
            response = io.BytesIO(raw)
            response.headers = {"Content-Range":f"bytes 0-{len(raw)-1}/{len(raw)}"}
            response.status = 206
            return response
        self.catalog.state.update(done=0)
        with patch.object(models,"connect",side_effect=stream):
            self.catalog.install([(target,dict(item,sha="a"*64))])
            self.assertIn("SHA-256",self.catalog.state["message"])
            self.assertFalse(target.exists())
            self.catalog.install([(target,item)])
            self.assertEqual(target.read_bytes(),raw)
        # Reconstruct a completed range interrupted just before final verification.
        partial = target.with_name(target.name+".genesect-pack.part")
        target.rename(partial)
        partial.with_suffix(".ranges").write_text(item["sha"]+"\n0\n")
        with patch.object(models,"connect") as network:
            self.catalog.install([(target,item)])
            network.assert_not_called()
            self.assertEqual(target.read_bytes(),raw)


class AdaptiveTests(unittest.TestCase):
    def test_routing_and_task_variation(self):
        for profile in adaptive.STYLES:
            for field in [*adaptive.TASKS,"plainPrompt"]:
                data = dict(prompt_profile=profile, field=field, instruction="красный шарф", count=3,
                            parts=["snow"], locked=[0], detail="high", variant="aesthetic")
                local, brief, _ = adaptive.brief(data,False)
                self.assertIn("красный шарф",brief)
                self.assertIn("snow", brief)
                self.assertNotIn("150 CLIP",local)
                remote = adaptive.brief(dict(data,provider="openai"),False)[0]
                self.assertNotEqual(local,remote)
                self.assertIn("negative",adaptive.brief(data,True)[0])
        with patch.object(app.ASSISTANT,"improve",return_value={"legacy":True}) as old, \
             patch.object(adaptive,"improve",return_value={"new":True}) as new:
            for route in ("/prompt/improve","/prompt/negative"):
                self.assertTrue(app.command(route,{"prompt_profile":"legacy"})["legacy"])
                self.assertTrue(app.command(route,{"prompt_profile":"moss_image"})["new"])
            self.assertEqual((old.call_count,new.call_count),(2,2))

    def test_anima_blocks_have_independent_instructions_for_both_providers(self):
        for field in ("environment", "scene_tags", "character_tags", "base_tags"):
            for provider in ("local", "openai"):
                with self.subTest(field=field, provider=provider):
                    data = dict(prompt_profile="anima", variant="aesthetic", mode="random", field=field,
                                parts=["red coat"], instruction="старый порт", count=3, provider=provider)
                    rules, context, _ = adaptive.brief(data, False)
                    self.assertIn(adaptive.TASKS[field], rules)
                    self.assertIn(adaptive.ANIMA_BLOCKS[field], rules)
                    self.assertNotIn("put count tags", rules)
                    self.assertNotIn("include every requested attribute", rules)
                    self.assertNotIn("Preserve counts and identities", rules)
                    payload = json.loads(context)
                    self.assertNotIn("parts", payload)
                    self.assertIn("red coat", str(payload["reference_only_do_not_repeat"]))
                    self.assertEqual(payload["instruction"], "старый порт")
                    self.assertNotIn("optional_inspiration_by_variant", payload)
                    _, random_brief, _ = adaptive.brief(dict(data, instruction=""), False)
                    self.assertEqual(len(json.loads(random_brief)["optional_inspiration_by_variant"]), 3)

    def test_anima_local_block_retry_stays_in_scope(self):
        data = dict(prompt_profile="anima", variant="turbo", field="environment", count=2,
                    instruction="рассвет", parts=["1girl", "red coat"], request="retry")
        assistant = MagicMock(active=None)
        prompts = []

        def attempt(args, *_):
            prompts.append(Path(args[args.index("-f")+1]).read_text("utf8"))
            self.assertEqual(args[args.index("--grammar")+1].count("user instruction"), 2)
            return b"", b"", 0, False
        assistant._run_attempt.side_effect = attempt
        assistant._decode.side_effect = [[dict(prompt="misty hills")]*2,
                                         [dict(prompt="frosty pine grove"), dict(prompt="river at dawn")]]
        result = adaptive.improve(assistant, data, lambda: False, False, None)
        self.assertEqual(len(result["variants"]), 2)
        self.assertEqual(len(prompts), 2)
        for rules in prompts:
            self.assertIn("No characters", rules)
            self.assertNotIn("optional_inspiration_by_variant", rules)
            self.assertNotIn("independent scene", rules)
            self.assertNotIn("Include ALL", rules)
            self.assertNotIn("objects, poses and locations", rules)

    def test_anima_whole_prompt_and_negative_are_separate(self):
        data = dict(count=1, prompt_profile="anima", field="prompt_tags", variant="aesthetic")
        rules = adaptive.brief(data, False)[0]
        self.assertIn("omit character tags", rules)
        self.assertIn("Aesthetic version", rules)
        self.assertNotIn("Aesthetic version", adaptive.brief(dict(data, variant="turbo"), False)[0])
        negative = adaptive.brief(dict(data, field="environment"), True)[0]
        self.assertIn("negative prompts", negative)
        self.assertNotIn("No characters", negative)
        self.assertNotIn("put count tags", negative)

    def test_exclusions_do_not_echo_positive_scene(self):
        data = dict(count=1,prompt_profile="sd15",field="plainNeg",positive="wooden boat on open sea",
                    inherited="noise",categories=["artifacts","quality"])
        rules,context,_ = adaptive.brief(data,True)
        self.assertIn("protected_scene_do_not_output",json.loads(context))
        self.assertNotIn("Preserve counts",rules)
        row = adaptive.variants(data,["wooden boat on open sea, no water, noise, jpeg artifacts"],True)["variants"][0]
        self.assertEqual(row["add"],[dict(tag="jpeg artifacts")])

    def test_remote_request_without_network(self):
        remote = MagicMock(model="test")
        response = remote.connection.getresponse.return_value.__enter__.return_value
        response.status = 200
        response.read.return_value = json.dumps(dict(status="completed",output=[dict(type="message",
            content=[dict(type="output_text",text=json.dumps(dict(variants=["A still life."])))])])).encode()
        with patch.object(adaptive.cloud,"settings",return_value=dict(saved=False)), \
             patch.object(adaptive.cloud,"resolve_key",return_value="test"):
            result = adaptive.remote_generate(remote,"No tags","red teapot",1,900)
        self.assertEqual(result,["A still life."])
        method,route,body,_ = remote.connection.request.call_args.args
        self.assertEqual((method,route),("POST","/v1/responses"))
        payload = json.loads(body)
        self.assertTrue(payload["text"]["format"]["strict"])
        self.assertFalse(payload["store"])
        remote.connection.close.assert_called_once()

    def test_context_is_not_an_edit_and_locks_are_preserved(self):
        data = dict(count=1, prompt_profile="sdxl",field="prompt_tags",parts=["sea","boat"])
        row = adaptive.variants(data,["boat in a stormy sea"],False)["variants"][0]
        self.assertEqual(row["remove"],[])
        data.update(field="plainPrompt",locked=[1])
        row = adaptive.variants(data,["boat, sunset"],False)["variants"][0]
        self.assertEqual(row["remove"],[0])
        self.assertEqual(row["add"],[dict(tag="sunset")])

    def test_pony_scores_only_on_positive_final(self):
        data = dict(count=1, prompt_profile="pony",field="prompt_tags")
        for negative in (True,False):
            row = adaptive.variants(data,["blue sky"],negative)["variants"][0]
            self.assertEqual(row["add"][0]["tag"]=="score_9",not negative)

