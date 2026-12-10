import { z } from "zod";
import { GameSlugSchema, RelativePathSchema, RuntimeIdSchema, Sha256Schema } from "./ids.js";

export const PackageRequirementSchema = z.strictObject({
  id: z.string().min(1),
  version: z.string().min(1),
  url: z.url({ protocol: /^https$/ }),
  sha256: Sha256Schema,
  installTo: RelativePathSchema,
});
export const PackageFileSchema = z.strictObject({
  src: RelativePathSchema,
  dst: RelativePathSchema,
  sha256: Sha256Schema,
});
export const PackageEditSchema = z.discriminatedUnion("op", [
  z.strictObject({ file: RelativePathSchema, op: z.literal("ensure-line"), line: z.string(), before: z.string().optional() }),
  z.strictObject({ file: RelativePathSchema, op: z.literal("remove-line"), line: z.string() }),
  z.strictObject({ file: RelativePathSchema, op: z.literal("ini-set"), section: z.string(), key: z.string(), value: z.string() }),
]);
export const ModPackageSchema = z.strictObject({
  schema: z.literal("tandem.package/1"),
  slug: GameSlugSchema,
  version: z.string().min(1),
  runtime: RuntimeIdSchema,
  protocol: z.int().positive(),
  requires: z.array(PackageRequirementSchema),
  files: z.array(PackageFileSchema),
  edits: z.array(PackageEditSchema),
  sessionConfigPath: RelativePathSchema,
  logPath: RelativePathSchema,
  smokeTest: z.strictObject({ logContains: z.string().min(1), timeoutSec: z.int().positive() }),
});

export type PackageRequirement = z.infer<typeof PackageRequirementSchema>;
export type PackageFile = z.infer<typeof PackageFileSchema>;
export type PackageEdit = z.infer<typeof PackageEditSchema>;
export type ModPackage = z.infer<typeof ModPackageSchema>;
