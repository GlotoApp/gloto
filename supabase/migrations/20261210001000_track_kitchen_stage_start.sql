alter table public.orders
  add column if not exists kitchen_status_started_at timestamptz;

update public.orders
set kitchen_status_started_at = case
  when lower(trim(coalesce(status, ''))) in ('pending', 'confirmed')
    then coalesce(created_at, updated_at, now())
  when lower(trim(coalesce(status, ''))) = 'preparing'
    then coalesce(updated_at, created_at, now())
  when lower(trim(coalesce(status, ''))) in ('complete', 'dispatched')
    then coalesce(kitchen_completed_at, updated_at, created_at, now())
  else coalesce(updated_at, created_at, now())
end
where kitchen_status_started_at is null;

create or replace function public._set_kitchen_status_started_at()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
begin
  if tg_op = 'INSERT' then
    new.kitchen_status_started_at := coalesce(
      new.kitchen_status_started_at,
      new.created_at,
      now()
    );
  elsif new.status is distinct from old.status then
    new.kitchen_status_started_at := now();
  end if;

  return new;
end;
$function$;

revoke all on function public._set_kitchen_status_started_at()
  from public, anon, authenticated;

drop trigger if exists orders_set_kitchen_status_started_at
  on public.orders;
create trigger orders_set_kitchen_status_started_at
before insert or update of status
on public.orders
for each row
execute function public._set_kitchen_status_started_at();
