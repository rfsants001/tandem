import argparse
from hashlib import sha512
from json import load
from pathlib import Path, PurePosixPath
from shutil import copyfileobj
from subprocess import run
from urllib.request import urlopen
from zipfile import ZipFile

version = "8.0.428"
parser = argparse.ArgumentParser()
parser.add_argument("target", type=Path)
args = parser.parse_args()
root = Path("local/authoring-setup")
root.mkdir(parents=True, exist_ok=True)
with urlopen("https://builds.dotnet.microsoft.com/dotnet/release-metadata/8.0/releases.json", timeout=30) as response:
    metadata = load(response)
sdk = next(item for release in metadata["releases"] for item in release.get("sdks", []) if item["version"] == version)
archive = next(f for f in sdk["files"] if f["rid"] == "win-x64" and f["name"].endswith(".zip"))
download = root / "dotnet-win.zip"
run(["curl", "--fail", "--location", "--retry", "2", "--silent", "--show-error", archive["url"], "-o", str(download)], check=True)
with download.open("rb") as stream:
    checksum = sha512()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        checksum.update(block)
    if checksum.hexdigest() != archive["hash"]:
        raise RuntimeError("The .NET SDK ZIP failed Microsoft checksum verification")
target = args.target
target.mkdir(exist_ok=True)
with ZipFile(download) as bundle:
    for member in bundle.infolist():
        name = PurePosixPath(member.filename)
        allowed = member.filename in ("dotnet.exe", "LICENSE.txt", "ThirdPartyNotices.txt") or member.filename.startswith(
            ("host/fxr/", "shared/Microsoft.NETCore.App/", f"sdk/{version}/Roslyn/bincore/")
        )
        if not allowed or member.is_dir():
            continue
        if name.is_absolute() or ".." in name.parts or chr(92) in member.filename:
            raise ValueError("Unexpected .NET SDK path")
        output = target.joinpath(*name.parts)
        output.parent.mkdir(parents=True, exist_ok=True)
        with bundle.open(member) as source, output.open("wb") as destination:
            copyfileobj(source, destination)
print("Verified Microsoft compiler", version)
