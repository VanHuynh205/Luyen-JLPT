begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data) values
  ('60000000-0000-4000-8000-000000000001', 'notebook_a@example.test', now(), '{"provider":"email"}', '{"username":"notebook_user_a"}'),
  ('60000000-0000-4000-8000-000000000002', 'notebook_b@example.test', now(), '{"provider":"email"}', '{"username":"notebook_user_b"}'),
  ('60000000-0000-4000-8000-000000000003', 'notebook_pending@example.test', null, '{"provider":"email"}', '{"username":"notebook_pending"}');

-- Test 1: Unconfirmed email user cannot insert or read notebooks
set local role authenticated;
select set_config('request.jwt.claim.sub', '60000000-0000-4000-8000-000000000003', true);
select throws_ok(
  $$insert into notebooks (id, user_id, title, description, client_updated_at) values
    ('61000000-0000-4000-8000-000000000001', auth.uid(), 'Sổ chưa xác thực', '', '2026-11-27T08:00:00Z')$$,
  '42501',
  null,
  'SEC-E11-01: unconfirmed email user cannot insert into notebooks'
);
select is(
  (select count(*) from notebooks),
  0::bigint,
  'SEC-E11-01: unconfirmed email user sees zero notebooks'
);

-- Test 2: User A creates notebook_a; User B cannot read/update it or insert items into it (composite FK IDOR 23503)
select set_config('request.jwt.claim.sub', '60000000-0000-4000-8000-000000000001', true);
select lives_ok(
  $$insert into notebooks (id, user_id, title, description, client_updated_at) values
    ('61000000-0000-4000-8000-000000000001', auth.uid(), 'Bài 38', 'Từ vựng hay quên', '2026-11-27T08:00:00Z')$$,
  'confirmed user A can insert notebook'
);
select lives_ok(
  $$insert into notebook_items (
      id, user_id, notebook_id, item_type, item_ref_id,
      front, reading, han_viet, meaning, note, payload, client_updated_at
    ) values (
      '62000000-0000-4000-8000-000000000001', auth.uid(), '61000000-0000-4000-8000-000000000001',
      'vocab', 'vocab-01', '届ける', 'とどける', 'GIỚI', 'giao đến', 'thường dùng cho bưu phẩm',
      '{"lesson":38}'::jsonb, '2026-11-27T08:01:00Z'
    )$$,
  'confirmed user A can insert notebook_item into own notebook'
);

select set_config('request.jwt.claim.sub', '60000000-0000-4000-8000-000000000002', true);
select is(
  (select count(*) from notebooks),
  0::bigint,
  'SEC-E11-01: user B sees zero notebooks belonging to user A'
);
select is(
  (select count(*) from notebook_items),
  0::bigint,
  'SEC-E11-01: user B sees zero notebook_items belonging to user A'
);
update notebooks
  set title = 'Tampered', client_updated_at = '2026-11-27T12:00:00Z'
  where id = '61000000-0000-4000-8000-000000000001';
select throws_ok(
  $$insert into notebook_items (
      id, user_id, notebook_id, item_type, front, meaning, client_updated_at
    ) values (
      '62000000-0000-4000-8000-000000000099', auth.uid(), '61000000-0000-4000-8000-000000000001',
      'vocab', 'IDOR', 'Chèn trái phép vào sổ của User A', '2026-11-27T08:05:00Z'
    )$$,
  '23503',
  null,
  'SEC-E11-01 / SEC-T07: composite FK (user_id, notebook_id) blocks user B inserting item into user A notebook'
);

-- Verify user A notebook was untouched by user B update
select set_config('request.jwt.claim.sub', '60000000-0000-4000-8000-000000000001', true);
select is(
  (select title from notebooks where id = '61000000-0000-4000-8000-000000000001'),
  'Bài 38',
  'SEC-E11-01: cross-user update did not alter user A notebook'
);

