import { z } from "zod";
import { RelativePathSchema, RuntimeIdSchema, Sha256Schema, ViabilitySchema } from "./ids.js";

export const DetectionResultSchema = z.strictObject({
  gameDir: z.string().min(1),
  source: z.enum(["steam", "manual"]),
  steam: z.strictObject({ appId: z.string(), buildId: z.string(), name: z.string() }).optional(),
  engine: z.strictObject({ name: z.string(), family: z.string().nullable(), evidence: z.array(z.string()) }),
  engineVersion: z.string().optional(),
  mainExe: z.strictObject({
    relPath: RelativePathSchema,
    sha256: Sha256Schema,
    machine: z.enum(["x64", "x86", "arm64"]),
  }).optional(),
  signals: z.strictObject({
    steamApi: z.boolean(),
    eos: z.boolean(),
    anticheat: z.array(z.string()),
    packedSections: z.array(z.string()),
  }),
  suggestedRuntime: RuntimeIdSchema.nullable(),
  viability: ViabilitySchema,
  viabilityReason: z.string(),
});
export type DetectionResult = z.infer<typeof DetectionResultSchema>;
