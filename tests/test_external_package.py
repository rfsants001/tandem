import hashlib
import importlib.util
import json
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tools"))
from prepare_external_package import stage, verify_candidate

PILOT = ROOT / "games" / "can-em-all"
DESCRIPTOR = json.loads((PILOT / "external-package.json").read_text(encoding="utf-8"))
MODULE = importlib.util.spec_from_file_location("pilot_direct_session", PILOT / "direct_session.py")
direct = importlib.util.module_from_spec(MODULE)
MODULE.loader.exec_module(direct)


def sha(value):
    return hashlib.sha256(value).hexdigest()


class ExternalPackageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def make_archive(self, members, required=b"mod fixture"):
        archive = self.root / "release.zip"
        with ZipFile(archive, "w") as release:
            for path, data in members.items():
                release.writestr(path, data)
        descriptor = {
            "schema": "tandem.external-package/1",
            "release": {"sha256": sha(archive.read_bytes())},
            "archive": {
                "payloadFiles": ["loader.dll", "mods/plugin.dll"],
                "payloadPrefixes": ["runtime/"],
                "noticeFiles": ["LICENSE"],
                "noticePrefixes": ["licenses/"],
                "requiredFiles": [{"path": "mods/plugin.dll", "sha256": sha(required)}],
            },
        }
        return archive, descriptor

    def test_stages_reproducibly_without_touching_synthetic_game_or_save(self):
        game = self.root / "game"
        game.mkdir()
        (game / "save.dat").write_bytes(b"untouched")
        archive, descriptor = self.make_archive({
            "mods/plugin.dll": b"mod fixture",
            "loader.dll": b"loader fixture",
            "runtime/runtime.dll": b"runtime fixture",
            "LICENSE": b"fixture license",
        })
        first = stage(descriptor, archive, self.root / "first")
        second = stage(descriptor, archive, self.root / "second")
        self.assertEqual(first, second)
        self.assertEqual((self.root / "first/payload/mods/plugin.dll").read_bytes(), b"mod fixture")
        self.assertEqual((self.root / "first/notices/LICENSE").read_bytes(), b"fixture license")
        self.assertEqual([file.name for file in game.iterdir()], ["save.dat"])
        self.assertEqual((game / "save.dat").read_bytes(), b"untouched")

    def test_build_requires_all_fingerprints_even_when_executable_is_unchanged(self):
        (self.root / "fixture.exe").write_bytes(b"same executable")
        (self.root / "logic.dll").write_bytes(b"game logic")
        candidate = {"files": [
            {"path": "fixture.exe", "sha256": sha(b"same executable")},
            {"path": "logic.dll", "sha256": sha(b"game logic")},
        ]}
        verify_candidate(self.root, candidate)
        (self.root / "logic.dll").write_bytes(b"updated logic")
        with self.assertRaisesRegex(ValueError, "Build SHA-256 does not match: logic.dll"):
            verify_candidate(self.root, candidate)
        self.assertEqual((self.root / "fixture.exe").read_bytes(), b"same executable")

    def test_rejects_invalid_archive_checksum(self):
        archive, descriptor = self.make_archive({"mods/plugin.dll": b"mod fixture"})
        descriptor["release"]["sha256"] = "0" * 64
        output = self.root / "output"
        with self.assertRaisesRegex(ValueError, "Release archive SHA-256"):
            stage(descriptor, archive, output)
        self.assertFalse(output.exists())

    def test_rejects_missing_or_changed_plugin(self):
        for members, reason in [
            ({"loader.dll": b""}, "missing required"),
            ({"mods/plugin.dll": b"changed"}, "Payload SHA-256"),
        ]:
            with self.subTest(reason=reason):
                archive, descriptor = self.make_archive(members)
                output = self.root / "output"
                with self.assertRaisesRegex(ValueError, reason):
                    stage(descriptor, archive, output)
                self.assertFalse(output.exists())

    def test_rejects_windows_path_escape_collision_and_unlisted_files(self):
        for path, reason in [
            ("runtime/../../save.dat", "Unsafe archive path"),
            ("runtime/file.dll:stream", "Unsafe archive path"),
            ("runtime/CON.txt", "Unsafe archive path"),
            ("MODS/PLUGIN.DLL", "Unexpected archive member|Duplicate Windows path"),
            ("runtime/collision.DLL", "Duplicate Windows path"),
            ("save.dat", "Unexpected archive member"),
        ]:
            with self.subTest(path=path):
                archive, descriptor = self.make_archive({
                    "mods/plugin.dll": b"mod fixture", "runtime/COLLISION.dll": b"", path: b"",
                })
                with self.assertRaisesRegex(ValueError, reason):
                    stage(descriptor, archive, self.root / "output")
                self.assertFalse((self.root / "output").exists())


class PilotSessionFixtureTest(unittest.TestCase):
    def test_vpn_arguments_accept_ipv4_and_reject_confusing_endpoints(self):
        session = DESCRIPTOR["session"]
        self.assertEqual(direct.host_arguments(session), ["--coop-host-direct=27555"])
        self.assertEqual(direct.join_arguments(session, "100.100.100.10"), ["--coop-join-direct=100.100.100.10:27555"])
        self.assertEqual(direct.join_arguments(session, "192.168.196.10", 27556), ["--coop-join-direct=192.168.196.10:27556"])
        for bad in ("; whoami", "1.2.3.4:99", "::1", "0.0.0.0", "224.0.0.1"):
            with self.subTest(address=bad), self.assertRaises(ValueError):
                direct.join_arguments(session, bad)
        for port in (0, 65536, True, "27555"):
            with self.subTest(port=port), self.assertRaises(ValueError):
                direct.host_arguments(session, port)

    def test_two_synthetic_processes_observe_same_wallet(self):
        script = ROOT / "tests" / "fixtures" / "pilot_direct_tcp.py"
        with tempfile.TemporaryDirectory() as root:
            ready = Path(root) / "port"
            with subprocess.Popen(
                [sys.executable, script, "--coop-host-direct", "--ready-file", ready],
                stdout=subprocess.PIPE, text=True,
            ) as host:
                try:
                    deadline = time.monotonic() + 4
                    while host.poll() is None and not ready.exists() and time.monotonic() < deadline:
                        time.sleep(0.02)
                    self.assertTrue(ready.exists(), "Synthetic server did not start")
                    port = int(ready.read_text(encoding="ascii"))
                    client = subprocess.run(
                        [sys.executable, script, *direct.join_arguments(DESCRIPTOR["session"], "127.0.0.1", port)],
                        capture_output=True, check=True, text=True, timeout=5,
                    )
                    wallet, _ = host.communicate(timeout=5)
                    self.assertEqual(host.returncode, 0)
                    self.assertEqual(wallet.strip(), client.stdout.strip())
                    self.assertEqual(wallet.strip(), "32")
                finally:
                    if host.poll() is None:
                        host.kill()
