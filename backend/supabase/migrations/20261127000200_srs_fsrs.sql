create table public.srs_cards (
  user_id uuid not null references auth.users(id) on delete cascade,
  level text not null check (level in ('n5', 'n4', 'n3', 'n2', 'n1')),
  card_type text not null check (card_type in ('vocab', 'kanji', 'compound', 'cloze')),
  item_id text not null check (
    char_length(item_id) between 1 and 128
    and item_id !~ E'\\x00'
  ),
  state smallint not null check (state in (0, 1, 2, 3)),
  stability double precision not null check (
    stability <> 'NaN'::double precision
    and stability <> 'Infinity'::double precision
    and stability <> '-Infinity'::double precision
    and stability between 0 and 100000
  ),
  difficulty double precision not null check (
    difficulty <> 'NaN'::double precision
    and difficulty <> 'Infinity'::double precision
    and difficulty <> '-Infinity'::double precision
    and difficulty between 0 and 10
  ),
  reps integer not null check (reps between 0 and 100000),
  lapses integer not null check (lapses between 0 and 100000),
  due_at timestamptz not null check (
    due_at >= timestamptz '0001-01-01 00:00:00+00'
    and due_at < timestamptz '10000-01-01 00:00:00+00'
  ),
  last_review_at timestamptz check (
    last_review_at is null
    or (
      last_review_at >= timestamptz '0001-01-01 00:00:00+00'
      and last_review_at < timestamptz '10000-01-01 00:00:00+00'
    )
  ),
  client_updated_at timestamptz not null check (
    client_updated_at >= timestamptz '0001-01-01 00:00:00+00'
    and client_updated_at < timestamptz '10000-01-01 00:00:00+00'
  ),
  server_updated_at timestamptz not null,
  primary key (user_id, level, card_type, item_id)
);

create table public.srs_reviews (
  id uuid primary key check (id::text ~ '^[0-9a-f-]{14}4[0-9a-f]{3}-[89ab]'),
  user_id uuid not null references auth.users(id) on delete cascade,
  level text not null check (level in ('n5', 'n4', 'n3', 'n2', 'n1')),
  card_type text not null check (card_type in ('vocab', 'kanji', 'compound', 'cloze')),
  item_id text not null check (
    char_length(item_id) between 1 and 128
    and item_id !~ E'\\x00'
  ),
  rating smallint not null check (rating in (1, 2, 3, 4)),
  state_before smallint not null check (state_before in (0, 1, 2, 3)),
  state_after smallint not null check (state_after in (0, 1, 2, 3)),
  stability_after double precision not null check (
    stability_after <> 'NaN'::double precision
    and stability_after <> 'Infinity'::double precision
    and stability_after <> '-Infinity'::double precision
    and stability_after between 0 and 100000
  ),
  difficulty_after double precision not null check (
    difficulty_after <> 'NaN'::double precision
    and difficulty_after <> 'Infinity'::double precision
    and difficulty_after <> '-Infinity'::double precision
    and difficulty_after between 0 and 10
  ),
  duration_ms integer not null check (duration_ms between 0 and 3600000),
  client_updated_at timestamptz not null check (
    client_updated_at >= timestamptz '0001-01-01 00:00:00+00'
    and client_updated_at < timestamptz '10000-01-01 00:00:00+00'
  ),
  server_updated_at timestamptz not null
);

create unique index on public.srs_cards (user_id, server_updated_at);
create unique index on public.srs_reviews (user_id, server_updated_at);

create function jlpt_private.apply_srs_card_write()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' then
    if new.user_id is distinct from old.user_id
       or new.level is distinct from old.level
       or new.card_type is distinct from old.card_type
       or new.item_id is distinct from old.item_id then
      raise check_violation using message = 'SRS card identity cannot change';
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

create trigger progress_lock before insert or update on public.srs_cards
  for each statement execute function jlpt_private.lock_progress_writer();

create trigger progress_write before insert or update on public.srs_cards
  for each row execute function jlpt_private.apply_srs_card_write();

create trigger progress_lock before insert on public.srs_reviews
  for each statement execute function jlpt_private.lock_progress_writer();

create trigger progress_write before insert on public.srs_reviews
  for each row execute function jlpt_private.apply_progress_write();

alter table public.srs_cards enable row level security;
revoke all on table public.srs_cards from public, anon, authenticated, service_role;
grant select,
  insert (
    user_id, level, card_type, item_id, state, stability, difficulty,
    reps, lapses, due_at, last_review_at, client_updated_at
  ),
  update (
    user_id, level, card_type, item_id, state, stability, difficulty,
    reps, lapses, due_at, last_review_at, client_updated_at
  )
on public.srs_cards to authenticated;

create policy own_confirmed_select on public.srs_cards
  for select to authenticated
  using (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

create policy own_confirmed_insert on public.srs_cards
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

create policy own_confirmed_update on public.srs_cards
  for update to authenticated
  using (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()))
  with check (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

alter table public.srs_reviews enable row level security;
revoke all on table public.srs_reviews from public, anon, authenticated, service_role;
grant select,
  insert (
    id, user_id, level, card_type, item_id, rating,
    state_before, state_after, stability_after, difficulty_after,
    duration_ms, client_updated_at
  )
on public.srs_reviews to authenticated;

create policy own_confirmed_select on public.srs_reviews
  for select to authenticated
  using (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

create policy own_confirmed_insert on public.srs_reviews
  for insert to authenticated
  with check (user_id = (select auth.uid()) and (select jlpt_private.has_confirmed_email()));

revoke execute on function jlpt_private.apply_srs_card_write()
  from public, anon, authenticated, service_role;
