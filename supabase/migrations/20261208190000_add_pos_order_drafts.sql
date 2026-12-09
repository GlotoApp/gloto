create table if not exists public.pos_order_drafts (
  id uuid primary key default gen_random_uuid(),
  business_id uuid not null references public.businesses(id) on delete cascade,
  draft_data jsonb not null
    check (jsonb_typeof(draft_data) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists pos_order_drafts_business_updated_idx
  on public.pos_order_drafts (business_id, updated_at desc);

alter table public.pos_order_drafts enable row level security;

drop policy if exists pos_order_drafts_business_access
  on public.pos_order_drafts;
create policy pos_order_drafts_business_access
  on public.pos_order_drafts
  for all
  to authenticated
  using (
    exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
        and (
          p.business_id = pos_order_drafts.business_id
          or p.role = 'superadmin'
        )
    )
  )
  with check (
    exists (
      select 1
      from public.profiles p
      where p.id = auth.uid()
        and (
          p.business_id = pos_order_drafts.business_id
          or p.role = 'superadmin'
        )
    )
  );

grant select, insert, update, delete
  on public.pos_order_drafts
  to authenticated;

do $$
begin
  if exists (
    select 1 from pg_publication where pubname = 'supabase_realtime'
  ) and not exists (
    select 1
    from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'pos_order_drafts'
  ) then
    alter publication supabase_realtime add table public.pos_order_drafts;
  end if;
end;
$$;
