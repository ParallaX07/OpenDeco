import { z } from "zod";

// GET /api/health. Never carries secrets.
export const healthSchema = z.object({
  ok: z.literal(true),
  decoMode: z.enum(["fake", "live"]),
  // Feature areas with writes enabled; an empty list means writes are off.
  writes: z.array(z.string()),
});

export type Health = z.infer<typeof healthSchema>;
