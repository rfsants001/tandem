"""Build the local Windows NSIS installer from an Electron Builder --dir output."""

import argparse
import json
import re
import subprocess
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
    args = parser.parse_args()
    version = json.loads((APP / 'package.json').read_text(encoding='utf-8'))['version']
    if not re.fullmatch(r'\d+\.\d+\.\d+', version):
        parser.error('Invalid application version')
    output = (args.output or APP / 'release' / f'Tandem Setup {version}.exe').resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    source = APP / 'release' / 'win-unpacked'
    with tempfile.TemporaryDirectory(prefix='tandem-nsis-') as temporary:
        script = Path(temporary) / 'Setup.nsi'
        script.write_text(create_script(source, output, version), encoding='utf-8')
        subprocess.run(['makensis', '-V2', str(script)], check=True)


if __name__ == '__main__':
    main()
