-- Migration 02 : les notes. À coller dans Supabase → SQL Editor → Run.
create table if not exists public.grades (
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
