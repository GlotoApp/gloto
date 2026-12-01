create or replace function public.get_order_number_by_tracking_token(
  p_token text
)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $function$
  select order_number::text
  from public.orders
  where nullif(trim(p_token), '') is not null
    and metadata ->> 'tracking_token' = p_token
  limit 1;
$function$;

revoke all on function public.get_order_number_by_tracking_token(text)
  from public, anon, authenticated;
grant execute on function public.get_order_number_by_tracking_token(text)
  to anon, authenticated;
