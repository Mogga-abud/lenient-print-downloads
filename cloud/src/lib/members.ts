import { sql } from "./db.js";

export type OrgRole = "owner" | "admin" | "operator" | "viewer";

export interface MembershipRow {
  organization_id: string;
  user_id: string;
  role: OrgRole;
  organization_name?: string;
  plan?: string;
}

export async function getMembership(userId: string): Promise<MembershipRow | null> {
  const rows = await sql`
    select m.organization_id, m.user_id, m.role,
           o.name as organization_name, o.plan
    from public.organization_members m
    join public.organizations o on o.id = m.organization_id
    where m.user_id = ${userId}
    order by m.organization_id
    limit 1
  `;
  return (rows[0] as MembershipRow) ?? null;
}

export async function listMembers(organizationId: string) {
  return sql`
    select m.user_id, m.role, u.email, u.full_name, u.created_at
    from public.organization_members m
    join public.users u on u.id = m.user_id
    where m.organization_id = ${organizationId}
    order by u.created_at asc
  `;
}

export async function addMember(organizationId: string, userId: string, role: OrgRole) {
  const rows = await sql`
    insert into public.organization_members (organization_id, user_id, role)
    values (${organizationId}, ${userId}, ${role})
    on conflict (organization_id, user_id) do update set role = ${role}
    returning *
  `;
  return rows[0];
}

export async function updateMemberRole(organizationId: string, userId: string, role: OrgRole) {
  const rows = await sql`
    update public.organization_members
    set role = ${role}
    where organization_id = ${organizationId} and user_id = ${userId}
    returning *
  `;
  return rows[0] ?? null;
}

export async function removeMember(organizationId: string, userId: string): Promise<boolean> {
  const rows = await sql`
    delete from public.organization_members
    where organization_id = ${organizationId} and user_id = ${userId}
    returning user_id
  `;
  return rows.length > 0;
}

export async function countOwners(organizationId: string): Promise<number> {
  const rows = await sql`
    select count(*)::int as n from public.organization_members
    where organization_id = ${organizationId} and role = 'owner'
  `;
  return rows[0]?.n ?? 0;
}