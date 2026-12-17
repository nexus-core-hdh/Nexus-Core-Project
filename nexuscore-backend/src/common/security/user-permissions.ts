import { PrismaService } from '../../prisma/prisma.service';

type Db = Pick<PrismaService, 'userRole'>;

/** The user's granted "module:action" permissions and role ids — the same Role → RolePermission model RolesGuard reads.
 *  For checks a route decorator cannot express (per-record rights, background jobs acting for a user). */
export async function userGrants(db: Db, userId: string): Promise<{ permissions: Set<string>; roleIds: string[] }> {
  const rows = await db.userRole.findMany({
    where: { userId },
    include: { role: { include: { permissions: { include: { permission: true } } } } },
  });
  return {
    permissions: new Set(rows.flatMap((ur) => ur.role.permissions.map((rp) => `${rp.permission.module}:${rp.permission.action}`))),
    roleIds: rows.map((ur) => ur.roleId),
  };
}
