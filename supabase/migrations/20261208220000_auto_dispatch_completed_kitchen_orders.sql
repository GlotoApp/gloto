alter table public.orders
  add column if not exists kitchen_completed_at timestamptz,
  add column if not exists kitchen_last_interaction_at timestamptz,
  add column if not exists kitchen_expired_at timestamptz;

update public.orders
set kitchen_completed_at = coalesce(kitchen_completed_at, updated_at, created_at, now()),
    kitchen_last_interaction_at = coalesce(
      kitchen_last_interaction_at,
      updated_at,
      created_at,
      now()
    )
where lower(trim(coalesce(status, ''))) = 'complete'
  and kitchen_completed_at is null;

update public.orders as order_row
set kitchen_completed_at = coalesce(
      order_row.kitchen_completed_at,
      dispatch.dispatch_started_at,
      order_row.updated_at,
      order_row.created_at,
      now()
    ),
    kitchen_last_interaction_at = coalesce(
      order_row.kitchen_last_interaction_at,
      dispatch.dispatch_started_at,
      order_row.updated_at,
      order_row.created_at,
      now()
    )
from public.courier_order_dispatches as dispatch
where dispatch.order_id = order_row.id
  and lower(trim(coalesce(order_row.status, ''))) = 'dispatched'
  and lower(trim(coalesce(order_row.delivery_status, ''))) = 'available'
  and order_row.kitchen_completed_at is null;

create index if not exists orders_kitchen_timeout_idx
  on public.orders (kitchen_completed_at)
  where status = 'complete'
    and kitchen_expired_at is null;

create or replace function public._kitchen_schedule_closing_at(
  p_business_id uuid,
  p_reference_at timestamptz
)
returns timestamptz
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  with reference as (
    select
      p_reference_at as reference_at,
      (p_reference_at at time zone 'America/Bogota')::date as reference_date
  ),
  candidate_dates as (
    select
      reference.reference_date + offsets.day_offset as business_date
    from reference
    cross join generate_series(-1, 0) as offsets(day_offset)
  ),
  daily_hours as (
    select
      candidate_dates.business_date,
      min(
        (candidate_dates.business_date + business_hours.open_time)
          at time zone 'America/Bogota'
      ) as opens_at,
      max(
        (
          candidate_dates.business_date
          + case when business_hours.close_day = 'next' then 1 else 0 end
          + business_hours.close_time
        ) at time zone 'America/Bogota'
      ) as closes_at
    from candidate_dates
    join public.business_hours
      on business_hours.business_id = p_business_id
      and business_hours.day_of_week =
        extract(isodow from candidate_dates.business_date)::integer
      and business_hours.is_open
    group by candidate_dates.business_date
  )
  select daily_hours.closes_at
  from daily_hours
  cross join reference
  where daily_hours.business_date = reference.reference_date
    or reference.reference_at between daily_hours.opens_at and daily_hours.closes_at
  order by
    case
      when reference.reference_at between daily_hours.opens_at and daily_hours.closes_at
        then 0
      else 1
    end,
    daily_hours.closes_at
  limit 1;
$function$;

revoke all on function public._kitchen_schedule_closing_at(uuid, timestamptz)
  from public, anon, authenticated;

create or replace function public._track_kitchen_order_activity()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if tg_op = 'INSERT' then
    if lower(trim(coalesce(new.status, ''))) = 'complete' then
      new.kitchen_completed_at := coalesce(new.kitchen_completed_at, now());
      new.kitchen_last_interaction_at := coalesce(
        new.kitchen_last_interaction_at,
        now()
      );
    end if;
    return new;
  end if;

  if auth.uid() is not null
    and lower(trim(coalesce(new.status, ''))) = 'complete' then
    new.kitchen_last_interaction_at := now();
  end if;

  if lower(trim(coalesce(new.status, ''))) = 'complete'
    and lower(trim(coalesce(old.status, ''))) <> 'complete' then
    new.kitchen_completed_at := now();
    new.kitchen_expired_at := null;
  end if;

  return new;
end;
$function$;

revoke all on function public._track_kitchen_order_activity()
  from public, anon, authenticated;

