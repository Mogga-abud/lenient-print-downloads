import { sql } from "./db.js";

export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  full_name: string | null;
  phone: string | null;
  country: string | null;
  email_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function createUser(input: {
  email: string;
  passwordHash: string;
  fullName?: string | null;
  phone?: string | null;
  country?: string | null;
}): Promise<UserRow> {
  const email = input.email.trim().toLowerCase();
  const rows = await sql`
    insert into public.users (email, password_hash, full_name, phone, country)
    values (${email}, ${input.passwordHash}, ${input.fullName ?? null}, ${input.phone ?? null}, ${input.country ?? null})
    returning *
  `;
  return rows[0] as UserRow;
}

export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const rows = await sql`
    select * from public.users where lower(email) = ${email.trim().toLowerCase()} limit 1
  `;
  return (rows[0] as UserRow) ?? null;
}

export async function findUserById(id: string): Promise<UserRow | null> {
  const rows = await sql`select * from public.users where id = ${id} limit 1`;
  return (rows[0] as UserRow) ?? null;
}

export async function updateUserPassword(id: string, passwordHash: string): Promise<void> {
  await sql`update public.users set password_hash = ${passwordHash}, updated_at = now() where id = ${id}`;
}

export async function updateUserProfile(
  id: string,
  fields: { fullName?: string; phone?: string | null; country?: string | null }
): Promise<UserRow | null> {
  const rows = await sql`
    update public.users
    set full_name = coalesce(${fields.fullName ?? null}, full_name),
        phone = coalesce(${fields.phone ?? null}, phone),
        country = coalesce(${fields.country ?? null}, country),
        updated_at = now()
    where id = ${id}
    returning *
  `;
  return (rows[0] as UserRow) ?? null;
}