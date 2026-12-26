import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from srs_tools.configuration import US_STATES_BY_SLUG

MODULE = Path(__file__).resolve().parents[1] / 'browser/us-states.js'
PREFIX = 'export const US_STATES = '


def module_text(states):
    return ('// US state names by note slug. Mirrors srs_tools.configuration.US_STATES_BY_SLUG;\n'
            '// tests/test_us_states.py checks the two agree.\n'
            + PREFIX + json.dumps(states, indent=1, ensure_ascii=False) + ';\n')


class UsStatesModuleTests(unittest.TestCase):
    def test_browser_module_matches_python_configuration(self):
        self.assertEqual(MODULE.read_text(), module_text(US_STATES_BY_SLUG),
                         'browser/us-states.js is stale; regenerate it with '
                         '`python -m tests.test_us_states` from tools/')


if __name__ == '__main__':
    MODULE.write_text(module_text(US_STATES_BY_SLUG))
