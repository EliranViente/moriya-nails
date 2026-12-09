-- ============================================================
--  MORIYA NAILS – Supabase schema
--  Run this in: Supabase → SQL Editor → New query → paste → Run
-- ============================================================

-- ---------- Helper: is the current user an admin? ----------
create or replace function public.is_admin()
returns boolean
language sql stable
as $$
  select coalesce(auth.jwt() ->> 'email', '') in (
    'eliran.viente@gmail.com',
    'moriya681@gmail.com'
  );
$$;

-- ============================================================
--  1) PROFILES – one row per logged-in user (for autofill)
-- ============================================================
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  email       text,
  -- The name the client is known by, and the source of truth for it: whatever
  -- she last booked under, or whatever the admin renamed her to. Seeded from her
  -- Google name on first sign-in (handle_new_user below) and never overwritten
  -- from Google again, so a rename survives logging out and back in.
  full_name   text,
  phone       text,
  created_at  timestamptz default now(),
  -- Last successful login, synced from auth.users.last_sign_in_at (see trigger below).
  last_login  timestamptz,
  -- The client's most relevant appointment: their upcoming one, or — if none —
  -- the last one that actually happened. Cancelled/no-show are ignored.
  -- Maintained automatically by a trigger on `appointments` (see below).
  last_appointment timestamptz,
  -- Gel polish on the toes is offered to selected clients only. The admin grants
  -- and revokes it per client from the dashboard; clients without the flag never
  -- see the treatment. Enforced by guard_feet_gel_allowed() below.
  feet_gel_allowed boolean not null default false,
  -- When the client approved the site's privacy policy. Asked once, on the first
  -- login after it was introduced (js/auth.js – privacy consent); null = not yet.
  privacy_accepted_at timestamptz,
  -- When the client first approved the treatment policies (נהלי הטיפול) on the
  -- booking form. Saved with her first booking after approving; from then on the
  -- box arrives ticked and she isn't asked again (js/app.js); null = not yet.
  policy_accepted_at timestamptz
);
-- Add the columns on databases created before they existed.
alter table public.profiles add column if not exists last_login       timestamptz;
alter table public.profiles add column if not exists last_appointment timestamptz;
alter table public.profiles add column if not exists feet_gel_allowed boolean not null default false;
alter table public.profiles add column if not exists privacy_accepted_at timestamptz;
alter table public.profiles add column if not exists policy_accepted_at  timestamptz;

-- Only an admin may grant or revoke the feet gel-polish flag. RLS alone can't
-- express this: clients need to update their own profile (name/phone on every
-- booking), which would let them flip this column too. The trigger rejects the
-- change itself, so the restriction holds no matter who calls the API.
-- Runs as the caller (no security definer): it only reads the row and raises,
-- so it needs no elevated privileges. It fires on every profile update but only
-- objects when this one column actually changes, leaving the last_login and
-- last_appointment triggers free to keep writing.
create or replace function public.guard_feet_gel_allowed()
returns trigger
language plpgsql set search_path = public
as $$
begin
  if new.feet_gel_allowed is distinct from old.feet_gel_allowed and not public.is_admin() then
    raise exception 'Only an admin can change feet_gel_allowed';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_profiles_feet_gel on public.profiles;
create trigger trg_profiles_feet_gel
  before update on public.profiles
  for each row execute function public.guard_feet_gel_allowed();

