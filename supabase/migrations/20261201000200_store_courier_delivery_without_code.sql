alter table public.order_delivery_verification_events
  alter column verification_id drop not null;

alter table public.order_delivery_verification_events
  add column if not exists verification_method text not null default 'code'
  check (verification_method in ('code', 'store_assignment'));

create or replace function public.complete_store_courier_order_delivery(
  p_order_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_order public.orders%rowtype;
  v_verification_id uuid;
  v_current_delivery_status text;
begin
  if auth.uid() is null then
    return jsonb_build_object('success', false, 'reason', 'unauthorized');
  end if;

  select *
  into v_order
  from public.orders
  where id = p_order_id
  for update;

  if not found
    or coalesce(v_order.is_reservation, false)
    or lower(trim(coalesce(v_order.order_type, ''))) not in ('delivery', 'domicilio') then
    return jsonb_build_object('success', false, 'reason', 'order_unavailable');
  end if;

  if v_order.delivery_courier_id is distinct from auth.uid()
    or v_order.public_courier_id is not null then
    return jsonb_build_object('success', false, 'reason', 'not_assigned');
  end if;

  if v_order.delivery_status is distinct from 'picked_up' then
    return jsonb_build_object('success', false, 'reason', 'invalid_step');
  end if;

  perform set_config(
    'gloto.courier_order_code_transition',
    p_order_id::text || ':delivered:' || auth.uid()::text,
    true
  );
  perform public.set_domiciliario_order_status(p_order_id, 'delivered');

  select delivery_status
  into v_current_delivery_status
  from public.orders
  where id = p_order_id;

  if v_current_delivery_status is distinct from 'delivered' then
    raise exception 'La función de estado no completó la transición solicitada.';
  end if;

  update public.order_delivery_verifications
  set consumed_at = now()
  where order_id = p_order_id
    and purpose = 'delivery'
    and consumed_at is null
    and invalidated_at is null
  returning id into v_verification_id;

  insert into public.order_delivery_verification_events (
    verification_id,
    order_id,
    purpose,
    actor_id,
    outcome,
    verification_method
  )
  values (
    v_verification_id,
    p_order_id,
    'delivery',
    auth.uid(),
    'verified',
    'store_assignment'
  );

  return jsonb_build_object('success', true);
end;
$function$;

revoke all on function public.complete_store_courier_order_delivery(uuid)
  from public, anon, authenticated;
grant execute on function public.complete_store_courier_order_delivery(uuid)
  to authenticated;
