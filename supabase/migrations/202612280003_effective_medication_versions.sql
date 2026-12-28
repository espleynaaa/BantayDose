begin;

alter table public.medications
  add column effective_on date,
  add column superseded_at timestamptz;

create or replace function care_private.tick(g uuid) returns void
language plpgsql set search_path = public, pg_temp as $$
declare z text; today date; med medications; rec record;
begin
  select timezone into z from households where id = g;
  today := (now() at time zone z)::date;
  for med in select m.* from medications m join patients p on p.id = m.patient_id
    where m.household_id = g and not m.stopped and not p.archived
      and (m.superseded_at is null or m.superseded_at > today::timestamp at time zone z)
      and m.details ? 'times' and coalesce(m.generated_through, today - 1) < today + 1
    for update of m
  loop
    insert into doses(household_id, medication_id, scheduled_at)
    select g, med.id, (dt::date + tm::time) at time zone z
    from generate_series(
      greatest(coalesce(med.generated_through + 1, today), (med.details->>'start')::date, med.effective_on)::timestamp,
      least(today + 1, coalesce(nullif(med.details->>'end','')::date, today + 1))::timestamp,
      interval '1 day'
    ) dt
    cross join jsonb_array_elements_text(med.details->'times') tm
    where case med.details->>'frequency'
      when 'weekdays' then (med.details->'weekdays') @> jsonb_build_array(extract(dow from dt)::int)
      when 'daily' then true
      else (dt::date - greatest((med.details->>'start')::date, med.effective_on)) % ((med.details->>'interval')::int) = 0 end
      and (med.revised_at is null or (dt::date + tm::time) at time zone z >= med.revised_at)
      and (med.superseded_at is null or (dt::date + tm::time) at time zone z < med.superseded_at)
      and not exists (
        select from doses existing join medications previous on previous.id = existing.medication_id
        where previous.series_id = med.series_id and not existing.cancelled
          and existing.scheduled_at = (dt::date + tm::time) at time zone z)
    on conflict(medication_id, scheduled_at) do nothing;
    update medications set generated_through = today + 1 where id = med.id;
  end loop;

  for rec in select d.id, m.patient_id, m.name, d.scheduled_at, coalesce(mem.name,'family') as owner
    from doses d join medications m on m.id = d.medication_id
    left join memberships mem on mem.household_id = g and mem.user_id = d.owner_id
    where d.household_id = g and not d.cancelled and d.outcome is null and m.details->>'remind' = 'yes'
      and d.scheduled_at between now() - interval '1 day' and now() + interval '15 minutes'
  loop
    perform care_private.notify(g,rec.patient_id,rec.name||' · '||to_char(rec.scheduled_at at time zone z,'HH24:MI')||' · '||
      case when rec.scheduled_at < now() then 'Unconfirmed. Check with '||rec.owner else 'Due soon' end, null,
      rec.id::text||case when rec.scheduled_at < now() then '-overdue' else '-upcoming' end, rec.id);
  end loop;
end;
$$;

create function care_private.revise_medication_schedule(g uuid, p uuid, x jsonb)
returns jsonb language plpgsql set search_path = '' as $$
declare
  actor uuid := auth.uid();
  previous public.medications;
  zone text;
  local_today date;
  effective_day date := nullif(x->>'effective_on', '')::date;
  start_day date := nullif(x->>'start', '')::date;
  end_day date := nullif(x->>'end', '')::date;
  effective_at timestamptz;
  change_at timestamptz;
  replacement uuid;
  snapshot jsonb;
  rec public.doses;
  reason text := nullif(trim(x->>'change_reason'), '');