-- Auto-create a profile row whenever a new user signs up with Google
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name)
  values (
    new.id,
    new.email,
    coalesce(new.raw_user_meta_data ->> 'full_name',
             new.raw_user_meta_data ->> 'name', '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Keep profiles.last_login in sync with Supabase's own auth.users.last_sign_in_at,
-- which the platform updates automatically on every successful login. This is the
-- authoritative source, so no client-side code is needed and existing users are
-- populated immediately by the backfill below.
create or replace function public.sync_last_login()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  update public.profiles
  set last_login = new.last_sign_in_at
  where id = new.id;
  return new;
end;
$$;

drop trigger if exists on_auth_user_login on auth.users;
create trigger on_auth_user_login
  after update of last_sign_in_at on auth.users
  for each row
  when (new.last_sign_in_at is distinct from old.last_sign_in_at)
  execute function public.sync_last_login();

-- Backfill last_login for users who already signed in before this trigger existed.
update public.profiles p
set last_login = u.last_sign_in_at
from auth.users u
where u.id = p.id;

-- ============================================================
--  2) AVAILABILITY – working windows & breaks (admin-managed)
--     Fridays are work days by default (09:00–18:00) with no row needed, and
--     carry the default breaks (fixed 10:30–11:15 + a floating 15-min rest from
--     14:00). Rows below override that, per date. See js/schedule.js.
--     kind='open'      e.g. date=2026-06-26, 09:00–17:00 → sliced into 90-min slots
--     kind='block'     e.g. date=2026-06-26, 12:00–13:00 → a break inside the day
--     kind='closed'    e.g. date=2026-06-26              → turns off a default day
--     kind='bigbreak'  e.g. date=2026-06-26, 10:30–11:15 → that date's fixed break
--     kind='float'     e.g. date=2026-06-26, 14:00–14:15 → floating break: start
--                                                          = "not before", length
--                                                          = the row's span
--     kind='nodefault' e.g. date=2026-06-26, 00:00–00:00 → this date does not take
--                                                          the implicit Friday breaks
-- ============================================================
create table if not exists public.availability (
  id          uuid primary key default gen_random_uuid(),
  date        date not null,
  start_time  time not null,
  end_time    time not null,
  -- 'open'      = a working window, sliced into bookable slots for clients
  -- 'block'     = a break inside the day (not bookable)
  -- 'closed'    = marks a whole day off (used to disable a default Friday)
  -- 'bigbreak'  = the date's fixed, protected break (replaces the Friday default)
  -- 'float'     = the date's floating break (replaces the Friday default)
  -- 'nodefault' = marker: don't apply the implicit Friday breaks to this date
  kind        text not null default 'open',
  created_at  timestamptz default now()
);
-- Add the column on databases created before 'kind' existed.
alter table public.availability add column if not exists kind text not null default 'open';
create index if not exists idx_availability_date on public.availability(date);

-- ============================================================
--  3) APPOINTMENTS
-- ============================================================
create table if not exists public.appointments (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid references auth.users(id) on delete set null,
  client_name     text not null,
  client_phone    text not null,
  date            date not null,
  start_time      time not null,
  duration_min    int  not null,
  services        jsonb default '[]'::jsonb,
  total_price     numeric default 0,
  -- booked | cancelled | done | no_show | pending_urgent_approval | rejected
  -- pending_urgent_approval: client self-booked less than 48h out, no calendar
  -- event exists yet — see netlify/functions/book.js. Distinct from the
  -- unrelated 'pending_approval' status js/app.js's updateAppointment() sets
  -- on an existing (already-calendared) appointment when >15 min are added.
  -- rejected: an urgent request Moriya declined, or one that lost the
  -- auto-reject race to a competing request for the same slot. Never reaches
  -- the calendar.
  status          text not null default 'booked',
  google_event_id text,
  notes           text,
  created_at      timestamptz default now()
);
create index if not exists idx_appointments_date on public.appointments(date);
create index if not exists idx_appointments_user on public.appointments(user_id);

-- ============================================================
--  CANCELLED_AT / CANCELLED_BY – auto-stamp the moment status becomes
--  'cancelled' and the name of the Google account that did it (whoever's own
--  session performed the update — the admin's or the client's own), so the
--  admin panel can show and sort by when a booking was cancelled and by whom,
--  regardless of which code path (client or admin) cancelled it. Read from
--  the request's own auth (auth.uid()), not from anything the client sends,
--  so it can't be spoofed.
-- ============================================================
alter table public.appointments add column if not exists cancelled_at timestamptz;
alter table public.appointments add column if not exists cancelled_by text;

-- NO_SHOW_AT – when Moriya marked a past appointment 'no_show' (the client
-- neither came nor cancelled in time). The client then owes its full price at
-- her next appointment: js/no-show.js works out which appointment carries the
-- fee — her earliest standing one that starts after this moment — so nothing
-- else is written at booking time. Cleared when Moriya undoes the mark.
alter table public.appointments add column if not exists no_show_at timestamptz;

