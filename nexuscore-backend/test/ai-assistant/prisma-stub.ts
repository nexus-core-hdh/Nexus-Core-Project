// In-memory stand-in for the parts of PrismaService the AI assistant and upload modules use. No
// database connection: rows live in a Map for the duration of a test.
import { randomUUID } from 'crypto';

export interface FileRow {
  id: string;
  fileName: string;
  mimeType: string;
  data: Buffer;
  createdAt: Date;
  createdBy: string | null;
}

type Where = { id?: string; createdBy?: string; mimeType?: { endsWith?: string } };

const matches = (row: FileRow, where: Where = {}) =>
  (where.id === undefined || row.id === where.id) &&
  (where.createdBy === undefined || row.createdBy === where.createdBy) &&
  (where.mimeType?.endsWith === undefined || row.mimeType.endsWith(where.mimeType.endsWith));

const pick = (row: FileRow, select?: Record<string, boolean>) =>
  select ? Object.fromEntries(Object.keys(select).filter((k) => select[k]).map((k) => [k, (row as any)[k]])) : { ...row };

export function createPrismaStub() {
  const files = new Map<string, FileRow>();
  let clock = Date.now();
  const stub = {
    files,
    uploadedFile: {
      create: async ({ data, select }: any) => {
        const row: FileRow = { id: randomUUID(), createdAt: new Date(clock++), createdBy: null, ...data };
        files.set(row.id, row);
        return pick(row, select);
      },
      findUnique: async ({ where, select }: any) => {
        const row = files.get(where.id);
        return row ? pick(row, select) : null;
      },
      findFirst: async ({ where, select }: any) => {
        const row = [...files.values()].find((r) => matches(r, where));
        return row ? pick(row, select) : null;
      },
      findMany: async ({ where, select, orderBy, take }: any) => {
        let rows = [...files.values()].filter((r) => matches(r, where));
        if (orderBy?.createdAt === 'desc') rows = rows.sort((a, b) => +b.createdAt - +a.createdAt);
        return rows.slice(0, take ?? rows.length).map((r) => pick(r, select));
      },
      deleteMany: async ({ where }: any) => {
        let count = 0;
        for (const r of [...files.values()]) if (matches(r, where)) files.delete(r.id) && count++;
        return { count };
      },
    },
    // RolesGuard only queries roles for permission-protected routes; AI routes must never need one.
    userRole: {
      calls: 0,
      findMany: async () => {
        stub.userRole.calls++;
        return [];
      },
    },
  };
  return stub;
}

export type PrismaStub = ReturnType<typeof createPrismaStub>;
