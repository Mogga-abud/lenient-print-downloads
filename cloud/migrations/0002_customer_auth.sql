-- ============================================================
-- Lenient Print — 0002 Customer auth, plans, sessions, pairing codes
-- Additive only. Applied to the staging branch 2026-12-22.
-- ============================================================

begin;

-- ---------- Plans (DB-driven limits) ----------
-- organizations.plan keeps its text check ('free','starter','professional','enterprise');
-- plans.slug is the same enum, looked up by checkPlanLimit().
create table if not exists public.plans (
  slug          text primary key,
  name          text not null,
  monthly_limit int  not null,          -- -1 = unlimited
  max_devices   int  not null,          -- -1 = unlimited
  price_cents   int  not null default 0,
  features      jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now()
);

insert into public.plans (slug, name, monthly_limit, max_devices, price_cents, features) values
  ('free',         'Free',         100,    1, 0, '["Basic printer management","One registered device"]'::jsonb),
  ('starter',      'Starter',     5000,    5, 0, '["Multiple devices","Printer management"]'::jsonb),
  ('professional', 'Professional',50000,   20, 0, '["Advanced printer management","Usage reports"]'::jsonb),
  ('enterprise',   'Enterprise',    -1,   -1, 0, '["Custom limits","Priority support"]'::jsonb)
on conflict (slug) do nothing;

-- ---------- Users (own accounts — Argon2id) ----------
create table if not exists public.users (
  id                uuid primary key default gen_random_uuid(),
  email             text not null,
  password_hash     text not null,       -- Argon2id encoded string (never plaintext)
  full_name         text,
  phone             text,
  country           text,
  email_verified_at timestamptz,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create unique index if not exists users_email_lower_uidx on public.users (lower(email));

-- ---------- organization_members: FK to users + role enum for the brief ----------
alter table public.organization_members
  drop constraint if exists organization_members_role_check;
alter table public.organization_members
  add constraint organization_members_role_check
  check (role in ('owner','admin','operator','viewer'));

alter table public.organization_members
  add constraint organization_members_user_id_fkey
  foreign key (user_id) references public.users(id) on delete cascade;

-- ---------- Sessions (refresh tokens — hashed, rotating) ----------
create table if not exists public.sessions (
  id                 uuid primary key default gen_random_uuid(),
  user_id            uuid not null references public.users(id) on delete cascade,
  organization_id    uuid references public.organizations(id) on delete set null,
  refresh_token_hash text not null unique,
  user_agent         text,
  ip                 inet,
  created_at         timestamptz not null default now(),
  expires_at         timestamptz not null,
  rotated_from       uuid references public.sessions(id) on delete set null,
  revoked_at         timestamptz
);
create index if not exists idx_sessions_user on public.sessions(user_id);
create index if not exists idx_sessions_expires on public.sessions(expires_at);

-- ---------- Password reset tokens ----------
create table if not exists public.password_reset_tokens (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.users(id) on delete cascade,
  token_hash  text not null unique,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  created_at  timestamptz not null default now()
);
create index if not exists idx_prt_user on public.password_reset_tokens(user_id);

-- ---------- Organizations: extra profile columns ----------
alter table public.organizations
  add column if not exists owner_user_id uuid references public.users(id) on delete set null,
  add column if not exists country       text,
  add column if not exists phone         text,
  add column if not exists updated_at    timestamptz not null default now();

-- ---------- Device pairing codes (installer flow) ----------
-- Reuse device_pairing_tokens: keep `token` (old /pair + /claim flow) and add
-- code_hash for the installer activation code (single-use, TTL, org-bound).
alter table public.device_pairing_tokens
  add column if not exists created_by_user uuid references public.users(id) on delete set null,
  add column if not exists device_id       uuid references public.devices(id) on delete set null,
  add column if not exists code_hash       text;

create unique index if not exists device_pairing_codes_hash_uidx
  on public.device_pairing_tokens(code_hash) where code_hash is not null;
create index if not exists device_pairing_tokens_org
  on public.device_pairing_tokens(organization_id);

commit;