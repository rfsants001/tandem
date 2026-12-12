import argparse
import hashlib
import json
import re
import shutil
import stat
import tempfile
from pathlib import Path
from zipfile import ZipFile

ARCHIVE_SHA256 = '6c57a714a892efb4e9e1fef63d608a3391f30ec984031c465404e4ee381a0755'
BEPINEX_VERSION = '5.4.23.6'
LOADER = {'.doorstop_version', 'doorstop_config.ini', 'winhttp.dll'}
CORE = re.compile(r'BepInEx/core/[A-Za-z0-9_.-]+\.dll\Z')


def prepare(archive, target):
    with archive.open('rb') as source:
        if hashlib.file_digest(source, 'sha256').hexdigest() != ARCHIVE_SHA256:
            raise ValueError('The archive does not match the pinned official BepInEx Windows x64 release')
    if target.exists():
        raise ValueError('The staging directory already exists')
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as directory:
        ready = Path(directory) / 'ready'
        payload = ready / 'bepinex-mono'
        files = {}
        with ZipFile(archive) as bundle:
            for entry in bundle.infolist():
                path = entry.filename
                if path not in LOADER and not CORE.fullmatch(path):
                    continue
                if path in files or stat.S_ISLNK(entry.external_attr >> 16) or entry.file_size > 16 * 1024 * 1024:
                    raise ValueError('Unexpected member in pinned runtime archive')
                content = bundle.read(entry)
                output = payload / path
                output.parent.mkdir(parents=True, exist_ok=True)
                output.write_bytes(content)
                files[path] = hashlib.sha256(content).hexdigest()
        if not LOADER.issubset(files) or 'BepInEx/core/BepInEx.dll' not in files:
            raise ValueError('The pinned runtime is incomplete')
        (ready / 'bepinex-mono.json').write_text(json.dumps({
            'version': BEPINEX_VERSION, 'archive': ARCHIVE_SHA256,
            'files': [{'path': path, 'sha256': value} for path, value in sorted(files.items())],
        }, indent=2) + '\n', encoding='utf-8')
        for name in ['TandemPoseLink.cs', 'TandemPosePlugin.cs', 'TandemPoseAvatar.cs',
                     'TandemPoseKayKit.cs', 'TandemPoseDinoBones.cs']:
            shutil.copyfile(Path(__file__).resolve().with_name(name), ready / name)
        for asset in Path(__file__).resolve().with_name('kaykit').glob('*.bin'):
            shutil.copyfile(asset, ready / asset.name)
        shared = Path(__file__).resolve().parents[2] / 'shared' / 'SessionHud.cs'
        shutil.copyfile(shared, ready / 'TandemSessionHud.cs')
        ready.rename(target)


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('archive', type=Path)
    parser.add_argument('target', type=Path)
    options = parser.parse_args()
    prepare(options.archive, options.target)
