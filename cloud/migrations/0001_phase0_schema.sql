-- ============================================================
-- Lenient Print — Phase 0 Schema
-- Organizations, API keys, devices, printers, jobs, usage, audit
-- ============================================================

-- Helper: current user's organization IDs (used by every RLS policy)
-- Neon Auth stores users in neon_auth.user; auth.user_id() returns the JWT sub
create or replace function public.user_org_ids()
returns setof uuid
language sql stable security definer
set search_path = public, neon_auth
as $$
  select organization_id
  from public.organization_members
  where user_id = auth.user_id()
$$;

-- ---------- Organizations ----------
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  plan text not null default 'free'
    check (plan in ('free','starter','professional','enterprise')),
  created_at timestamptz not null default now()
);

-- ---------- Organization members (the RLS anchor) ----------
create table public.organization_members (
  organization_id uuid not null
    references public.organizations(id) on delete cascade,
  user_id uuid not null,          -- references neon_auth.user.id
  role text not null default 'member'
    check (role in ('owner','admin','member','viewer')),
  primary key (organization_id, user_id)
);

-- ---------- API keys (hashed at rest) ----------
create table public.api_keys (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null
    references public.organizations(id) on delete cascade,
  name text not null,
  key_hash text not null unique,   -- SHA-256 of the plaintext key
  key_prefix text not null,        -- first 8 chars for display
  environment text not null default 'production'
    check (environment in ('test','production')),
  revoked_at timestamptz,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------- Devices (one per Windows installation) ----------
create table public.devices (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null
    references public.organizations(id) on delete cascade,
  name text not null,
  device_token_hash text not null, -- hash of the device JWT signing secret
  status text not null default 'offline'
    check (status in ('online','offline','revoked')),
  last_seen_at timestamptz,
  created_at timestamptz not null default now()
);

-- ---------- Pairing tokens (short-lived, one-time) ----------
create table public.device_pairing_tokens (
  token text primary key,
  organization_id uuid not null
    references public.organizations(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz
);

-- ---------- Printers ----------
create table public.printers (
  id uuid primary key default gen_random_uuid(),
  device_id uuid not null references public.devices(id) on delete cascade,
  organization_id uuid not null
    references public.organizations(id) on delete cascade,
  name text not null,
  ip text,
  port int not null default 9100,
  paper_width text not null default '80mm'
    check (paper_width in ('58mm','80mm')),
  stations text[] not null default '{}',
  is_default boolean not null default false,
  enabled boolean not null default true,
  last_error text,
  created_at timestamptz not null default now()
);

-- ---------- Print jobs ----------
create table public.print_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null
    references public.organizations(id) on delete cascade,
  device_id uuid references public.devices(id) on delete set null,
  printer_id uuid references public.printers(id) on delete set null,
  idempotency_key text,
  document_type text not null,
  payload jsonb,
  status text not null default 'pending'
    check (status in ('pending','queued','delivered','printing','completed','failed','cancelled')),
  error text,
  created_at timestamptz not null default now(),
  delivered_at timestamptz,
  completed_at timestamptz,
  unique (organization_id, idempotency_key)
);

-- ---------- Job attempt history ----------
create table public.print_job_attempts (
  id uuid primary key default gen_random_uuid(),
  job_id uuid not null references public.print_jobs(id) on delete cascade,
  attempt_number int not null,
  status text not null,
  error text,
  started_at timestamptz not null default now(),
  ended_at timestamptz
);

-- ---------- Usage records ----------
create table public.usage_records (
  organization_id uuid not null
    references public.organizations(id) on delete cascade,
  day date not null default current_date,
  jobs_submitted int not null default 0,
  primary key (organization_id, day)
);

-- ---------- Audit logs ----------
create table public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid references public.organizations(id) on delete set null,
  actor_type text not null check (actor_type in ('user','api_key','device','system')),
  actor_id text,
  action text not null,
  target_type text,
  target_id text,
  metadata jsonb,
  created_at timestamptz not null default now()
);

-- ---------- Indexes ----------
create index idx_org_members_user on public.organization_members(user_id);
create index idx_api_keys_org on public.api_keys(organization_id);
create index idx_api_keys_hash on public.api_keys(key_hash) where revoked_at is null;
create index idx_devices_org on public.devices(organization_id);
create index idx_devices_status on public.devices(organization_id, status);
create index idx_printers_org on public.printers(organization_id);
create index idx_printers_device on public.printers(device_id);
create index idx_jobs_org_created on public.print_jobs(organization_id, created_at desc);
create index idx_jobs_status on public.print_jobs(organization_id, status);
create index idx_jobs_idempotency on public.print_jobs(organization_id, idempotency_key)
  where idempotency_key is not null;
create index idx_attempts_job on public.print_job_attempts(job_id);
create index idx_audit_org_created on public.audit_logs(organization_id, created_at desc);