import unittest
from unittest.mock import Mock, patch

import genesect_resources as resources


class ResourceTest(unittest.TestCase):
    def test_cpu_uses_total_machine_time_and_ignores_reused_pids(self):
        before = (10, 20, {(42, 1): 3, (20, 1): 1})
        after = (14, 26, {(42, 1): 4, (20, 2): 5})
        self.assertEqual(resources._cpu(before, after), dict(own=10, total=40, capacity=100))
        self.assertIsNone(resources._cpu(after, after))

    def test_only_genesect_parent_and_descendants(self):
        host, window, worker = Mock(), Mock(), Mock()
        host.parent.return_value = window
        window.name.return_value = "Genesect.exe"
        window.children.return_value = [host, worker]
        with patch.object(resources.psutil, "Process", return_value=host):
            self.assertEqual(resources._processes(), [window, host, worker])
            window.children.assert_called_once_with(recursive=True)
            window.name.return_value = "cmd.exe"
            host.children.return_value = [worker]
            self.assertEqual(resources._processes(), [host, worker])

    def test_gpu_keeps_engines_and_adapters_separate(self):
        device = "luid_0x00000000_0x000124e8"
        key = device + "_phys_0"
        engines = {f"pid_12_{key}_eng_0_engtype_3d": 32,
                   f"pid_12_{key}_eng_1_engtype_compute": 65,
                   f"pid_22_{key}_eng_1_engtype_compute": 20,
                   "pid_22_luid_0x0_0x5_phys_0_eng_0_engtype_3d": 100}
        memory = {key: 900, "luid_0x0_0x5_phys_0": 1000}
        processes = {f"pid_12_{key}": 300, f"pid_13_{key}": 50, f"pid_22_{key}": 480}
        result = resources._gpu({device: 1600}, engines, memory, processes, {12, 13})
        self.assertEqual(result["gpu"], dict(own=65, total=85, capacity=100))
        self.assertEqual(result["vram"], dict(own=350, total=900, capacity=1600))
        self.assertEqual(resources._gpu({}, {}, {}, {}, {12}), {})

    def test_unknown_ownership_is_not_zero(self):
        result = resources._gpu({"luid_a": 100}, {}, {"luid_a_phys_0": 30}, {}, set())
        self.assertIsNone(result["vram"]["own"])
        self.assertEqual(resources._metric(105, 110), dict(own=100, total=100, capacity=100))
