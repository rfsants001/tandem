import { describe, expect, it } from "vitest";
import { z } from "zod";
import * as contracts from "../src/index.js";

const sha256 = "a".repeat(64);
const detection = {
  gameDir: "C:/Fixtures/game",
  source: "manual",
  engine: { name: "Synthetic Engine", family: null, evidence: [] },
  signals: { steamApi: false, eos: false, anticheat: [], packedSections: [] },
  suggestedRuntime: "native",
  viability: "baixa",
  viabilityReason: "Motor fictício",
};
const profile = {
  schema: "tandem.profile/1",
  slug: "example",
  name: "Synthetic Game",
  runtime: "native",
  engine: { name: "Synthetic Engine" },
  builds: [{ store: "manual", exe: "game.exe", sha256 }],
  level: "L2",
  tickHz: 30,
  player: { locate: { kind: "hook", value: "findPlayer" }, puppet: { strategy: "marker", value: "player" } },
  entities: [{ type: "player", owner: "self", fields: [{ name: "position", kind: "vec3", channel: "unreliable" }] }],
  events: [{ name: "join", direction: "host-to-client", reliable: true }],
  knownIssues: [],
};
const requirement = { id: "loader", version: "1", url: "https://example.test/loader", sha256, installTo: "{exeDir}" };
const file = { src: "tandem.dll", dst: "{exeDir}/Mods/tandem.dll", sha256 };
const edit = { file: "{exeDir}/Mods/settings.ini", op: "ini-set", section: "Mod", key: "enabled", value: "true" };
const pack = {
  schema: "tandem.package/1", slug: "example", version: "1", runtime: "native", protocol: 1,
  requires: [requirement], files: [file], edits: [edit], sessionConfigPath: "{exeDir}/session.json",
  logPath: "{exeDir}/tandem.log", smokeTest: { logContains: "[tandem] L1 OK", timeoutSec: 90 },
};
const session = { schema: "tandem.session/1", role: "host", hostAddress: null, port: 27960, playerName: "Player", logLevel: "info", tickHz: 30 };
const manifest = {
  schema: "tandem.install/1", slug: "example", packageVersion: "1", installedAt: "2026-12-10T15:00:00Z",
  gameBuildSha256: sha256, written: [{ path: file.dst, sha256 }], edits: [edit], created: ["{exeDir}/Mods/"],
};
const error = { code: "BUILD_MISMATCH", message: "Build incompatível.", action: "Verifique a integridade do jogo." };
const entry = { id: "fixture-1", detection, profile: null };
const plan = { downloads: [requirement], writes: [file], edits: [edit], backups: [file.dst] };
const progress = { gameId: entry.id, phase: "complete", completed: 1, total: 1 };
const rollback = { restored: [file.dst], removed: [], skipped: [] };
const host = { address: "192.0.2.12", port: 27960 };
const hosts = { gameId: entry.id, hosts: [host] };
const ok = { ok: true };

const cases = {
  GameSlugSchema: ["synthetic-game", "../game"],
  RuntimeIdSchema: ["native", "custom"],
  SupportLevelSchema: ["L2", "L7"],
  ViabilitySchema: ["investigar", "unknown"],
  Sha256Schema: [sha256, sha256.toUpperCase()],
  RelativePathSchema: ["{exeDir}/Mods/file.dll", "{exeDir}/../file.dll"],
  DetectionResultSchema: [detection, { ...detection, viability: "unknown" }],
  GameProfileSchema: [profile, { ...profile, builds: [] }],
  PackageRequirementSchema: [requirement, { ...requirement, url: "http://example.test/loader" }],
  PackageFileSchema: [file, { ...file, dst: "C:/outside.dll" }],
  PackageEditSchema: [edit, { ...edit, op: "unknown" }],
  ModPackageSchema: [pack, { ...pack, protocol: 0 }],
  PortSchema: [27960, 65536],
  HostAddressSchema: [host.address, "https://example.test"],
  SessionConfigSchema: [session, { ...session, role: "client" }],
  InstallManifestSchema: [manifest, { ...manifest, created: ["/outside"] }],
  TandemErrorCodeSchema: [error.code, "UNKNOWN"],
  TandemErrorSchema: [error, { ...error, action: "" }],
  OkSchema: [ok, { ok: false }],
  GameEntrySchema: [entry, { ...entry, id: "" }],
  InstallPlanSchema: [plan, { ...plan, backups: ["../file"] }],
  InstallProgressSchema: [progress, { ...progress, completed: -1 }],
  RollbackReportSchema: [rollback, { ...rollback, skipped: [42] }],
  SessionHostSchema: [host, { ...host, port: 0 }],
  SessionHostsSchema: [hosts, { ...hosts, hosts: [null] }],
} satisfies Record<Extract<keyof typeof contracts, `${string}Schema`>, [unknown, unknown]>;

describe("contracts", () => {
  it.each(Object.entries(cases))("%s accepts valid data and rejects invalid data", (name, [valid, invalid]) => {
    const schema = contracts[name as keyof typeof cases];
    expect(schema.safeParse(valid).success).toBe(true);
    expect(schema.safeParse(invalid).success).toBe(false);
    expect(z.toJSONSchema(schema)).toHaveProperty("$schema");
  });

  it("rejects traversal and absolute paths with Windows separators", () => {
    for (const path of ["{gameDir}\\..\\file.dll", "\\\\server\\share\\file.dll", "D:relative.dll"]) {
      expect(contracts.RelativePathSchema.safeParse(path).success).toBe(false);
    }
  });

  it("accepts manual connection via IPv6 and requires a host address for clients", () => {
    expect(contracts.SessionConfigSchema.safeParse({ ...session, role: "client", hostAddress: "2001:db8::1" }).success).toBe(true);
  });
});

const gameArg = [{ gameId: entry.id }];
const requests = {
  "library.list": [[], [entry]],
  "library.addFolder": [[{ dir: detection.gameDir }], entry],
  "library.remove": [[{ id: entry.id }], ok],
  "install.plan": [gameArg, plan],
  "install.apply": [gameArg, ok],
  "install.rollback": [gameArg, rollback],
  "session.host": [[{ ...gameArg[0], playerName: "Player" }], ok],
  "session.discover": [gameArg, ok],
  "session.join": [[{ ...gameArg[0], host }], ok],
  "game.launch": [gameArg, ok],
  "diag.copy": [[], "Diagnóstico sanitizado"],
} satisfies Record<contracts.IpcChannel, [unknown, unknown]>;

describe("IPC", () => {
  it.each(Object.entries(requests))("%s validates both sides of the request", (name, [args, result]) => {
    const schemas = contracts.ipcRequests[name as contracts.IpcChannel];
    expect(schemas.args.safeParse(args).success).toBe(true);
    expect(schemas.args.safeParse([null]).success).toBe(false);
    expect(schemas.result.safeParse(result).success).toBe(true);
    expect(schemas.result.safeParse(null).success).toBe(false);
  });

  it("validates event payloads", () => {
    expect(contracts.ipcEvents["install.progress"].safeParse(progress).success).toBe(true);
    expect(contracts.ipcEvents["install.progress"].safeParse({ ...progress, phase: "unknown" }).success).toBe(false);
    expect(contracts.ipcEvents["session.hosts"].safeParse(hosts).success).toBe(true);
    expect(contracts.ipcEvents["session.hosts"].safeParse({ ...hosts, hosts: ["invalid"] }).success).toBe(false);
  });
});