-- Test 3: CHECK constraints on lengths, item_type, payload size, and UUID v4
select throws_ok(
  $$insert into notebooks (id, user_id, title, description, client_updated_at) values
    ('61000000-0000-4000-8000-000000000002', auth.uid(), repeat('a', 121), '', '2026-11-27T08:00:00Z')$$,
  '23514',
  null,
  'SEC-E11-01: rejects notebook title > 120 chars'
);
select throws_ok(
  $$insert into notebooks (id, user_id, title, description, client_updated_at) values
    ('61000000-0000-4000-8000-000000000003', auth.uid(), 'Valid', repeat('d', 501), '2026-11-27T08:00:00Z')$$,
  '23514',
  null,
  'SEC-E11-01: rejects notebook description > 500 chars'
);
select throws_ok(
  $$insert into notebook_items (
      id, user_id, notebook_id, item_type, front, meaning, note, client_updated_at
    ) values (
      '62000000-0000-4000-8000-000000000002', auth.uid(), '61000000-0000-4000-8000-000000000001',
      'vocab', '猫', 'mèo', repeat('n', 1001), '2026-11-27T08:02:00Z'
    )$$,
  '23514',
  null,
  'SEC-E11-01: rejects notebook_item note > 1000 chars'
);
select throws_ok(
  $$insert into notebook_items (
      id, user_id, notebook_id, item_type, front, meaning, client_updated_at
    ) values (
      '62000000-0000-4000-8000-000000000003', auth.uid(), '61000000-0000-4000-8000-000000000001',
      'invalid', '猫', 'mèo', '2026-11-27T08:02:00Z'
    )$$,
  '23514',
  null,
  'SEC-E11-01: rejects invalid item_type'
);
select throws_ok(
  $$insert into notebook_items (
      id, user_id, notebook_id, item_type, front, meaning, payload, client_updated_at
    ) values (
      '62000000-0000-4000-8000-000000000004', auth.uid(), '61000000-0000-4000-8000-000000000001',
      'vocab', '猫', 'mèo', jsonb_build_object('blob', repeat('x', 4100)), '2026-11-27T08:02:00Z'
    )$$,
  '23514',
  null,
  'SEC-E11-01: rejects notebook_item payload > 4096 bytes'
);

-- Test 5: LWW ignores stale client_updated_at and column GRANT blocks server_updated_at writes
select set_config(
  'test.nb_cursor',
  (select server_updated_at::text from notebooks where id = '61000000-0000-4000-8000-000000000001'),
  true
);
insert into notebooks (id, user_id, title, description, client_updated_at) values
  ('61000000-0000-4000-8000-000000000001', auth.uid(), 'Cũ hơn', '', '2026-11-27T07:00:00Z')
  on conflict (id) do update set
    title = excluded.title,
    description = excluded.description,
    client_updated_at = excluded.client_updated_at;
select ok(
  (select title = 'Bài 38'
     and server_updated_at = current_setting('test.nb_cursor')::timestamptz
   from notebooks where id = '61000000-0000-4000-8000-000000000001'),
  'stale client_updated_at does not overwrite notebook or advance server_updated_at'
);

insert into notebooks (id, user_id, title, description, client_updated_at) values
  ('61000000-0000-4000-8000-000000000001', auth.uid(), 'Bài 38 (cập nhật)', 'Đã sửa', '2026-11-27T09:00:00Z')
  on conflict (id) do update set
    title = excluded.title,
    description = excluded.description,
    client_updated_at = excluded.client_updated_at;
select ok(
  (select title = 'Bài 38 (cập nhật)'
     and server_updated_at > current_setting('test.nb_cursor')::timestamptz
   from notebooks where id = '61000000-0000-4000-8000-000000000001'),
  'newer client_updated_at updates notebook and advances server_updated_at monotonically'
);

select throws_ok(
  $$insert into notebooks (id, user_id, title, description, client_updated_at, server_updated_at) values
    ('61000000-0000-4000-8000-000000000010', auth.uid(), 'Spoof', '', '2026-11-27T08:00:00Z', '2100-01-01T00:00:00Z')$$,
  '42501',
  null,
  'SEC-E11-01: client cannot directly write server_updated_at on notebooks'
);
select throws_ok(
  $$delete from notebooks$$,
  '42501',
  null,
  'SEC-E11-01: client cannot DELETE from notebooks'
);
select throws_ok(
  $$delete from notebook_items$$,
  '42501',
  null,
  'SEC-E11-01: client cannot DELETE from notebook_items'
);

