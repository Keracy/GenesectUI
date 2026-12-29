"""MOSS memory policy tests without a live ComfyUI or GPU."""
import runpy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


GIB = 1024**3


class MossMemoryTests(unittest.TestCase):
    def load(self, *, amd=True, vram=16, platform="win32", **overrides):
        self.mm = Mock(total_vram=vram * 1024)
        self.mm.is_amd.return_value = amd
        self.mm.get_free_memory.return_value = 16 * GIB
        self.mm.extra_reserved_memory.return_value = 2 * GIB
        args = SimpleNamespace(gpu_only=False, highvram=False, max_concurrent_workflows=1)
        vars(args).update(overrides)
        modules = {
            "comfy": SimpleNamespace(model_management=self.mm),
            "comfy.model_management": self.mm,
            "comfy.cli_args": SimpleNamespace(args=args),
        }
        with patch.dict(sys.modules, modules), patch.object(sys, "platform", platform):
            return runpy.run_path(str(Path(__file__).parents[1] / "genesect_nodes/moss_amd.py"))

    def test_only_registers_on_supported_hosts(self):
        for kwargs in (dict(amd=False), dict(vram=0), dict(vram=24), dict(platform="linux"),
                       dict(gpu_only=True), dict(highvram=True), dict(max_concurrent_workflows=2)):
            with self.subTest(**kwargs):
                self.assertEqual(self.load(**kwargs)["NODE_CLASS_MAPPINGS"], {})
        self.assertIn("GenesectMossConditioning", self.load()["NODE_CLASS_MAPPINGS"])

    def test_offload_targets_only_the_encoder_after_both_branches(self):
        node = self.load()["GenesectMossConditioning"]()
        clip = Mock()
        clip.patcher.load_device.type = "cuda"
        clip.patcher.offload_device.type = "cpu"
        clip.patcher.loaded_size.return_value = 7 * GIB
        positive, negative = object(), object()
        self.assertEqual(node.check_lazy_status(clip, positive, negative), [])
        self.mm.loaded_models.assert_not_called()
        self.mm.unload_model_and_clones.assert_not_called()
        self.assertEqual(node.prepare(clip, positive, negative), (positive, negative))
        self.mm.unload_model_and_clones.assert_called_once_with(clip.patcher, unload_additional_models=False)
        clip.patcher.load_device.type = "cpu"
        node.prepare(clip, positive, negative)
        clip.patcher.load_device.type = "cuda"
        self.mm.get_free_memory.return_value = 8 * GIB
        node.prepare(clip, positive, negative)
        self.assertEqual(self.mm.unload_model_and_clones.call_count, 1)

    def test_changed_text_only_moves_excess_moss_weights(self):
        node = self.load()["GenesectMossConditioning"]()
        clip = Mock()
        encoder = clip.patcher
        encoder.load_device.type = "cuda"
        encoder.loaded_size.return_value = 0
        encoder.model_size.return_value = 7 * GIB
        moss = Mock(model=type("MOSSImage", (), {})(), load_device=encoder.load_device)
        moss.offload_device.type = "cpu"
        moss.is_dynamic.return_value = False
        moss.loaded_size.return_value = 5 * GIB
        other = Mock()
        self.mm.loaded_models.return_value = [other, moss]
        self.assertEqual(node.check_lazy_status(clip, None, object()), ["positive"])
        moss.partially_unload.assert_called_once_with(moss.offload_device, 3 * GIB)
        other.partially_unload.assert_not_called()
        self.mm.soft_empty_cache.assert_called_once()
        moss.loaded_size.return_value = 2 * GIB
        self.assertEqual(node.check_lazy_status(clip, object(), None), ["negative"])
        self.assertEqual(moss.partially_unload.call_count, 1)
