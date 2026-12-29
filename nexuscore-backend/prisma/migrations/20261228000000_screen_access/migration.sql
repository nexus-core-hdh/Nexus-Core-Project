-- ERP-wide Users & Roles: screen-level access (user decision 2026-12-28).
--
-- Three gates: Module → Sub-module → Screen (AccessNode, synced from the live menu). A closed gate hides everything
-- under it. A screen carries its own actions (view / create / edit / delete / approve / unapprove / print / export and
-- screen-specific "x:<key>" actions). An allowed module does NOT open its screens: each screen is ticked on its own,
-- and a new screen starts closed.
--   RoleAccess          what a role holds on a node (module / sub-module: {access}; screen: its actions)
--   AccessRoleMode      a role listed here is managed by this matrix; any other non-system role keeps its old
--                       RolePermission grants and full menu (rollout without breaking anyone)
--   UserAccessOverride  per-user grant / deny of one action on one node; deny always wins
-- The system role (Admin) always has full access. Backend module:action grants of a managed role are derived from
-- its screens (src/modules/access/access-rules.ts), so existing API guards keep working unchanged.
--
-- ADDITIVE ONLY: four new tables. No existing table or row is changed.

CREATE TABLE IF NOT EXISTS "AccessNode" (
  "key"        VARCHAR(600) PRIMARY KEY,
  "kind"       VARCHAR(10)  NOT NULL CHECK ("kind" IN ('module', 'submodule', 'screen')),
  "parentKey"  VARCHAR(600),
  "title"      VARCHAR(200) NOT NULL,
  "href"       VARCHAR(600),
  "sortOrder"  INTEGER      NOT NULL DEFAULT 0,
  "actions"    TEXT[]       NOT NULL DEFAULT '{}',
  "seenAt"     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  "createdAt"  TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "AccessNode_parent_idx" ON "AccessNode" ("parentKey", "sortOrder");

CREATE TABLE IF NOT EXISTS "AccessRoleMode" (
  "roleId"     TEXT PRIMARY KEY REFERENCES "Role"("id") ON DELETE CASCADE,
  "managed"    BOOLEAN     NOT NULL DEFAULT TRUE,
  "updatedBy"  TEXT,
  "updatedAt"  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "RoleAccess" (
  "roleId"     TEXT         NOT NULL REFERENCES "Role"("id") ON DELETE CASCADE,
  "nodeKey"    VARCHAR(600) NOT NULL,
  "actions"    TEXT[]       NOT NULL DEFAULT '{}',
  "updatedBy"  TEXT,
  "updatedAt"  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY ("roleId", "nodeKey")
);

CREATE TABLE IF NOT EXISTS "UserAccessOverride" (
  "userId"     TEXT         NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "nodeKey"    VARCHAR(600) NOT NULL,
  "action"     VARCHAR(60)  NOT NULL,
  "effect"     VARCHAR(5)   NOT NULL CHECK ("effect" IN ('grant', 'deny')),
  "createdBy"  TEXT,
  "createdAt"  TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY ("userId", "nodeKey", "action")
);
