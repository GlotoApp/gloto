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
      and dispatch.phase in ('store', 'public', 'closed')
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
      and phase in ('store', 'public', 'closed')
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
