"""The menu combo, without a controller."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "app"))
from pad import ABS, KEY, L1, SELECT, START, A, Menu  # noqa: E402


class Combo(unittest.TestCase):
    def setUp(self):
        self.m = Menu()

    def test_opens_steers_and_closes(self):
        m = self.m
        self.assertIsNone(m.feed(KEY, A, 1))
        self.assertIsNone(m.feed(KEY, A, 0))
        self.assertIsNone(m.feed(ABS, 17, 1, 1))  # the game's own input stays silent
        m.feed(ABS, 17, 0, 1)
        self.assertIsNone(m.feed(KEY, START, 1))
        self.assertEqual(m.feed(KEY, SELECT, 1), "open")
        m.held.clear()
        self.assertEqual(m.feed(ABS, 17, 1, 1), "down")
        self.assertEqual(m.feed(ABS, 1, -30000), "up")
        self.assertIsNone(m.feed(ABS, 1, -32000))  # still pushed: one step only
        self.assertEqual(m.feed(KEY, A, 1), "a")
        m.feed(KEY, A, 0)
        m.feed(KEY, SELECT, 1)
        self.assertEqual(m.feed(KEY, START, 1), "close")

    def test_moonlights_own_combo_does_not_open_it(self):
        for key in (L1, START):
            self.m.feed(KEY, key, 1)
        self.assertIsNone(self.m.feed(KEY, SELECT, 1))


if __name__ == "__main__":
    unittest.main()
