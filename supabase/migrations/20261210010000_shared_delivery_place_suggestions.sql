alter table public.reverse_geocode_cache
  add column if not exists neighborhood text,
  add column if not exists city text;

create table public.shared_delivery_place_suggestions (
  id bigint generated always as identity primary key,
  neighborhood text not null,
  city text not null,
  normalized_neighborhood text not null,
  normalized_city text not null,
  usage_count integer not null default 1 check (usage_count > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (normalized_neighborhood, normalized_city)
);

create index shared_delivery_place_suggestions_usage_idx
  on public.shared_delivery_place_suggestions (usage_count desc, neighborhood);

alter table public.shared_delivery_place_suggestions enable row level security;
revoke all on table public.shared_delivery_place_suggestions
  from public, anon, authenticated;
grant select on table public.shared_delivery_place_suggestions
  to anon, authenticated;
grant select, insert, update
  on table public.shared_delivery_place_suggestions to service_role;
grant usage, select
  on sequence public.shared_delivery_place_suggestions_id_seq to service_role;

create policy "Anyone can read shared delivery place names"
  on public.shared_delivery_place_suggestions
  for select
  to anon, authenticated
  using (true);

create table public.shared_delivery_place_backfill_state (
  id boolean primary key default true check (id),
  last_order_id uuid,
  is_complete boolean not null default false,
  updated_at timestamptz not null default now()
);

insert into public.shared_delivery_place_backfill_state (id)
values (true)
on conflict (id) do nothing;

alter table public.shared_delivery_place_backfill_state enable row level security;
revoke all on table public.shared_delivery_place_backfill_state
  from public, anon, authenticated;
grant select, insert, update, delete
  on table public.shared_delivery_place_backfill_state to service_role;

create or replace function public.record_shared_delivery_place(
  p_neighborhood text,
  p_city text
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_neighborhood text;
  v_city text;
  v_normalized_neighborhood text;
  v_normalized_city text;
begin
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

  if length(v_neighborhood) < 2 or length(v_neighborhood) > 80
    or length(v_city) < 2 or length(v_city) > 80
    or v_neighborhood ~ '[^[:alpha:][:space:].''-]'
    or v_city ~ '[^[:alpha:][:space:].''-]'
    or v_neighborhood ~ '[0-9#]'
    or v_city ~ '[0-9#]'
    or v_neighborhood ~* '(^|[[:space:]])(calle|carrera|cra|transversal|transv|diagonal|avenida|cll)([[:space:]]|$)'
    or v_city ~* '(^|[[:space:]])(calle|carrera|cra|transversal|transv|diagonal|avenida|cll)([[:space:]]|$)'
    or lower(v_neighborhood) = lower(v_city)
  then
    return;
  end if;

  v_normalized_neighborhood := lower(v_neighborhood);
  v_normalized_city := lower(v_city);

  insert into public.shared_delivery_place_suggestions as existing_place (
    neighborhood,
    city,
    normalized_neighborhood,
    normalized_city
  )
  values (
    v_neighborhood,
    v_city,
    v_normalized_neighborhood,
    v_normalized_city
  )
  on conflict (normalized_neighborhood, normalized_city)
  do update set
    usage_count = least(
      existing_place.usage_count + 1,
      2147483647
    ),
    updated_at = now();

end;
$function$;

revoke all on function public.record_shared_delivery_place(text, text)
  from public, anon, authenticated;
grant execute on function public.record_shared_delivery_place(text, text)
  to service_role;

create or replace function public.record_shared_delivery_place_from_order()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  perform public.record_shared_delivery_place(
    new.metadata #>> '{delivery_place,neighborhood}',
    new.metadata #>> '{delivery_place,city}'
  );
  return new;
end;
$function$;

revoke all on function public.record_shared_delivery_place_from_order()
  from public, anon, authenticated;

create trigger orders_record_shared_delivery_place
after insert on public.orders
for each row
execute function public.record_shared_delivery_place_from_order();

create or replace function public.get_shared_delivery_place_backfill_batch(
  p_after_order_id uuid default null,
  p_limit integer default 10
)
returns table (
  order_id uuid,
  latitude double precision,
  longitude double precision
)
language sql
security definer
set search_path = public, pg_temp
as $function$
  select
    orders.id,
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
    and (orders.metadata #>> '{delivery_location,latitude}')
      ~ '^-?[0-9]+(\.[0-9]+)?$'
    and (orders.metadata #>> '{delivery_location,longitude}')
      ~ '^-?[0-9]+(\.[0-9]+)?$'
    and case
      when (orders.metadata #>> '{delivery_location,latitude}')
        ~ '^-?[0-9]+(\.[0-9]+)?$'
      then (orders.metadata #>> '{delivery_location,latitude}')::double precision
        between -90 and 90
      else false
    end
    and case
      when (orders.metadata #>> '{delivery_location,longitude}')
        ~ '^-?[0-9]+(\.[0-9]+)?$'
      then (orders.metadata #>> '{delivery_location,longitude}')::double precision
        between -180 and 180
      else false
    end
  order by orders.id
  limit greatest(1, least(coalesce(p_limit, 10), 20));
$function$;

revoke all on function public.get_shared_delivery_place_backfill_batch(uuid, integer)
  from public, anon, authenticated;
grant execute on function public.get_shared_delivery_place_backfill_batch(uuid, integer)
  to service_role;