create or replace function public.appointments_set_cancelled_at()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    new.cancelled_at := now();
    -- Same name the clients table shows: profiles.full_name for whoever is
    -- logged in right now, falling back to their email if it isn't set.
    new.cancelled_by := coalesce(
      (select full_name from public.profiles where id = auth.uid()),
      auth.jwt() ->> 'email'
    );
  elsif new.status is distinct from 'cancelled' then
    new.cancelled_at := null;
    new.cancelled_by := null;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_appointments_cancelled_at on public.appointments;
create trigger trg_appointments_cancelled_at
  before update on public.appointments
  for each row execute function public.appointments_set_cancelled_at();

-- ============================================================
--  LAST APPOINTMENT – keep profiles.last_appointment in sync
--  Definition: the latest appointment (date + time) among a user's
--  'booked' (upcoming) or 'done' (already happened) appointments.
--  Cancelled and no-show appointments are excluded. Times are read as
--  Israel local wall-time and stored as a proper timestamptz.
-- ============================================================
create or replace function public.refresh_last_appointment(p_user uuid)
returns void
language sql security definer set search_path = public
as $$
  update public.profiles p
  set last_appointment = (
    select max((a.date + a.start_time) at time zone 'Asia/Jerusalem')
    from public.appointments a
    where a.user_id = p_user
      and a.status in ('booked', 'done')
  )
  where p.id = p_user;
$$;

-- Recompute for the affected user(s) on any insert/update/delete.
create or replace function public.appointments_touch_last()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if (tg_op = 'DELETE') then
    perform public.refresh_last_appointment(old.user_id);
    return old;
  end if;
  perform public.refresh_last_appointment(new.user_id);
  -- If the appointment was reassigned to another user, refresh the old one too.
  if (tg_op = 'UPDATE' and old.user_id is distinct from new.user_id) then
    perform public.refresh_last_appointment(old.user_id);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_appointments_last on public.appointments;
create trigger trg_appointments_last
  after insert or update or delete on public.appointments
  for each row execute function public.appointments_touch_last();

-- One-time backfill for appointments that already exist.
update public.profiles p
set last_appointment = sub.last_appt
from (
  select user_id,
         max((date + start_time) at time zone 'Asia/Jerusalem') as last_appt
  from public.appointments
  where status in ('booked', 'done') and user_id is not null
  group by user_id
) sub
where p.id = sub.user_id;

-- ============================================================
--  CLIENT APPOINTMENT GUARD – what a client may do to her own rows.
--  RLS lets a client insert and update her own appointments (the booking and
--  "התורים שלי" pages write straight from the browser), but RLS can't say which
--  columns or values. Without this, a client with some technical know-how could
--  mark a visit 'done', book inside 48h without approval, or move a booking
--  that's already locked. Moriya (is_admin) and the server's own service-role
--  calls (no logged-in user) are never limited.
--  A 10-minute grace on the 48h line keeps a client who opened the page just
--  before it from being refused.
-- ============================================================
create or replace function public.guard_client_appointment()
returns trigger
language plpgsql
as $$
declare
  lock_edge timestamptz := now() + interval '48 hours' - interval '10 minutes';
  new_start timestamptz := (new.date + new.start_time) at time zone 'Asia/Jerusalem';
  old_start timestamptz;
