/**
 * Permission keys. Stored in the `Permission` table by the seed and attached to roles.
 * Code checks permissions, never role names, so roles stay configurable.
 */
export const PERMISSIONS = {
  USERS_READ: 'users:read',
  USERS_MANAGE: 'users:manage',
  ROLES_MANAGE: 'roles:manage',

  LEADS_READ: 'leads:read',
  LEADS_READ_ALL: 'leads:read_all',
  LEADS_WRITE: 'leads:write',
  LEADS_ASSIGN: 'leads:assign',
  LEADS_DELETE: 'leads:delete',

  CAMPAIGNS_READ: 'campaigns:read',
  CAMPAIGNS_MANAGE: 'campaigns:manage',

  OFFERINGS_READ: 'offerings:read',
  OFFERINGS_MANAGE: 'offerings:manage',

  KNOWLEDGE_READ: 'knowledge:read',
  KNOWLEDGE_MANAGE: 'knowledge:manage',

  CONVERSATIONS_READ: 'conversations:read',
  CONVERSATIONS_REPLY: 'conversations:reply',
  CONVERSATIONS_TAKEOVER: 'conversations:takeover',

  APPROVALS_DECIDE: 'approvals:decide',
  MEETINGS_MANAGE: 'meetings:manage',

  AGENTS_READ: 'agents:read',
  AGENTS_CONTROL: 'agents:control',
  AGENTS_EMERGENCY_STOP: 'agents:emergency_stop',

  USAGE_READ: 'usage:read',
  SETTINGS_MANAGE: 'settings:manage',
  INTEGRATIONS_MANAGE: 'integrations:manage',
  AUDIT_LOG_READ: 'audit_log:read',
  COMPLIANCE_MANAGE: 'compliance:manage',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
export const ALL_PERMISSIONS: Permission[] = Object.values(PERMISSIONS);

const P = PERMISSIONS;

/** Default roles created by the seed. Admins can change them later. */
export const DEFAULT_ROLES: Record<string, { name: string; description: string; permissions: Permission[] }> = {
  admin: {
    name: 'Administrator',
    description: 'Full access, including integrations, settings and emergency stop.',
    permissions: ALL_PERMISSIONS,
  },
  sales_manager: {
    name: 'Sales manager',
    description: 'Manages campaigns, leads, approvals and the sales team.',
    permissions: [
      P.USERS_READ,
      P.LEADS_READ, P.LEADS_READ_ALL, P.LEADS_WRITE, P.LEADS_ASSIGN,
      P.CAMPAIGNS_READ, P.CAMPAIGNS_MANAGE,
      P.OFFERINGS_READ, P.OFFERINGS_MANAGE,
      P.KNOWLEDGE_READ, P.KNOWLEDGE_MANAGE,
      P.CONVERSATIONS_READ, P.CONVERSATIONS_REPLY, P.CONVERSATIONS_TAKEOVER,
      P.APPROVALS_DECIDE, P.MEETINGS_MANAGE,
      P.AGENTS_READ, P.AGENTS_CONTROL, P.AGENTS_EMERGENCY_STOP,
      P.USAGE_READ,
    ],
  },
  sales_executive: {
    name: 'Sales executive',
    description: 'Works assigned leads, replies to prospects and runs meetings.',
    permissions: [
      P.LEADS_READ, P.LEADS_WRITE,
      P.CAMPAIGNS_READ, P.OFFERINGS_READ, P.KNOWLEDGE_READ,
      P.CONVERSATIONS_READ, P.CONVERSATIONS_REPLY, P.CONVERSATIONS_TAKEOVER,
      P.MEETINGS_MANAGE, P.AGENTS_READ,
    ],
  },
  viewer: {
    name: 'Viewer',
    description: 'Read-only access to dashboards and leads.',
    permissions: [P.LEADS_READ, P.LEADS_READ_ALL, P.CAMPAIGNS_READ, P.OFFERINGS_READ, P.AGENTS_READ, P.USAGE_READ],
  },
};
