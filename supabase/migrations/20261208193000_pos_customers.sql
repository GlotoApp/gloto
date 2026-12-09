create table if not exists public.pos_customers (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  customer_name text not null check (char_length(btrim(customer_name)) > 0),
  customer_phone text not null check (
    char_length(customer_phone) between 7 and 30
    and customer_phone ~ '^[0-9]+$'
  ),
  address text,
  reference_point text,
  location_text text,
  latitude numeric,
  longitude numeric,
  created_at timestamptz not null default now(),
  constraint pos_customers_business_phone_unique unique (business_id, customer_phone)
);

create index if not exists pos_customers_business_name_idx
  on public.pos_customers (business_id, customer_name);

alter table public.pos_customers enable row level security;

drop policy if exists pos_customers_business_access
  on public.pos_customers;
create policy pos_customers_business_access
  on public.pos_customers
  for all
  to authenticated
  using (
    exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
        and (
          p.business_id = pos_customers.business_id
          or lower(trim(coalesce(p.role, ''))) in ('superadmin', 'super_admin')
        )
    )
  )
  with check (
    exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
        and (
          p.business_id = pos_customers.business_id
          or lower(trim(coalesce(p.role, ''))) in ('superadmin', 'super_admin')
        )
    )
  );

grant select, insert, update, delete
  on public.pos_customers
  to authenticated;
