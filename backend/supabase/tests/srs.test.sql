begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data) values
  ('50000000-0000-4000-8000-000000000001', 'srs_a@example.test', now(), '{"provider":"email"}', '{"username":"srs_user_a"}'),
  ('50000000-0000-4000-8000-000000000002', 'srs_b@example.test', now(), '{"provider":"email"}', '{"username":"srs_user_b"}'),
  ('50000000-0000-4000-8000-000000000003', 'srs_unconfirmed@example.test', null, '{"provider":"email"}', '{"username":"srs_pending"}');

-- SEC-T07 (1): Unconfirmed email user cannot insert srs_cards or srs_reviews
set local role authenticated;
select set_config('request.jwt.claim.sub', '50000000-0000-4000-8000-000000000003', true);
select throws_ok(
  $$insert into srs_cards (
      user_id, level, card_type, item_id, state, stability, difficulty, reps, lapses, due_at, client_updated_at
    ) values (
      auth.uid(), 'n4', 'vocab', 'vocab-1', 2, 3.5, 5.0, 1, 0, '2026-11-30T08:00:00Z', '2026-11-27T08:00:00Z'
    )$$,
  '42501',
  null,
  'SEC-T07: unconfirmed user cannot insert srs_cards'
);
select throws_ok(
  $$insert into srs_reviews (
      id, user_id, level, card_type, item_id, rating, state_before, state_after,
      stability_after, difficulty_after, duration_ms, client_updated_at
    ) values (
      '60000000-0000-4000-8000-000000000001', auth.uid(), 'n4', 'vocab', 'vocab-1', 3, 0, 2,
      3.5, 5.0, 1200, '2026-11-27T08:00:00Z'
    )$$,
  '42501',
  null,
  'SEC-T07: unconfirmed user cannot insert srs_reviews'
);

-- Confirmed User A inserts valid srs_cards and srs_reviews
select set_config('request.jwt.claim.sub', '50000000-0000-4000-8000-000000000001', true);
select lives_ok(
  $$insert into srs_cards (
      user_id, level, card_type, item_id, state, stability, difficulty, reps, lapses, due_at, last_review_at, client_updated_at
    ) values (
      auth.uid(), 'n4', 'vocab', 'vocab-1', 2, 3.5, 5.0, 1, 0, '2026-11-30T08:00:00Z', '2026-11-27T08:00:00Z', '2026-11-27T08:00:00Z'
    )$$,
  'confirmed user A can insert valid srs_card'
);
select lives_ok(
  $$insert into srs_reviews (
      id, user_id, level, card_type, item_id, rating, state_before, state_after,
      stability_after, difficulty_after, duration_ms, client_updated_at
    ) values (
      '60000000-0000-4000-8000-000000000002', auth.uid(), 'n4', 'vocab', 'vocab-1', 3, 0, 2,
      3.5, 5.0, 1200, '2026-11-27T08:00:00Z'
    )$$,
  'confirmed user A can insert valid srs_review'
);

-- SEC-T07 (2): Reject writing server_updated_at directly
select throws_ok(
  $$insert into srs_cards (
      user_id, level, card_type, item_id, state, stability, difficulty, reps, lapses, due_at, client_updated_at, server_updated_at
    ) values (
      auth.uid(), 'n4', 'vocab', 'vocab-2', 2, 3.5, 5.0, 1, 0, '2026-11-30T08:00:00Z', '2026-11-27T08:00:00Z', '2100-01-01T00:00:00Z'
    )$$,
  '42501',
  null,
  'SEC-T07: cannot set srs_cards.server_updated_at directly'
);
select throws_ok(
  $$insert into srs_reviews (
      id, user_id, level, card_type, item_id, rating, state_before, state_after,
      stability_after, difficulty_after, duration_ms, client_updated_at, server_updated_at
    ) values (
      '60000000-0000-4000-8000-000000000003', auth.uid(), 'n4', 'vocab', 'vocab-1', 3, 0, 2,
      3.5, 5.0, 1200, '2026-11-27T08:00:00Z', '2100-01-01T00:00:00Z'
    )$$,
  '42501',
  null,
  'SEC-T07: cannot set srs_reviews.server_updated_at directly'
);