begin
  if public.is_admin() or auth.uid() is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status not in ('booked', 'pending_urgent_approval') then
      raise exception 'appointment status % not allowed', new.status using errcode = '42501';
    end if;
    if new_start <= now() then
      raise exception 'appointment must be in the future' using errcode = '42501';
    end if;
    -- Inside 48h it always waits for Moriya, whatever the page sent.
    if new.status = 'booked' and new_start < lock_edge then
      new.status := 'pending_urgent_approval';
    end if;
    return new;
  end if;

  -- UPDATE
  old_start := (old.date + old.start_time) at time zone 'Asia/Jerusalem';
  if new.user_id is distinct from old.user_id then
    raise exception 'appointment owner cannot change' using errcode = '42501';
  end if;

  -- Undoing her own cancel a moment later: the page does this when the
  -- calendar event couldn't be removed, so the two stay in agreement.
  if old.status = 'cancelled' then
    if new.status in ('booked', 'pending_approval')
       and old.cancelled_at > now() - interval '5 minutes'
       and (new.date, new.start_time, new.duration_min, new.total_price, new.services, new.google_event_id)
           is not distinct from
           (old.date, old.start_time, old.duration_min, old.total_price, old.services, old.google_event_id) then
      return new;
    end if;
    raise exception 'cancelled appointment cannot change' using errcode = '42501';
  end if;

  if old.status not in ('booked', 'pending_approval', 'pending_urgent_approval') then
    raise exception 'appointment can no longer be changed' using errcode = '42501';
  end if;

  -- Cancelling: only the status changes, and only outside 48h — except a
  -- request still awaiting Moriya, which she may always withdraw.
  if new.status = 'cancelled' then
    if (new.date, new.start_time, new.duration_min, new.total_price, new.services, new.google_event_id)
       is distinct from
       (old.date, old.start_time, old.duration_min, old.total_price, old.services, old.google_event_id) then
      raise exception 'cancel may only change the status' using errcode = '42501';
    end if;
    if old.status <> 'pending_urgent_approval' and old_start < lock_edge then
      raise exception 'too late to cancel' using errcode = '42501';
    end if;
    return new;
  end if;

  -- Rescheduling / changing treatments.
  if old.status = 'pending_urgent_approval'
     or new.status not in ('booked', 'pending_approval') then
    raise exception 'appointment status change not allowed' using errcode = '42501';
  end if;
  if new.google_event_id is distinct from old.google_event_id then
    raise exception 'calendar link cannot change' using errcode = '42501';
  end if;
  if old_start < lock_edge then
    raise exception 'too late to change' using errcode = '42501';
  end if;
  if new_start < lock_edge then
    raise exception 'new time is less than 48 hours away' using errcode = '42501';
  end if;
  -- An addition still awaiting approval stays awaiting it, even if a later
  -- small edit on its own wouldn't need approval.
  if old.status = 'pending_approval' then
    new.status := 'pending_approval';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_appointments_guard_client on public.appointments;
create trigger trg_appointments_guard_client
  before insert or update on public.appointments
  for each row execute function public.guard_client_appointment();

-- ============================================================
--  4) WAITLIST – Phase 1: a client registers interest in a fully-booked
--     Friday. When that date changes (a cancellation, a reschedule, or Moriya
--     editing its hours), netlify/functions/waitlist-notify.js emails the admin
--     the not-yet-notified waiters whose requested treatment (duration_min)
--     now fits (stamping notified_at) or falls at most 15 minutes short
--     (stamping near_notified_at), in signup order with the times for each,
--     so each entry is emailed at most once per kind. No slot is reserved for anyone – see js/admin.js's manual
--     "הודיעי ללקוחה" button. Phase 2 (a real timed hold) may replace this.
-- ============================================================
create table if not exists public.waitlist (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  client_name  text not null,
  client_phone text not null,
  date         date not null,
  -- waiting | notified | cancelled
  status       text not null default 'waiting',
  notified_at  timestamptz,
  created_at   timestamptz default now()
);
-- What she was trying to book when the day was full for her. An opening only
-- counts as hers once it fits duration_min; null (rows from before this was
-- recorded) is never auto-emailed, since no opening can be matched to her.
alter table public.waitlist add column if not exists duration_min integer;
alter table public.waitlist add column if not exists services     text;
-- Set once an opening at most 15 minutes short of her treatment was emailed.
-- Separate from notified_at, so a real fit later is still emailed.
alter table public.waitlist add column if not exists near_notified_at timestamptz;
-- At most one active registration per client per date.
create unique index if not exists idx_waitlist_active_unique
  on public.waitlist(user_id, date) where status = 'waiting';
create index if not exists idx_waitlist_date on public.waitlist(date);

