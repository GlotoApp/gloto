create or replace function public.replace_pos_order_items_with_inventory_and_kitchen_state(
  p_order_id uuid,
  p_order jsonb,
  p_items jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_original_status text;
  v_previous_item_ids uuid[];
  v_result jsonb;
begin
  select lower(coalesce(status, ''))
  into v_original_status
  from public.orders
  where id = p_order_id
  for update;

  if not found then
    raise exception 'Orden no encontrada';
  end if;

  select coalesce(array_agg(id), array[]::uuid[])
  into v_previous_item_ids
  from public.order_items
  where order_id = p_order_id;

  v_result := public.replace_pos_order_items_with_inventory(
    p_order_id,
    p_order,
    p_items
  );

  if v_original_status in ('complete', 'dispatched')
    and exists (
      select 1
      from public.order_items as current_item
      where current_item.order_id = p_order_id
        and not (current_item.id = any(v_previous_item_ids))
    )
  then
    update public.order_items
    set kitchen_dispatched = true
    where order_id = p_order_id
      and id = any(v_previous_item_ids);

    update public.orders
    set status = 'pending',
        updated_at = now()
    where id = p_order_id;
  end if;

  return v_result;
end;
$function$;

revoke all on function public.replace_pos_order_items_with_inventory_and_kitchen_state(
  uuid,
  jsonb,
  jsonb
) from public, anon;

grant execute on function public.replace_pos_order_items_with_inventory_and_kitchen_state(
  uuid,
  jsonb,
  jsonb
) to authenticated, service_role;
