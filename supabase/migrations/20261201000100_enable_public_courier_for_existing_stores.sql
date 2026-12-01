update public.business_info
set public_courier_enabled = true
where public_courier_enabled is distinct from true;
