"""Tests for tools/steam_scan.py against a fake Steam library (no real games needed)."""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))
import steam_scan  # noqa: E402

VDF = '''"libraryfolders"
{
\t"0"
\t{
\t\t"path"\t\t"%s"
\t}
}
'''


def acf(appid, name, installdir):
    return f'"AppState"\n{{\n\t"appid"\t\t"{appid}"\n\t"name"\t\t"{name}"\n\t"installdir"\t\t"{installdir}"\n\t"buildid"\t\t"42"\n}}\n'


class FakeSteam(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        apps = root / "steamapps"
        (apps / "common").mkdir(parents=True)
        (apps / "libraryfolders.vdf").write_text(VDF % str(root).replace("\\", "\\\\"))
        games = {
            "100": ("Mono Game", "MonoGame", ["UnityPlayer.dll", "MonoGame_Data/Managed/Assembly-CSharp.dll"]),
            "200": ("Unreal Game", "UnrealGame", ["Game/Content/Paks/Game-WindowsNoEditor.pak"]),
            "300": ("Protected", "Protected", ["UnityPlayer.dll", "EasyAntiCheat/EasyAntiCheat_x64.dll"]),
            "228980": ("Steamworks Common Redistributables", "Steamworks Shared", []),
        }
        for appid, (name, d, files) in games.items():
            (apps / f"appmanifest_{appid}.acf").write_text(acf(appid, name, d))
            for f in files:
                p = apps / "common" / d / f
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_bytes(b"x")
            (apps / "common" / d).mkdir(parents=True, exist_ok=True)
        self.root = root

    def tearDown(self):
        self.tmp.cleanup()

    def rows(self):
        return {r["name"]: r for r in steam_scan.scan(self.root)}

    def test_library_paths_unescapes(self):
        self.assertEqual(steam_scan.library_paths('"path"  "C:\\\\Program Files (x86)\\\\Steam"'),
                         ["C:\\Program Files (x86)\\Steam"])

    def test_skips_non_games(self):
        self.assertNotIn("Steamworks Common Redistributables", self.rows())

    def test_detects_engines(self):
        rows = self.rows()
        self.assertEqual(rows["Mono Game"]["engine"], "Unity (Mono)")
        self.assertEqual(rows["Mono Game"]["viability"], "alta")
        self.assertEqual(rows["Unreal Game"]["engine"], "Unreal Engine 4 or 5")

    def test_anticheat_is_out(self):
        self.assertEqual(self.rows()["Protected"]["viability"], "fora")

    def test_manual_folder(self):
        extra = self.root / "steamapps" / "common" / "MonoGame"
        rows = steam_scan.scan(None, [str(extra)])
        self.assertEqual(rows[0]["source"], "manual")
        self.assertEqual(rows[0]["engine"], "Unity (Mono)")

    def test_markdown_has_no_paths(self):
        md = steam_scan.to_markdown(steam_scan.scan(self.root))
        self.assertNotIn(str(self.root), md)


if __name__ == "__main__":
    unittest.main()
