import { and, desc, eq, lt } from "drizzle-orm";
import type { Db } from "../db/client.ts";
import { auditLog, writeJobs } from "../db/schema.ts";

export type AuditRow = {
  id: number;
  jobId: number | null;
  area: string | null;
  name: string | null;
  opcode: number;
  // The changed fields only, with secret-looking keys already masked.
  before: unknown;
  after: unknown;
  result: string;
  at: number;
};

export type NewAudit = {
  // Null for a panel action that belongs to no write job (opcode 0 then).
  jobId: number | null;
  opcode: number;
  before: unknown;
  after: unknown;
  result: string;
  at: number;
};

const parse = (json: string | null): unknown => (json === null ? null : JSON.parse(json));

export const auditRepo = {
  insert(db: Db, row: NewAudit): number {
    return db
      .insert(auditLog)
      .values({
        jobId: row.jobId,
        opcode: row.opcode,
        beforeJson: JSON.stringify(row.before),
        afterJson: JSON.stringify(row.after),
        result: row.result,
        at: row.at,
      })
      .returning({ id: auditLog.id })
      .get().id;
  },

  // Whether the job has a row with this result.
  has(db: Db, jobId: number, result: string): boolean {
    return auditRepo.lastAfter(db, jobId, result) !== undefined;
  },

  // The changed fields' values on the job's newest row with this result.
  lastAfter(db: Db, jobId: number, result: string): Record<string, unknown> | undefined {
    const row = db
      .select({ after: auditLog.afterJson })
      .from(auditLog)
      .where(and(eq(auditLog.jobId, jobId), eq(auditLog.result, result)))
      .orderBy(desc(auditLog.id))
      .limit(1)
      .get();
    return row && (parse(row.after) as Record<string, unknown>);
  },

  // Newest first; `before` is an audit id to page from.
  list(db: Db, opts: { limit: number; before?: number }): AuditRow[] {
    const query = db
      .select({ row: auditLog, area: writeJobs.area, name: writeJobs.name })
      .from(auditLog)
      .leftJoin(writeJobs, eq(auditLog.jobId, writeJobs.id));
    const rows = (opts.before === undefined ? query : query.where(lt(auditLog.id, opts.before)))
      .orderBy(desc(auditLog.id))
      .limit(opts.limit)
      .all();
    return rows.map(({ row, area, name }) => ({
      id: row.id,
      jobId: row.jobId,
      area,
      name,
      opcode: row.opcode,
      before: parse(row.beforeJson),
      after: parse(row.afterJson),
      result: row.result,
      at: row.at,
    }));
  },
};
