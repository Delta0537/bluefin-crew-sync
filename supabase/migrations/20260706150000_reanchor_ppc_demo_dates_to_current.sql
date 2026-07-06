-- Re-anchor PPC demo jobs + assignments around the date this migration runs.
-- The previous refresh (20260518200000) pinned dates to May–Jun 2026; once the
-- calendar moved past that window, Schedule / Gantt / Dashboard (all anchored to
-- "today") rendered empty. Shifting by the elapsed days keeps the dataset's
-- relative structure (completed / active / upcoming jobs) intact whenever it runs.
-- Safe when jobs row uses fc_number OR customer_number (only one exists).

DO $$
DECLARE
  job_col text;
  shift_days integer;
BEGIN
  -- 2026-05-18 is when the demo dates last matched "today" (prior refresh).
  shift_days := CURRENT_DATE - DATE '2026-05-18';
  IF shift_days <= 0 THEN
    RETURN;
  END IF;

  SELECT CASE
    WHEN EXISTS (
      SELECT 1 FROM information_schema.columns c
      WHERE c.table_schema = 'public' AND c.table_name = 'jobs' AND c.column_name = 'fc_number'
    ) THEN 'fc_number'
    ELSE 'customer_number'
  END INTO job_col;

  EXECUTE format($jobs$
    UPDATE public.jobs AS j SET
      mobe_date = j.mobe_date + %1$s,
      delivery_date = j.delivery_date + %1$s,
      est_completion_date = j.est_completion_date + %1$s,
      booking_date = j.booking_date + %1$s
    WHERE j.%2$I IN (
      '204861','204814','204394','204708','203154','204856',
      '204601','204833','203876','204554','204890'
    )
  $jobs$, shift_days, job_col);

  EXECUTE format($assign$
    UPDATE public.job_assignments AS a SET
      start_date = a.start_date + %1$s,
      end_date = a.end_date + %1$s
    FROM public.jobs j
    WHERE a.job_id = j.id AND j.%2$I IN (
      '204861','204814','204394','204708','203154','204856',
      '204601','204833','203876','204554','204890'
    )
  $assign$, shift_days, job_col);
END $$;