drop trigger if exists orders_track_kitchen_order_activity
  on public.orders;
create trigger orders_track_kitchen_order_activity
before insert or update
on public.orders
for each row
execute function public._track_kitchen_order_activity();

create or replace function public._track_kitchen_item_activity()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  affected_order_id uuid;
begin
  if auth.uid() is null then
    return null;
  end if;

  if tg_op = 'UPDATE'
    and (to_jsonb(new) - array[
      'kitchen_dispatched',
      'printing_status',
      'printed_at',
      'updated_at'
    ]) is not distinct from (to_jsonb(old) - array[
      'kitchen_dispatched',
      'printing_status',
      'printed_at',
      'updated_at'
    ]) then
    return null;
  end if;

  if tg_op = 'DELETE' then
    affected_order_id := old.order_id;
  else
    affected_order_id := new.order_id;
  end if;

  update public.orders
  set kitchen_last_interaction_at = now()
  where id = affected_order_id
    and lower(trim(coalesce(status, ''))) = 'complete'
    and kitchen_expired_at is null;

  if tg_op = 'UPDATE' and old.order_id is distinct from new.order_id then
    update public.orders
    set kitchen_last_interaction_at = now()
    where id = old.order_id
      and lower(trim(coalesce(status, ''))) = 'complete'
      and kitchen_expired_at is null;
  end if;

  return null;
end;
$function$;

revoke all on function public._track_kitchen_item_activity()
  from public, anon, authenticated;

drop trigger if exists order_items_track_kitchen_activity
  on public.order_items;
create trigger order_items_track_kitchen_activity
after insert or update or delete
on public.order_items
for each row
execute function public._track_kitchen_item_activity();

create or replace function public._auto_dispatch_completed_delivery_order()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if lower(trim(coalesce(new.status, ''))) <> 'complete'
    or old.status is not distinct from new.status
    or coalesce(new.is_reservation, false)
    or lower(trim(coalesce(new.order_type, ''))) not in ('delivery', 'domicilio')
    or lower(trim(coalesce(new.delivery_status, ''))) in (
      'assigned', 'picked_up', 'delivered', 'expired'
    )
    or new.delivery_courier_id is not null
    or new.public_courier_id is not null then
    return new;
  end if;

  update public.order_items
  set kitchen_dispatched = true
  where order_id = new.id
    and kitchen_dispatched is distinct from true;

  update public.order_batches as batch
  set dispatched_at = now()
  where batch.dispatched_at is null
    and batch.id in (
      select item.order_batch_id
      from public.order_items as item
      where item.order_id = new.id
        and item.order_batch_id is not null
    );

  new.kitchen_completed_at := coalesce(new.kitchen_completed_at, now());
  new.status := 'dispatched';
  new.delivery_status := 'available';
  new.updated_at := now();
  return new;
end;
$function$;

revoke all on function public._auto_dispatch_completed_delivery_order()
  from public, anon, authenticated;

drop trigger if exists orders_auto_dispatch_completed_delivery
  on public.orders;
create trigger orders_auto_dispatch_completed_delivery
before update of status
on public.orders
for each row
execute function public._auto_dispatch_completed_delivery_order();

update public.order_items as item
set kitchen_dispatched = true
where item.kitchen_dispatched is distinct from true
  and item.order_id in (
    select order_row.id
    from public.orders as order_row
    where coalesce(order_row.is_reservation, false) = false
      and lower(trim(coalesce(order_row.order_type, ''))) in (
        'delivery', 'domicilio'
      )
      and lower(trim(coalesce(order_row.status, ''))) = 'complete'
      and lower(trim(coalesce(order_row.delivery_status, ''))) not in (
        'assigned', 'picked_up', 'delivered', 'expired'
      )
      and order_row.delivery_courier_id is null
      and order_row.public_courier_id is null
  );

