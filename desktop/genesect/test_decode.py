"""Memory policy tests without importing the GPU runtime into the desktop host."""
import runpy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


GIB = 1024 ** 3


class Decoder:
    def decode(self, vae, samples):
        return (vae.decode(samples["samples"]),)


class FakeVAE:
    first_stage_model = type("AutoencoderKL", (), {})()
    vae_dtype = "bf16"
    fail = False

    def __init__(self):
        self.device = Mock(type="cuda")
        self.prepare_decode = Mock()
        self.estimates = []

    def memory_used_decode(self, shape, dtype):
        return 12 * GIB

    def decode(self, x):
        estimate = self.memory_used_decode(x.shape, self.vae_dtype)
        self.estimates.append(estimate)
        if self.fail and estimate < 12 * GIB:
            return self.decode_tiled_(x)
        return "image"


class DecodeTest(unittest.TestCase):
    def setUp(self):
        self.cuda = Mock()
        self.cuda.memory_allocated.return_value = 5 * GIB
        self.cuda.max_memory_allocated.return_value = 11 * GIB
        self.cuda.memory_stats.return_value = {"num_ooms": 0}
        self.mm = Mock()
        self.mm.get_total_memory.return_value = 16 * GIB
        self.mm.get_free_memory.return_value = 11 * GIB
        self.mm.extra_reserved_memory.return_value = 2 * GIB
        server = Mock()
        server.instance.routes.post.return_value = lambda route: route
        modules = {
            "torch": SimpleNamespace(cuda=self.cuda),
            "aiohttp": SimpleNamespace(web=Mock()),
            "comfy": SimpleNamespace(model_management=self.mm),
            "comfy.model_management": self.mm,
            "comfy.cli_args": SimpleNamespace(args=SimpleNamespace()),
            "comfy.patcher_extension": SimpleNamespace(WrappersMP=Mock()),
            "nodes": SimpleNamespace(KSampler=object, VAEDecode=Decoder),
            "server": SimpleNamespace(PromptServer=server),
        }
        with patch.dict(sys.modules, modules):
            module = runpy.run_path(str(Path(__file__).parents[1] / "genesect_nodes/finish.py"))
        self.node = module["GenesectVAEDecode"]()
        self.args = module["args"]
        self.vae = FakeVAE()
        self.x = SimpleNamespace(shape=(1, 4, 114, 152), ndim=4, is_nested=False)

    def decode(self):
        result = self.node.decode(self.vae, {"samples": self.x})
        self.assertEqual(result["result"], ("image",))
        return result["ui"]["decode_mode"][0]

    def test_large_card_and_small_card(self):
        for gib, mode in [(32, "standard"), (8, "pair")]:
            self.mm.get_total_memory.return_value = gib * GIB
            self.mm.get_free_memory.return_value = (gib-5) * GIB
            self.assertEqual(self.decode(), mode)
            self.assertEqual(self.decode(), mode)
            self.assertEqual(self.vae.estimates[-1], 12 * GIB)
        self.vae.prepare_decode.assert_called_once()

    def test_rechecks_pressure_and_calibrates_per_resolution(self):
        self.assertEqual(self.decode(), "keep")
        self.assertEqual(self.decode(), "keep")
        self.assertEqual(self.vae.estimates, [12*GIB, 8*GIB])
        self.mm.get_free_memory.return_value = 9 * GIB
        self.assertEqual(self.decode(), "pair")
        self.assertEqual(self.vae.estimates[-1], 12 * GIB)
        self.x.shape = (1, 4, 128, 128)
        self.decode()
        self.assertEqual(self.vae.prepare_decode.call_count, 2)

    def test_oom_retries_original_and_disables_reduced_budget(self):
        self.decode()
        self.vae.fail = True
        with self.assertLogs(level="WARNING"):
            self.assertEqual(self.decode(), "pair")
        self.assertEqual(self.decode(), "pair")
        self.assertEqual(self.vae.estimates, [12*GIB, 8*GIB, 12*GIB, 12*GIB])

    def test_missing_counters_and_cpu_keep_original_decoder(self):
        self.cuda.reset_peak_memory_stats.side_effect = RuntimeError("unsupported")
        self.assertEqual(self.decode(), "pair")
        self.vae.device.type = "cpu"
        self.assertEqual(self.node.decode(self.vae, {"samples": self.x}), ("image",))
        self.assertEqual(self.vae.estimates, [12*GIB, 12*GIB])

    def test_external_concurrent_and_uncached_modes_do_not_profile(self):
        for flag, value in (("cache_none", True), ("max_concurrent_workflows", 2)):
            with patch.object(self.args, flag, value, create=True):
                self.assertEqual(self.node.decode(self.vae, {"samples": self.x}), ("image",))
        self.cuda.reset_peak_memory_stats.assert_not_called()