-- SEC-T07 (3): CHECK constraints (negative stability, NaN, Infinity, invalid rating)
select throws_ok(
  $$insert into srs_cards (
      user_id, level, card_type, item_id, state, stability, difficulty, reps, lapses, due_at, client_updated_at
    ) values (
      auth.uid(), 'n4', 'vocab', 'vocab-bad-1', 2, -1, 5, 1, 0, now(), now()
    )$$,
  '23514',
  null,
  'SEC-T07: rejects negative stability'
);
select throws_ok(
  $$insert into srs_cards (
      user_id, level, card_type, item_id, state, stability, difficulty, reps, lapses, due_at, client_updated_at
    ) values (
      auth.uid(), 'n4', 'vocab', 'vocab-bad-2', 2, 'NaN'::double precision, 5, 1, 0, now(), now()
    )$$,
  '23514',
  null,
  'SEC-T07: rejects NaN stability'
);
select throws_ok(
  $$insert into srs_cards (
      user_id, level, card_type, item_id, state, stability, difficulty, reps, lapses, due_at, client_updated_at
    ) values (
      auth.uid(), 'n4', 'vocab', 'vocab-bad-3', 2, 'Infinity'::double precision, 5, 1, 0, now(), now()
    )$$,
  '23514',
  null,
  'SEC-T07: rejects Infinity stability'
);
select throws_ok(
  $$insert into srs_reviews (
      id, user_id, level, card_type, item_id, rating, state_before, state_after,
      stability_after, difficulty_after, duration_ms, client_updated_at
    ) values (
      '60000000-0000-4000-8000-000000000004', auth.uid(), 'n4', 'vocab', 'vocab-1', 5, 0, 1,
      1, 5, 1200, now()
    )$$,
  '23514',
  null,
  'SEC-T07: rejects rating 5'
);

-- SEC-T07 (4): srs_reviews is append-only (no UPDATE, no DELETE)
select throws_ok(
  $$update srs_reviews set rating = 4$$,
  '42501',
  null,
  'SEC-T07: srs_reviews is append-only (no UPDATE)'
);
select throws_ok(
  $$delete from srs_reviews$$,
  '42501',
  null,
  'SEC-T07: srs_reviews is append-only (no DELETE)'
);
select throws_ok(
  $$delete from srs_cards$$,
  '42501',
  null,
  'SEC-T07: cannot delete srs_cards'
);

-- SEC-T07 (5): srs_cards identity is immutable and LWW ignores older client_updated_at
select throws_ok(
  $$update srs_cards set card_type = 'kanji', client_updated_at = '2026-11-28T08:00:00Z'
    where level = 'n4' and card_type = 'vocab' and item_id = 'vocab-1'$$,
  '23514',
  'SRS card identity cannot change',
  'SEC-T07: srs_cards identity cannot change'
);
update srs_cards
  set stability = 99, client_updated_at = '2026-11-26T08:00:00Z'
  where level = 'n4' and card_type = 'vocab' and item_id = 'vocab-1';
select is(
  (select stability from srs_cards where level = 'n4' and card_type = 'vocab' and item_id = 'vocab-1'),
  3.5::double precision,
  'SEC-T07: stale LWW update on srs_cards is ignored'
);

-- SEC-T07 (6): Cross-user isolation
select set_config('request.jwt.claim.sub', '50000000-0000-4000-8000-000000000002', true);
select is((select count(*) from srs_cards), 0::bigint, 'SEC-T07: user B sees zero srs_cards of user A');
select is((select count(*) from srs_reviews), 0::bigint, 'SEC-T07: user B sees zero srs_reviews of user A');

-- Cascade delete check
reset role;
delete from auth.users where id = '50000000-0000-4000-8000-000000000001';
select is(
  (select count(*) from srs_cards where user_id = '50000000-0000-4000-8000-000000000001'),
  0::bigint,
  'auth user deletion cascades to srs_cards'
);
select is(
  (select count(*) from srs_reviews where user_id = '50000000-0000-4000-8000-000000000001'),
  0::bigint,
  'auth user deletion cascades to srs_reviews'
);

select * from finish();
rollback;