begin
  select timezone into zone from public.households where id = g for update;
  if actor is null or zone is null or not care_private.member_of(g, true) then
    raise exception 'Care Admin required';
  end if;
  change_at := clock_timestamp();
  local_today := (change_at at time zone zone)::date;
  select * into previous from public.medications where id = (x->>'id')::uuid
    and household_id = g and patient_id = p and not stopped and superseded_at is null for update;
  if not found then raise exception 'Schedule already changed'; end if;
  if previous.effective_on > local_today then raise exception 'Wait for the scheduled update to take effect before editing again.'; end if;
  if not exists (select from public.patients where id = p and household_id = g and not archived) then
    raise exception 'Choose an active patient';
  end if;
  if effective_day is null or effective_day < local_today or reason is null or length(reason) > 1500 then
    raise exception 'Choose an effective date and enter a reason for the schedule change.';
  end if;
  if start_day is distinct from (previous.details->>'start')::date and
    ((previous.details->>'start')::date <= local_today or exists (
      select from public.doses where medication_id = previous.id and not cancelled and scheduled_at <= change_at))
  then raise exception 'The start date cannot change after the schedule begins.'; end if;
  if start_day is null or end_day < greatest(start_day, effective_day - 1)
    or nullif(trim(x->>'name'),'') is null or nullif(trim(x->>'dosage'),'') is null
    or nullif(trim(x->>'strength'),'') is null or nullif(trim(x->>'form'),'') is null
    or coalesce(jsonb_array_length(x->'times'),0) not between 1 and 24
    or exists(select from jsonb_array_elements_text(x->'times') t where t !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
    or coalesce((x->>'interval')::int,0) not between 1 and 365
  then raise exception 'Check the medication instructions and dates'; end if;

  effective_at := greatest(change_at, effective_day::timestamp at time zone zone);
  select coalesce(jsonb_agg(jsonb_build_array(id, owner_id, handoff_to) order by id), '[]') into snapshot
    from public.doses where medication_id = previous.id and not cancelled and outcome is null
      and scheduled_at >= effective_at and (owner_id is not null or handoff_to is not null);
  if snapshot is distinct from coalesce(x->'reviewed_claims', '[]'::jsonb) then
    raise exception 'Dose responsibilities changed. Review the updated schedule again.';
  end if;
  if (effective_day = local_today or snapshot <> '[]'::jsonb)
    and coalesce(x->>'review_confirmed', '') <> 'yes' then
    raise exception 'Review the affected doses before confirming the update.';
  end if;
  if exists (select from public.doses where medication_id = previous.id and not cancelled and outcome is null
      and scheduled_at >= effective_at and handoff_to is not null)
    and coalesce(x->>'cancel_handoffs', '') <> 'yes' then
    raise exception 'Resolve or explicitly cancel affected handoffs.';
  end if;

  update public.medications set superseded_at = effective_at where id = previous.id;
  insert into public.medications(household_id, patient_id, name, appearance, details, series_id, revised_at, effective_on)
  values (g,p,trim(x->>'name'),previous.appearance,
    x - array['id','effective_on','reviewed_claims','review_confirmed','cancel_handoffs','change_reason'],
    previous.series_id,effective_at,effective_day) returning id into replacement;

  for rec in select * from public.doses where medication_id = previous.id and not cancelled
    and outcome is null and scheduled_at >= effective_at for update
  loop
    update public.doses set cancelled = true, handoff_to = null where id = rec.id;
    insert into public.dose_events(household_id,dose_id,actor_id,kind,occurred_at,details)
      values (g, rec.id, actor, 'schedule_cancelled', change_at,
        jsonb_build_object('notes',reason,'replacement_schedule',replacement,'previous_handoff_to',rec.handoff_to));
    if rec.owner_id is not null then
      perform care_private.notify(g,p,previous.name||' · Your claimed dose was cancelled by a schedule update',rec.owner_id,null,rec.id);
    end if;
    if rec.handoff_to is not null then
      perform care_private.notify(g,p,previous.name||' · A handoff was cancelled by a schedule update',rec.handoff_to,null,rec.id);
    end if;
  end loop;
  perform care_private.tick(g);
  perform care_private.notify(g,p,'Medication schedule changed');
  insert into public.care_audit(household_id,actor,action,subject)
    values (g,actor,'schedule_revision',replacement);
  return jsonb_build_object('id',replacement);
end;
$$;
revoke all on function care_private.revise_medication_schedule(uuid,uuid,jsonb) from public,anon,authenticated;

alter function public.care_action(text,uuid,uuid,jsonb) rename to care_action_before_schedule_versions;
alter function public.care_action_before_schedule_versions(text,uuid,uuid,jsonb) set schema care_private;
revoke all on function care_private.care_action_before_schedule_versions(text,uuid,uuid,jsonb) from public,anon,authenticated;
create function public.care_action(op text,g uuid default null,p uuid default null,x jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if op = 'medication' and nullif(x->>'id','') is not null then
    return care_private.revise_medication_schedule(g,p,x);
  end if;
  if op = 'stop' and nullif(x->>'id','') is not null and care_private.member_of(g,true) then
    perform id from public.households where id = g for update;
    if exists(select from public.medications m join public.households h on h.id = m.household_id
      where m.id = (x->>'id')::uuid and m.household_id = g and
        (m.superseded_at is not null or m.effective_on > (now() at time zone h.timezone)::date))
    then raise exception 'Schedule already changed'; end if;
  end if;
  return care_private.care_action_before_schedule_versions(op,g,p,x);
end;
$$;
revoke all on function public.care_action(text,uuid,uuid,jsonb) from public,anon;
grant execute on function public.care_action(text,uuid,uuid,jsonb) to authenticated;

commit;
