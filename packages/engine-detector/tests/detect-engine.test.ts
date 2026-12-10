import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { DetectionResultSchema } from "@tandem/contracts";
import { detectEngine } from "../src/index.js";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "tandem-engine-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function fixture(paths: readonly string[]) {
  for (const path of paths) {
    const destination = join(root, path);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, "");
  }
}

it.each([
  { paths: ["Content/Paks/archive.pak"], name: "Unreal Engine 4 or 5", runtime: "ue4ss", viability: "media" },
  { paths: ["UnityPlayer.dll", "Game_Data/Managed/Assembly-CSharp.dll"], name: "Unity (Mono)", runtime: "bepinex-mono", viability: "alta" },
  { paths: ["UnityPlayer.dll", "GameAssembly.dll"], name: "Unity (IL2CPP)", runtime: "bepinex-il2cpp", viability: "media" },
  { paths: ["Game_Data/Managed/UnityEngine.dll", "Game_Data/Managed/Assembly-CSharp.dll"], name: "Unity (Mono, legacy)", runtime: "bepinex-mono", viability: "alta" },
  { paths: ["Data/base.esm", "Data/content.bsa"], name: "Gamebryo / Creation Engine", runtime: "creation", viability: "investigar" },
  { paths: ["Content/gameinfo.txt", "Content/content.vpk"], name: "Source", runtime: "native", viability: "baixa" },
  { paths: ["data.win"], name: "GameMaker", runtime: "native", viability: "baixa" },
  { paths: ["Content/stray.upk", "readme.txt"], name: "Unknown", runtime: null, viability: "investigar" },
])("detects $name from a synthetic fixture", async ({ paths, name, runtime, viability }) => {
  await fixture(paths);
  const result = DetectionResultSchema.parse(await detectEngine(root));
  expect(result.engine.name).toBe(name);
  expect(result.suggestedRuntime).toBe(runtime);
  expect(result.viability).toBe(viability);
  expect(result.engine.evidence.every((path) => paths.includes(path))).toBe(true);
});

it("blocks an engine match when an anticheat directory exists", async () => {
  await fixture(["GameAssembly.dll", "EasyAntiCheat/README.txt", "steam_api64.dll", "EOSSDK-Win64-Shipping.dll"]);
  const result = await detectEngine(root);
  expect(result.engine.name).toBe("Unity (IL2CPP)");
  expect(result.viability).toBe("fora");
  expect(result.suggestedRuntime).toBeNull();
  expect(result.signals).toMatchObject({ steamApi: true, eos: true, anticheat: ["EasyAntiCheat"] });
});

it("checks actual archive magic when an extension alone is ambiguous", async () => {
  await writeFile(join(root, "wrong.pck"), "invalid");
  expect((await detectEngine(root)).engine.name).toBe("Unknown");
  await writeFile(join(root, "right.pck"), "GDPC");
  expect((await detectEngine(root)).engine.evidence).toEqual(["right.pck"]);
});
