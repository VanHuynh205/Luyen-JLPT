begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data) values
  ('50000000-0000-4000-8000-000000000001', 'mnemonic_a@example.test', now(), '{"provider":"email"}', '{"username":"mnemonic_user_a"}'),
  ('50000000-0000-4000-8000-000000000002', 'mnemonic_b@example.test', now(), '{"provider":"email"}', '{"username":"mnemonic_user_b"}'),
  ('50000000-0000-4000-8000-000000000003', 'mnemonic_pending@example.test', null, '{"provider":"email"}', '{"username":"mnemonic_pending"}');

-- SEC-T07: Unconfirmed email user cannot insert or select user_mnemonics
set local role authenticated;
select set_config('request.jwt.claim.sub', '50000000-0000-4000-8000-000000000003', true);
select throws_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at) values
    (auth.uid(), 'n4', 'kanji-01', 'Mẹo chưa xác thực', '2026-11-27T08:00:00Z')$$,
  '42501',
  null,
  'SEC-T07: unconfirmed email user cannot insert user_mnemonics'
);
select is(
  (select count(*) from user_mnemonics),
  0::bigint,
  'SEC-T07: unconfirmed email user sees zero user_mnemonics rows'
);

-- Confirmed User 1 inserts and LWW-updates user_mnemonics
select set_config('request.jwt.claim.sub', '50000000-0000-4000-8000-000000000001', true);
select lives_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at) values
    (auth.uid(), 'n4', 'kanji-01', 'Người dưới mái nhà ăn cơm', '2026-11-27T08:00:00Z')$$,
  'confirmed user 1 can insert user_mnemonics'
);
select set_config(
  'test.mnemonic_cursor',
  (select server_updated_at::text from user_mnemonics where kanji_id = 'kanji-01'),
  true
);

-- Stale client_updated_at must not overwrite or advance server_updated_at
insert into user_mnemonics (user_id, level, kanji_id, mnemonic, deleted, client_updated_at) values
  (auth.uid(), 'n4', 'kanji-01', 'Bản cũ hơn', false, '2026-11-27T07:00:00Z')
  on conflict (user_id, level, kanji_id) do update set
    mnemonic = excluded.mnemonic,
    deleted = excluded.deleted,
    client_updated_at = excluded.client_updated_at;
select ok(
  (select mnemonic = 'Người dưới mái nhà ăn cơm'
     and server_updated_at = current_setting('test.mnemonic_cursor')::timestamptz
   from user_mnemonics where kanji_id = 'kanji-01'),
  'older client_updated_at does not overwrite or advance server_updated_at'
);

-- Newer client_updated_at updates row and advances server_updated_at monotonically
insert into user_mnemonics (user_id, level, kanji_id, mnemonic, deleted, client_updated_at) values
  (auth.uid(), 'n4', 'kanji-01', 'Bản mới hơn', false, '2026-11-27T09:00:00Z')
  on conflict (user_id, level, kanji_id) do update set
    mnemonic = excluded.mnemonic,
    deleted = excluded.deleted,
    client_updated_at = excluded.client_updated_at;
select ok(
  (select mnemonic = 'Bản mới hơn'
     and server_updated_at > current_setting('test.mnemonic_cursor')::timestamptz
   from user_mnemonics where kanji_id = 'kanji-01'),
  'newer client_updated_at updates mnemonic and advances server_updated_at'
);

-- Soft delete retains row and advances cursor
select set_config(
  'test.mnemonic_cursor_2',
  (select server_updated_at::text from user_mnemonics where kanji_id = 'kanji-01'),
  true
);
update user_mnemonics
  set mnemonic = '', deleted = true, client_updated_at = '2026-11-27T10:00:00Z'
  where kanji_id = 'kanji-01';
select ok(
  (select deleted = true
     and server_updated_at > current_setting('test.mnemonic_cursor_2')::timestamptz
   from user_mnemonics where kanji_id = 'kanji-01'),
  'soft-delete updates deleted flag and advances server_updated_at'
);

