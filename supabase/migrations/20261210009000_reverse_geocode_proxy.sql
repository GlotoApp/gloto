create table if not exists public.reverse_geocode_cache (
  latitude numeric(8, 5) not null check (latitude between -90 and 90),
  longitude numeric(8, 5) not null check (longitude between -180 and 180),
  address_label text not null,
  expires_at timestamptz not null,
  primary key (latitude, longitude)
);

create index if not exists reverse_geocode_cache_expires_at_idx
  on public.reverse_geocode_cache (expires_at);

alter table public.reverse_geocode_cache enable row level security;
revoke all on table public.reverse_geocode_cache from public, anon, authenticated;
grant select, insert, update, delete
  on table public.reverse_geocode_cache to service_role;

create table if not exists public.nominatim_reverse_geocode_rate_limit (
  id smallint primary key check (id = 1),
  next_allowed_at timestamptz not null
);

alter table public.nominatim_reverse_geocode_rate_limit enable row level security;
revoke all on table public.nominatim_reverse_geocode_rate_limit
  from public, anon, authenticated;
grant select, insert, update, delete
  on table public.nominatim_reverse_geocode_rate_limit to service_role;

create or replace function public.reserve_nominatim_reverse_geocode_request()
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_reserved boolean := false;
begin
  delete from public.reverse_geocode_cache as expired
  where expired.ctid in (
    select stale.ctid
    from public.reverse_geocode_cache as stale
    where stale.expires_at <= clock_timestamp()
    order by stale.expires_at
    limit 50
  );

  insert into public.nominatim_reverse_geocode_rate_limit as rate_limit (
    id,
    next_allowed_at
  )
  values (1, clock_timestamp() + interval '1 second')
  on conflict (id) do update
  set next_allowed_at = clock_timestamp() + interval '1 second'
  where rate_limit.next_allowed_at <= clock_timestamp()
  returning true into v_reserved;

  return coalesce(v_reserved, false);
end;
$function$;

revoke all on function public.reserve_nominatim_reverse_geocode_request()
  from public, anon, authenticated;
grant execute on function public.reserve_nominatim_reverse_geocode_request()
  to service_role;
