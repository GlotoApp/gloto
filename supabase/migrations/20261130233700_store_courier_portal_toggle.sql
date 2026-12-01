alter table public.business_info
  add column if not exists public_courier_enabled boolean not null default true;

update public.business_info
set public_courier_enabled = true
where public_courier_enabled is null;

alter table public.business_info
  alter column public_courier_enabled set default true;

create or replace function public.apply_store_courier_portal_toggle()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if old.public_courier_enabled is distinct from new.public_courier_enabled then
    if new.public_courier_enabled = false then
      update public.employees
      set
        store_orders_enabled = false,
        store_order_priority_enabled = false
      where business_id = new.business_id
        and lower(trim(coalesce(area, ''))) like '%domiciliario%';

      update public.courier_order_dispatches as dispatch
      set
        phase = 'closed',
        assigned_courier_id = null,
        offer_expires_at = null,
        updated_at = now()
      from public.orders as order_row
      where dispatch.order_id = order_row.id
        and order_row.business_id = new.business_id
        and dispatch.phase in ('store', 'public');
    else
      insert into public.courier_order_dispatches (
        order_id,
        phase,
        dispatch_started_at,
        store_expires_at,
        assigned_courier_id,
        offer_expires_at,
        updated_at
      )
      select
        order_row.id,
        'store',
        now(),
        now() + interval '10 seconds',
        null,
        null,
        now()
      from public.orders as order_row
      where order_row.business_id = new.business_id
        and coalesce(order_row.is_reservation, false) = false
        and lower(trim(coalesce(order_row.order_type, ''))) in ('delivery', 'domicilio')
        and lower(trim(coalesce(order_row.status, ''))) = 'dispatched'
        and lower(trim(coalesce(order_row.delivery_status, ''))) = 'available'
        and order_row.delivery_courier_id is null
        and order_row.public_courier_id is null
      on conflict (order_id) do update
      set
        phase = 'store',
        dispatch_started_at = excluded.dispatch_started_at,
        store_expires_at = excluded.store_expires_at,
        assigned_courier_id = null,
        offer_expires_at = null,
        updated_at = excluded.updated_at
      where public.courier_order_dispatches.phase in ('closed', 'store', 'public');
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists apply_store_courier_portal_toggle
  on public.business_info;

create trigger apply_store_courier_portal_toggle
after update of public_courier_enabled
on public.business_info
for each row
execute function public.apply_store_courier_portal_toggle();

do $$
declare
  function_name text;
  function_definition text;
  updated_definition text;
  match_text text := 'order_row.delivery_status = ''available''';
  public_portal_guard text := $guard$
AND coalesce(
  (
    SELECT courier_settings.public_courier_enabled
    FROM public.business_info AS courier_settings
    WHERE courier_settings.business_id = order_row.business_id
  ),
  true
)
$guard$;
begin
  foreach function_name in array array[
    'get_public_courier_map_orders',
    'claim_public_courier_order'
  ]
  loop
    select pg_get_functiondef(proc.oid)
    into function_definition
    from pg_proc as proc
    join pg_namespace as ns on ns.oid = proc.pronamespace
    where ns.nspname = 'public'
      and proc.proname = function_name;

    if function_definition is null then
      raise exception 'No se encontró public.%.', function_name;
    end if;
    if position(public_portal_guard in function_definition) > 0 then
      continue;
    end if;
    if position(match_text in function_definition) = 0 then
      raise exception 'No se encontró el filtro de pedidos disponibles en public.%.', function_name;
    end if;

    updated_definition := replace(
      function_definition,
      match_text,
      match_text || E'\n  ' || public_portal_guard
    );
    execute updated_definition;
  end loop;
end;
$$;
