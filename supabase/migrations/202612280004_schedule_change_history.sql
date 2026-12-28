begin;

alter table public.care_audit add column details jsonb not null default '{}'::jsonb;
create index care_audit_schedule_history on public.care_audit(household_id,created_at desc,id desc)
  where action='schedule_revision';

-- Let assigned caregivers see schedule changes for their patients while keeping
-- the rest of the household audit stream restricted to Care Admins.
create policy schedule_audit_read on public.care_audit for select to authenticated
  using (action in ('schedule_revision','stop')
    and care_private.member_of(household_id)
    and care_private.can_patient((details->>'patient_id')::uuid));

-- Backfill version context for changes already saved by the previous migration.
update public.care_audit a set details = jsonb_build_object(
  'patient_id', current_version.patient_id,
  'version_id', current_version.id,
  'previous_version_id', previous_version.id,
  'medication_name', current_version.name,
  'previous', jsonb_build_object('name', previous_version.name, 'details', previous_version.details),
  'updated', jsonb_build_object('name', current_version.name, 'details', current_version.details),
  'effective_on', current_version.effective_on,
  'modified_at', a.created_at,
  'actor_id', a.actor,
  'reason', coalesce((select e.details->>'notes' from public.dose_events e
    where e.details->>'replacement_schedule' = a.subject::text order by e.occurred_at desc limit 1),
    'Schedule updated')
)
from public.medications current_version
left join lateral (
  select old.* from public.medications old
  where old.series_id = current_version.series_id and old.id <> current_version.id
  order by old.superseded_at desc nulls last limit 1
) previous_version on true
where a.action = 'schedule_revision' and a.subject = current_version.id
  and a.details = '{}'::jsonb;

update public.care_audit a set details = jsonb_build_object(
  'patient_id', current_version.patient_id,
  'version_id', current_version.id,
  'previous_version_id', current_version.id,
  'medication_name', current_version.name,
  'previous', jsonb_build_object('name', current_version.name, 'details', current_version.details, 'stopped', false),
  'updated', jsonb_build_object('name', current_version.name, 'details', current_version.details, 'stopped', true),
  'effective_on', (a.created_at at time zone h.timezone)::date,
  'modified_at', a.created_at,
  'actor_id', a.actor,
  'reason', 'Medication discontinued'
)
from public.medications current_version join public.households h on h.id=current_version.household_id
where a.action='stop' and a.subject=current_version.id and a.household_id=current_version.household_id
  and current_version.stopped and a.details='{}'::jsonb;

