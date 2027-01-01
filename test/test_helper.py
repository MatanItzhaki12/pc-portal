"""python3 -m unittest, from the project folder. Sends no real wake packet."""
import os
import socket
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "nas"))
import pc_portal_helper as helper  # noqa: E402


class Helper(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sent = []
        cls.real_send = helper.send_wake
        helper.send_wake = lambda: cls.sent.append(1)
        ready = threading.Event()

        def on_ready(server):
            cls.server = server
            ready.set()

        threading.Thread(target=helper.serve, args=("127.0.0.1", 0), kwargs={"ready": on_ready}, daemon=True).start()
        assert ready.wait(5)
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        helper.send_wake = cls.real_send

    def get(self, path, method="GET"):
        try:
            with urllib.request.urlopen(urllib.request.Request(self.base + path, method=method), timeout=5) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, b""

    def test_ping_speed_and_limits(self):
        self.assertEqual(self.get("/ping"), (200, b"pong"))
        status, body = self.get("/speed?mb=2")
        self.assertEqual((status, len(body)), (200, 2 << 20))
        for bad in ("17", "0", "-1", "x"):
            self.assertEqual(self.get(f"/speed?mb={bad}")[0], 400)
        self.assertEqual(self.get("/etc/passwd")[0], 404)
        self.assertEqual(self.get("/wake")[0], 404)

    def test_library_serves_only_its_own_files(self):
        with tempfile.TemporaryDirectory() as d:
            for name in ("library.json", "0123456789abcdef.jpg", "secret.txt"):
                with open(os.path.join(d, name), "w") as f:
                    f.write("x")
            old, helper.LIBRARY = helper.LIBRARY, d
            try:
                self.assertEqual(self.get("/library/library.json"), (200, b"x"))
                self.assertEqual(self.get("/library/0123456789abcdef.jpg")[0], 200)
                for bad in ("secret.txt", "../library.json", "%2e%2e/x.png", "12.png", ""):
                    self.assertEqual(self.get(f"/library/{bad}")[0], 404, bad)
            finally:
                helper.LIBRARY = old

    def test_info_names_its_addresses(self):
        import json
        import os
        os.environ["PC_PORTAL_BIND"] = "192.0.2.5, 192.0.2.105"
        self.addCleanup(os.environ.pop, "PC_PORTAL_BIND")
        self.assertEqual(json.loads(self.get("/info")[1]), {"app": "pc-portal", "addresses": ["192.0.2.5", "192.0.2.105"]})

    def test_rescan_is_remembered_once(self):
        helper.asked = 0.0
        self.assertEqual(self.get("/rescan"), (200, b"0.0"))
        first = self.get("/rescan", "POST")[1]
        self.assertGreater(float(first), 1e9)
        self.assertEqual(self.get("/rescan", "POST")[1], first)
        self.assertEqual(self.get("/rescan")[1], first)

    def test_one_speed_test_at_a_time(self):
        with helper.speed_lock:
            self.assertEqual(self.get("/speed?mb=1")[0], 429)
        self.assertEqual(self.get("/speed?mb=1")[0], 200)

    def test_wake_is_rate_limited(self):
        self.assertEqual(self.get("/wake", "POST")[0], 200)
        self.assertEqual(self.get("/wake", "POST")[0], 429)
        self.assertEqual(len(self.sent), 1)

    def test_packet_is_for_the_one_pc(self):
        helper.configure({"PC_PORTAL_PC_MAC": "02-00-00-00-00-10", "PC_PORTAL_BROADCAST": "192.0.2.255"})
        self.assertEqual(len(helper.PACKET), 102)
        self.assertEqual(helper.PACKET[6:12].hex(":"), "02:00:00:00:00:10")
        self.assertEqual(helper.BROADCASTS[1], ("192.0.2.255", 9))

    def test_will_not_start_without_its_settings(self):
        good = {"PC_PORTAL_PC_MAC": "02:00:00:00:00:10", "PC_PORTAL_BROADCAST": "192.0.2.255"}
        for name in good:
            for bad in ("", "nonsense"):
                with self.assertRaises(SystemExit):
                    helper.configure({**good, name: bad})

    def test_waits_for_an_address_that_is_not_there_yet(self):
        attempts = []
        real = helper.Server

        def flaky(*args):
            attempts.append(1)
            if len(attempts) < 3:
                raise OSError(99, "Cannot assign requested address")
            return real(*args)

        helper.Server = flaky
        try:
            ready = threading.Event()
            servers = []
            threading.Thread(target=helper.serve, args=("127.0.0.1", 0, 0.05, lambda s: (servers.append(s), ready.set())), daemon=True).start()
            self.assertTrue(ready.wait(5))
            self.assertEqual(len(attempts), 3)
            servers[0].shutdown()
        finally:
            helper.Server = real

    def test_refuses_to_listen_everywhere(self):
        os.environ.update(PC_PORTAL_BIND="0.0.0.0", PC_PORTAL_PC_MAC="02:00:00:00:00:10", PC_PORTAL_BROADCAST="192.0.2.255")
        with self.assertRaises(SystemExit):
            helper.main()


if __name__ == "__main__":
    unittest.main()
