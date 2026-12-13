import { readdir, open } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { DetectionResult, RuntimeId } from "@tandem/contracts";

type Inventory = {
  byName: Map<string, string>;
  byPath: Map<string, string>;
  directories: Map<string, string>;
};
type Match = DetectionResult["engine"] & { runtime: RuntimeId | null };
type Signature = {
  name: string;
  family: string | null;
  runtime: RuntimeId | null;
  evidence: (inventory: Inventory) => string[] | Promise<string[]>;
};

async function inventory(root: string): Promise<Inventory> {
  const result: Inventory = { byName: new Map(), byPath: new Map(), directories: new Map() };
  const pending = [{ path: "", depth: 0 }];
  let visited = 0;
  for (let index = 0; index < pending.length && visited < 60_000; index++) {
    const current = pending[index]!;
    const entries = await readdir(join(root, current.path), { withFileTypes: true });
    entries.sort((left, right) => left.name.localeCompare(right.name, "en"));
    for (const entry of entries) {
      if (++visited > 60_000) break;
      const path = current.path ? `${current.path}/${entry.name}` : entry.name;
      const name = entry.name.toLowerCase();
      if (entry.isDirectory()) {
        if (!result.directories.has(name)) result.directories.set(name, path);
        if (current.depth < 4) pending.push({ path, depth: current.depth + 1 });
      } else if (entry.isFile()) {
        if (!result.byName.has(name)) result.byName.set(name, path);
        result.byPath.set(path.toLowerCase(), path);
      }
    }
  }
  return result;
}

function matches(entries: Map<string, string>, names: string[]) {
  return names.flatMap((name) => entries.get(name) ?? []);
}

function extensions({ byName }: Inventory, suffixes: string[], minimum = 1) {
  const found = [...byName].filter(([name]) => suffixes.some((suffix) => name.endsWith(suffix)));
  return found.length >= minimum ? found.slice(0, 8).map(([, path]) => path) : [];
}

async function magic(root: string, paths: string[], bytes: number[]) {
  const expected = Buffer.from(bytes);
  for (const path of paths) {
    const handle = await open(join(root, path), "r").catch(() => undefined);
    if (!handle) continue;
    try {
      const header = Buffer.alloc(expected.length);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      if (bytesRead === header.length && header.equals(expected)) return [path];
    } finally {
      await handle.close();
    }
  }
  return [];
}

function identifyLegacyUnity(files: Inventory, managedCode: boolean) {
  if (files.byName.has("unityplayer.dll")) return [];
  for (const [key, path] of files.byPath) {
    if (!/^[^/]+_data\/managed\/unityengine\.dll$/.test(key)) continue;
    const managed = files.byPath.get(key.replace(/unityengine\.dll$/, "assembly-csharp.dll"));
    if (Boolean(managed) === managedCode) return managed ? [path, managed] : [path];
  }
  return [];
}

