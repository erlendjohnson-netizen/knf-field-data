-- KNF Field Data: keep edits that lose to a later one (Dec 2026). Safe to run more than once. Changes no records.
alter table public.records_history add column if not exists note text;

create or replace function public.records_stamp() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.created_uid := coalesce(auth.uid(), new.created_uid);
  else
    new.created_uid := case when auth.uid() is null then coalesce(new.created_uid, old.created_uid) else old.created_uid end;
    if new.updated_at < old.updated_at then
      -- an older edit arrived late: keep the newer one, but file the late one in the history,
      -- and stamp the record so the device that sent it downloads the version that won
      if tg_table_name = 'records' then
        insert into public.records_history (id, tbl, data, deleted, updated_at, updated_by, synced_by, note)
        values (new.id, new.tbl, new.data, new.deleted, new.updated_at, new.updated_by, auth.uid(), 'arrived late: a newer edit was kept');
      end if;
      old.synced_at := clock_timestamp();
      return old;
    end if;
    if new.deleted and not old.deleted and auth.uid() is not null
       and old.created_uid is distinct from auth.uid() and not public.is_staff() then
      old.synced_at := clock_timestamp();
      return old;
    end if;
  end if;
  new.synced_at := clock_timestamp();
  new.synced_by := auth.uid();
  return new;
end $$;
revoke execute on function public.records_stamp() from public, anon, authenticated;

create or replace function public.records_log() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.data = old.data and new.deleted = old.deleted and new.updated_at = old.updated_at then return new; end if;  -- nothing changed
  insert into public.records_history (id, tbl, data, deleted, updated_at, updated_by, synced_by)
  values (new.id, new.tbl, new.data, new.deleted, new.updated_at, new.updated_by, new.synced_by);
  return new;
end $$;
revoke execute on function public.records_log() from public, anon, authenticated;
