-- One account must not be able to fill the shared database. Every limit is far
-- above what years of daily study write. Rows marked as deleted count as well,
-- so repeated creating and deleting cannot get around the active-item limits.
create function jlpt_private.limit_user_rows()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  max_rows constant integer := tg_argv[0]::integer;
  owner uuid := auth.uid();
  over_limit boolean;
begin
  -- An upsert that only edits existing rows adds nothing, even in a full account.
  if owner is null or not exists (select 1 from added) then
    return null;
  end if;
  execute format(
    'select exists (select 1 from public.%I where user_id = $1 offset $2)',
    tg_table_name
  ) into over_limit using owner, max_rows;
  if over_limit then
    raise check_violation using message =
      format('Row limit (%s) for %s exceeded', max_rows, tg_table_name);
  end if;
  return null;
end;
$$;

revoke execute on function jlpt_private.limit_user_rows()
  from public, anon, authenticated, service_role;

-- The progress_lock triggers already make each account write one statement at a time.
do $$
declare
  relation text;
  max_rows integer;
begin
  for relation, max_rows in
    values
      ('card_status', 50000),
      ('grammar_learned', 10000),
      ('kanji_quiz_attempts', 10000),
      ('reading_attempts', 20000),
      ('exam_attempts', 5000),
      ('srs_cards', 50000),
      ('srs_reviews', 200000),
      ('user_mnemonics', 10000),
      ('notebooks', 2000),
      ('notebook_items', 60000)
  loop
    execute format(
      'create trigger row_limit after insert on public.%I
        referencing new table as added
        for each statement execute function jlpt_private.limit_user_rows(%L)',
      relation, max_rows
    );
  end loop;
end;
$$;