function signatures(root: string): Signature[] {
  const marker = (name: string, family: string | null, ...names: string[]): Signature => ({
    name, family, runtime: "native", evidence: ({ byName }) => matches(byName, names),
  });
  const archive = (name: string, family: string | null, ...suffixes: string[]): Signature => ({
    name, family, runtime: "native", evidence: (files) => extensions(files, suffixes),
  });
  return [
    marker("Unreal Engine 1 or 2", "Unreal Engine 1", "core.u", "engine.u"),
    {
      name: "Unreal Engine 3", family: "Unreal Engine 3", runtime: "native",
      evidence: (files) => {
        const directories = matches(files.directories, ["cookedpc", "cookedpcconsole"]);
        return directories.length ? directories : extensions(files, [".upk", ".xxx"], 3);
      },
    },
    {
      name: "Unreal Engine 4 or 5", family: "Unreal Engine 4/5", runtime: "ue4ss",
      evidence: (files) => files.directories.has("paks") || extensions(files, [".utoc"]).length
        ? extensions(files, [".utoc", ".ucas", ".pak"])
        : extensions(files, [".uproject"]),
    },
    {
      name: "Unity (IL2CPP)", family: "Unity", runtime: "bepinex-il2cpp",
      evidence: ({ byName }) => byName.has("gameassembly.dll")
        ? matches(byName, ["unityplayer.dll", "gameassembly.dll"]) : [],
    },
    {
      name: "Unity (Mono, legacy)", family: "Unity", runtime: "bepinex-mono",
      evidence: (files) => identifyLegacyUnity(files, true),
    },
    {
      name: "Unity (Mono)", family: "Unity", runtime: "bepinex-mono",
      evidence: ({ byName }) => byName.has("assembly-csharp.dll") ? matches(byName, ["unityplayer.dll", "assembly-csharp.dll"]) : [],
    },
    {
      name: "Unity (legacy, no Assembly-CSharp)", family: "Unity", runtime: "native",
      evidence: (files) => identifyLegacyUnity(files, false),
    },
    { ...marker("Unity", "Unity", "unityplayer.dll"), runtime: null },
    {
      name: "Source", family: "Source / GoldSrc", runtime: "native",
      evidence: (files) => {
        const vpk = extensions(files, [".vpk"]);
        const markerFiles = matches(files.byName, ["gameinfo.txt", "engine.dll"]);
        return vpk.length && markerFiles.length ? [...markerFiles, ...vpk] : [];
      },
    },
    {
      name: "GoldSrc", family: "Source / GoldSrc", runtime: "native",
      evidence: (files) => matches(files.byName, ["hw.dll", "sw.dll"]).length ? extensions(files, [".wad"]) : [],
    },
    {
      name: "Gamebryo / Creation Engine", family: "Creation Engine / Gamebryo", runtime: "creation",
      evidence: (files) => {
        const plugins = extensions(files, [".esm"]);
        const archives = extensions(files, [".bsa", ".ba2"]);
        return plugins.length && archives.length ? [...plugins, ...archives] : [];
      },
    },
    marker("X-Ray", "X-Ray", "xrengine.exe", "xrcore.dll"),
    marker("CryEngine", "CryEngine", "crysystem.dll", "cryaction.dll", "crygame.dll"),
    {
      name: "ScrapEngine", family: "ScrapEngine", runtime: "native",
      evidence: (files) => magic(root, extensions(files, [".packed"]), [0x42, 0x46, 0x50, 0x4b]),
    },
    {
      name: "RenderWare", family: "RenderWare", runtime: "native",
      evidence: (files) => magic(root, extensions(files, [".txd"]), [0x16, 0, 0, 0]),
    },
    {
      name: "Volition archive format", family: null, runtime: null,
      evidence: (files) => magic(root, extensions(files, [".vpp_pc"]), [0xce, 0x0a, 0x89, 0x51]),
    },
    marker("RE Engine", "RE Engine", "re_chunk_000.pak"),
    {
      name: "Genome", family: "Genome", runtime: "native",
      evidence: ({ byName }) => byName.has("sharedbase.dll") && byName.has("engine.dll")
        ? matches(byName, ["sharedbase.dll", "engine.dll", "game.dll", "script.dll", "projects_compiled.pak"]) : [],
    },
    archive("id Tech 4", "id Tech", ".pk4"),
    archive("id Tech 3 or derived", "id Tech", ".pk3"),
    {
      name: "id Tech 1 or derived", family: "id Tech", runtime: "native",
      evidence: (files) => magic(root, extensions(files, [".wad"]), [0x49, 0x57, 0x41, 0x44]),
    },
    archive("Build engine", null, ".grp"),
    {
      name: "REDengine 4", family: null, runtime: "native",
      evidence: (files) => files.directories.has("archive") ? extensions(files, [".archive"]) : [],
    },
    archive("LithTech", null, ".rez"),
    {
      name: "Godot", family: "Godot", runtime: "native",
      evidence: (files) => matches(files.byName, ["project.godot"]).length ? matches(files.byName, ["project.godot"])
        : magic(root, extensions(files, [".pck"]), [0x47, 0x44, 0x50, 0x43]),
    },
    {
      name: "GameMaker", family: "GameMaker", runtime: "native",
      evidence: (files) => [...matches(files.byName, ["data.win"]), ...extensions(files, [".yyp"])],
    },
    marker("RPG Maker MZ", "RPG Maker", "rmmz_core.js"),
    marker("RPG Maker MV", "RPG Maker", "rpg_core.js"),
    {
      name: "RPG Maker", family: "RPG Maker", runtime: "native",
      evidence: (files) => [
        ...extensions(files, [".rgss3a", ".rgss2a", ".rgssad"]),
      ],
    },
    marker("XNA / FNA / MonoGame", null, "fna.dll", "monogame.framework.dll", "microsoft.xna.framework.dll"),
    {
      name: "Java (JVM)", family: "Java", runtime: "native",
      evidence: (files) => files.directories.has("jre") || files.directories.has("jdk")
        || files.byName.has("java.exe") || files.byName.has("javaw.exe") ? extensions(files, [".jar"]) : [],
    },
    {
      name: "Santa Monica Studio Kinetica", family: "Kinetica", runtime: "native",
      evidence: (files) => files.byName.has("libscegnm.dll") && extensions(files, [".dcb"]).length
        && extensions(files, [".wad"]).length ? matches(files.byName, ["libscegnm.dll"]) : [],
    },
  ];
}