-- Test 4: Abuse cap blocks 201st active notebook for a user (23514) while allowing upsert of existing active notebook
select set_config('request.jwt.claim.sub', '60000000-0000-4000-8000-000000000002', true);
insert into notebooks (id, user_id, title, description, client_updated_at)
select
  ('63000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
  auth.uid(),
  'Sổ ' || g::text,
  '',
  '2026-11-27T08:00:00Z'::timestamptz + make_interval(secs => g)
from generate_series(1, 200) as g;

select lives_ok(
  $$insert into notebooks (id, user_id, title, description, client_updated_at) values
    ('63000000-0000-4000-8000-000000000001', auth.uid(), 'Sổ 1 (cập nhật tại hạn mức)', '', '2026-11-27T09:00:00Z')
    on conflict (id) do update set
      title = excluded.title,
      description = excluded.description,
      deleted_at = excluded.deleted_at,
      client_updated_at = excluded.client_updated_at$$,
  'upsert updating an existing active notebook succeeds at 200 active quota'
);
select is(
  (select title from notebooks where id = '63000000-0000-4000-8000-000000000001'),
  'Sổ 1 (cập nhật tại hạn mức)',
  'existing active notebook title updated cleanly at quota'
);

select throws_ok(
  $$insert into notebooks (id, user_id, title, description, client_updated_at) values
    ('63000000-0000-4000-8000-000000000201', auth.uid(), 'Sổ 201', '', '2026-11-27T09:00:00Z')$$,
  '23514',
  'Active notebook limit (200) exceeded',
  'SEC-E11-01: blocks 201st active notebook for same user'
);

-- Soft-delete one notebook, fill quota with 201st, then verify restoring soft-deleted via upsert still enforces quota
insert into notebooks (id, user_id, title, description, deleted_at, client_updated_at) values
  ('63000000-0000-4000-8000-000000000002', auth.uid(), 'Sổ 2', '', '2026-11-27T09:05:00Z', '2026-11-27T09:05:00Z')
  on conflict (id) do update set
    deleted_at = excluded.deleted_at,
    client_updated_at = excluded.client_updated_at;

select lives_ok(
  $$insert into notebooks (id, user_id, title, description, client_updated_at) values
    ('63000000-0000-4000-8000-000000000201', auth.uid(), 'Sổ 201', '', '2026-11-27T09:06:00Z')$$,
  '201st notebook succeeds once one slot is soft-deleted'
);

select throws_ok(
  $$insert into notebooks (id, user_id, title, description, deleted_at, client_updated_at) values
    ('63000000-0000-4000-8000-000000000002', auth.uid(), 'Khôi phục sổ 2', '', null, '2026-11-27T09:10:00Z')
    on conflict (id) do update set
      title = excluded.title,
      deleted_at = excluded.deleted_at,
      client_updated_at = excluded.client_updated_at$$,
  '23514',
  'Active notebook limit (200) exceeded',
  'restoring a soft-deleted notebook via upsert still enforces 200 active quota'
);

-- Verify notebook_items follows the same upsert-on-existing-active pattern
select lives_ok(
  $$insert into notebook_items (
      id, user_id, notebook_id, item_type, front, meaning, client_updated_at
    ) values (
      '64000000-0000-4000-8000-000000000001', auth.uid(), '63000000-0000-4000-8000-000000000001',
      'vocab', '食べる', 'ăn', '2026-11-27T09:11:00Z'
    )
    on conflict (id) do update set
      meaning = excluded.meaning,
      client_updated_at = excluded.client_updated_at$$,
  'user B inserts active notebook_item'
);
select lives_ok(
  $$insert into notebook_items (
      id, user_id, notebook_id, item_type, front, meaning, client_updated_at
    ) values (
      '64000000-0000-4000-8000-000000000001', auth.uid(), '63000000-0000-4000-8000-000000000001',
      'vocab', '食べる', 'ăn (cập nhật)', '2026-11-27T09:12:00Z'
    )
    on conflict (id) do update set
      meaning = excluded.meaning,
      client_updated_at = excluded.client_updated_at$$,
  'upsert updating an existing active notebook_item succeeds'
);

-- Cascade deletion check
reset role;
delete from auth.users where id = '60000000-0000-4000-8000-000000000001';
select is(
  (select count(*) from notebooks where user_id = '60000000-0000-4000-8000-000000000001'),
  0::bigint,
  'auth user deletion cascades to notebooks'
);
select is(
  (select count(*) from notebook_items where user_id = '60000000-0000-4000-8000-000000000001'),
  0::bigint,
  'auth user deletion cascades to notebook_items'
);

select * from finish();
rollback;
