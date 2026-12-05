insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'audio-packs',
  'audio-packs',
  false,
  52428800,
  array['audio/ogg', 'audio/opus', 'audio/webm', 'application/x-tar', 'application/json']
)
on conflict (id) do update
set
  public = false,
  file_size_limit = 52428800,
  allowed_mime_types = excluded.allowed_mime_types;

create policy audio_packs_confirmed_select
on storage.objects
for select
to authenticated
using (
  bucket_id = 'audio-packs'
  and (select jlpt_private.has_confirmed_email())
  and name ~ '^[a-z0-9/_.-]+$'
  and position('..' in name) = 0
);

create table jlpt_private.audio_sign_rate_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  attempts integer not null,
  window_start timestamptz not null
);

create function public.consume_audio_sign_quota(p_user_id uuid)
returns table (allowed boolean, remaining integer)
language plpgsql security definer set search_path = ''
as $$
declare
  current_window timestamptz;
  next_attempts integer;
begin
  if p_user_id is null then
    return query select false, 0;
    return;
  end if;

  current_window := date_bin('1 hour', transaction_timestamp(), '2000-01-01 00:00:00+00');

  insert into jlpt_private.audio_sign_rate_limits as quota (user_id, attempts, window_start)
    values (p_user_id, 1, current_window)
    on conflict (user_id) do update
    set
      attempts = case
        when quota.window_start < current_window then 1
        else quota.attempts + 1
      end,
      window_start = case
        when quota.window_start < current_window then current_window
        else quota.window_start
      end
    where quota.window_start < current_window or quota.attempts < 30
    returning quota.attempts into next_attempts;

  if not found then
    return query select false, 0;
    return;
  end if;

  return query select true, greatest(0, 30 - next_attempts);
end;
$$;

revoke execute on function public.consume_audio_sign_quota(uuid) from public, anon, authenticated, service_role;
grant execute on function public.consume_audio_sign_quota(uuid) to service_role;