create or replace function public.care_action(op text,g uuid default null,p uuid default null,x jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb; current_version public.medications; previous_version public.medications; zone text;
begin
  if op = 'medication' and nullif(x->>'id','') is not null then
    result := care_private.revise_medication_schedule(g,p,x);
    select * into current_version from public.medications where id = (result->>'id')::uuid and household_id = g;
    select * into previous_version from public.medications
      where series_id = current_version.series_id and id <> current_version.id
      order by superseded_at desc nulls last limit 1;
    update public.care_audit set details = jsonb_build_object(
      'patient_id', current_version.patient_id,
      'version_id', current_version.id,
      'previous_version_id', previous_version.id,
      'medication_name', current_version.name,
      'previous', jsonb_build_object('name', previous_version.name, 'details', previous_version.details),
      'updated', jsonb_build_object('name', current_version.name, 'details', current_version.details),
      'effective_on', current_version.effective_on,
      'modified_at', created_at,
      'actor_id', auth.uid(),
      'reason', nullif(trim(x->>'change_reason'), '')
    )
    where household_id = g and actor = auth.uid() and action = 'schedule_revision'
      and subject = current_version.id and details = '{}'::jsonb;
    return result;
  end if;
  if op = 'stop' and nullif(x->>'id','') is not null and care_private.member_of(g,true) then
    select timezone into zone from public.households where id=g for update;
    if exists(select from public.medications m join public.households h on h.id = m.household_id
      where m.id = (x->>'id')::uuid and m.household_id = g and
        (m.superseded_at is not null or m.effective_on > (now() at time zone h.timezone)::date))
    then raise exception 'Schedule already changed'; end if;
    select * into previous_version from public.medications where id=(x->>'id')::uuid
      and household_id=g and patient_id=p and not stopped for update;
    if not found then raise exception 'Schedule already changed'; end if;
    result := care_private.care_action_before_schedule_versions(op,g,p,x);
    select * into current_version from public.medications where id=previous_version.id;
    update public.care_audit set details=jsonb_build_object(
      'patient_id', current_version.patient_id,
      'version_id', current_version.id,
      'previous_version_id', previous_version.id,
      'medication_name', current_version.name,
      'previous', jsonb_build_object('name', previous_version.name, 'details', previous_version.details, 'stopped', false),
      'updated', jsonb_build_object('name', current_version.name, 'details', current_version.details, 'stopped', true),
      'effective_on', (created_at at time zone zone)::date,
      'modified_at', created_at,
      'actor_id', auth.uid(),
      'reason', coalesce(nullif(trim(x->>'change_reason'), ''), 'Medication discontinued')
    ) where household_id=g and actor=auth.uid() and action='stop'
      and subject=current_version.id and details='{}'::jsonb;
    return result;
  end if;
  return care_private.care_action_before_schedule_versions(op,g,p,x);
end;
$$;
revoke all on function public.care_action(text,uuid,uuid,jsonb) from public,anon;
grant execute on function public.care_action(text,uuid,uuid,jsonb) to authenticated;

create or replace function public.group_workspace(g uuid default null) returns jsonb
language sql stable security invoker set search_path=public,pg_temp as $$
select jsonb_build_object(
 'groups',coalesce((select jsonb_agg(to_jsonb(h)||jsonb_build_object('role',m.role) order by h.name) from households h join memberships m on m.household_id=h.id where m.user_id=auth.uid() and m.active),'[]'),
 'requests',coalesce((select jsonb_agg(to_jsonb(r)) from membership_requests r where r.user_id=auth.uid() or r.household_id=g),'[]'),
 'patients',coalesce((select jsonb_agg(to_jsonb(p) order by p.name) from patients p where p.household_id=g),'[]'),
 'members',coalesce((select jsonb_agg(to_jsonb(m) order by m.name) from memberships m where m.household_id=g),'[]'),
 'assignments',coalesce((select jsonb_agg(to_jsonb(a)) from patient_caregivers a join patients p on p.id=a.patient_id where p.household_id=g),'[]'),
 'medications',coalesce((select jsonb_agg(to_jsonb(m) order by m.name) from medications m where m.household_id=g),'[]'),
 'doses',coalesce((select jsonb_agg(to_jsonb(d) order by d.scheduled_at) from doses d where d.household_id=g),'[]'),
 'events',coalesce((select jsonb_agg(to_jsonb(e) order by e.occurred_at desc,e.id desc) from dose_events e where e.household_id=g),'[]'),
 'schedule_changes',coalesce((select jsonb_agg(to_jsonb(a) order by a.created_at desc,a.id desc)
   from care_audit a where a.household_id=g and a.action in ('schedule_revision','stop')),'[]'),
 'invitations',coalesce((select jsonb_agg(to_jsonb(i) order by expires_at desc) from care_invitations i where i.household_id=g),'[]'),
 'preferences',coalesce((select jsonb_agg(to_jsonb(f)) from care_preferences f join patients p on p.id=f.patient_id where p.household_id=g),'[]'),
 'notifications',coalesce((select jsonb_agg(to_jsonb(n) order by n.id desc) from (select * from care_notifications where household_id=g order by id desc limit 100)n),'[]'),
 'now',now())
$$;
revoke all on function public.group_workspace(uuid) from public,anon;
grant execute on function public.group_workspace(uuid) to authenticated;

commit;