update public.order_batches as batch
set dispatched_at = now()
where batch.dispatched_at is null
  and batch.id in (
    select item.order_batch_id
    from public.order_items as item
    join public.orders as order_row on order_row.id = item.order_id
    where coalesce(order_row.is_reservation, false) = false
      and lower(trim(coalesce(order_row.order_type, ''))) in (
        'delivery', 'domicilio'
      )
      and lower(trim(coalesce(order_row.status, ''))) = 'complete'
      and lower(trim(coalesce(order_row.delivery_status, ''))) not in (
        'assigned', 'picked_up', 'delivered', 'expired'
      )
      and order_row.delivery_courier_id is null
      and order_row.public_courier_id is null
      and item.order_batch_id is not null
  );

update public.orders as order_row
set kitchen_completed_at = coalesce(
      order_row.kitchen_completed_at,
      order_row.updated_at,
      order_row.created_at,
      now()
    ),
    status = 'dispatched',
    delivery_status = 'available',
    updated_at = now()
where coalesce(order_row.is_reservation, false) = false
  and lower(trim(coalesce(order_row.order_type, ''))) in (
    'delivery', 'domicilio'
  )
  and lower(trim(coalesce(order_row.status, ''))) = 'complete'
  and lower(trim(coalesce(order_row.delivery_status, ''))) not in (
    'assigned', 'picked_up', 'delivered', 'expired'
  )
  and order_row.delivery_courier_id is null
  and order_row.public_courier_id is null;

create or replace function public._expire_completed_kitchen_orders()
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  expired_delivery record;
  expired_order record;
begin
  for expired_delivery in
    select order_row.id
    from public.orders as order_row
    join public.courier_order_dispatches as dispatch
      on dispatch.order_id = order_row.id
    where coalesce(order_row.is_reservation, false) = false
      and lower(trim(coalesce(order_row.order_type, ''))) in (
        'delivery', 'domicilio'
      )
      and lower(trim(coalesce(order_row.status, ''))) = 'dispatched'
      and lower(trim(coalesce(order_row.delivery_status, ''))) = 'available'
      and order_row.delivery_courier_id is null
      and order_row.public_courier_id is null
      and dispatch.phase in ('store', 'public')
      and dispatch.assigned_courier_id is null
      and coalesce(
        public._kitchen_schedule_closing_at(
          order_row.business_id,
          dispatch.dispatch_started_at
        ),
        order_row.kitchen_completed_at,
        dispatch.dispatch_started_at
      ) <= now() - interval '2 hours'
    order by dispatch.dispatch_started_at
    for update of order_row skip locked
  loop
    update public.orders
    set delivery_status = 'expired',
        updated_at = now()
    where id = expired_delivery.id
      and delivery_status = 'available'
      and delivery_courier_id is null
      and public_courier_id is null;

    update public.courier_order_dispatches
    set phase = 'closed',
        assigned_courier_id = null,
        offer_expires_at = null,
        updated_at = now()
    where order_id = expired_delivery.id
      and phase in ('store', 'public')
      and assigned_courier_id is null;
  end loop;

  for expired_order in
    select order_row.id
    from public.orders as order_row
    where coalesce(order_row.is_reservation, false) = false
      and lower(trim(coalesce(order_row.order_type, ''))) not in (
        'delivery', 'domicilio'
      )
      and order_row.status = 'complete'
      and order_row.kitchen_expired_at is null
      and order_row.kitchen_completed_at is not null
      and greatest(
        coalesce(
          public._kitchen_schedule_closing_at(
            order_row.business_id,
            order_row.kitchen_completed_at
          ),
          order_row.kitchen_completed_at
        ),
        coalesce(
          order_row.kitchen_last_interaction_at,
          order_row.kitchen_completed_at
        )
      ) <= now() - interval '2 hours'
    order by order_row.kitchen_completed_at
    for update skip locked
  loop
    update public.orders
    set kitchen_expired_at = now()
    where id = expired_order.id
      and status = 'complete'
      and kitchen_expired_at is null;
  end loop;
end;
$function$;

revoke all on function public._expire_completed_kitchen_orders()
  from public, anon, authenticated;

create extension if not exists pg_cron;

select cron.unschedule(jobid)
from cron.job
where jobname in (
  'auto-dispatch-completed-kitchen-orders',
  'auto-expire-completed-kitchen-orders'
);

select cron.schedule(
  'auto-expire-completed-kitchen-orders',
  '* * * * *',
  'select public._expire_completed_kitchen_orders();'
);
