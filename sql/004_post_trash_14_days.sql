-- Supabase SQL Editor: run the entire file before deploying the website.
-- Transactional archive; no change to existing posts or their contents.
begin;

create table if not exists public.post_trash (
  id text primary key,
  title text not null,
  post_type text not null,
  author text not null,
  post_data jsonb not null,
  deleted_by text not null,
  deleted_at timestamptz not null,
  expires_at timestamptz not null
);
create index if not exists post_trash_expires_at_idx on public.post_trash (expires_at);
alter table public.post_trash enable row level security;
revoke all on public.post_trash from public, anon, authenticated;
grant select, delete on public.post_trash to service_role;

-- Existing 5-day automatic dispatch expiry is deliberately excluded.
-- All other DELETE operations (including the previously deployed UI) archive
-- the complete database row in the same transaction.
create or replace function public.archive_deleted_post_14d()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  v_now timestamptz := clock_timestamp();
  v_member jsonb;
  v_actor text;
  v_author_id text := coalesce(nullif(to_jsonb(old)->>'author_id', ''), nullif(to_jsonb(old)->>'authorId', ''));
begin
  if left(old.type::text, 9) = 'dispatch_' and old.created_at::timestamptz < v_now - interval '120 hours' then
    return old;
  end if;

  if auth.role() = 'authenticated' then
    select to_jsonb(m) into v_member
      from public.members m where m.id::text = auth.uid()::text;
    if v_member is null
      or coalesce(v_member->>'isApproved', v_member->>'is_approved', 'false') <> 'true'
      or (v_author_id is not null and v_author_id <> auth.uid()::text)
      or (v_author_id is null and coalesce(old.author::text, '') <> coalesce(v_member->>'name', ''))
    then
      raise exception 'Only the approved author may delete this post.' using errcode = '42501';
    end if;
    v_actor := coalesce(v_member->>'name', '작성자') || ' (' || auth.uid()::text || ')';
  elsif auth.role() = 'service_role' or (auth.role() is null and session_user in ('postgres', 'supabase_admin')) then
    v_actor := '관리자';
  else
    raise exception 'Deletion not authorized.' using errcode = '42501';
  end if;

  insert into public.post_trash(id,title,post_type,author,post_data,deleted_by,deleted_at,expires_at)
  values (old.id::text,coalesce(old.title::text,''),coalesce(old.type::text,''),coalesce(old.author::text,''),
    to_jsonb(old),v_actor,v_now,v_now + interval '336 hours');
  return old;
end;
$$;
revoke all on function public.archive_deleted_post_14d() from public, anon, authenticated;
drop trigger if exists archive_deleted_post_14d on public.posts;
create trigger archive_deleted_post_14d before delete on public.posts
for each row execute function public.archive_deleted_post_14d();

-- Prevent a stale editor from re-inserting a still-trashed ID.
create or replace function public.prevent_trashed_post_reinsert()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.post_trash t where t.id = new.id::text) then
    raise exception 'Post is in the trash.' using errcode = '23505';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_trashed_post_reinsert() from public, anon, authenticated;
drop trigger if exists prevent_trashed_post_reinsert on public.posts;
create trigger prevent_trashed_post_reinsert before insert on public.posts
for each row execute function public.prevent_trashed_post_reinsert();

-- Client deletion requires this RPC so a missing migration cannot silently
-- cause permanent deletion. SECURITY INVOKER preserves existing RLS.
create or replace function public.trash_post(p_post_id text)
returns boolean language plpgsql security invoker set search_path = ''
as $$
declare v_count integer;
begin
  delete from public.posts where id::text = p_post_id;
  get diagnostics v_count = row_count;
  return v_count = 1;
end;
$$;
revoke all on function public.trash_post(text) from public, anon;
grant execute on function public.trash_post(text) to authenticated, service_role;

-- Atomic restore: lock, verify deadline, remove backup, reinsert entire row.
-- If insertion fails (including ID collision), the transaction rolls back.
create or replace function public.restore_trashed_post(p_post_id text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare v_data jsonb; v_expires timestamptz;
begin
  select post_data, expires_at into v_data, v_expires from public.post_trash
    where id = p_post_id for update;
  if not found or v_expires <= clock_timestamp() then return false; end if;
  delete from public.post_trash where id = p_post_id;
  insert into public.posts select (jsonb_populate_record(null::public.posts, v_data)).*;
  return true;
end;
$$;
revoke all on function public.restore_trashed_post(text) from public, anon, authenticated;
grant execute on function public.restore_trashed_post(text) to service_role;

create extension if not exists pg_cron;
-- Named scheduling is idempotent: the same job is updated if rerun.
select cron.schedule('ourunion-trash-purge-14d', '*/15 * * * *',
  $$delete from public.post_trash where expires_at <= clock_timestamp()$$);
commit;
