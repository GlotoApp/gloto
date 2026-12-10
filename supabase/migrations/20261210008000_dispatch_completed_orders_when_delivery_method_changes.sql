create or replace function public._auto_dispatch_completed_delivery_order()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_became_delivery boolean;
begin
  v_became_delivery :=
    lower(trim(coalesce(old.order_type, ''))) not in ('delivery', 'domicilio')
    and lower(trim(coalesce(new.order_type, ''))) in ('delivery', 'domicilio');

  if lower(trim(coalesce(new.status, ''))) <> 'complete'
    or (
      old.status is not distinct from new.status
      and not v_became_delivery
    )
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
before update of status, order_type
on public.orders
for each row
execute function public._auto_dispatch_completed_delivery_order();

create or replace function public._reopen_completed_delivery_dispatch()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if lower(trim(coalesce(old.order_type, ''))) not in ('delivery', 'domicilio')
    and lower(trim(coalesce(new.order_type, ''))) in ('delivery', 'domicilio')
    and lower(trim(coalesce(new.status, ''))) = 'dispatched'
    and lower(trim(coalesce(new.delivery_status, ''))) = 'available'
    and not coalesce(new.is_reservation, false)
    and new.delivery_courier_id is null
    and new.public_courier_id is null then
    update public.courier_order_dispatches
    set phase = 'store',
        dispatch_started_at = now(),
        store_expires_at = now() + interval '10 seconds',
        assigned_courier_id = null,
        offer_expires_at = null,
        updated_at = now()
    where order_id = new.id
      and phase = 'closed'
      and assigned_courier_id is null;
  end if;

  return new;
end;
$function$;

revoke all on function public._reopen_completed_delivery_dispatch()
  from public, anon, authenticated;

drop trigger if exists orders_reopen_completed_delivery_dispatch
  on public.orders;
create trigger orders_reopen_completed_delivery_dispatch
after update of order_type
on public.orders
for each row
execute function public._reopen_completed_delivery_dispatch();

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
      and lower(trim(coalesce(order_row.delivery_status, ''))) in (
        '', 'available'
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
      and lower(trim(coalesce(order_row.delivery_status, ''))) in (
        '', 'available'
      )
      and order_row.delivery_courier_id is null
      and order_row.public_courier_id is null
      and item.order_batch_id is not null
  );

update public.orders
set status = 'dispatched',
    delivery_status = 'available',
    updated_at = now()
where coalesce(is_reservation, false) = false
  and lower(trim(coalesce(order_type, ''))) in ('delivery', 'domicilio')
  and lower(trim(coalesce(status, ''))) = 'complete'
  and lower(trim(coalesce(delivery_status, ''))) in ('', 'available')
  and delivery_courier_id is null
  and public_courier_id is null;

update public.courier_order_dispatches as dispatch
set phase = 'store',
    dispatch_started_at = now(),
    store_expires_at = now() + interval '10 seconds',
    assigned_courier_id = null,
    offer_expires_at = null,
    updated_at = now()
from public.orders as order_row
where dispatch.order_id = order_row.id
  and dispatch.phase = 'closed'
  and dispatch.assigned_courier_id is null
  and lower(trim(coalesce(order_row.order_type, ''))) in ('delivery', 'domicilio')
  and lower(trim(coalesce(order_row.status, ''))) = 'dispatched'
  and lower(trim(coalesce(order_row.delivery_status, ''))) = 'available'
  and order_row.delivery_courier_id is null
  and order_row.public_courier_id is null
  and not coalesce(order_row.is_reservation, false);
