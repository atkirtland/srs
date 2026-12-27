from contextlib import redirect_stderr, redirect_stdout
import importlib.util
import io
import json
from pathlib import Path
import subprocess
import sys
import unittest
from unittest.mock import patch

TOOLS=Path(__file__).resolve().parents[1]
ROOT=TOOLS.parent
sys.path.insert(0,str(TOOLS))
from srs_tools import cli
import test_study as fixtures


class CliTests(unittest.TestCase):
    def fixture(self):
        value=fixtures.StudyTests()
        value.setUp()
        self.addCleanup(value.tearDown)
        return value

    def test_ongoing_help_has_no_migration_commands(self):
        output=io.StringIO()
        with redirect_stdout(output),self.assertRaises(SystemExit) as result:
            cli.main(['--help'])
        self.assertEqual(result.exception.code,0)
        self.assertNotIn('refresh-cards',output.getvalue())
        self.assertNotIn('prune-missing-sources',output.getvalue())
        self.assertIn('train',output.getvalue())
        self.assertNotIn('init-study',output.getvalue())
        self.assertNotIn('inspect',output.getvalue())
        for removed in ('install-view', 'upgrade-layout', 'seed-csv-uids'):
            self.assertNotIn(removed, output.getvalue())

    def test_training_cli_applies_in_ongoing_environment(self):
        fixture=self.fixture();fixture.training_fixture()
        output=io.StringIO();progress=io.StringIO()
        with redirect_stdout(output),redirect_stderr(progress):
            result=cli.main(['train','--data',str(fixture.data),'--study',str(fixture.study),
                             '--vault',str(fixture.root),'--profile','vocab','--epochs','1','--apply'])
        self.assertEqual(result,0)
        self.assertTrue(json.loads(output.getvalue())['applied'])
        self.assertIn('Evaluating fitted parameters',progress.getvalue())

    def test_invalid_training_args_are_reported_without_applying(self):
        output=io.StringIO()
        with redirect_stderr(output):
            result=cli.main(['train','--profile','vocab','--epochs','0'])
        self.assertEqual(result,2)
        self.assertIn('must be positive',output.getvalue())

