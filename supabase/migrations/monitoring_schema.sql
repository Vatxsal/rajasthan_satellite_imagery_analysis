-- Urban change monitoring schema (cron-driven watch areas, events, alerts).
-- Copy of the monitoring_schema.sql provisioned on the project; safe to re-run.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- settings
create table if not exists public.monitor_settings (
  id integer primary key default 1 check (id = 1),
  monitoring_enabled boolean not null default true,
  admin_digest_enabled boolean not null default true,
  authority_alerts_enabled boolean not null default false,
  digest_min_confidence integer not null default 50,
  digest_immediate_confidence integer not null default 75,
  digest_max_events integer not null default 15,
  require_persistence boolean not null default true,
  last_cron_at timestamptz,
  last_cron_status text,
  constraint monitor_settings_status_check check (last_cron_status in ('ok', 'partial', 'error')),
  updated_at timestamptz not null default now()
);

insert into public.monitor_settings (id) values (1) on conflict (id) do nothing;

-- ------------------------------------------------------------- watch areas
create table if not exists public.watch_areas (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  description text,
  geometry jsonb not null,
  area_km2 numeric,
  min_lng double precision,
  min_lat double precision,
  max_lng double precision,
  max_lat double precision,
  district text,
  tehsil text,
  classes text[] not null default '{builtup_increase,veg_loss}',
  enabled boolean not null default true,
  cadence_days integer not null default 14,
  baseline_days integer not null default 45,
  preset text not null default 'medium',
  min_patch_ha numeric not null default 0.25,
  next_run_at timestamptz not null default now(),
  last_run_at timestamptz,
  last_scene_date date,
  running_since timestamptz,
  consecutive_failures integer not null default 0,
  detection_settings jsonb not null default '{}',
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint watch_areas_name_check check (char_length(name) between 1 and 100),
  constraint watch_areas_preset_check check (preset in ('low', 'medium', 'high', 'very_high', 'auto')),
  constraint watch_areas_classes_check check (
    cardinality(classes) >= 1
    and classes <@ array['builtup_increase', 'veg_loss', 'veg_gain', 'water_gain', 'water_loss', 'road_candidate']::text[]
  ),
  constraint watch_areas_cadence_check check (cadence_days between 3 and 90),
  constraint watch_areas_baseline_check check (baseline_days between 14 and 365),
  constraint watch_areas_min_patch_check check (min_patch_ha between 0.05 and 100)
);

create index if not exists watch_areas_due_idx on public.watch_areas (next_run_at) where enabled;
create index if not exists watch_areas_running_idx on public.watch_areas (running_since);

-- -------------------------------------------------------------- monitor runs
create table if not exists public.monitor_runs (
  id uuid primary key default gen_random_uuid(),
  area_id uuid not null references public.watch_areas (id) on delete cascade,
  status text not null default 'running',
  stage text,
  trigger text not null default 'cron',
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  date_a date,
  date_b date,
  scene_info jsonb,
  analysed_pct numeric,
  events_new integer not null default 0,
  events_seen integer not null default 0,
  pu_estimate numeric,
  stats jsonb,
  error text,
  created_at timestamptz not null default now(),
  constraint monitor_runs_status_check check (status in ('running', 'succeeded', 'failed', 'skipped')),
  constraint monitor_runs_trigger_check check (trigger in ('cron', 'manual'))
);

create index if not exists monitor_runs_area_idx on public.monitor_runs (area_id, started_at desc);
create index if not exists monitor_runs_started_idx on public.monitor_runs (started_at desc);

