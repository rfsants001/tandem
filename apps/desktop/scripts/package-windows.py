"""Build the local Windows NSIS installer from an Electron Builder --dir output."""

import argparse
import hashlib
import json
import re
import subprocess
import sys
import os
import tempfile
from collections import defaultdict
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
ICON = APP / 'build' / 'tandem.ico'


def nsis(value):
    text = str(value)
    if any(char in text for char in ('\r', '\n', '"')):
        raise ValueError("Unsupported character in installer path")
    return text.replace('$', '$$')


def validate_stage(source):
    required = ['Tandem.exe', 'resources/app.asar', 'resources/catalog/mod-recommendations.json',
                'resources/catalog/discovery.json', 'resources/mono-authoring/compiler/dotnet.exe',
                'resources/mono-authoring/TandemPoseLink.cs', 'resources/mono-authoring/TandemPosePlugin.cs',
                'resources/mono-authoring/TandemPoseAvatar.cs', 'resources/mono-authoring/TandemSessionHud.cs',
                'resources/mono-authoring/bepinex-mono.json']
    for name in required:
        entry = source / name
        if not entry.is_file() or entry.is_symlink() or entry.stat().st_size == 0:
            raise ValueError(f'Incomplete Windows package: {name}')
    for file in source.rglob('*'):
        if file.is_symlink() or file.suffix.lower() in {'.pfx', '.key', '.credential', '.sav', '.log', '.map', '.env'}:
            raise ValueError(f'Unexpected file in release: {file.name}')
    for name in ['discovery.json', 'mod-recommendations.json']:
        if (source / 'resources/catalog' / name).read_bytes() != (APP.parents[1] / 'games' / name).read_bytes():
            raise ValueError(f'Stale catalog: {name}')
    for manifest in (source / 'resources/packages').glob('*/*/manifest.json'):
        data = json.loads(manifest.read_bytes())
        game = manifest.parents[1].name
        if data.get('slug') != game:
            raise ValueError('Unexpected packaged game')
        pin = source / 'resources/catalog' / game / 'package-pin.json'
        if hashlib.sha256(manifest.read_bytes()).hexdigest() != json.loads(pin.read_bytes())['manifestSha256']:
            raise ValueError(f'Unexpected manifest for {game}')
        hud = APP.parents[1] / 'games' / game / 'hud-config.json'
        if hud.is_file() and json.loads(hud.read_bytes()) != data.get('hud'):
            raise ValueError(f'Missing HUD adapter for {game}')
        for item in data['files']:
            path = manifest.parent / item['bucket'] / item['path']
            if not path.resolve().is_relative_to(manifest.parent.resolve()) or hashlib.sha256(path.read_bytes()).hexdigest() != item['sha256']:
                raise ValueError(f'Missing or modified payload for {game}')
    for file in (APP.parents[1] / 'adapters/unity/mono-pose').glob('TandemPose*.cs'):
        if (source / 'resources/mono-authoring' / file.name).read_bytes() != file.read_bytes():
            raise ValueError(f'Stale adapter: {file.name}')


