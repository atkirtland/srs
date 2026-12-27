import unittest
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from srs_tools.audit import parent_gaps
from srs_tools import study


class DeckAuditTests(unittest.TestCase):
    def test_descendants_overlap_retired_and_leaf(self):
        config = {'decks': {
            'p': {'name': 'Parent', 'filter': {}, 'parent_id': None},
            'c': {'name': 'Child', 'filter': {'groups': []}, 'parent_id': 'p'},
            'g': {'name': 'Grandchild', 'filter': {'groups': ['covered']}, 'parent_id': 'c'},
            'other': {'name': 'Other', 'filter': {}, 'parent_id': None}}}
        cards = [{'id': 'ok', 'group': 'covered'}, {'id': 'gap', 'group': 'missing'},
                 {'id': 'retired', 'retired': True}]
        result = parent_gaps(cards, config, {})
        self.assertEqual(result['parents_checked'], 2)
        self.assertEqual(result['parent_only_cards'], 1)
        self.assertEqual(result['issues'], [{'deck_id': 'p', 'name': 'Parent',
                                            'count': 1, 'card_ids': ['gap']}])
        self.assertEqual(parent_gaps(cards[:1], config, {})['issues'], [])

    def test_due_day_decks_are_skipped(self):
        config = {'decks': {
            'p': {'name': 'Parent', 'filter': {}, 'parent_id': None},
            'c': {'name': 'Due today', 'filter': {'due': {'op': '=', 'days': 0}}, 'parent_id': 'p'},
            'q': {'name': 'Other parent', 'filter': {}, 'parent_id': None},
            'd': {'name': 'Child', 'filter': {'groups': ['covered']}, 'parent_id': 'q'}}}
        cards = [{'id': 'ok', 'group': 'covered'}, {'id': 'gap', 'group': 'missing'}]
        result = parent_gaps(cards, config, {})
        self.assertEqual(result['skipped_due_decks'], ['c', 'p'])
        self.assertEqual(result['parents_checked'], 1)
        self.assertEqual([issue['deck_id'] for issue in result['issues']], ['q'])


class DueFilterTests(unittest.TestCase):
    def test_only_deck_filters_take_due(self):
        due = {'all': [{'due': {'op': '>=', 'days': -3}}, {'due': {'op': '<=', 'days': 0}}]}
        study.validate_filter(due, deck=True)
        self.assertTrue(study.uses_due({'not': due}))
        self.assertFalse(study.uses_due({'groups': ['a']}))
        with self.assertRaisesRegex(ValueError, 'Only study decks'):
            study.validate_filter(due)
        for bad in ({'op': '=='}, {'op': '=', 'days': 1.5}, {'op': '=', 'days': True}, {'op': '~', 'days': 0}):
            with self.assertRaisesRegex(ValueError, 'Invalid due filter'):
                study.validate_filter({'due': bad}, deck=True)
