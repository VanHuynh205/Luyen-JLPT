drop policy if exists audio_packs_confirmed_select on storage.objects;

create policy audio_packs_confirmed_select
on storage.objects
for select
to authenticated
using (
  bucket_id = 'audio-packs'
  and (select jlpt_private.has_confirmed_email())
  and name ~ '^n[34]/(?:audio-n[34]-vocab[-/.]|vocab/)[a-z0-9/_.-]{1,100}$'
  and position('..' in name) = 0
);
