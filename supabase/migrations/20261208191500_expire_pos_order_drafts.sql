create extension if not exists pg_cron;

select cron.unschedule(jobid)
from cron.job
where jobname = 'delete-expired-pos-order-drafts';

select cron.schedule(
  'delete-expired-pos-order-drafts',
  '*/15 * * * *',
  $job$delete from public.pos_order_drafts
      where created_at < now() - interval '1 day';$job$
);
