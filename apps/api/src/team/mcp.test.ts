import { type PrismaClient, type TeamMember, visibleLeads } from '@appzeto/database';
import { describe, expect, it } from 'vitest';
import { handleMcp, MCP_TOOLS } from './mcp';

const me = { id: 'u1', name: 'Ria', email: 'r@x.test', timezone: 'Asia/Kolkata', phoneE164: null, permissions: ['leads:read'] } as TeamMember;
const call = (method: string, params?: object, who = me, db = {} as PrismaClient) => handleMcp(db, who, 'Acme', { jsonrpc: '2.0', id: 1, method, params }) as Promise<{ result: any; error: any }>;

describe('mcp', () => {
  it('introduces itself and agrees on a version', async () => {
    expect((await call('initialize', { protocolVersion: '2025-06-18' })).result).toMatchObject({ protocolVersion: '2025-06-18', serverInfo: { title: 'Acme sales engine' } });
    expect((await call('initialize', { protocolVersion: '1999-01-01' })).result.protocolVersion).toBe('2025-11-25');
  });
  it('offers only read-only tools, and none without permission', async () => {
    const { tools } = (await call('tools/list')).result;
    expect(tools).toHaveLength(Object.keys(MCP_TOOLS).length);
    for (const t of tools) expect(t).toMatchObject({ annotations: { readOnlyHint: true }, inputSchema: { type: 'object' } });
    expect((await call('tools/list', undefined, { ...me, permissions: [] })).result.tools).toEqual([]);
  });
  it('refuses bad input and unknown tools without touching data', async () => {
    expect((await call('tools/call', { name: 'delete_lead' })).error.code).toBe(-32602);
    expect((await call('tools/call', { name: 'meetings', arguments: { days: 900 } })).result.isError).toBe(true);
    expect(await handleMcp({} as PrismaClient, me, 'Acme', { jsonrpc: '2.0', method: 'notifications/initialized' })).toBeNull();
    expect(await handleMcp({} as PrismaClient, me, 'Acme', [])).toMatchObject({ error: { code: -32600 } });
  });
  it('does not show database errors', async () => {
    const db = { meeting: { findMany: () => { throw new TypeError('connection string secret'); } } } as unknown as PrismaClient;
    expect(JSON.stringify(await call('tools/call', { name: 'meetings' }, me, db))).not.toContain('secret');
  });
  it('limits people to their own leads', () => {
    expect(visibleLeads(me)).toMatchObject({ OR: [{ assignedToId: 'u1' }, {}] });
    expect(visibleLeads({ id: 'u1', permissions: [] })).toEqual({ id: { in: [] } });
    expect(visibleLeads({ id: 'u1', permissions: ['leads:read', 'leads:read_all'] })).toEqual({});
  });
});
