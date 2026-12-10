import { z } from "zod";

export const GameSlugSchema = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export const RuntimeIdSchema = z.enum(["ue4ss", "bepinex-mono", "bepinex-il2cpp", "native", "creation"]);
export const SupportLevelSchema = z.enum(["L0", "L1", "L2", "L3", "L4", "L5", "L6"]);
export const ViabilitySchema = z.enum(["alta", "media", "baixa", "investigar", "nao-precisa", "fora"]);
export const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const RelativePathSchema = z.string().regex(/^(?![\\/])(?!.*[:\u0000])(?!.*(?:^|[\\/])\.\.(?:[\\/]|$)).+$/);

export type GameSlug = z.infer<typeof GameSlugSchema>;
export type RuntimeId = z.infer<typeof RuntimeIdSchema>;
export type SupportLevel = z.infer<typeof SupportLevelSchema>;
export type Viability = z.infer<typeof ViabilitySchema>;
export type Sha256 = z.infer<typeof Sha256Schema>;
export type RelativePath = z.infer<typeof RelativePathSchema>;
