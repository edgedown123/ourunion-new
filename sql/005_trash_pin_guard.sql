-- Run once in Supabase SQL Editor BEFORE changing the Vercel password.
-- Does not touch any posts, existing trash, or the 14-day cron job.
begin;

create table if not exists public.trash_pin_attempt_guard (
  singleton boolean primary key default true check (singleton),
  failures integer not null default 0 check (failures >= 0),
  locked_until timestamptz,
  last_failure_at timestamptz
);
alter table public.trash_pin_attempt_guard enable row level security;
revoke all on public.trash_pin_attempt_guard from public, anon, authenticated, service_role;
insert into public.trash_pin_attempt_guard(singleton) values (true)
on conflict (singleton) do nothing;

-- One shared gate for the single trash administrator, across all devices,
-- Vercel instances and IPs. PIN comparison itself is performed on the server;
-- the PIN is never stored in this table or passed to the database.
create or replace function public.check_trash_pin_attempt(p_matches boolean)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  v_failures integer;
  v_locked_until timestamptz;
  v_last_failure_at timestamptz;
  v_now timestamptz;
begin
  select failures, locked_until, last_failure_at
    into v_failures, v_locked_until, v_last_failure_at
    from public.trash_pin_attempt_guard
    where singleton = true for update;
  if not found then
    raise exception 'Trash PIN guard is not initialized';
  end if;
  v_now := clock_timestamp();

  -- Neither correct nor incorrect PINs are distinguishable while locked.
  if v_locked_until is not null and v_locked_until > v_now then
    return 'locked';
  end if;

  if p_matches is true then
    update public.trash_pin_attempt_guard
    set failures = 0, locked_until = null, last_failure_at = null
    where singleton = true;
    return 'ok';
  end if;

  if v_last_failure_at is null or v_last_failure_at < v_now - interval '48 hours' then
    v_failures := 0;
  end if;
  v_failures := least(v_failures + 1, 1000000);
  v_locked_until := null;
  if mod(v_failures, 5) = 0 then
    v_locked_until := v_now + case
      when v_failures = 5 then interval '15 minutes'
      when v_failures = 10 then interval '1 hour'
      else interval '24 hours' end;
  end if;

  update public.trash_pin_attempt_guard
  set failures = v_failures, locked_until = v_locked_until, last_failure_at = v_now
  where singleton = true;
  if v_locked_until is not null then return 'locked'; end if;
  return 'invalid';
end;
$$;
revoke all on function public.check_trash_pin_attempt(boolean) from public, anon, authenticated, service_role;
grant execute on function public.check_trash_pin_attempt(boolean) to service_role;
commit;