def create_script(source, installer, version):
    directories = defaultdict(list)
    for file in sorted(source.rglob('*')):
        if file.is_symlink():
            raise ValueError("Packaged app must not contain symbolic links")
        if file.is_file():
            directories[file.parent.relative_to(source)].append(file)
    if not directories or not (source / 'Tandem.exe').is_file():
        raise ValueError("Run electron-builder --win dir first")

    registry = r'Software\Microsoft\Windows\CurrentVersion\Uninstall\Tandem'
    lines = [
        'Unicode true', 'Name "Tandem"', 'RequestExecutionLevel user',
        'SetCompressor /SOLID zlib', 'InstallDir "$LOCALAPPDATA\\Programs\\Tandem"',
        f'Icon "{nsis(ICON)}"', f'UninstallIcon "{nsis(ICON)}"',
        f'OutFile "{nsis(installer)}"', 'Page instfiles', 'UninstPage uninstConfirm', 'UninstPage instfiles',
        'Section "Tandem"', '  SetShellVarContext current',
    ]
    all_files = []
    used_directories = set()
    for directory, files in directories.items():
        target = '' if directory == Path('.') else '\\' + nsis('\\'.join(directory.parts))
        lines.append(f'  SetOutPath "$INSTDIR{target}"')
        for file in files:
            lines.append(f'  File "{nsis(file)}"')
            all_files.append(target + '\\' + nsis(file.name))
        for parent in (directory, *directory.parents):
            if parent != Path('.'):
                used_directories.add('\\' + nsis('\\'.join(parent.parts)))
    lines += [
        '  WriteUninstaller "$INSTDIR\\Uninstall.exe"',
        '  CreateShortcut "$SMPROGRAMS\\Tandem.lnk" "$INSTDIR\\Tandem.exe" "" "$INSTDIR\\resources\\tandem.ico" 0',
        f'  WriteRegStr HKCU "{registry}" "DisplayIcon" "$INSTDIR\\resources\\tandem.ico"',
        f'  WriteRegStr HKCU "{registry}" "DisplayName" "Tandem"',
        f'  WriteRegStr HKCU "{registry}" "DisplayVersion" "{version}"',
        f'  WriteRegStr HKCU "{registry}" "UninstallString" \'"$INSTDIR\\Uninstall.exe"\'',
        'SectionEnd',
        'Section "Uninstall"',
        '  SetShellVarContext current',
        f'  DeleteRegKey HKCU "{registry}"',
        '  Delete "$SMPROGRAMS\\Tandem.lnk"',
        '  Delete "$INSTDIR\\Uninstall.exe"',
    ]
    lines += [f'  Delete /REBOOTOK "$INSTDIR{file}"' for file in all_files]
    lines += [f'  RMDir "$INSTDIR{directory}"' for directory in sorted(used_directories, key=lambda p: (-len(p), p))]
    lines += ['  RMDir "$INSTDIR"', 'SectionEnd', '']
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--check-source', action='store_true')
    args = parser.parse_args()
    if args.check_source:
        for name in ['dist/main/main.cjs', 'dist/main/campaign.cjs', 'dist/preload/preload.cjs', 'renderer/index.html']:
            if not (APP / name).stat().st_size:
                raise ValueError(f'Empty artifact: {name}')
        with tempfile.TemporaryDirectory(prefix='tandem-verify-') as temp:
            try:
                validate_stage(Path(temp))
            except ValueError:
                return
        raise ValueError('Accepted a partial release')
    version = json.loads((APP / 'package.json').read_text(encoding='utf-8'))['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        parser.error('Invalid application version')
    output = (args.output or APP / 'release' / f'Tandem Setup {version}.exe').resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    source = APP / 'release' / 'win-unpacked'
    resources = source / 'resources'
    base = APP.parents[1]
    can = resources / 'packages/can-em-all/0.1.3/manifest.json'
    if can.is_file() and 'hud' not in json.loads(can.read_bytes()):
        with tempfile.TemporaryDirectory(prefix='tandem-hud-') as stage:
            subprocess.run([sys.executable, str(base / 'tools/build_canemall_adapter.py'),
                            '--source', os.environ.get('TANDEM_CAN_SOURCE', str(base / 'local/canemall-coop-v013-review')),
                            '--game', os.environ.get('TANDEM_CAN_GAME', str(base / 'local/coop-fixed-can/game')),
                            '--out', str(Path(stage) / 'CanEmAllCoop.dll'), '--stage-resources', str(resources)], check=True)
    validate_stage(source)
    with tempfile.TemporaryDirectory(prefix='tandem-nsis-') as temporary:
        script = Path(temporary) / 'Setup.nsi'
        script.write_text(create_script(source, output, version), encoding='utf-8')
        subprocess.run(['makensis', '-V2', str(script)], check=True)
    output.with_suffix('.exe.sha256').write_text(hashlib.sha256(output.read_bytes()).hexdigest() + '  ' + output.name + '\n', encoding='utf-8')


if __name__ == '__main__':
    main()
