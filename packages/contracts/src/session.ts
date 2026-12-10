import { z } from "zod";

export const PortSchema = z.int().min(1).max(65535);
export const HostAddressSchema = z.union([z.ipv4(), z.ipv6()]);
const session = {
  schema: z.literal("tandem.session/1"),
  port: PortSchema,
  playerName: z.string().min(1),
  logLevel: z.enum(["debug", "info", "warn", "error"]),
  tickHz: z.int().positive(),
};
export const SessionConfigSchema = z.discriminatedUnion("role", [
  z.strictObject({ ...session, role: z.literal("host"), hostAddress: z.null() }),
  z.strictObject({ ...session, role: z.literal("client"), hostAddress: HostAddressSchema }),
]);

export type Port = z.infer<typeof PortSchema>;
export type HostAddress = z.infer<typeof HostAddressSchema>;
export type SessionConfig = z.infer<typeof SessionConfigSchema>;
