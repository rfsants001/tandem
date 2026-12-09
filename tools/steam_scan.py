"""Tandem: inventory of installed games and their co-op modding outlook.

Finds every Steam library, reads each appmanifest, detects the engine of each install with
Co-op Anything's detector (upstream/coop-anything, MIT) and adds Tandem's own verdict.
Extra folders outside Steam can be passed with --game-dir.

    python3 tools/steam_scan.py                          # auto: Windows Steam via /mnt/c or C:\\
    python3 tools/steam_scan.py --steam "D:/Steam" --json docs/research/games-inventory.json
    python3 tools/steam_scan.py --game-dir "/mnt/d/Games/SomeGame"

Pure standard library. Output never contains user names or absolute paths, only game names,
app ids and engines, so it is safe to commit.
"""
import argparse
import json
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UPSTREAM_MCP = ROOT / "upstream" / "coop-anything" / "tools" / "mcp"
sys.path.insert(0, str(UPSTREAM_MCP))
try:
    import coop_mcp  # detect_engine(game_dir), game_identity(exe)
except Exception as exc:  # submodule missing
    coop_mcp = None
    _IMPORT_ERROR = exc

DEFAULT_STEAM = [
    "/mnt/c/Program Files (x86)/Steam",
    "C:/Program Files (x86)/Steam",
    os.path.expanduser("~/.steam/steam"),
    os.path.expanduser("~/.local/share/Steam"),
]

# Not games: tools and runtimes Steam installs as apps.
NON_GAMES = {"228980", "431960", "1070560", "1391110", "1628350", "1493710"}

# Tandem's knowledge about specific titles, keyed by Steam app id. Kept tiny on purpose:
# anything not here gets a verdict from the engine and the files alone.
KNOWN = {
    "582010": {"native_coop": True, "note": "Online co-op nativo."},
    "648800": {"native_coop": True, "note": "Co-op nativo; serve como laboratório Unity/BepInEx."},
    "924970": {"native_coop": True, "note": "Co-op nativo + Easy Anti-Cheat: fora de escopo."},
    "990080": {"native_coop": False, "note": "Single-player. Mods da comunidade existem (Wandrealm playable, HogWarp abandoned)."},
    "304430": {"native_coop": False, "note": "Single-player, Unity 5.0.4 com lógica fora do C# gerenciado (sem Assembly-CSharp): hook nativo + REA."},
    "629820": {"native_coop": False, "note": "Single-player, UE 4.25 sem packer: UE4SS + Dumper-7. Melhor candidato a PoC."},
    "72850": {"native_coop": False, "note": "Skyrim Together Reborn já existe (Path 1). Conferir edição (LE vs SE/AE)."},
}

ENGINE_SCORE = {  # how hard the mod framework path is, 3 = easiest
    "Unity (Mono)": 3, "Unity (Mono, legacy)": 3, "Unity": 3, "Unity (IL2CPP)": 2,
    "Unity (legacy, no Assembly-CSharp)": 1,
    "Unreal Engine 4 or 5": 2,
}


def parse_kv(text):
    """Flat key/value pairs from a Valve KeyValues file (first occurrence wins)."""
    out = {}
    for k, v in re.findall(r'^\s*"([^"]+)"\s+"([^"]*)"', text, re.M):
        out.setdefault(k.lower(), v)
    return out


def library_paths(vdf_text):
    """Library roots listed in libraryfolders.vdf (handles both old and new formats)."""
    paths = re.findall(r'"path"\s+"([^"]+)"', vdf_text)
    if not paths:  # old format: "1" "D:\\SteamLibrary"
        paths = re.findall(r'^\s*"\d+"\s+"([^"]+)"', vdf_text, re.M)
    return [p.replace("\\\\", "\\") for p in paths]


def to_local(path):
    """Map a Windows path to /mnt/<drive>/ when running inside WSL."""
    m = re.match(r"^([A-Za-z]):[\\/](.*)$", path)
    if m and Path("/mnt").is_dir() and os.name != "nt":
        return Path("/mnt", m.group(1).lower(), m.group(2).replace("\\", "/"))
    return Path(path)


def find_steam(explicit=None):
    for cand in ([explicit] if explicit else DEFAULT_STEAM):
        p = to_local(cand)
        if (p / "steamapps" / "libraryfolders.vdf").is_file():
            return p
    return None


