-- Phase 2 : notifications push. À coller dans Supabase → SQL Editor → Run.

-- Abonnements push (un par appareil). L'app écrit ; le collecteur lit et envoie.
create table if not exists public.push_subscriptions (
  endpoint text primary key,
  p256dh text not null,
  auth text not null,
  device text,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
drop policy if exists "owner manages subs" on public.push_subscriptions;
create policy "owner manages subs" on public.push_subscriptions for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
grant select, insert, update, delete on public.push_subscriptions to authenticated;

-- Demandes de notification test (bouton dans l'app), traitées au passage suivant du collecteur.
create table if not exists public.push_requests (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  done_at timestamptz
);
alter table public.push_requests enable row level security;
drop policy if exists "owner asks test" on public.push_requests;
create policy "owner asks test" on public.push_requests for all to authenticated
  using (public.is_owner()) with check (public.is_owner());
grant select, insert on public.push_requests to authenticated;

-- Réglages (une seule ligne). remind_days = relance avant échéance.
create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  remind_days int not null default 7 check (remind_days between 1 and 30),
  updated_at timestamptz not null default now()
);
insert into public.settings (id) values (1) on conflict do nothing;
alter table public.settings enable row level security;
drop policy if exists "owner reads settings" on public.settings;
create policy "owner reads settings" on public.settings for select to authenticated using (public.is_owner());
drop policy if exists "owner edits settings" on public.settings;
create policy "owner edits settings" on public.settings for update to authenticated
  using (public.is_owner()) with check (public.is_owner());
grant select on public.settings to authenticated;
grant update (remind_days, updated_at) on public.settings to authenticated;

-- Journal des notifications déjà envoyées (anti-doublon). Réservé au collecteur.
create table if not exists public.notif_log (
  key text primary key,
  sent_at timestamptz not null default now()
);
alter table public.notif_log enable row level security;
revoke all on public.notif_log from anon, authenticated;

grant all on public.push_subscriptions, public.push_requests, public.settings, public.notif_log to service_role;