-- ============================================================
--  5) TREATMENTS – admin overrides/additions on top of the built-in catalogue
--     The base catalogue (base treatments, hand add-ons, feet add-ons, the
--     קישוט picker's options) lives in js/treatments.js. A row here either
--     patches an existing entry by id ('override'/'deco_option' with that id),
--     or adds a brand new one ('custom'/'deco_option' with a fresh id). An
--     empty table means "no changes" – the site behaves exactly as the code
--     defaults describe. See js/treatments.js for how rows are merged in.
-- ============================================================
create table if not exists public.treatments (
  id          text primary key,
  kind        text not null default 'override', -- 'override' | 'custom' | 'deco_option'
  section     text,                              -- 'hand' | 'feet' (only for kind='custom')
  emoji       text,
  name        text,
  "desc"      text,
  time_min    int,
  price       numeric,
  active      boolean not null default true,
  sort_order  int not null default 0,
  created_at  timestamptz default now()
);

-- ============================================================
--  6) REVIEWS – one general review per client about the salon/treatment,
--     not tied to any specific appointment. Shown on the public site below
--     the gallery. A client may write and later edit her own review (upsert
--     on user_id); the admin can hide/restore or delete any review. Writing
--     is gated by having at least one real past visit (see the insert/update
--     policy below), so it can't be faked by someone who never booked.
-- ============================================================
create table if not exists public.reviews (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null unique references auth.users(id) on delete cascade,
  -- Snapshot of "first name + last initial" at write/edit time, e.g. "גילה ד." –
  -- like appointments.client_name, this doesn't live-join profiles.
  client_name text not null,
  rating      int not null check (rating between 1 and 5),
  body        text,
  status      text not null default 'visible', -- 'visible' | 'hidden'
  created_at  timestamptz default now(),
  updated_at  timestamptz default now()
);
create index if not exists idx_reviews_status on public.reviews(status);

-- Bump updated_at on every edit, so an edited review sorts back to the top
-- of the public "newest first" list.
create or replace function public.reviews_touch_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_reviews_updated_at on public.reviews;
create trigger trg_reviews_updated_at
  before update on public.reviews
  for each row execute function public.reviews_touch_updated_at();

-- ============================================================
--  ROW LEVEL SECURITY
-- ============================================================
alter table public.profiles     enable row level security;
alter table public.availability enable row level security;
alter table public.treatments   enable row level security;
alter table public.appointments enable row level security;
alter table public.reviews      enable row level security;
alter table public.waitlist     enable row level security;

-- ----- PROFILES -----
drop policy if exists "profiles_select" on public.profiles;
create policy "profiles_select" on public.profiles
  for select using (id = auth.uid() or public.is_admin());

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles
  for update using (id = auth.uid()) with check (id = auth.uid());

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles
  for insert with check (id = auth.uid());

-- The admin manages the feet gel-polish flag from the dashboard and renames
-- clients there (turning a Google name in English into the Hebrew one she uses),
-- both of which mean updating other people's profiles. Permissive policies are
-- OR-ed, so this adds to profiles_update_own rather than replacing it.
drop policy if exists "profiles_admin_update" on public.profiles;
create policy "profiles_admin_update" on public.profiles
  for update using (public.is_admin()) with check (public.is_admin());

-- ----- AVAILABILITY (everyone reads open hours; only admin writes) -----
drop policy if exists "availability_read" on public.availability;
create policy "availability_read" on public.availability
  for select using (true);

drop policy if exists "availability_admin_write" on public.availability;
create policy "availability_admin_write" on public.availability
  for all using (public.is_admin()) with check (public.is_admin());

-- ----- TREATMENTS (everyone reads the catalogue; only admin edits it) -----
drop policy if exists "treatments_read" on public.treatments;
create policy "treatments_read" on public.treatments
  for select using (true);

drop policy if exists "treatments_admin_write" on public.treatments;
create policy "treatments_admin_write" on public.treatments
  for all using (public.is_admin()) with check (public.is_admin());

-- ----- APPOINTMENTS -----
drop policy if exists "appointments_select" on public.appointments;
create policy "appointments_select" on public.appointments
  for select using (user_id = auth.uid() or public.is_admin());

-- logged-in users can create their own appointment
drop policy if exists "appointments_insert_own" on public.appointments;
create policy "appointments_insert_own" on public.appointments
  for insert with check (user_id = auth.uid());

-- a user can update (e.g. cancel) their own; admin can update anything
drop policy if exists "appointments_update" on public.appointments;
create policy "appointments_update" on public.appointments
  for update using (user_id = auth.uid() or public.is_admin());

