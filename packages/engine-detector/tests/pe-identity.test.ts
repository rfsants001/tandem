import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readPeIdentity } from "../src/index.js";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "tandem-pe-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function syntheticPe(machine: number, pe32 = false) {
  const data = Buffer.alloc(1024);
  const pe = 0x80;
  const optional = pe + 24;
  const optionalSize = pe32 ? 224 : 240;
  const table = optional + optionalSize;

  data.write("MZ");
  data.writeUInt32LE(pe, 0x3c);
  data.writeUInt32LE(0x00004550, pe);
  data.writeUInt16LE(machine, pe + 4);
  data.writeUInt16LE(2, pe + 6);
  data.writeUInt16LE(optionalSize, pe + 20);
  data.writeUInt16LE(pe32 ? 0x10b : 0x20b, optional);
  const directories = pe32 ? 96 : 112;
  data.writeUInt32LE(16, optional + directories - 4);
  data.writeUInt32LE(0x2000, optional + directories + 16);
  data.write(".rsrc", table);
  data.writeUInt32LE(0x2000, table + 12);
  data.writeUInt32LE(256, table + 16);
  data.writeUInt32LE(512, table + 20);
  data.write("UPX0", table + 40);

  const start = 512;
  data.writeUInt16LE(144, start);
  data.writeUInt16LE(52, start + 2);
  data.write("VS_VERSION_INFO\0", start + 6, "utf16le");
  const fixed = start + 40;
  data.writeUInt32LE(0xfeef04bd, fixed);
  data.writeUInt32LE(0x00010002, fixed + 8);
  data.writeUInt32LE(0x00030004, fixed + 12);
  data.writeUInt32LE(0x00050006, fixed + 16);
  data.writeUInt32LE(0x00070008, fixed + 20);
  const label = start + 92;
  data.writeUInt16LE(52, label);
  data.writeUInt16LE(10, label + 2);
  data.writeUInt16LE(1, label + 4);
  data.write("ProductName\0", label + 6, "utf16le");
  data.write("Synthetic\0", label + 32, "utf16le");
  return data;
}

async function identity(bytes: Buffer) {
  const exe = join(root, "synthetic.exe");
  await writeFile(exe, bytes);
  return readPeIdentity(exe);
}

it.each([
  [0x014c, "x86", true],
  [0x8664, "x64", false],
  [0xaa64, "arm64", false],
] as const)("reads a synthetic PE for machine %i", async (code, machine, pe32) => {
  const bytes = syntheticPe(code, pe32);
  expect(await identity(bytes)).toEqual({
    sha256: createHash("sha256").update(bytes).digest("hex"),
    machine,
    sections: [".rsrc", "UPX0"],
    packedSections: ["UPX0"],
    fileVersion: "1.2.3.4",
    productVersion: "5.6.7.8",
    strings: { ProductName: "Synthetic" },
  });
});

it("still returns the hash for a non-PE or a truncated PE", async () => {
  for (const bytes of [Buffer.from("MZ"), syntheticPe(0x8664).subarray(0, 150)]) {
    expect(await identity(bytes)).toEqual({
      sha256: createHash("sha256").update(bytes).digest("hex"),
      sections: [],
      packedSections: [],
    });
  }
});

it("keeps section metadata when the version resource is malformed", async () => {
  const bytes = syntheticPe(0x8664);
  bytes.writeUInt16LE(0xffff, 512);
  expect(await identity(bytes)).toMatchObject({ machine: "x64", packedSections: ["UPX0"] });
  expect(await identity(bytes)).not.toHaveProperty("fileVersion");
});
