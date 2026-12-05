create table public.notebooks (
  id uuid primary key check (
    id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (
    char_length(title) between 1 and 120
    and title !~ E'\\x00'
  ),
  description text not null default '' check (
    char_length(description) <= 500
    and description !~ E'\\x00'
  ),
  deleted_at timestamptz check (
    deleted_at is null
    or (
      deleted_at >= timestamptz '0001-01-01 00:00:00+00'
      and deleted_at < timestamptz '10000-01-01 00:00:00+00'
    )
  ),
  client_updated_at timestamptz not null check (
    client_updated_at >= timestamptz '0001-01-01 00:00:00+00'
    and client_updated_at < timestamptz '10000-01-01 00:00:00+00'
  ),
  server_updated_at timestamptz not null,
  unique (user_id, id)
);

create unique index on public.notebooks (user_id, server_updated_at);
create index on public.notebooks (user_id) where deleted_at is null;

create table public.notebook_items (
  id uuid primary key check (
    id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
  ),
  user_id uuid not null,
  notebook_id uuid not null,
  item_type text not null check (
    item_type in ('vocab', 'kanji', 'compound', 'grammar', 'cloze', 'custom')
  ),
  item_ref_id text check (
    item_ref_id is null
    or (
      char_length(item_ref_id) between 1 and 128
      and item_ref_id !~ E'\\x00'
    )
  ),
  front text not null check (
    char_length(front) between 1 and 200
    and front !~ E'\\x00'
  ),
  reading text not null default '' check (
    char_length(reading) <= 200
    and reading !~ E'\\x00'
  ),
  han_viet text not null default '' check (
    char_length(han_viet) <= 120
    and han_viet !~ E'\\x00'
  ),
  meaning text not null check (
    char_length(meaning) between 1 and 500
    and meaning !~ E'\\x00'
  ),
  note text not null default '' check (
    char_length(note) <= 1000
    and note !~ E'\\x00'
  ),
  payload jsonb not null default '{}'::jsonb check (
    jsonb_typeof(payload) = 'object'
    and octet_length(payload::text) <= 4096
  ),
  deleted_at timestamptz check (
    deleted_at is null
    or (
      deleted_at >= timestamptz '0001-01-01 00:00:00+00'
      and deleted_at < timestamptz '10000-01-01 00:00:00+00'
    )
  ),
  client_updated_at timestamptz not null check (
    client_updated_at >= timestamptz '0001-01-01 00:00:00+00'
    and client_updated_at < timestamptz '10000-01-01 00:00:00+00'
  ),
  server_updated_at timestamptz not null,
  foreign key (user_id, notebook_id) references public.notebooks(user_id, id) on delete cascade
);

create unique index on public.notebook_items (user_id, server_updated_at);
create index on public.notebook_items (user_id, notebook_id) where deleted_at is null;

create function jlpt_private.apply_notebook_write()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  active_count bigint;
begin
  if tg_op = 'UPDATE' then
    if new.user_id is distinct from old.user_id
       or new.id is distinct from old.id then
      raise check_violation using message = 'Notebook identity cannot change';
    end if;
    if tg_table_name = 'notebook_items'
       and (to_jsonb(new)->>'notebook_id') is distinct from (to_jsonb(old)->>'notebook_id') then
      raise check_violation using message = 'Notebook item parent cannot change';
    end if;
    if new.client_updated_at <= old.client_updated_at then
      return null;
    end if;
  end if;

  if (tg_op = 'INSERT' and new.deleted_at is null)
     or (tg_op = 'UPDATE' and old.deleted_at is not null and new.deleted_at is null) then
    if tg_table_name = 'notebooks' then
      -- Skip quota check on INSERT ... ON CONFLICT DO UPDATE targeting an already-active row.
      if tg_op = 'UPDATE'
         or not exists (
           select 1 from public.notebooks
           where user_id = new.user_id and id = new.id and deleted_at is null
         ) then
        select count(*) into active_count
        from public.notebooks
        where user_id = new.user_id and deleted_at is null;
        if active_count >= 200 then
          raise check_violation using message = 'Active notebook limit (200) exceeded';
        end if;
      end if;
    elsif tg_table_name = 'notebook_items' then
      if tg_op = 'UPDATE'
         or not exists (
           select 1 from public.notebook_items
           where user_id = new.user_id and id = new.id and deleted_at is null
         ) then
        select count(*) into active_count
        from public.notebook_items
        where user_id = new.user_id and deleted_at is null;
        if active_count >= 20000 then
          raise check_violation using message = 'Active notebook item limit (20000) exceeded';
        end if;
      end if;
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

create trigger progress_lock before insert or update on public.notebooks
  for each statement execute function jlpt_private.lock_progress_writer();

create trigger progress_write before insert or update on public.notebooks
  for each row execute function jlpt_private.apply_notebook_write();

create trigger progress_lock before insert or update on public.notebook_items
  for each statement execute function jlpt_private.lock_progress_writer();

create trigger progress_write before insert or update on public.notebook_items
  for each row execute function jlpt_private.apply_notebook_write();

alter table public.notebooks enable row level security;
revoke all on table public.notebooks from public, anon, authenticated, service_role;

grant select,
  insert (id, user_id, title, description, deleted_at, client_updated_at),
  update (id, user_id, title, description, deleted_at, client_updated_at)
on public.notebooks to authenticated;

create policy own_confirmed_select on public.notebooks
  for select to authenticated
  using (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

create policy own_confirmed_insert on public.notebooks
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

create policy own_confirmed_update on public.notebooks
  for update to authenticated
  using (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()))
  with check (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

alter table public.notebook_items enable row level security;
revoke all on table public.notebook_items from public, anon, authenticated, service_role;

grant select,
  insert (
    id, user_id, notebook_id, item_type, item_ref_id,
    front, reading, han_viet, meaning, note, payload,
    deleted_at, client_updated_at
  ),
  update (
    id, user_id, notebook_id, item_type, item_ref_id,
    front, reading, han_viet, meaning, note, payload,
    deleted_at, client_updated_at
  )
on public.notebook_items to authenticated;

create policy own_confirmed_select on public.notebook_items
  for select to authenticated
  using (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

create policy own_confirmed_insert on public.notebook_items
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

create policy own_confirmed_update on public.notebook_items
  for update to authenticated
  using (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()))
  with check (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

revoke execute on function jlpt_private.apply_notebook_write()
  from public, anon, authenticated, service_role;
