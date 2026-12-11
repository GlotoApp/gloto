create table if not exists public.shared_delivery_address_suggestions (
  id bigint generated always as identity primary key,
  address_hint text not null,
  neighborhood text not null,
  city text not null,
  normalized_address_hint text not null,
  normalized_neighborhood text not null,
  normalized_city text not null,
  usage_count integer not null default 1 check (usage_count > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (
    normalized_address_hint,
    normalized_neighborhood,
    normalized_city
  )
);

create index if not exists shared_delivery_address_suggestions_usage_idx
  on public.shared_delivery_address_suggestions (usage_count desc, address_hint);

alter table public.shared_delivery_address_suggestions enable row level security;
revoke all on table public.shared_delivery_address_suggestions
  from public, anon, authenticated;
grant select on table public.shared_delivery_address_suggestions
  to anon, authenticated;
grant select, insert, update
  on table public.shared_delivery_address_suggestions to service_role;
grant usage, select
  on sequence public.shared_delivery_address_suggestions_id_seq to service_role;

drop policy if exists "Anyone can read shared delivery address suggestions"
  on public.shared_delivery_address_suggestions;
create policy "Anyone can read shared delivery address suggestions"
  on public.shared_delivery_address_suggestions
  for select
  to anon, authenticated
  using (true);

create table if not exists public.shared_delivery_address_backfill_state (
  id boolean primary key default true check (id),
  last_order_id uuid,
  is_complete boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.shared_delivery_address_backfill_state (id)
values (true)
on conflict (id) do nothing;

alter table public.shared_delivery_address_backfill_state enable row level security;
revoke all on table public.shared_delivery_address_backfill_state
  from public, anon, authenticated;
grant select, insert, update, delete
  on table public.shared_delivery_address_backfill_state to service_role;

create or replace function public.sanitize_shared_delivery_address_hint(
  p_address text
)
returns text
language plpgsql
immutable
set search_path = public, pg_temp
as $function$
declare
  v_hint text;
  v_digit_groups integer;
begin
  v_hint := regexp_replace(
    btrim(coalesce(p_address, '')),
    '[[:space:]]+',
    ' ',
    'g'
  );
  v_hint := regexp_replace(v_hint, '\s*#.*$', '', 'g');
  v_hint := regexp_replace(
    v_hint,
    '\s+(apto|apartamento|interior|casa|torre|piso|referencia|ref\.?|frente a|junto a)\b.*$',
    '',
    'gi'
  );
  v_hint := regexp_replace(
    v_hint,
    '\s+[0-9]{1,4}\s*[-/]\s*[0-9]{1,4}.*$',
    '',
    'g'
  );
  v_hint := regexp_replace(v_hint, '[,;[:space:]]+$', '', 'g');

  if length(v_hint) < 3 or length(v_hint) > 80
    or v_hint ~ '[[:cntrl:]<>]'
    or v_hint !~* '(^|[[:space:]])(calle|carrera|cra|cr|transversal|transv|diagonal|avenida|av|cll)([[:space:]]|$)'
  then
    return null;
  end if;

  select count(*)
    into v_digit_groups
    from regexp_matches(v_hint, '[0-9]+', 'g');

  if v_digit_groups > 1 then
    return null;
  end if;

  return v_hint;
end;
$function$;

revoke all on function public.sanitize_shared_delivery_address_hint(text)
  from public, anon, authenticated;
grant execute on function public.sanitize_shared_delivery_address_hint(text)
  to service_role;

create or replace function public.record_shared_delivery_address_suggestion(
  p_address text,
  p_neighborhood text,
  p_city text
)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_hint text;
  v_neighborhood text;
  v_city text;
begin
  v_hint := public.sanitize_shared_delivery_address_hint(p_address);
  v_neighborhood := regexp_replace(
    btrim(coalesce(p_neighborhood, '')),
    '[[:space:]]+',
    ' ',
    'g'
  );
  v_city := regexp_replace(
    btrim(coalesce(p_city, '')),
    '[[:space:]]+',
    ' ',
    'g'
  );

  if v_hint is null
    or length(v_neighborhood) < 2 or length(v_neighborhood) > 80
    or length(v_city) < 2 or length(v_city) > 80
    or v_neighborhood ~ '[0-9#]'
    or v_city ~ '[0-9#]'
    or lower(v_neighborhood) = lower(v_city)
  then
    return false;
  end if;

  insert into public.shared_delivery_address_suggestions as existing_hint (
    address_hint,
    neighborhood,
    city,
    normalized_address_hint,
    normalized_neighborhood,
    normalized_city
  )
  values (
    v_hint,
    v_neighborhood,
    v_city,
    lower(v_hint),
    lower(v_neighborhood),
    lower(v_city)
  )
  on conflict (
    normalized_address_hint,
    normalized_neighborhood,
    normalized_city
  )
  do update set
    usage_count = least(existing_hint.usage_count + 1, 2147483647),
    updated_at = now();

  return true;
end;
$function$;

revoke all on function public.record_shared_delivery_address_suggestion(
  text,
  text,
  text
)
  from public, anon, authenticated;
grant execute on function public.record_shared_delivery_address_suggestion(
  text,
  text,
  text
)
  to service_role;

create or replace function public.record_shared_delivery_address_from_order()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if tg_op = 'UPDATE'
    and new.delivery_address is not distinct from old.delivery_address
    and new.metadata is not distinct from old.metadata
  then
    return new;
  end if;

  perform public.record_shared_delivery_address_suggestion(
    new.delivery_address,
    new.metadata #>> '{delivery_place,neighborhood}',
    new.metadata #>> '{delivery_place,city}'
  );
  return new;
end;
$function$;

revoke all on function public.record_shared_delivery_address_from_order()
  from public, anon, authenticated;

drop trigger if exists orders_record_shared_delivery_address
  on public.orders;
create trigger orders_record_shared_delivery_address
after insert or update of delivery_address, metadata on public.orders
for each row
execute function public.record_shared_delivery_address_from_order();

drop function if exists public.get_shared_delivery_address_backfill_batch(
  uuid,
  integer
);
create function public.get_shared_delivery_address_backfill_batch(
  p_after_order_id uuid default null,
  p_limit integer default 10
)
returns table (
  order_id uuid,
  delivery_address text,
  latitude double precision,
  longitude double precision
)
language sql
security definer
set search_path = public, pg_temp
as $function$
  select
    orders.id,
    orders.delivery_address,
    case
      when (orders.metadata #>> '{delivery_location,latitude}')
        ~ '^-?[0-9]+(\.[0-9]+)?$'
      then (orders.metadata #>> '{delivery_location,latitude}')::double precision
    end,
    case
      when (orders.metadata #>> '{delivery_location,longitude}')
        ~ '^-?[0-9]+(\.[0-9]+)?$'
      then (orders.metadata #>> '{delivery_location,longitude}')::double precision
    end
  from public.orders
  where (p_after_order_id is null or orders.id > p_after_order_id)
    and nullif(btrim(orders.delivery_address), '') is not null
    and (orders.metadata #>> '{delivery_location,latitude}')
      ~ '^-?[0-9]+(\.[0-9]+)?$'
    and (orders.metadata #>> '{delivery_location,longitude}')
      ~ '^-?[0-9]+(\.[0-9]+)?$'
    and (orders.metadata #>> '{delivery_location,latitude}')::double precision
      between -90 and 90
    and (orders.metadata #>> '{delivery_location,longitude}')::double precision
      between -180 and 180
  order by orders.id
  limit greatest(1, least(coalesce(p_limit, 10), 20));
$function$;

revoke all on function public.get_shared_delivery_address_backfill_batch(
  uuid,
  integer
)
  from public, anon, authenticated;
grant execute on function public.get_shared_delivery_address_backfill_batch(
  uuid,
  integer
)
  to service_role;
