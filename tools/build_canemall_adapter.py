"""Build the Tandem variant of the pinned CanEmAll-Coop source."""

import argparse
import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REVISION = "da03401e0cd0e77694b1e8433cdaa57a0933456d"


def run(*args, cwd=None):
    subprocess.run(args, cwd=cwd, check=True)


def stage_package(resources, dll):
    """Re-pin only the freshly compiled variant inside an unpacked Electron build."""
    package = resources / "packages/can-em-all/0.1.3"
    manifest = package / "manifest.json"
    source = ROOT / "games/can-em-all"
    trusted = json.loads((source / "package-pin.json").read_bytes())["manifestSha256"]
    original = manifest.read_bytes()
    if hashlib.sha256(original).hexdigest() != trusted:
        raise ValueError("Expected the pinned unmodified CanEmAll package")
    data = json.loads(original)
    plugin = "BepInEx/plugins/CanEmAllCoop/CanEmAllCoop.dll"
    for entry in data["files"]:
        path = package / entry["bucket"] / entry["path"]
        if not path.resolve().is_relative_to(package.resolve()) or hashlib.sha256(path.read_bytes()).hexdigest() != entry["sha256"]:
            raise ValueError(f"Unexpected package file: {entry['path']}")
    item = next(row for row in data["files"] if row["bucket"] == "payload" and row["path"] == plugin)
    payload = dll.read_bytes()
    item["sha256"] = hashlib.sha256(payload).hexdigest()
    data["hud"] = json.loads((source / "hud-config.json").read_bytes())
    updated = (json.dumps(data, indent=2) + "\n").encode()
    catalog = resources / "catalog/can-em-all/package-pin.json"
    if catalog.resolve() == (source / "package-pin.json").resolve() or not catalog.is_file():
        raise ValueError("Stage only into an unpacked desktop build")
    (package / "payload" / plugin).write_bytes(payload)
    manifest.write_bytes(updated)
    catalog.write_text(json.dumps({
        "manifestSha256": hashlib.sha256(updated).hexdigest(),
        "manifestSha256s": [trusted],
    }, indent=2) + "\n", encoding="utf-8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--game", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--stage-resources", type=Path, help="Update a fresh win-unpacked/resources package after building")
    parser.add_argument("--dotnet", default="dotnet")
    args = parser.parse_args()
    game = args.game.resolve()
    source = args.source.resolve()
    output = args.out.resolve()
    runtime = game / "BepInEx"
    if not (game / "Can 'Em All.exe").is_file():
        parser.error("--game must point to the installed Can 'Em All build")
    if not (runtime / "core/BepInEx.Unity.IL2CPP.dll").is_file() or not list((runtime / "interop").glob("UnityEngine*.dll")):
        parser.error("Start this game with the pinned BepInEx IL2CPP loader once to generate its interop assemblies")
    if output.exists() or output.suffix.lower() != ".dll":
        parser.error("--out must be a new DLL path")
    if not shutil.which(args.dotnet):
        parser.error("The .NET 8 SDK is required")
    patch = ROOT / "games/can-em-all/tandem-hud.patch"
    with tempfile.TemporaryDirectory(prefix="tandem-canemall-") as temp:
        checkout = Path(temp) / "source"
        run("git", "clone", "--local", "--no-checkout", "--", str(source), str(checkout))
        run("git", "checkout", "--detach", REVISION, cwd=checkout)
        run("git", "apply", "--check", str(patch), cwd=checkout)
        run("git", "apply", str(patch), cwd=checkout)
        project = checkout / "mod/CanEmAllCoop"
        shutil.copyfile(ROOT / "adapters/shared/SessionHud.cs", project / "UI/TandemSessionHud.cs")
        run(args.dotnet, "build", str(project), "-c", "Release", f"-p:GameDir={game}", "-p:Deploy=false")
        artifact = project / "bin/Release/net6.0/CanEmAllCoop.dll"
        output.parent.mkdir(parents=True, exist_ok=True)
        with artifact.open("rb") as original, output.open("xb") as destination:
            shutil.copyfileobj(original, destination)
    if args.stage_resources:
        stage_package(args.stage_resources.resolve(), output)


if __name__ == "__main__":
    main()
