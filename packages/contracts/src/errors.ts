import { z } from "zod";

export const TandemErrorCodeSchema = z.enum([
  "GAME_NOT_FOUND", "ENGINE_UNKNOWN", "ANTICHEAT_BLOCKED", "PROFILE_NOT_FOUND",
  "BUILD_MISMATCH", "DOWNLOAD_FAILED", "HASH_MISMATCH", "BACKUP_FAILED",
  "WRITE_DENIED", "ROLLBACK_PARTIAL", "SESSION_REJECTED", "NETWORK_BLOCKED",
]);
export const TandemErrorSchema = z.strictObject({
  code: TandemErrorCodeSchema,
  message: z.string().min(1),
  action: z.string().min(1),
});

export type TandemErrorCode = z.infer<typeof TandemErrorCodeSchema>;
export type TandemError = z.infer<typeof TandemErrorSchema>;
