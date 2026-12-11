"""Stage a pinned external release in workspace-local storage without installing it."""

import argparse
import hashlib
import json
import re
import shutil
import stat
import tempfile
from pathlib import Path, PurePosixPath
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
MAX_BYTES = 128 * 1024 * 1024
MAX_MEMBERS = 1024
RESERVED = re.compile(r"(?i)^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)")


def digest(file):
    return hashlib.file_digest(file, "sha256").hexdigest()


def safe_parts(name):
    parts = name.split("/")
    if any(
        not part or part in (".", "..") or part.endswith((" ", "."))
        or RESERVED.match(part) or re.search(r'[\x00-\x1f<>:"\\|?*]', part)
        for part in parts
    ):
        raise ValueError(f"Unsafe archive path: {name!r}")
    return parts


def bucket(archive, name):
    for kind in ("payload", "notice"):
        if name in archive[kind + "Files"] or any(name.startswith(prefix) for prefix in archive[kind + "Prefixes"]):
            return "payload" if kind == "payload" else "notices"
    raise ValueError(f"Unexpected archive member: {name}")


def inspect_archive(release, archive):
    entries = release.infolist()
    if len(entries) > MAX_MEMBERS or sum(item.file_size for item in entries) > MAX_BYTES:
        raise ValueError("Archive exceeds staging limits")
    members = []
    seen = set()
    for item in entries:
        paths = safe_parts(item.orig_filename.removesuffix("/") if item.is_dir() else item.orig_filename)
        mode = item.external_attr >> 16
        if stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR) or item.flag_bits & 1:
            raise ValueError(f"Unsupported archive member: {item.filename}")
        name = "/".join(paths)
        key = name.casefold()
        if key in seen:
            raise ValueError(f"Duplicate Windows path: {name}")
        seen.add(key)
        if not item.is_dir():
            members.append((item, name, bucket(archive, name)))
    return sorted(members, key=lambda member: member[1])


def verify_candidate(root, candidate):
    """Compare all pinned build fingerprints without writing to the target."""
    root = root.resolve(strict=True)
    for item in candidate["files"]:
        path = root.joinpath(*safe_parts(item["path"])).resolve()
        if not path.is_relative_to(root) or not path.is_file():
            raise ValueError(f"Build file missing or outside target: {item['path']}")
        with path.open("rb") as contents:
            if digest(contents) != item["sha256"]:
                raise ValueError(f"Build SHA-256 does not match: {item['path']}")


def stage(descriptor, input_zip, output):
    if descriptor["schema"] != "tandem.external-package/1":
        raise ValueError("Unsupported external package schema")
    if output.exists() or output.is_symlink():
        raise ValueError("Staging output already exists")
    archive = descriptor["archive"]
    expected = {item["path"]: item["sha256"] for item in archive["requiredFiles"]}
    with input_zip.open("rb") as source:
        if input_zip.stat().st_size > MAX_BYTES or digest(source) != descriptor["release"]["sha256"]:
            raise ValueError("Release archive SHA-256 does not match the pinned checksum")
        source.seek(0)
        with ZipFile(source) as release:
            members = inspect_archive(release, archive)
            if not set(expected).issubset({name for _, name, kind in members if kind == "payload"}):
                raise ValueError("Archive is missing required payload files")
            output.parent.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix=".tandem-stage-", dir=output.parent) as scratch:
                ready = Path(scratch) / "package"
                files = []
                for member, name, kind in members:
                    target = ready / kind / PurePosixPath(name)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    with release.open(member) as entry, target.open("xb") as extracted:
                        shutil.copyfileobj(entry, extracted)
                    with target.open("rb") as extracted:
                        checksum = digest(extracted)
                    if name in expected and expected[name] != checksum:
                        raise ValueError(f"Payload SHA-256 does not match: {name}")
                    files.append({"path": name, "bucket": kind, "sha256": checksum, "bytes": member.file_size})
                manifest = {**descriptor, "files": files}
                (ready / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                ready.rename(output)
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("descriptor", type=Path)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    descriptor = json.loads(args.descriptor.read_text(encoding="utf-8"))
    slug = descriptor["slug"]
    version = descriptor["release"]["version"]
    if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug) or not re.fullmatch(r"\d+\.\d+\.\d+", version):
        parser.error("Invalid package slug or release version")
    local = ROOT / "local"
    if local.resolve() != local:
        parser.error("Workspace-local directory cannot be a symlink")
    target = local / "packages" / slug / version
    if target.resolve() != target:
        parser.error("Staging path cannot traverse a symlink")
    try:
        manifest = stage(descriptor, args.archive, target)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(f"Staged {len(manifest['files'])} verified files at {target.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
