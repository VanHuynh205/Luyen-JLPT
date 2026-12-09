begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
select no_plan();

insert into auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data) values
  ('10000000-0000-4000-8000-000000000001', 'audio_ok@example.test', now(), '{"provider":"email"}', '{"username":"audio_ok"}'),
  ('10000000-0000-4000-8000-000000000003', 'audio_pending@example.test', null, '{"provider":"email"}', '{"username":"audio_pending"}')
on conflict (id) do nothing;

-- SEC-T06(a): Bucket audio-packs is private with 50 MiB file_size_limit
select is(
  (select public from storage.buckets where id = 'audio-packs'),
  false,
  'SEC-T06: audio-packs bucket must be private (public = false)'
);
select is(
  (select file_size_limit from storage.buckets where id = 'audio-packs'),
  52428800::bigint,
  'SEC-T06: audio-packs bucket file_size_limit must be 52428800'
);

-- Seed both a vocab audio pack object and a local-only exam audio pack object as superuser/postgres
insert into storage.objects (bucket_id, name, owner)
values
  ('audio-packs', 'n4/audio-n4-vocab-1.0.0.tar', null),
  ('audio-packs', 'n4/audio-n4-exams-1.0.0.tar', null)
on conflict do nothing;

-- SEC-T06(b): Unconfirmed user cannot SELECT from audio-packs
set local role authenticated;
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000003', true);
select is(
  (select count(*) from storage.objects where bucket_id = 'audio-packs'),
  0::bigint,
  'SEC-T06: unconfirmed email user sees 0 rows in audio-packs'
);

-- SEC-T06(c): Confirmed user can SELECT valid vocab path, cannot SELECT local-only exam path, cannot INSERT/UPDATE/DELETE
select set_config('request.jwt.claim.sub', '10000000-0000-4000-8000-000000000001', true);
select is(
  (select count(*) from storage.objects where bucket_id = 'audio-packs' and name = 'n4/audio-n4-vocab-1.0.0.tar'),
  1::bigint,
  'SEC-T06: confirmed user can SELECT valid vocab object in audio-packs'
);
select is(
  (select count(*) from storage.objects where bucket_id = 'audio-packs' and name = 'n4/audio-n4-exams-1.0.0.tar'),
  0::bigint,
  'SEC-T06: confirmed user sees 0 rows for local-only audio-n4-exams in audio-packs'
);
select throws_ok(
  $$insert into storage.objects (bucket_id, name) values ('audio-packs', 'n4/malicious.opus')$$,
  '42501',
  null,
  'SEC-T06: authenticated user cannot INSERT into audio-packs'
);
-- Without an UPDATE RLS policy on storage.objects, Postgres silently affects 0 rows
update storage.objects
  set name = 'n4/hijacked.tar'
  where bucket_id = 'audio-packs' and name = 'n4/audio-n4-vocab-1.0.0.tar';
select ok(
  (select count(*) = 1 from storage.objects where bucket_id = 'audio-packs' and name = 'n4/audio-n4-vocab-1.0.0.tar')
    and (select count(*) = 0 from storage.objects where bucket_id = 'audio-packs' and name = 'n4/hijacked.tar'),
  'SEC-T06: authenticated user cannot UPDATE audio-packs'
);
select throws_ok(
  $$delete from storage.objects where bucket_id = 'audio-packs' and name = 'n4/audio-n4-vocab-1.0.0.tar'$$,
  '42501',
  null,
  'SEC-T06: authenticated user cannot DELETE from audio-packs'
);

-- SEC-T06(d): authenticated role cannot call consume_audio_sign_quota directly
select throws_ok(
  $$select * from public.consume_audio_sign_quota('10000000-0000-4000-8000-000000000001'::uuid)$$,
  '42501',
  null,
  'SEC-T06: authenticated role cannot execute consume_audio_sign_quota'
);

-- SEC-T06(e): service_role quota allows 1..30 and denies call 31
reset role;
set local role service_role;
select is(
  (
    select count(*)
    from generate_series(1, 30) as g
    cross join lateral public.consume_audio_sign_quota(
      case when g > 0 then '10000000-0000-4000-8000-000000000001'::uuid end
    ) as q
    where q.allowed = true and q.remaining = 30 - g
  ),
  30::bigint,
  'SEC-T06: consume_audio_sign_quota allows first 30 requests per hour'
);
select ok(
  (select allowed = false and remaining = 0 from public.consume_audio_sign_quota('10000000-0000-4000-8000-000000000001'::uuid)),
  'SEC-T06: consume_audio_sign_quota denies 31st request in same hour'
);

select * from finish();
rollback;