-- only admin can delete
drop policy if exists "appointments_admin_delete" on public.appointments;
create policy "appointments_admin_delete" on public.appointments
  for delete using (public.is_admin());

-- ----- REVIEWS -----
-- Everyone (including logged-out visitors) reads visible reviews; the author
-- also sees her own even while hidden; the admin sees everything.
drop policy if exists "reviews_select" on public.reviews;
create policy "reviews_select" on public.reviews
  for select using (status = 'visible' or user_id = auth.uid() or public.is_admin());

-- A client may only write/update her own review, and only once she has at
-- least one real past visit (not cancelled/rejected/no-show, and its start
-- time has already passed) – this is the only gate; no specific appointment
-- is recorded.
drop policy if exists "reviews_insert_own" on public.reviews;
create policy "reviews_insert_own" on public.reviews
  for insert with check (
    user_id = auth.uid()
    and exists (
      select 1 from public.appointments a
      where a.user_id = auth.uid()
        and a.status not in ('cancelled', 'rejected', 'no_show', 'pending_urgent_approval')
        and ((a.date + a.start_time) at time zone 'Asia/Jerusalem') < now()
    )
  );

drop policy if exists "reviews_update_own" on public.reviews;
create policy "reviews_update_own" on public.reviews
  for update using (user_id = auth.uid()) with check (user_id = auth.uid());

-- The admin hides/restores a review by flipping its status; permissive
-- policies are OR-ed, so this adds to reviews_update_own rather than
-- replacing it.
drop policy if exists "reviews_admin_update" on public.reviews;
create policy "reviews_admin_update" on public.reviews
  for update using (public.is_admin()) with check (public.is_admin());

drop policy if exists "reviews_delete" on public.reviews;
create policy "reviews_delete" on public.reviews
  for delete using (user_id = auth.uid() or public.is_admin());

-- ----- WAITLIST -----
-- A client sees/creates only her own registrations; admin sees all. Self-
-- cancel is a status flip to 'cancelled' (see appointments_update above for
-- the same pattern), and the admin also updates status/notified_at from the
-- dashboard, so both are covered by one permissive "own or admin" policy.
-- No delete policy – rows are never removed, only soft-cancelled.
drop policy if exists "waitlist_select_own" on public.waitlist;
create policy "waitlist_select_own" on public.waitlist
  for select using (user_id = auth.uid() or public.is_admin());

drop policy if exists "waitlist_insert_own" on public.waitlist;
create policy "waitlist_insert_own" on public.waitlist
  for insert with check (user_id = auth.uid());

drop policy if exists "waitlist_update_own" on public.waitlist;
create policy "waitlist_update_own" on public.waitlist
  for update using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());

-- ============================================================
--  CLIENTS REPORT – one readable row per client
--  View it any time:  select * from public.clients_report;
--  security_invoker keeps the underlying RLS in force, so only an
--  admin sees every client (a client querying it sees only themselves).
-- ============================================================
-- Dropped rather than replaced: "create or replace view" can only append
-- columns at the end, so re-running this file after a column is added in the
-- middle would fail.
drop view if exists public.clients_report;
create view public.clients_report
with (security_invoker = true) as
select
  p.full_name                                              as "שם",
  p.phone                                                  as "טלפון",
  p.email                                                  as "אימייל",
  -- Times are truncated to whole seconds (no sub-second digits) for readability.
  date_trunc('second', p.created_at)                       as "נרשם/ה",
  date_trunc('second', p.last_login)                       as "התחברות אחרונה",
  date_trunc('second', p.last_appointment)                 as "תור אחרון",
  count(a.id) filter (where a.status in ('booked','done')) as "סה""כ תורים",
  count(a.id) filter (where a.status = 'done')             as "בוצעו",
  count(a.id) filter (where a.status = 'cancelled')        as "בוטלו",
  p.feet_gel_allowed                                       as "לק ג'ל ברגליים",
  p.id                                                     as "user_id"
from public.profiles p
left join public.appointments a on a.user_id = p.id
group by p.id
order by p.last_appointment desc nulls last;

-- ============================================================
--  Done. Tables: profiles, availability, appointments, waitlist, treatments,
--  reviews. View: clients_report.
-- ============================================================
