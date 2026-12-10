import { z } from "zod";
import { GameSlugSchema, RelativePathSchema, Sha256Schema } from "./ids.js";
import { PackageEditSchema } from "./package.js";

export const InstallManifestSchema = z.strictObject({
  schema: z.literal("tandem.install/1"),
  slug: GameSlugSchema,
  packageVersion: z.string().min(1),
  installedAt: z.iso.datetime({ offset: true }),
  gameBuildSha256: Sha256Schema,
  written: z.array(z.strictObject({
    path: RelativePathSchema,
    sha256: Sha256Schema,
    backup: RelativePathSchema.optional(),
  })),
  edits: z.array(PackageEditSchema),
  created: z.array(RelativePathSchema),
});
export type InstallManifest = z.infer<typeof InstallManifestSchema>;