def steam_games(steam_root):
    vdf = (steam_root / "steamapps" / "libraryfolders.vdf").read_text(encoding="utf-8", errors="replace")
    libs = [to_local(p) for p in library_paths(vdf)] or [steam_root]
    for lib in libs:
        apps = lib / "steamapps"
        for acf in sorted(apps.glob("appmanifest_*.acf")):
            kv = parse_kv(acf.read_text(encoding="utf-8", errors="replace"))
            if kv.get("appid") in NON_GAMES:
                continue
            yield {
                "source": "steam",
                "appid": kv.get("appid"),
                "name": kv.get("name"),
                "buildid": kv.get("buildid"),
                "dir": apps / "common" / kv.get("installdir", ""),
            }


def tandem_extras(game_dir, det):
    """Signals the upstream detector misses (found on real installs), merged into det."""
    signals = det.setdefault("other_signals", {})
    top = {p.name.lower(): p for p in game_dir.iterdir()}
    if "easyanticheat" in top or "battleye" in top:
        signals["anticheat_files"] = sorted(n for n in ("easyanticheat", "battleye") if n in top)
    if det.get("best_guess"):
        return
    # Unity before 2017.2 baked the player into the exe: no UnityPlayer.dll (INSIDE, Unity 5.0).
    for data in game_dir.glob("*_Data"):
        managed = data / "Managed"
        if (managed / "UnityEngine.dll").is_file():
            has_game_code = (managed / "Assembly-CSharp.dll").is_file()
            det["best_guess"] = {
                "engine": "Unity (Mono, legacy)" if has_game_code else "Unity (legacy, no Assembly-CSharp)",
                "family": "Unity",
                "evidence": [f"{data.name}/Managed/UnityEngine.dll"],
            }
            det["hooking_tools"] = ("BepInEx 5 + Harmony" if has_game_code else
                                    "game logic is not in managed code: native hooks + reverse engineering (REA)")
            return


def verdict(game, det):
    """Preliminary co-op modding verdict: (label, reason)."""
    known = KNOWN.get(game.get("appid") or "", {})
    engine = (det.get("best_guess") or {}).get("engine") if det else None
    signals = (det or {}).get("other_signals", {})
    if signals.get("anticheat_files"):
        return "fora", "Anticheat presente: nada de mod (regra do projeto)."
    if known.get("native_coop"):
        return "nao-precisa", known.get("note", "Já tem co-op nativo.")
    if not engine:
        return "investigar", "Engine desconhecida: começar por playbook/reverse-engineering.md."
    score = ENGINE_SCORE.get(engine, 1)
    label = {3: "alta", 2: "media", 1: "baixa"}[score]
    return label, known.get("note", f"{engine}: framework {det.get('hooking_tools')}.")


def scan(steam_root=None, extra_dirs=()):
    if coop_mcp is None:
        raise SystemExit(f"upstream detector not found ({_IMPORT_ERROR}); run: git submodule update --init")
    games = list(steam_games(steam_root)) if steam_root else []
    games += [{"source": "manual", "appid": None, "name": Path(d).name, "buildid": None, "dir": Path(d)}
              for d in extra_dirs]
    rows = []
    for g in games:
        det = coop_mcp.detect_engine(g["dir"]) if g["dir"].is_dir() else None
        if det is not None:
            tandem_extras(g["dir"], det)
        label, reason = verdict(g, det)
        best = (det or {}).get("best_guess") or {}
        rows.append({
            "name": g["name"],
            "source": g["source"],
            "appid": g["appid"],
            "buildid": g["buildid"],
            "installed": det is not None,
            "engine": best.get("engine", "unknown"),
            "engine_evidence": best.get("evidence", []),
            "mod_frameworks": (det or {}).get("hooking_tools"),
            "signals": sorted((det or {}).get("other_signals", {}).keys()),
            "viability": label,
            "reason": reason,
        })
    return rows


def to_markdown(rows):
    lines = ["| Jogo | App ID | Engine | Sinais | Viabilidade | Motivo |", "|---|---|---|---|---|---|"]
    for r in rows:
        lines.append(f"| {r['name']} | {r['appid'] or '-'} | {r['engine']} | {', '.join(r['signals']) or '-'} "
                     f"| **{r['viability']}** | {r['reason']} |")
    return "\n".join(lines)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--steam", help="Steam install folder (auto-detected otherwise)")
    ap.add_argument("--game-dir", action="append", default=[], help="extra game folder outside Steam")
    ap.add_argument("--json", help="write the inventory as JSON to this file")
    args = ap.parse_args(argv)
    steam = find_steam(args.steam)
    if not steam and not args.game_dir:
        raise SystemExit("Steam not found; pass --steam or --game-dir")
    rows = scan(steam, args.game_dir)
    if args.json:
        Path(args.json).write_text(json.dumps(rows, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(to_markdown(rows))


if __name__ == "__main__":
    main()
