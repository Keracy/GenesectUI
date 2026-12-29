"""CUDA memory decisions without requiring NVIDIA hardware on the test host."""
import runpy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


GIB = 1024 ** 3
GPU = SimpleNamespace(type="cuda", index=0)
CPU = SimpleNamespace(type="cpu")


def patcher(name, size, loaded, dynamic=True):
    base = type(name, (), {})()
    base.memory_required = Mock(return_value=2 * GIB)
    return SimpleNamespace(model=base, load_device=GPU, offload_device=CPU,
                           model_size=lambda: size * GIB, loaded_size=lambda: loaded * GIB,
                           is_dynamic=lambda: dynamic, partially_unload=Mock(side_effect=lambda _, n: n))


class CudaMemoryTests(unittest.TestCase):
    def load(self, *, nvidia=True, platform="win32", vram=16, **flags):
        self.args = SimpleNamespace(**flags)
        self.free, self.ram = 6 * GIB, 16 * GIB
        self.mm = SimpleNamespace(
            is_nvidia=lambda: nvidia, total_vram=vram * 1024, get_torch_device=lambda: GPU,
            get_free_memory=lambda device: self.ram if device == CPU else self.free,
            get_total_memory=lambda device: vram * GIB, loaded_models=Mock(return_value=[]),
            minimum_inference_memory=lambda: 3 * GIB, extra_reserved_memory=lambda: 2 * GIB)
        modules = {"comfy": SimpleNamespace(model_management=self.mm),
                   "comfy.model_management": self.mm, "comfy.cli_args": SimpleNamespace(args=self.args)}
        with patch.dict(sys.modules, modules), patch.object(sys, "platform", platform):
            return runpy.run_path(str(Path(__file__).parents[1] / "genesect_nodes/cuda_memory.py"))["NODE_CLASS_MAPPINGS"]

    def setUp(self):
        self.node = self.load()["GenesectCudaConditioning"]()
        self.model = patcher("Krea2", 13, 5)
        self.encoder = patcher("Qwen", 7, 4)
        self.clip = SimpleNamespace(patcher=self.encoder)
        self.mm.loaded_models.return_value = [self.model, self.encoder]
        self.latent = {"samples": SimpleNamespace(shape=(1, 16, 128, 128))}
        self.pos, self.neg = object(), object()

    def prepare(self):
        result = self.node.prepare(self.model, self.clip, self.latent, self.pos, self.neg)
        self.assertIs(result[0], self.pos)
        self.assertIs(result[1], self.neg)

    def test_registration_requires_supported_cuda_configuration(self):
        for size in (8, 12, 16, 24, 48):
            self.assertIn("GenesectCudaConditioning", self.load(vram=size))
        for flags in (dict(nvidia=False), dict(platform="linux"), dict(vram=0), dict(cpu=True),
                      dict(lowvram=True), dict(novram=True), dict(gpu_only=True), dict(highvram=True),
                      dict(max_concurrent_workflows=2), dict(disable_smart_memory=True)):
            with self.subTest(**flags):
                self.assertEqual(self.load(**flags), {})

    def test_cached_prompts_do_not_make_space_for_qwen(self):
        self.assertEqual(self.node.check_lazy_status(
            self.model, self.clip, self.latent, self.pos, self.neg), [])
        self.mm.loaded_models.assert_not_called()
        self.prepare()
        self.encoder.partially_unload.assert_called_once_with(CPU, 4 * GIB)
        self.model.partially_unload.assert_not_called()

    def test_prompt_change_only_releases_matching_resident_clone(self):
        for family in ("MOSSImage", "Krea2"):
            for dynamic in (True, False):
                with self.subTest(family=family, dynamic=dynamic):
                    model = patcher(family, 13, 5, dynamic)
                    other = patcher(family, 13, 5, dynamic)
                    clone = patcher(family, 13, 5, dynamic)
                    clone.model = model.model
                    self.mm.loaded_models.return_value = [other, self.encoder, clone]
                    self.free = 5 * GIB
                    # Three GiB missing from Qwen, three reserved, five free.
                    self.assertEqual(self.node.check_lazy_status(
                        model, self.clip, self.latent, self.pos, None), ["negative"])
                    clone.partially_unload.assert_called_once_with(CPU, GIB)
                    model.partially_unload.assert_not_called()
                    other.partially_unload.assert_not_called()
                    self.encoder.partially_unload.assert_not_called()

    def test_roomy_card_and_larger_second_pass(self):
        self.node = self.load(vram=24)["GenesectCudaConditioning"]()
        self.mm.loaded_models.return_value = [self.model, self.encoder]
        self.free = 13 * GIB
        self.prepare()
        self.encoder.partially_unload.assert_not_called()
        self.latent["samples"].shape = (1, 16, 192, 192)
        self.model.model.memory_required.return_value = 5 * GIB
        self.prepare()
        self.model.model.memory_required.assert_called_with((1, 16, 192, 192))
        self.encoder.partially_unload.assert_called_once_with(CPU, 2 * GIB)

    def test_dynamic_headroom_and_classic_user_reserve(self):
        self.free = 11 * GIB
        self.args.vram_headroom = 1.5
        self.prepare()
        self.encoder.partially_unload.assert_called_once_with(CPU, 5 * GIB // 2)
        self.encoder.partially_unload.reset_mock()
        self.model.is_dynamic = lambda: False
        self.mm.extra_reserved_memory = lambda: 4 * GIB
        self.prepare()
        self.encoder.partially_unload.assert_called_once_with(CPU, 3 * GIB)

    def test_low_ram_or_invalid_telemetry_defer_to_comfy(self):
        self.ram = 6 * GIB
        self.prepare()
        self.ram = 16 * GIB
        self.free = -1
        self.prepare()
        self.mm.get_free_memory = Mock(side_effect=RuntimeError("unavailable"))
        self.prepare()
        self.encoder.partially_unload.assert_not_called()

    def test_leave_incompatible_devices_and_models_alone(self):
        self.encoder.load_device = CPU
        self.prepare()
        self.encoder.load_device = SimpleNamespace(type="cuda", index=1)
        self.prepare()
        self.encoder.load_device = GPU
        self.encoder.offload_device = GPU
        self.prepare()
        self.encoder.offload_device = CPU
        self.model = patcher("OtherModel", 13, 5)
        self.prepare()
        self.encoder.partially_unload.assert_not_called()
