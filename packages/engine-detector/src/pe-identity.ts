import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

const machines = new Map<number, "x86" | "x64" | "arm64">([
  [0x014c, "x86"],
  [0x8664, "x64"],
  [0xaa64, "arm64"],
]);
const packedNames = new Set([".bind", "upx0", "upx1", ".vmp0", ".themida", ".enigma1"]);
const versionKey = Buffer.from("VS_VERSION_INFO\0", "utf16le");
const versionStrings = ["CompanyName", "ProductName", "FileVersion", "ProductVersion", "OriginalFilename"] as const;

export interface PeIdentity {
  sha256: string;
  machine?: "x86" | "x64" | "arm64";
  sections: string[];
  packedSections: string[];
  fileVersion?: string;
  productVersion?: string;
  strings?: Partial<Record<(typeof versionStrings)[number], string>>;
}

function aligned(offset: number) {
  return Math.ceil(offset / 4) * 4;
}

function quadVersion(data: Buffer, offset: number) {
  const majorMinor = data.readUInt32LE(offset);
  const buildRevision = data.readUInt32LE(offset + 4);
  return [majorMinor >>> 16, majorMinor & 0xffff, buildRevision >>> 16, buildRevision & 0xffff].join(".");
}

function parseVersion(data: Buffer): Pick<PeIdentity, "fileVersion" | "productVersion" | "strings"> {
  const key = data.indexOf(versionKey);
  const start = key - 6;
  if (start < 0) return {};
  const end = start + data.readUInt16LE(start);
  const fixed = aligned(key + versionKey.length);
  if (fixed > end || end > data.length) return {};

  const result: Pick<PeIdentity, "fileVersion" | "productVersion" | "strings"> = {};
  if (data.readUInt16LE(start + 2) >= 52 && fixed + 52 <= end && data.readUInt32LE(fixed) === 0xfeef04bd) {
    result.fileVersion = quadVersion(data, fixed + 8);
    result.productVersion = quadVersion(data, fixed + 16);
  }

  const strings: NonNullable<PeIdentity["strings"]> = {};
  const block = data.subarray(0, end);
  for (const name of versionStrings) {
    const needle = Buffer.from(name + "\0", "utf16le");
    const at = block.indexOf(needle, fixed);
    if (at < fixed + 6 || at % 2 !== 0) continue;
    const valueStart = aligned(at + needle.length);
    const size = block.readUInt16LE(at - 4) * 2;
    const childEnd = at - 6 + block.readUInt16LE(at - 6);
    if (block.readUInt16LE(at - 2) !== 1 || valueStart + size > childEnd || childEnd > end) continue;
    const value = block.toString("utf16le", valueStart, valueStart + size).replace(/\0+$/, "").trim();
    if (value) strings[name] = value;
  }
  if (Object.keys(strings).length) result.strings = strings;
  return result;
}

export async function readPeIdentity(exe: string): Promise<PeIdentity> {
  const data = await readFile(exe);
  const result: PeIdentity = {
    sha256: createHash("sha256").update(data).digest("hex"),
    sections: [],
    packedSections: [],
  };
  if (data.length < 64 || data.toString("ascii", 0, 2) !== "MZ") return result;

  const pe = data.readUInt32LE(0x3c);
  if (pe < 64 || pe + 24 > data.length || data.readUInt32LE(pe) !== 0x00004550) return result;

  const machine = machines.get(data.readUInt16LE(pe + 4));
  if (machine) result.machine = machine;
  const count = data.readUInt16LE(pe + 6);
  const optionalSize = data.readUInt16LE(pe + 20);
  const optional = pe + 24;
  const table = optional + optionalSize;
  if (table + count * 40 > data.length) return result;

  let resourceRva = 0;
  if (optionalSize >= 2) {
    const format = data.readUInt16LE(optional);
    const directoryStart = format === 0x10b ? 96 : format === 0x20b ? 112 : 0;
    if (directoryStart && optionalSize >= directoryStart + 24 && data.readUInt32LE(optional + directoryStart - 4) > 2) {
      resourceRva = data.readUInt32LE(optional + directoryStart + 16);
    }
  }

  let resource: Buffer | undefined;
  for (let index = 0; index < count; index++) {
    const offset = table + index * 40;
    const name = data.toString("latin1", offset, offset + 8).replace(/\0+$/, "");
    result.sections.push(name);
    if (packedNames.has(name.toLowerCase())) result.packedSections.push(name);

    const virtualAddress = data.readUInt32LE(offset + 12);
    const rawSize = data.readUInt32LE(offset + 16);
    const rawOffset = data.readUInt32LE(offset + 20);
    const containsResources = resourceRva && resourceRva >= virtualAddress && resourceRva - virtualAddress < rawSize;
    if ((containsResources || (!resourceRva && name === ".rsrc")) && rawOffset + rawSize <= data.length) {
      resource = data.subarray(rawOffset, rawOffset + rawSize);
    }
  }

  return resource ? { ...result, ...parseVersion(resource) } : result;
}