-- ------------------------------------------------------------- change events
create table if not exists public.change_events (
  id uuid primary key default gen_random_uuid(),
  area_id uuid not null references public.watch_areas (id) on delete cascade,
  first_run_id uuid references public.monitor_runs (id) on delete set null,
  last_run_id uuid references public.monitor_runs (id) on delete set null,
  class text not null,
  sub_label text,
  geometry jsonb not null,
  centroid_lng double precision,
  centroid_lat double precision,
  area_ha numeric,
  peak_area_ha numeric,
  confidence integer,
  tier text,
  evidence jsonb,
  observations integer not null default 1,
  persisted boolean not null default false,
  status text not null default 'new',
  notes text,
  reviewed_by text,
  reviewed_at timestamptz,
  first_date date,
  last_date date,
  first_detected_at timestamptz not null default now(),
  last_seen_at timestamptz,
  admin_notified_at timestamptz,
  authority_notified_at timestamptz,
  before_path text,
  after_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint change_events_status_check check (status in ('new', 'confirmed', 'field_check', 'false_positive', 'resolved')),
  constraint change_events_tier_check check (tier is null or tier in ('high', 'medium', 'low'))
);

create index if not exists change_events_area_idx on public.change_events (area_id, status);
create index if not exists change_events_notified_idx on public.change_events (admin_notified_at);
create index if not exists change_events_last_seen_idx on public.change_events (last_seen_at desc);

-- --------------------------------------------------------- event observations
create table if not exists public.event_observations (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.change_events (id) on delete cascade,
  run_id uuid references public.monitor_runs (id) on delete set null,
  scene_date date,
  area_ha numeric,
  confidence integer,
  created_at timestamptz not null default now()
);

create index if not exists event_observations_event_idx
  on public.event_observations (event_id, scene_date);

-- ----------------------------------------------------------- alert recipients
create table if not exists public.alert_recipients (
  id uuid primary key default gen_random_uuid(),
  area_id uuid references public.watch_areas (id) on delete cascade,
  name text not null,
  organisation text,
  email text not null,
  role text not null default 'admin',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  constraint alert_recipients_role_check check (role in ('admin', 'authority'))
);

create index if not exists alert_recipients_role_idx on public.alert_recipients (role) where active;

-- ------------------------------------------------------------------ alert log
create table if not exists public.alert_log (
  id uuid primary key default gen_random_uuid(),
  area_id uuid references public.watch_areas (id) on delete set null,
  run_id uuid references public.monitor_runs (id) on delete set null,
  kind text not null,
  recipient_hash text not null,
  event_ids uuid[] not null default '{}',
  status text not null default 'sent',
  created_at timestamptz not null default now()
);

create index if not exists alert_log_kind_created_idx on public.alert_log (kind, created_at desc);

-- ------------------------------------------------------------------- locking
create or replace function public.claim_due_watch_areas(
  p_limit integer,
  p_lease_minutes integer
)
returns setof public.watch_areas
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  with claimed as (
    select w.id
    from public.watch_areas w
    where w.enabled
      and w.next_run_at <= now()
      and (
        w.running_since is null
        or w.running_since < now() - make_interval(mins => greatest(p_lease_minutes, 1))
      )
    order by w.next_run_at asc
    limit greatest(p_limit, 1)
    for update skip locked
  )
  update public.watch_areas w
  set running_since = now()
  from claimed
  where w.id = claimed.id
  returning w.*;
end;
$$;

revoke all on function public.claim_due_watch_areas(integer, integer) from public;
grant execute on function public.claim_due_watch_areas(integer, integer) to service_role;

-- ---------------------------------------------------------------------- RLS
alter table public.monitor_settings enable row level security;
alter table public.watch_areas enable row level security;
alter table public.monitor_runs enable row level security;
alter table public.change_events enable row level security;
alter table public.event_observations enable row level security;
alter table public.alert_recipients enable row level security;
alter table public.alert_log enable row level security;

do $$
declare
  t text;
begin
  foreach t in array array[
    'monitor_settings', 'watch_areas', 'monitor_runs', 'change_events',
    'event_observations', 'alert_recipients', 'alert_log'
  ]
  loop
    execute format('drop policy if exists %I on public.%I', t || '_service_role', t);
    execute format(
      'create policy %I on public.%I for all to service_role using (true) with check (true)',
      t || '_service_role', t
    );
  end loop;
end;
$$;

-- --------------------------------------------------------- evidence bucket
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('monitor-evidence', 'monitor-evidence', false, 2000000, array['image/jpeg'])
on conflict (id) do nothing;
