-- Keep the original, single-use invitation token for QR scans and older links.
alter table public.care_invitations
  add column short_code text check (short_code ~ '^[0-9]{4}$'),
  alter column expires_at set default (now() + interval '30 minutes');
create unique index care_invitation_short_code on public.care_invitations(short_code)
  where short_code is not null;

create function care_private.allocate_invitation_code() returns text
language plpgsql set search_path = '' as $$
declare
  first_number integer := ('x' || left(replace(gen_random_uuid()::text, '-', ''), 7))::bit(28)::integer % 10000;
  candidate text;
begin
  -- Serialize allocation across groups. Reserve even used codes until expiry.
  perform pg_advisory_xact_lock(27122026, 1);
  update public.care_invitations set short_code = null where id in (
    select id from public.care_invitations where short_code is not null
      and expires_at <= clock_timestamp() for update skip locked
  );
  select lpad(((first_number + n) % 10000)::text, 4, '0') into candidate
    from generate_series(0, 9999) n
    where not exists (select from public.care_invitations i
      where i.short_code = lpad(((first_number + n) % 10000)::text, 4, '0'))
    order by n limit 1;
  return candidate;
end;
$$;
revoke all on function care_private.allocate_invitation_code() from public, anon, authenticated;

-- Existing open invitations keep their expiry and QR token.
do $$
declare invitation uuid; candidate text;
begin
  for invitation in select id from public.care_invitations
    where state = 'open' and expires_at > now() order by expires_at loop
    candidate := care_private.allocate_invitation_code();
    exit when candidate is null;
    update public.care_invitations set short_code = candidate where id = invitation;
  end loop;
end;
$$;

create table care_private.invitation_attempts (
  user_id uuid primary key references auth.users on delete cascade,
  window_start timestamptz not null,
  attempts integer not null
);
revoke all on care_private.invitation_attempts from public, anon, authenticated;

alter function public.care_action(text, uuid, uuid, jsonb) set schema care_private;
revoke all on function care_private.care_action(text, uuid, uuid, jsonb) from public, anon, authenticated;
create function public.care_action(op text, g uuid default null, p uuid default null, x jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  candidate text;
  token text;
  supplied text := trim(x->>'code');
  caller uuid := auth.uid();
begin
  if op = 'invite' then
    result := care_private.care_action(op, g, p, x);
    candidate := care_private.allocate_invitation_code();
    if candidate is null then raise exception 'All codes are in use. Try again later.'; end if;
    update public.care_invitations set short_code = candidate where code = result->>'code';
    return jsonb_build_object('code', candidate);
  end if;

  if op = 'join' and supplied ~ '^[0-9]{4}$' then
    if caller is null then raise exception 'Sign in to request membership'; end if;
    insert into care_private.invitation_attempts as a values (caller, now(), 1)
    on conflict (user_id) do update set
      attempts = case when a.window_start <= now() - interval '10 minutes' then 1 else a.attempts + 1 end,
      window_start = case when a.window_start <= now() - interval '10 minutes' then now() else a.window_start end
    where a.attempts < 5 or a.window_start <= now() - interval '10 minutes';
    if not found then return jsonb_build_object('error','Too many tries. Try again in 10 minutes.'); end if;
    select i.code into token from public.care_invitations i
      where i.short_code = supplied and i.state = 'open' and i.expires_at > now();
    -- Return errors as data so the attempt counter commits on unsuccessful guesses.
    if token is null then return jsonb_build_object('error','Invitation invalid, used or expired'); end if;
    begin
      return care_private.care_action(op, g, p, jsonb_build_object('code', token));
    exception when raise_exception then
      return jsonb_build_object('error', sqlerrm);
    when unique_violation then
      return jsonb_build_object('error','You already have a pending request.');
    end;
  end if;
  return care_private.care_action(op, g, p, x);
end;
$$;
revoke all on function public.care_action(text, uuid, uuid, jsonb) from public, anon;
grant execute on function public.care_action(text, uuid, uuid, jsonb) to authenticated;
