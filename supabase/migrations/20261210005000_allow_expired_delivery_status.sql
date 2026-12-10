alter table public.orders
  drop constraint if exists orders_delivery_status_check,
  add constraint orders_delivery_status_check
    check (
      delivery_status = any (
        array[
          'available',
          'assigned',
          'picked_up',
          'delivered',
          'expired'
        ]::text[]
      )
    );
