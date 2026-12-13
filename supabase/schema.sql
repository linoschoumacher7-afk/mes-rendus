-- Schéma « Mes Rendus » — à coller dans Supabase → SQL Editor → Run.
-- Données privées : seul le propriétaire (table app_owner) peut lire. Le collecteur utilise la clé secrète.

create table if not exists public.app_owner (
  user_id uuid primary key references auth.users(id) on delete cascade
);

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.app_owner where user_id = auth.uid());
$$;

create table if not exists public.items (
  id text primary key,
  source text not null check (source in ('api', 'ical', 'perso')),
  kind text not null check (kind in ('devoir', 'quiz', 'examen', 'tache')),
  title text not null,
  course_id text,
  course_name text,
  open_at timestamptz,
  due_at timestamptz,
  end_at timestamptz,
  submitted boolean,
  url text,
  description text,
  meta jsonb not null default '{}'::jsonb,
  removed boolean not null default false,
  first_seen timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Ce que TU modifies (fait à la main, rappel reporté) : séparé pour que le collecteur ne l'écrase jamais.
create table if not exists public.item_state (
  item_id text primary key references public.items(id) on delete cascade,
  done boolean not null default false,
  done_at timestamptz,
  snoozed_until timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists public.courses (
  id text primary key,
  name text,
  code text,
  start_at timestamptz,
  end_at timestamptz,
  active boolean,
  hidden boolean not null default false,
  coef numeric not null default 1,
  item_count int,
  scanned_at timestamptz,
  fetched_at timestamptz
);

create table if not exists public.collector_status (
  id int primary key default 1 check (id = 1),
  last_attempt timestamptz,
  last_api_success timestamptz,
  last_ical_success timestamptz,
  last_error text,
  last_error_at timestamptz,
  needs_human boolean not null default false,
  login_blocked_until timestamptz,
  counts jsonb
);
insert into public.collector_status (id) values (1) on conflict do nothing;

-- Coffre : session chiffrée, etc. Aucune politique = illisible depuis l'app.
create table if not exists public.vault (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);

-- Sécurité ligne par ligne
alter table public.app_owner enable row level security;
alter table public.items enable row level security;
alter table public.item_state enable row level security;
alter table public.courses enable row level security;
alter table public.collector_status enable row level security;
alter table public.vault enable row level security;

drop policy if exists "owner reads items" on public.items;
create policy "owner reads items" on public.items for select to authenticated using (public.is_owner());
drop policy if exists "owner manages perso items" on public.items;
create policy "owner manages perso items" on public.items for all to authenticated
  using (public.is_owner() and source = 'perso') with check (public.is_owner() and source = 'perso');

drop policy if exists "owner manages state" on public.item_state;
create policy "owner manages state" on public.item_state for all to authenticated
  using (public.is_owner()) with check (public.is_owner());

drop policy if exists "owner reads courses" on public.courses;
create policy "owner reads courses" on public.courses for select to authenticated using (public.is_owner());
drop policy if exists "owner edits courses" on public.courses;
create policy "owner edits courses" on public.courses for update to authenticated
  using (public.is_owner()) with check (public.is_owner());

drop policy if exists "owner reads status" on public.collector_status;
create policy "owner reads status" on public.collector_status for select to authenticated using (public.is_owner());

drop policy if exists "user sees own owner row" on public.app_owner;
create policy "user sees own owner row" on public.app_owner for select to authenticated using (user_id = auth.uid());

-- Droits explicites (les nouveaux projets Supabase n'en donnent plus forcément par défaut)
revoke all on public.vault from anon, authenticated;
grant select on public.items, public.courses, public.collector_status, public.app_owner to authenticated;
grant insert, update, delete on public.items, public.item_state to authenticated;
grant select on public.item_state to authenticated;
grant update (hidden, coef) on public.courses to authenticated;
grant all on all tables in schema public to service_role;
  id text primary key,
  course_id text,
  course_name text,
  name text not null,
  kind text not null default 'item' check (kind in ('item', 'category', 'text', 'final')),
  points_num numeric,
  points_den numeric,
  weighted_num numeric,
  weighted_den numeric,
  displayed text,
  modified_at timestamptz,
  removed boolean not null default false,
  first_seen timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.grades enable row level security;
drop policy if exists "owner reads grades" on public.grades;
create policy "owner reads grades" on public.grades for select to authenticated using (public.is_owner());
grant select on public.grades to authenticated;
grant all on public.grades to service_role;
alter table public.courses add column if not exists grade_count int;
