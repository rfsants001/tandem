import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[3]
parser = argparse.ArgumentParser()
parser.add_argument("game", type=Path)
parser.add_argument("output", type=Path)
parser.add_argument("--dotnet", type=Path, required=True)
parser.add_argument("--csc", type=Path, required=True)
parser.add_argument("--references", type=Path, required=True)
args = parser.parse_args()
game = args.game.resolve()
launchers = [p for p in game.glob("*.exe") if (game / (p.stem + "_Data")).is_dir()
             and re.fullmatch(r"[\w .'-]+\.exe", p.name, re.ASCII)]
if len(launchers) != 1 or args.output.exists() or args.output.suffix.lower() != ".dll":
    parser.error("Specify a single IL2CPP game and a new DLL output path.")
launcher = launchers[0]
files = [launcher.name, "UnityPlayer.dll", "GameAssembly.dll",
         launcher.stem + "_Data/il2cpp_data/Metadata/global-metadata.dat"]
for path in [launcher, game / "GameAssembly.dll"]:
    with path.open("rb") as stream:
        head = stream.read(64)
        stream.seek(int.from_bytes(head[60:64], "little"))
        if not head.startswith(b"MZ") or stream.read(6) != b"PE\0\0\x64\x86":
            parser.error("Only Windows x64 Unity IL2CPP builds are supported.")
hashes = []
for file in files:
    with (game / file).open("rb") as stream:
        hashes.append(hashlib.file_digest(stream, "sha256").hexdigest().upper())
digest = hashlib.sha256(json.dumps(list(zip(files, hashes))).encode()).digest()
bepinex = game / "BepInEx"
refs = sorted(args.references.glob("*.dll"))
for directory, names in [
    ("core", ("BepInEx.Core", "BepInEx.Unity.IL2CPP", "Il2CppInterop.Runtime")),
    ("interop", ("Il2Cppmscorlib", "UnityEngine.CoreModule", "UnityEngine.PhysicsModule")),
]:
    refs.extend(bepinex / directory / (name + ".dll") for name in names)
if not list(args.references.glob("System.Runtime.dll")) or any(not item.is_file() for item in refs):
    parser.error("Install the .NET 6 reference pack and generate interop with the approved BepInEx IL2CPP loader.")
source = Path(__file__).resolve().with_name("TandemPresence.cs")
link = ROOT / "adapters/unity/mono-pose/TandemPoseLink.cs"
with tempfile.TemporaryDirectory(prefix="tandem-il2cpp-") as scratch:
    pin = Path(scratch) / "BuildPin.cs"
    values = ",".join(map(str, digest))
    names = ",".join(map(json.dumps, files))
    hexes = ",".join(map(json.dumps, hashes))
    pin.write_text(
        "namespace Tandem.Il2CppAdapter { internal static class BuildPin { "
        f"internal static readonly byte[] Digest = new byte[] {{{values}}}; "
        f"internal static readonly string[] Files = new string[] {{{names}}}; "
        f"internal static readonly string[] Hashes = new string[] {{{hexes}}}; "
        "} }", encoding="utf-8")
    result = Path(scratch) / "Tandem.Presence.dll"
    compiler = subprocess.run([args.dotnet, args.csc, "-nologo", "-nostdlib+", "-deterministic+", "-target:library",
                               f"-out:{result}", *(f"-reference:{path}" for path in refs), source, link, pin])
    if compiler.returncode:
        raise SystemExit(compiler.returncode)
    with args.output.open("xb") as output:
        output.write(result.read_bytes())
