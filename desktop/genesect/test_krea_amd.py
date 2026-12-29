"""Exercise the AMD policy without loading the desktop's ROCm runtime."""
import ctypes
import runpy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

GIB = 1024 ** 3


class Patcher:
    load_device = SimpleNamespace(type="cuda")

    def loaded_size(self):
        return 2 * GIB

    def partially_load(self, device_to, extra_memory=0, force_patch_weights=False):
        return extra_memory, force_patch_weights

    def is_dynamic(self):
        return False


class KreaMemoryTests(unittest.TestCase):
    def load(self, amd=True, vram=16, concurrent=1):
        self.mm = Mock(total_vram=vram * 1024)
        self.mm.is_amd.return_value = amd
        self.mm.get_total_memory.return_value = vram * GIB
        args = SimpleNamespace(highvram=False, gpu_only=False, max_concurrent_workflows=concurrent,
                               disable_pinned_memory=False, disable_async_offload=True)
        self.args = args
        self.mm.extra_reserved_memory.return_value = 2 * GIB
        self.torch = Mock()
        self.torch.cuda.memory_allocated.return_value = 2 * GIB
        self.nodes = Mock()
        modules = {
            "comfy": SimpleNamespace(model_management=self.mm),
            "comfy.model_management": self.mm,
            "comfy.cli_args": SimpleNamespace(args=args),
            "comfy.patcher_extension": SimpleNamespace(WrappersMP=Mock()),
            "folder_paths": Mock(), "torch": self.torch, "nodes": self.nodes,
        }
        with patch.dict(sys.modules, modules), patch.object(sys, "platform", "win32"):
            return runpy.run_path(str(Path(__file__).parents[1] / "genesect_nodes/krea_amd.py"))

    def test_registration(self):
        for opts in (dict(amd=False), dict(vram=0), dict(concurrent=2)):
            self.assertFalse(self.load(**opts)["NODE_CLASS_MAPPINGS"])
        for size in (8, 12, 16, 24, 32, 48):
            self.assertEqual(set(self.load(vram=size)["NODE_CLASS_MAPPINGS"]),
                             {"GenesectKreaAMD", "GenesectKreaText"})

    def test_large_cards_reserve_compute_without_the_small_card_ceiling(self):
        limit = self.load(vram=24)["_weight_limit"]
        shape = (1, 16, 1, 128, 128)
        self.assertEqual(limit(16 * GIB, 2 * GIB, shape), 15 * GIB // 2)
        for capacity in (20, 24, 32, 48):
            with self.subTest(capacity=capacity):
                budget = limit(capacity * GIB, 2 * GIB, shape)
                self.assertEqual(budget, (capacity - 7) * GIB)
                self.assertLess(limit(capacity * GIB, 2 * GIB, (1, 16, 1, 192, 192)), budget)
                self.assertEqual(limit(capacity * GIB, 2 * GIB, shape, reserved=4 * GIB),
                                 budget - 2 * GIB)
        self.assertEqual(limit(24 * GIB, None, shape), 13 * GIB)
        self.assertLess(limit(24 * GIB, None, (2, 16, 1, 128, 128)), 13 * GIB)
        self.assertEqual(limit(24 * GIB, 12 * GIB, None), 7 * GIB)

    def test_large_card_loads_whole_model_then_reduces_under_pressure(self):
        prepare = self.load(vram=24)["_prepare"]
        patcher = Patcher()
        patcher.model = Mock()
        self.args.disable_pinned_memory = True
        self.torch.cuda.memory_allocated.return_value = 2 * GIB
        trim = Mock()
        weights = [(object(), object())]
        external = Mock(side_effect=[2 * GIB, 8 * GIB, 2 * GIB])

        def run(patcher, shape):
            return patcher.partially_load(patcher.load_device, 21 * GIB)[0]

        with patch.dict(prepare.__globals__, _external_vram=external, _trim_weights=trim,
                        _mapped_weights=lambda model: iter(weights)):
            # Allow Comfy's full-load branch (> model size) for a 13 GiB model.
            shape = (1, 16, 1, 128, 128)
            self.assertEqual(prepare(run, patcher, shape), 15 * GIB)
            self.mm.synchronize.assert_called_once()
            trim.assert_called_once_with(weights, patcher.load_device)
            # Krea now occupies 13 GiB. Another 1 GiB of active tensors remains.
            patcher.loaded_size = lambda: 13 * GIB
            self.torch.cuda.memory_allocated.return_value = 14 * GIB
            self.assertEqual(prepare(run, patcher, shape), -3 * GIB)
            self.assertEqual(prepare(run, patcher, shape), 3 * GIB)
        self.assertNotIn("partially_load", vars(patcher))

    def test_encoder_is_released_after_success_on_24_gib(self):
        encoder = self.load(vram=24)["GenesectKreaText"]()
        self.nodes.CLIPLoader.return_value.load_clip.return_value = (object(),)
        self.nodes.CLIPTextEncode.return_value.encode.side_effect = [("pos",), ("neg",)]
        self.assertEqual(encoder.encode("qwen", "teapot", "blur"), ("pos", "neg"))
        self.mm.cleanup_models.assert_called_once()
        self.mm.soft_empty_cache.assert_called_once()

    def test_limit_tracks_external_pressure_and_workload(self):
        limit = self.load()["_weight_limit"]
        shape = (1, 16, 1, 128, 128)
        idle = limit(16 * GIB, 2 * GIB, shape)
        busy = limit(16 * GIB, 5 * GIB, shape)
        self.assertGreater(idle, busy)
        self.assertGreater(busy, 5 * GIB)
        self.assertEqual(limit(16 * GIB, 5 * GIB, shape[:2] + shape[3:]), busy)
        self.assertLess(limit(16 * GIB, 5 * GIB, (1, 16, 1, 192, 192)), busy)
        self.assertLess(limit(16 * GIB, 5 * GIB, (2, 16, 128, 128)), busy)
        self.assertEqual(limit(16 * GIB, 15 * GIB, shape), GIB)
        self.assertEqual(limit(16 * GIB, None, shape), 5 * GIB)
        self.assertEqual(limit(12 * GIB, None, shape), 4 * GIB)
        self.assertEqual(limit(16 * GIB, GIB, None), 5 * GIB)

    def test_9070_xt_limits_stay_below_measured_slowdowns(self):
        limit = self.load()["_weight_limit"]
        mib = GIB // 1024
        shape = (1, 16, 1, 128, 128)
        for external, expected in ((3826, 7168), (5220, 6144), (6300, 5120)):
            with self.subTest(external=external):
                self.assertEqual(limit(16304 * mib, external * mib, shape), expected * mib)
        self.assertLess(limit(16304 * mib, 3550 * mib, shape), 8 * GIB)

    def test_missing_counters_or_wrong_adapter(self):
        external = self.load()["_external_vram"]
        counters = Mock()
        with patch.dict(external.__globals__, _gpu_counters=lambda: counters):
            for value in (None, {}, dict(own=None), dict(own=0),
                          dict(capacity=8 * GIB, total=6 * GIB, own=GIB)):
                counters.sample.return_value = {"vram": value}
                self.assertIsNone(external(16 * GIB))
            counters.sample.side_effect = OSError
            self.assertIsNone(external(16 * GIB))

    def test_resident_weights_do_not_reduce_next_budget(self):
        prepare = self.load()["_prepare"]
        counters = Mock()
        patcher = Patcher()

        def run(patcher, shape):
            return patcher.loaded_size() + patcher.partially_load(None, 12 * GIB)[0]

        def frame(own, other):
            counters.sample.return_value = {"vram": dict(capacity=16 * GIB, total=own + other, own=own)}
            return prepare(run, patcher, (1, 16, 128, 128))

        with patch.dict(prepare.__globals__, _gpu_counters=lambda: counters):
            first = frame(2 * GIB, 3 * GIB)
            patcher.loaded_size = lambda: first
            self.assertEqual(frame(first, 3 * GIB), first)
            self.assertLess(frame(first, 6 * GIB), first)
            self.assertEqual(frame(first, 3 * GIB), first)
        self.assertNotIn("partially_load", vars(patcher))

    def test_partial_load_is_scoped_even_on_cancel(self):
        prepare = self.load()["_prepare"]
        model = Patcher()

        def run(patcher):
            self.assertEqual(patcher.partially_load(None, 12 * GIB, True), (3 * GIB, True))
            self.assertEqual(patcher.partially_load(None, GIB), (GIB, False))
            self.assertEqual(patcher.partially_load(None, -GIB), (-GIB, False))
            raise InterruptedError

        with self.assertRaises(InterruptedError):
            with patch.dict(prepare.__globals__, _external_vram=lambda total: None):
                prepare(run, model)
        self.assertNotIn("partially_load", vars(model))
        self.assertEqual(model.partially_load(None, 12 * GIB), (12 * GIB, False))

    def test_cleanup_on_encoder_failure(self):
        encoder = self.load()["GenesectKreaText"]()
        self.nodes.CLIPLoader.return_value.load_clip.return_value = (object(),)
        self.nodes.CLIPTextEncode.return_value.encode.side_effect = InterruptedError
        with self.assertRaises(InterruptedError):
            encoder.encode("qwen", "teapot")
        self.mm.soft_empty_cache.assert_called_once()

    def test_repeated_encode_only_trims_idle_krea_under_pressure(self):
        prepare = self.load()["_make_room_for_encoder"]
        self.mm.loaded_models.return_value = [
            SimpleNamespace(model=object()),
            SimpleNamespace(model=type("Krea2", (), {})(), is_dynamic=lambda: False),
        ]
        cpu = object()
        trim = Mock()
        with patch.dict(prepare.__globals__, _trim_weights=trim, torch=Mock(device=Mock(return_value=cpu))):
            self.mm.get_free_memory.return_value = 7 * GIB
            prepare()
            trim.assert_not_called()
            self.args.disable_pinned_memory = True
            prepare()
            trim.assert_called_once()
            self.assertIs(trim.call_args.args[1], cpu)
            self.mm.get_free_memory.return_value = 15 * GIB
            prepare()
            trim.assert_called_once()

    def test_trim_candidates_include_quantized_scales_and_skip_pinned_storage(self):
        mapped = self.load(vram=24)["_mapped_weights"]

        class Tensor:
            device = SimpleNamespace(type="cpu")
            nbytes = 256 * 1024
            pinned = False

            def is_contiguous(self):
                return True

            def is_pinned(self):
                return self.pinned

        self.torch.Tensor = Tensor
        data, scale = Tensor(), Tensor()
        layer = SimpleNamespace(weight=SimpleNamespace(_qdata=data, _params=SimpleNamespace(scale=scale)))
        model = SimpleNamespace(diffusion_model=SimpleNamespace(modules=lambda: [layer]))
        self.assertEqual(list(mapped(model)), [(layer, data), (layer, scale)])
        scale.pinned = True
        self.assertEqual(list(mapped(model)), [(layer, data)])
        data.device = SimpleNamespace(type="cuda")
        self.assertEqual(list(mapped(model)), [])

    def test_trim_only_uploaded_file_weights_and_full_pages(self):
        trim = self.load()["_trim_mapped_pages"]
        data = SimpleNamespace(data_ptr=lambda: 4097, nbytes=12288)
        gpu = SimpleNamespace(weight=SimpleNamespace(device="cuda"))
        cpu = SimpleNamespace(weight=SimpleNamespace(device="cpu"))
        kernel = Mock()

        def filename(handle, address, name, size):
            name.value = "model.safetensors"
            return len(name.value)

        kernel.K32GetMappedFileNameW.side_effect = filename
        with patch.object(ctypes, "WinDLL", create=True, return_value=kernel):
            trim([(cpu, data), (gpu, data)], "cuda")
            kernel.VirtualUnlock.assert_called_once_with(8192, 8192)
            kernel.K32GetMappedFileNameW.side_effect = None
            kernel.K32GetMappedFileNameW.return_value = 0
            trim([(gpu, data)], "cuda")
            kernel.VirtualUnlock.assert_called_once()
