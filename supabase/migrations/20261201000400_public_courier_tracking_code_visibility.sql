create or replace function public.is_public_courier_order_for_tracking(
  p_order_number text,
  p_token text
)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  select exists (
    select 1
    from public.orders
    where order_number::text = p_order_number
      and metadata ->> 'tracking_token' = p_token
      and coalesce(is_reservation, false) = false
      and lower(trim(coalesce(order_type, ''))) in ('delivery', 'domicilio')
      and public_courier_id is not null
      and delivery_courier_id is null
      and lower(trim(coalesce(delivery_status, ''))) in ('assigned', 'picked_up')
  );
$function$;

revoke all on function public.is_public_courier_order_for_tracking(text, text)
  from public, anon, authenticated;
grant execute on function public.is_public_courier_order_for_tracking(text, text)
  to anon, authenticated;

create or replace function public.get_customer_order_delivery_code(
  p_order_number text,
  p_token text
)
returns text
language plpgsql
security definer
set search_path = public, extensions, gloto_private, pg_temp
as $function$
declare
  v_order public.orders%rowtype;
  v_secret text;
  v_code bytea;
begin
  if nullif(trim(p_order_number), '') is null
    or nullif(trim(p_token), '') is null then
    return null;
  end if;

  select *
  into v_order
  from public.orders
  where order_number::text = p_order_number
    and metadata ->> 'tracking_token' = p_token
    and coalesce(is_reservation, false) = false
    and lower(trim(coalesce(order_type, ''))) in ('delivery', 'domicilio')
    and public_courier_id is not null
    and delivery_courier_id is null
    and delivery_status = 'picked_up'
  limit 1;

  if not found then
    return null;
  end if;

  select code_ciphertext
  into v_code
  from public.order_delivery_verifications
  where order_id = v_order.id
    and purpose = 'delivery'
    and consumed_at is null
    and invalidated_at is null
  limit 1;

  if v_code is null then
    return null;
  end if;

  v_secret := public._courier_order_code_key();
  return pgp_sym_decrypt(v_code, v_secret);
end;
$function$;

revoke all on function public.get_customer_order_delivery_code(text, text)
  from public, anon, authenticated;
grant execute on function public.get_customer_order_delivery_code(text, text)
  to anon, authenticated;
