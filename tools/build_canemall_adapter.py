"""Build the Tandem variant of the pinned CanEmAll-Coop source."""

import argparse
import shutil
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REVISION = "da03401e0cd0e77694b1e8433cdaa57a0933456d"


def run(*args, cwd=None):
    subprocess.run(args, cwd=cwd, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--game", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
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


if __name__ == "__main__":
    main()
