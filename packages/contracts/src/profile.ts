import { z } from "zod";
import { GameSlugSchema, RelativePathSchema, RuntimeIdSchema, Sha256Schema, SupportLevelSchema } from "./ids.js";

const build = { exe: RelativePathSchema, sha256: Sha256Schema };

export const GameProfileSchema = z.strictObject({
  schema: z.literal("tandem.profile/1"),
  slug: GameSlugSchema,
  name: z.string().min(1),
  runtime: RuntimeIdSchema,
  engine: z.strictObject({ name: z.string(), version: z.string().optional() }),
  builds: z.array(z.discriminatedUnion("store", [
    z.strictObject({ store: z.literal("steam"), appId: z.string().min(1), buildId: z.string().min(1), ...build }),
    z.strictObject({ store: z.literal("manual"), ...build }),
  ])).min(1),
  level: SupportLevelSchema,
  tickHz: z.int().positive(),
  player: z.strictObject({
    locate: z.strictObject({ kind: z.enum(["class", "path", "hook"]), value: z.string() }),
    puppet: z.strictObject({ strategy: z.enum(["clone-local", "spawn-class", "marker"]), value: z.string() }),
  }),
  entities: z.array(z.strictObject({
    type: z.string(),
    owner: z.enum(["self", "host"]),
    fields: z.array(z.strictObject({
      name: z.string(),
      kind: z.enum(["transform", "vec3", "quat", "f32", "i32", "u16", "bool", "string", "bytes"]),
      channel: z.enum(["unreliable", "reliable-on-change"]),
    })),
  })),
  events: z.array(z.strictObject({
    name: z.string(),
    direction: z.enum(["client-to-host", "host-to-client"]),
    reliable: z.boolean(),
  })),
  hooks: RelativePathSchema.optional(),
  knownIssues: z.array(z.string()),
});
export type GameProfile = z.infer<typeof GameProfileSchema>;
