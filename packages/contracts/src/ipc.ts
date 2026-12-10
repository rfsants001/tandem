import { z } from "zod";
import { DetectionResultSchema } from "./detection.js";
import { TandemErrorSchema } from "./errors.js";
import { RelativePathSchema } from "./ids.js";
import { PackageEditSchema, PackageFileSchema, PackageRequirementSchema } from "./package.js";
import { GameProfileSchema } from "./profile.js";
import { HostAddressSchema, PortSchema } from "./session.js";

const id = z.string().min(1);
const gameId = z.strictObject({ gameId: id });
const noArgs = z.tuple([]);

export const OkSchema = z.strictObject({ ok: z.literal(true) });
export const GameEntrySchema = z.strictObject({
  id,
  detection: DetectionResultSchema,
  profile: GameProfileSchema.nullable(),
});
export const InstallPlanSchema = z.strictObject({
  downloads: z.array(PackageRequirementSchema),
  writes: z.array(PackageFileSchema),
  edits: z.array(PackageEditSchema),
  backups: z.array(RelativePathSchema),
});
export const InstallProgressSchema = z.strictObject({
  gameId: id,
  phase: z.enum(["download", "backup", "write", "complete", "failed"]),
  completed: z.int().nonnegative(),
  total: z.int().nonnegative(),
  error: TandemErrorSchema.optional(),
});
export const RollbackReportSchema = z.strictObject({
  restored: z.array(RelativePathSchema),
  removed: z.array(RelativePathSchema),
  skipped: z.array(RelativePathSchema),
});
export const SessionHostSchema = z.strictObject({
  address: HostAddressSchema,
  port: PortSchema,
  playerName: z.string().min(1).optional(),
  pingMs: z.number().nonnegative().optional(),
});
export const SessionHostsSchema = z.strictObject({ gameId: id, hosts: z.array(SessionHostSchema) });

export const ipcRequests = {
  "library.list": { args: noArgs, result: z.array(GameEntrySchema) },
  "library.addFolder": { args: z.tuple([z.strictObject({ dir: z.string().min(1) })]), result: GameEntrySchema },
  "library.remove": { args: z.tuple([z.strictObject({ id })]), result: OkSchema },
  "install.plan": { args: z.tuple([gameId]), result: InstallPlanSchema },
  "install.apply": { args: z.tuple([gameId]), result: OkSchema },
  "install.rollback": { args: z.tuple([gameId]), result: RollbackReportSchema },
  "session.host": { args: z.tuple([gameId.extend({ playerName: z.string().min(1) })]), result: OkSchema },
  "session.discover": { args: z.tuple([gameId]), result: OkSchema },
  "session.join": { args: z.tuple([gameId.extend({ host: SessionHostSchema })]), result: OkSchema },
  "game.launch": { args: z.tuple([gameId]), result: OkSchema },
  "diag.copy": { args: noArgs, result: z.string() },
} as const;
export const ipcEvents = { "install.progress": InstallProgressSchema, "session.hosts": SessionHostsSchema } as const;

export type Ok = z.infer<typeof OkSchema>;
export type GameEntry = z.infer<typeof GameEntrySchema>;
export type InstallPlan = z.infer<typeof InstallPlanSchema>;
export type InstallProgress = z.infer<typeof InstallProgressSchema>;
export type RollbackReport = z.infer<typeof RollbackReportSchema>;
export type SessionHost = z.infer<typeof SessionHostSchema>;
export type SessionHosts = z.infer<typeof SessionHostsSchema>;
export type IpcChannel = keyof typeof ipcRequests;
export type IpcArgs<Channel extends IpcChannel> = z.infer<(typeof ipcRequests)[Channel]["args"]>;
export type IpcResult<Channel extends IpcChannel> = z.infer<(typeof ipcRequests)[Channel]["result"]>;
export type IpcEvent<Channel extends keyof typeof ipcEvents> = z.infer<(typeof ipcEvents)[Channel]>;
