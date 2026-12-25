import { z } from "zod";

// What travels on the queue. Every message carries the tenant envelope from
// step 7: who and which company, but never a role. The consumer reads the role
// again from the database before it writes.

export const BATCH_ROWS = 50;

export const importMessage = z.object({
  envelope: z.object({
    orgId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    userId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    requestId: z.string().max(100),
  }),
  importId: z.uuid(),
  rows: z
    .array(z.object({ n: z.number().int().min(1), v: z.array(z.string()), bad: z.boolean().optional() }))
    .min(1)
    .max(BATCH_ROWS),
});

export type ImportMessage = z.infer<typeof importMessage>;