async function identifyEngine(root: string, files: Inventory): Promise<Match> {
  for (const { name, family, runtime, evidence } of signatures(root)) {
    const paths = await evidence(files);
    if (paths.length) return { name, family, runtime, evidence: paths };
  }
  return { name: "Unknown", family: null, runtime: null, evidence: [] };
}

type DetectionSource = { source: "manual" } | { source: "steam"; steam: NonNullable<DetectionResult["steam"]> };

function preliminaryViability(runtime: RuntimeId | null, anticheat: string[]): Pick<DetectionResult, "viability" | "viabilityReason"> {
  if (anticheat.length) return { viability: "fora", viabilityReason: "Anticheat detectado. A instalação está bloqueada." };
  switch (runtime) {
    case "bepinex-mono":
      return { viability: "alta", viabilityReason: "Assembly gerenciado detectado. É necessário um perfil compatível." };
    case "ue4ss":
    case "bepinex-il2cpp":
      return { viability: "media", viabilityReason: "Há um runtime candidato. É necessário um perfil compatível." };
    case "native":
      return { viability: "baixa", viabilityReason: "A engine exige investigação para integração nativa." };
    default:
      return { viability: "investigar", viabilityReason: "Não há evidência suficiente de um runtime compatível." };
  }
}

export async function detectEngine(gameDir: string, source: DetectionSource = { source: "manual" }): Promise<DetectionResult> {
  const root = resolve(gameDir);
  const files = await inventory(root);
  const { runtime, ...engine } = await identifyEngine(root, files);
  const anticheat = [
    ...matches(files.directories, ["easyanticheat", "battleye"]),
    ...matches(files.byName, ["easyanticheat.exe", "easyanticheat_x64.dll", "beclient_x64.dll"]),
  ];
  return {
    gameDir: root,
    ...source,
    engine,
    signals: {
      steamApi: matches(files.byName, ["steam_api.dll", "steam_api64.dll"]).length > 0,
      eos: matches(files.byName, ["eossdk-win64-shipping.dll", "eossdk-win32-shipping.dll"]).length > 0,
      anticheat,
      packedSections: [],
    },
    suggestedRuntime: anticheat.length ? null : runtime,
    ...preliminaryViability(runtime, anticheat),
  };
}

export { readPeIdentity } from "./pe-identity.js";
export type { PeIdentity } from "./pe-identity.js";
