alter table public.households add column setup_cancelled_at timestamptz;

create function public.cancel_empty_care_group_setup(g uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  caller uuid := auth.uid();
  draft public.households;
begin
  select * into draft from public.households where id = g for update;
  if caller is null or not found or not care_private.member_of(g, true) then
    raise exception 'Care Admin required';
  end if;

  if draft.setup_step <> 2 or draft.setup_cancelled_at is not null
    or exists (select from public.patients where household_id = g)
    or exists (select from public.memberships where household_id = g and user_id <> caller)
    or exists (select from public.care_invitations where household_id = g)
  then
    raise exception 'Only empty care groups can be cancelled during setup.';
  end if;

  -- Retain the audit record and any original group metadata.
  update public.households set setup_cancelled_at = now() where id = g;
  update public.memberships set active = false where household_id = g and user_id = caller;
  update public.care_profiles set last_group = null where user_id = caller and last_group = g;
  insert into public.care_audit(household_id,actor,action,subject)
    values (g, caller, 'cancel_setup', g);
  return jsonb_build_object('id', g);
end;
$$;
revoke all on function public.cancel_empty_care_group_setup(uuid) from public, anon;
grant execute on function public.cancel_empty_care_group_setup(uuid) to authenticated;
