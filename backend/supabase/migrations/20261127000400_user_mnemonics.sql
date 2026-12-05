create table public.user_mnemonics (
  user_id uuid not null references auth.users(id) on delete cascade,
  level text not null check (level in ('n5', 'n4', 'n3', 'n2', 'n1')),
  kanji_id text not null check (
    char_length(kanji_id) between 1 and 128
    and kanji_id !~ E'\\x00'
  ),
  mnemonic text not null check (mnemonic !~ E'\\x00'),
  deleted boolean not null default false,
  client_updated_at timestamptz not null check (
    client_updated_at >= timestamptz '0001-01-01 00:00:00+00'
    and client_updated_at < timestamptz '10000-01-01 00:00:00+00'
  ),
  server_updated_at timestamptz not null,
  primary key (user_id, level, kanji_id),
  check (
    (deleted and char_length(mnemonic) between 0 and 1000)
    or (not deleted and char_length(mnemonic) between 1 and 1000)
  )
);

create unique index on public.user_mnemonics (user_id, server_updated_at);

create function jlpt_private.apply_user_mnemonic_write()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.user_id is distinct from old.user_id
       or new.level is distinct from old.level
       or new.kanji_id is distinct from old.kanji_id then
      raise check_violation using message = 'Mnemonic identity cannot change';
    end if;
    if new.client_updated_at <= old.client_updated_at then
      return null;
    end if;
  end if;

  if new.user_id is not null and (auth.uid() is null or auth.uid() = new.user_id) then
    insert into jlpt_private.progress_cursors as cursor_state (user_id, table_name, stamp)
      values (new.user_id, tg_table_name, clock_timestamp())
      on conflict (user_id, table_name) do update
      set stamp = greatest(clock_timestamp(), cursor_state.stamp + interval '1 microsecond')
      returning stamp into new.server_updated_at;
  end if;
  return new;
end;
$$;

create trigger progress_lock before insert or update on public.user_mnemonics
  for each statement execute function jlpt_private.lock_progress_writer();

create trigger progress_write before insert or update on public.user_mnemonics
  for each row execute function jlpt_private.apply_user_mnemonic_write();

alter table public.user_mnemonics enable row level security;
revoke all on table public.user_mnemonics from public, anon, authenticated, service_role;

grant select,
  insert (user_id, level, kanji_id, mnemonic, deleted, client_updated_at),
  update (user_id, level, kanji_id, mnemonic, deleted, client_updated_at)
on public.user_mnemonics to authenticated;

create policy own_confirmed_select on public.user_mnemonics
  for select to authenticated
  using (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

create policy own_confirmed_insert on public.user_mnemonics
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

create policy own_confirmed_update on public.user_mnemonics
  for update to authenticated
  using (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()))
  with check (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

revoke execute on function jlpt_private.apply_user_mnemonic_write()
  from public, anon, authenticated, service_role;
