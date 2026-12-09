alter table public.categories_shop
  add column if not exists is_visible_in_shop boolean not null default true,
  add column if not exists is_visible_in_pos boolean not null default true;
