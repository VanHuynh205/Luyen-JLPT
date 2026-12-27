begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data) values
  ('60000000-0000-4000-8000-000000000001', 'limit_a@example.test', now(), '{"provider":"email"}', '{"username":"limit_user_a"}'),
  ('60000000-0000-4000-8000-000000000002', 'limit_b@example.test', now(), '{"provider":"email"}', '{"username":"limit_user_b"}');

select is(
  (select array_agg(tgrelid::regclass::text order by tgrelid::regclass::text)
   from pg_trigger where tgname = 'row_limit'),
  (select array_agg(c.oid::regclass::text order by c.oid::regclass::text)
   from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'user_id'
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname <> 'profiles'),
  'every table that holds many rows per user has a row limit'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', '60000000-0000-4000-8000-000000000001', true);

select lives_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at)
    select auth.uid(), 'n4', 'kanji-' || n, 'x', '2026-12-27T08:00:00Z'
    from generate_series(1, 10000) as n$$,
  'an account can write up to the limit'
);
select throws_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at)
    values (auth.uid(), 'n4', 'kanji-extra', 'x', '2026-12-27T08:00:00Z')$$,
  '23514',
  'Row limit (10000) for user_mnemonics exceeded',
  'an account cannot write past the limit'
);
select lives_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at)
    values (auth.uid(), 'n4', 'kanji-1', 'y', '2026-12-27T09:00:00Z')
    on conflict (user_id, level, kanji_id) do update set
      mnemonic = excluded.mnemonic, client_updated_at = excluded.client_updated_at$$,
  'an account at the limit can still edit its rows'
);

-- An account can be over the limit when the limit is introduced or lowered.
reset role;
alter table user_mnemonics disable trigger row_limit;
insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at)
  values ('60000000-0000-4000-8000-000000000001', 'n4', 'kanji-extra', 'x', '2026-12-27T08:00:00Z');
alter table user_mnemonics enable trigger row_limit;
set local role authenticated;
select lives_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at)
    values (auth.uid(), 'n4', 'kanji-1', 'z', '2026-12-27T10:00:00Z')
    on conflict (user_id, level, kanji_id) do update set
      mnemonic = excluded.mnemonic, client_updated_at = excluded.client_updated_at$$,
  'an account over the limit can still edit its rows'
);

select set_config('request.jwt.claim.sub', '60000000-0000-4000-8000-000000000002', true);
select lives_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at)
    values (auth.uid(), 'n4', 'kanji-1', 'x', '2026-12-27T08:00:00Z')$$,
  'a full account does not block other accounts'
);

select * from finish();
rollback;
