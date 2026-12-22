"""Use the same import paths with standard Python and the isolated Windows runtime."""
from pathlib import Path
import sys
import unittest


ROOT = Path(__file__).resolve().parents[2]
SUITES = {"desktop": ROOT / "desktop/genesect", "installer": ROOT / "installer/tests"}

if __name__ == "__main__":
    suite = sys.argv[1]
    sys.path[:0] = [str(ROOT / "desktop"), str(ROOT)]
    sys.argv.append("--dev")
    tests = unittest.defaultTestLoader.discover(str(SUITES[suite]))
    if not tests.countTestCases():
        sys.exit(f"No tests found for {suite}")
    print(f"Running {suite} tests", flush=True)
    result = unittest.TextTestRunner().run(tests)
    for test, reason in result.skipped:
        print(f"Skipped {test.id()} ({reason})")
    sys.exit(not result.wasSuccessful())