-- Identity immutability
select throws_ok(
  $$update user_mnemonics set kanji_id = 'kanji-02', client_updated_at = '2026-11-27T11:00:00Z' where kanji_id = 'kanji-01'$$,
  '23514',
  'Mnemonic identity cannot change',
  'mnemonic identity cannot change on update'
);

-- SEC-T07 validation checks
select throws_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at) values
    (auth.uid(), 'n4', 'kanji-long', repeat('a', 1001), '2026-11-27T08:00:00Z')$$,
  '23514',
  null,
  'SEC-T07: rejects mnemonic longer than 1000 chars'
);

select throws_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at) values
    (auth.uid(), 'n4', 'kanji-empty', '', '2026-11-27T08:00:00Z')$$,
  '23514',
  null,
  'SEC-T07: rejects empty mnemonic when not deleted'
);

-- PostgreSQL rejects NUL bytes in text via 54000 (null character not permitted) before CHECK evaluation
select throws_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at) values
    (auth.uid(), 'n4', 'kanji-nul', 'bad' || chr(0) || 'text', '2026-11-27T08:00:00Z')$$,
  '54000',
  null,
  'SEC-T07: rejects mnemonic containing NUL byte chr(0)'
);

select throws_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at) values
    (auth.uid(), 'n4', repeat('k', 129), 'Valid mnemonic', '2026-11-27T08:00:00Z')$$,
  '23514',
  null,
  'SEC-T07: rejects 129-character kanji_id'
);

select throws_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at) values
    (auth.uid(), 'n6', 'kanji-02', 'Invalid level', '2026-11-27T08:00:00Z')$$,
  '23514',
  null,
  'SEC-T07: rejects invalid JLPT level'
);

select throws_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at) values
    (auth.uid(), 'n4', 'kanji-02', 'Nonfinite time', 'infinity')$$,
  '23514',
  null,
  'SEC-T07: rejects nonfinite client_updated_at'
);

-- Column privilege & DELETE privilege checks
select throws_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at, server_updated_at) values
    (auth.uid(), 'n4', 'kanji-03', 'Spoof clock', '2026-11-27T08:00:00Z', '2100-01-01T00:00:00Z')$$,
  '42501',
  null,
  'SEC-T07: client cannot directly set server_updated_at'
);

select throws_ok(
  $$delete from user_mnemonics$$,
  '42501',
  null,
  'SEC-T07: client cannot DELETE from user_mnemonics'
);

-- Cross-user isolation: User 2 sees 0 rows and cannot overwrite User 1
select set_config('request.jwt.claim.sub', '50000000-0000-4000-8000-000000000002', true);
select is(
  (select count(*) from user_mnemonics),
  0::bigint,
  'SEC-T07: user 2 sees zero mnemonics belonging to user 1'
);
select throws_ok(
  $$insert into user_mnemonics (user_id, level, kanji_id, mnemonic, client_updated_at) values
    ('50000000-0000-4000-8000-000000000001', 'n4', 'kanji-spoof', 'Spoofed', '2026-11-27T12:00:00Z')$$,
  '42501',
  null,
  'SEC-T07: user 2 cannot insert mnemonic for user 1'
);
update user_mnemonics
  set mnemonic = 'Tampered', deleted = false, client_updated_at = '2026-11-27T12:00:00Z'
  where kanji_id = 'kanji-01';
select set_config('request.jwt.claim.sub', '50000000-0000-4000-8000-000000000001', true);
select is(
  (select deleted from user_mnemonics where kanji_id = 'kanji-01'),
  true,
  'SEC-T07: cross-user update did not alter user 1 mnemonic'
);

-- Cascade deletion check
reset role;
delete from auth.users where id = '50000000-0000-4000-8000-000000000001';
select is(
  (select count(*) from user_mnemonics where user_id = '50000000-0000-4000-8000-000000000001'),
  0::bigint,
  'auth user deletion cascades to user_mnemonics'
);

select * from finish();
rollback;
