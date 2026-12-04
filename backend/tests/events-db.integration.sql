\set ON_ERROR_STOP on
BEGIN;
SET LOCAL ROLE service_role;

DO $test$
DECLARE
  draft jsonb := jsonb_build_object(
    'slug', 'evento-solidario', 'title', 'Encontro InnerWorks', 'description', 'Tecnologia para negócios',
    'cover_url', 'https://example.test/capa.webp', 'starts_at', '2027-01-11T18:00:00Z',
    'ends_at', '2027-01-11T22:00:00Z', 'venue_name', 'Auditório', 'venue_address', 'Rua Central, 20',
    'program', '[{"time":"15:00","title":"Abertura"}]'::jsonb, 'suitable_audience', 'PMEs',
    'capacity', 5, 'registration_deadline', '2027-01-10T20:00:00Z',
    'donation_amount', 2, 'donation_unit', 'kg'
  );
  submitted jsonb := jsonb_build_object(
    'full_name', 'Pessoa Exemplo', 'email', 'Primeira@empresa.test', 'phone', '11988776655',
    'company', 'Empresa Exemplo', 'job_title', 'Gestora', 'marketing_opt_in', false,
    'marketing_consent_version', '2026-12-04', 'source', 'linkedin'
  );
  actor_id uuid := '20270000-0000-4000-8000-000000000010';
  event_id uuid;
  candidate_id uuid;
  late_id uuid;
  late_confirmation_id uuid;
  race_event_id uuid;
  moved_event_id uuid;
  moved_candidate_id uuid;
  first_reminder_id uuid;
  worker_token uuid := '20270000-0000-4000-8000-000000000011';
  second_token uuid := '20270000-0000-4000-8000-000000000012';
  confirmation_id uuid;
  resend_request_id uuid := '20270000-0000-4000-8000-000000000013';
  rejected_id uuid;
  job jsonb;
  result jsonb;
  position integer;
BEGIN
  IF has_table_privilege('anon', 'public.event_registrations', 'SELECT')
    OR has_table_privilege('authenticated', 'public.event_email_deliveries', 'SELECT')
    OR has_function_privilege('authenticated', 'public.events_save(uuid,jsonb,timestamptz)', 'EXECUTE')
    OR NOT has_function_privilege('service_role', 'public.events_save(uuid,jsonb,timestamptz)', 'EXECUTE')
    OR NOT has_table_privilege('service_role', 'public.event_approved_counts', 'SELECT')
  THEN
    RAISE EXCEPTION 'Events privileges expose participant data or block service_role';
  END IF;

  result := to_jsonb(public.events_save(NULL, '{"slug":"incompleto","title":"Rascunho incompleto"}', '2027-01-09T11:00:00Z'));
  BEGIN
    PERFORM public.events_publish((result->>'id')::uuid, '2027-01-09T11:00:01Z');
    RAISE EXCEPTION 'published incomplete draft';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'event_invalid' THEN RAISE; END IF;
  END;

  result := to_jsonb(public.events_save(NULL, draft, '2027-01-09T11:00:00Z'));
  event_id := (result->>'id')::uuid;
  IF result->>'status' IS DISTINCT FROM 'draft' THEN RAISE EXCEPTION 'event must begin in draft'; END IF;
  BEGIN
    PERFORM public.events_submit('evento-solidario', submitted, 'ip-one', '2027-01-09T11:00:00Z');
    RAISE EXCEPTION 'submitted to a draft';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'event_not_found' THEN RAISE; END IF;
  END;
  PERFORM public.events_publish(event_id, '2027-01-09T11:00:00Z');

  PERFORM public.events_submit('evento-solidario', submitted, 'ip-one', '2027-01-10T12:00:00Z');
  PERFORM public.events_submit('evento-solidario', submitted || '{"email":"primeira@empresa.test"}', 'ip-one', '2027-01-10T12:01:00Z');
  SELECT id INTO STRICT candidate_id FROM public.event_registrations WHERE email = 'primeira@empresa.test';
  IF (SELECT count(*) FROM public.event_email_deliveries WHERE registration_id = candidate_id) <> 1 THEN
    RAISE EXCEPTION 'repeat inside cooldown dispatched another link';
  END IF;
  BEGIN
    PERFORM public.events_decide(event_id, candidate_id, 'approve', actor_id, '2027-01-10T12:02:00Z');
    RAISE EXCEPTION 'approved an unverified candidate';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'invalid_transition' THEN RAISE; END IF;
  END;

  job := public.events_claim_delivery(worker_token, '2027-01-10T12:02:00Z');
  IF job->>'kind' IS DISTINCT FROM 'verification' OR (job->>'registration_id')::uuid IS DISTINCT FROM candidate_id THEN
    RAISE EXCEPTION 'worker did not claim the verification';
  END IF;
  IF public.events_claim_delivery(second_token, '2027-01-10T12:02:01Z') IS NOT NULL THEN
    RAISE EXCEPTION 'second worker claimed the same delivery';
  END IF;
  IF public.events_finish_delivery((job->>'id')::uuid, second_token, 'sent', NULL, NULL, '2027-01-10T12:02:01Z') THEN
    RAISE EXCEPTION 'another worker finished the delivery';
  END IF;
  IF NOT public.events_finish_delivery((job->>'id')::uuid, worker_token, 'sent', NULL, NULL, '2027-01-10T12:02:02Z') THEN
    RAISE EXCEPTION 'valid worker could not finish verification mail';
  END IF;

  PERFORM public.events_submit('evento-solidario', submitted, 'ip-one', '2027-01-10T12:10:00Z');
  BEGIN
    PERFORM public.events_verify(event_id, candidate_id, 1, '2027-01-10T12:10:01Z');
    RAISE EXCEPTION 'old verification generation was accepted';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'verification_invalid' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.events_verify(event_id, candidate_id, 2, '2027-01-11T17:00:00Z');
    RAISE EXCEPTION 'expired verification token was accepted';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'verification_invalid' THEN RAISE; END IF;
  END;
  PERFORM public.events_verify(event_id, candidate_id, 2, '2027-01-10T12:11:00Z');
  PERFORM public.events_verify(event_id, candidate_id, 2, '2027-01-10T12:11:01Z');
  result := to_jsonb(public.events_decide(event_id, candidate_id, 'approve', actor_id, '2027-01-10T12:50:00Z'));
  IF result->>'status' IS DISTINCT FROM 'approved' OR result->>'ticket_id' IS NULL THEN
    RAISE EXCEPTION 'approval did not issue an eligible ticket';
  END IF;
  PERFORM public.events_decide(event_id, candidate_id, 'approve', actor_id, '2027-01-10T12:50:01Z');
  IF (SELECT count(*) FROM public.event_email_deliveries WHERE registration_id = candidate_id AND kind = 'confirmation') <> 1 THEN
    RAISE EXCEPTION 'approval repeated a confirmation email';
  END IF;
  IF (SELECT approved_count FROM public.event_approved_counts c WHERE c.event_id = (result->>'event_id')::uuid) IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'approved count did not reflect the reserved seat';
  END IF;
  BEGIN
    PERFORM public.events_save(event_id, draft || '{"donation_amount":3}', '2027-01-10T12:50:02Z');
    RAISE EXCEPTION 'changed the donation after confirming tickets';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'donation_locked' THEN RAISE; END IF;
  END;

  PERFORM public.events_submit('evento-solidario', submitted || '{"email":"tardia@empresa.test"}', 'ip-one', '2027-01-10T12:52:00Z');
  PERFORM public.events_submit('evento-solidario', submitted || '{"email":"entrega@empresa.test"}', 'ip-one', '2027-01-10T12:52:01Z');
  PERFORM public.events_submit('evento-solidario', submitted || '{"email":"recusada@empresa.test"}', 'ip-one', '2027-01-10T12:52:02Z');
  SELECT id INTO STRICT late_id FROM public.event_registrations WHERE email = 'tardia@empresa.test';
  SELECT id INTO STRICT late_confirmation_id FROM public.event_registrations WHERE email = 'entrega@empresa.test';
  SELECT id INTO STRICT rejected_id FROM public.event_registrations WHERE email = 'recusada@empresa.test';
  PERFORM public.events_verify(event_id, late_id, 1, '2027-01-10T12:53:00Z');
  PERFORM public.events_verify(event_id, late_confirmation_id, 1, '2027-01-10T12:53:00Z');
  PERFORM public.events_verify(event_id, rejected_id, 1, '2027-01-10T12:53:00Z');
  PERFORM public.events_decide(event_id, late_confirmation_id, 'approve', actor_id, '2027-01-10T12:55:00Z');
  PERFORM public.events_decide(event_id, rejected_id, 'reject', actor_id, '2027-01-10T12:55:00Z');
  IF EXISTS (SELECT 1 FROM public.event_registrations WHERE id = rejected_id AND ticket_id IS NOT NULL)
    OR EXISTS (SELECT 1 FROM public.event_email_deliveries WHERE registration_id = rejected_id AND kind = 'confirmation') THEN
    RAISE EXCEPTION 'refused candidate received an entrance ticket';
  END IF;
  BEGIN
    PERFORM public.events_save(event_id, draft || '{"capacity":1}', '2027-01-10T12:55:01Z');
    RAISE EXCEPTION 'shrunk capacity below approved seats';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'capacity_below_approved' THEN RAISE; END IF;
  END;

  job := public.events_claim_delivery(worker_token, '2027-01-10T12:58:00Z');
  confirmation_id := (job->>'id')::uuid;
  IF job->>'kind' IS DISTINCT FROM 'confirmation' OR (job->>'registration_id')::uuid IS DISTINCT FROM candidate_id THEN
    RAISE EXCEPTION 'worker did not skip stale verification generations';
  END IF;
  PERFORM public.events_finish_delivery(confirmation_id, worker_token, 'sent', NULL, NULL, '2027-01-10T12:59:00Z');
  IF public.events_enqueue_reminders('2027-01-10T12:59:59Z') <> 0 THEN
    RAISE EXCEPTION 'reminder ran before 10h America/Sao_Paulo';
  END IF;
  IF public.events_enqueue_reminders('2027-01-10T13:00:00Z') <> 1
     OR public.events_enqueue_reminders('2027-01-10T13:00:00Z') <> 0 THEN
    RAISE EXCEPTION 'reminder did not run exactly once for the eligible attendee';
  END IF;
  PERFORM public.events_decide(event_id, late_id, 'approve', actor_id, '2027-01-10T13:01:00Z');
  job := public.events_claim_delivery(worker_token, '2027-01-10T13:01:00Z');
  IF (job->>'registration_id')::uuid IS DISTINCT FROM late_confirmation_id THEN RAISE EXCEPTION 'expected pending confirmation'; END IF;
  PERFORM public.events_finish_delivery((job->>'id')::uuid, worker_token, 'sent', NULL, NULL, '2027-01-10T13:01:02Z');
  IF public.events_enqueue_reminders('2027-01-10T13:02:00Z') <> 0 THEN
    RAISE EXCEPTION 'late approval or late confirmation received a redundant reminder';
  END IF;
  job := public.events_claim_delivery(worker_token, '2027-01-10T13:02:00Z');
  IF job->>'kind' IS DISTINCT FROM 'reminder' OR (job->>'registration_id')::uuid IS DISTINCT FROM candidate_id THEN
    RAISE EXCEPTION 'worker did not claim the one eligible reminder';
  END IF;
  PERFORM public.events_finish_delivery((job->>'id')::uuid, worker_token, 'sent', NULL, NULL, '2027-01-10T13:02:01Z');
  job := public.events_claim_delivery(worker_token, '2027-01-10T13:02:02Z');
  IF (job->>'registration_id')::uuid IS DISTINCT FROM late_id THEN RAISE EXCEPTION 'late approval needs a confirmation'; END IF;
  PERFORM public.events_finish_delivery((job->>'id')::uuid, worker_token, 'uncertain', 'SMTP', NULL, '2027-01-10T13:02:03Z');
  PERFORM public.events_resend_ticket(event_id, late_id, resend_request_id, '2027-01-10T13:03:00Z');
  PERFORM public.events_resend_ticket(event_id, late_id, resend_request_id, '2027-01-10T13:03:01Z');
  IF (SELECT count(*) FROM public.event_email_deliveries d WHERE d.request_id = resend_request_id) <> 1 THEN
    RAISE EXCEPTION 'manual resend did not deduplicate';
  END IF;

  result := public.events_save(NULL, draft || '{"slug":"evento-reagendado","donation_amount":null,"donation_unit":null}', '2027-01-09T11:00:00Z');
  moved_event_id := (result->>'id')::uuid;
  PERFORM public.events_publish(moved_event_id, '2027-01-09T11:00:00Z');
  PERFORM public.events_submit('evento-reagendado', submitted || '{"email":"reagendada@empresa.test"}', 'ip-moved', '2027-01-10T12:00:00Z');
  SELECT id INTO STRICT moved_candidate_id FROM public.event_registrations WHERE email = 'reagendada@empresa.test';
  PERFORM public.events_verify(moved_event_id, moved_candidate_id, 1, '2027-01-10T12:01:00Z');
  PERFORM public.events_decide(moved_event_id, moved_candidate_id, 'approve', actor_id, '2027-01-10T12:02:00Z');
  job := public.events_claim_delivery(worker_token, '2027-01-10T12:03:00Z');
  IF (job->>'registration_id')::uuid IS DISTINCT FROM moved_candidate_id OR job->>'kind' IS DISTINCT FROM 'confirmation' THEN
    RAISE EXCEPTION 'rescheduled candidate confirmation not ready';
  END IF;
  PERFORM public.events_finish_delivery((job->>'id')::uuid, worker_token, 'sent', NULL, NULL, '2027-01-10T12:04:00Z');
  IF public.events_enqueue_reminders('2027-01-10T13:03:00Z') <> 1 THEN
    RAISE EXCEPTION 'rescheduled candidate reminder fixture not queued';
  END IF;
  SELECT id INTO STRICT first_reminder_id FROM public.event_email_deliveries
  WHERE registration_id = moved_candidate_id AND kind = 'reminder';
  PERFORM public.events_save(moved_event_id, draft || '{"slug":"evento-reagendado","starts_at":"2027-01-12T18:00:00Z",
    "ends_at":"2027-01-12T22:00:00Z","donation_amount":null,"donation_unit":null}', '2027-01-10T13:04:00Z');
  UPDATE public.event_email_deliveries SET next_attempt_at = '2027-01-13T13:00:00Z'
  WHERE registration_id <> moved_candidate_id AND status = 'pending';
  IF public.events_claim_delivery(worker_token, '2027-01-10T13:05:00Z') IS NOT NULL THEN
    RAISE EXCEPTION 'worker sent a queued reminder before the new eve';
  END IF;
  IF (SELECT status FROM public.event_email_deliveries WHERE id = first_reminder_id) IS DISTINCT FROM 'cancelled' THEN
    RAISE EXCEPTION 'old pending reminder survived the event date change';
  END IF;

  PERFORM public.events_save(moved_event_id, draft ||
    '{"slug":"evento-reagendado","donation_amount":null,"donation_unit":null}', '2027-01-10T13:06:00Z');
  IF public.events_enqueue_reminders('2027-01-10T13:06:01Z') <> 1 THEN
    RAISE EXCEPTION 'returning to the original date did not requeue the reminder';
  END IF;
  job := public.events_claim_delivery(worker_token, '2027-01-10T13:07:00Z');
  IF job->>'reminder_for_date' IS DISTINCT FROM '2027-01-11'
    OR (job->>'id')::uuid IS DISTINCT FROM first_reminder_id THEN
    RAISE EXCEPTION 'returning to the original date created a duplicate reminder';
  END IF;
  PERFORM public.events_finish_delivery(first_reminder_id, worker_token, 'sent', NULL, NULL, '2027-01-10T13:07:01Z');

  PERFORM public.events_save(moved_event_id, draft || '{"slug":"evento-reagendado","starts_at":"2027-01-12T18:00:00Z",
    "ends_at":"2027-01-12T22:00:00Z","donation_amount":null,"donation_unit":null}', '2027-01-10T13:08:00Z');
  IF public.events_enqueue_reminders('2027-01-11T12:59:59Z') <> 0
    OR public.events_claim_delivery(worker_token, '2027-01-11T12:59:59Z') IS NOT NULL THEN
    RAISE EXCEPTION 'second reminder became available before 10h on the new eve';
  END IF;
  IF public.events_enqueue_reminders('2027-01-11T13:00:00Z') <> 1
    OR public.events_enqueue_reminders('2027-01-11T13:00:00Z') <> 0 THEN
    RAISE EXCEPTION 'already-sent reminder blocked or duplicated the new date reminder';
  END IF;
  job := public.events_claim_delivery(worker_token, '2027-01-11T13:00:00Z');
  IF (job->>'registration_id')::uuid IS DISTINCT FROM moved_candidate_id OR job->>'kind' IS DISTINCT FROM 'reminder'
    OR job->>'reminder_for_date' IS DISTINCT FROM '2027-01-12' OR (job->>'id')::uuid = first_reminder_id THEN
    RAISE EXCEPTION 'worker did not send on the new eve';
  END IF;
  PERFORM public.events_finish_delivery((job->>'id')::uuid, worker_token, 'sent', NULL, NULL, '2027-01-11T13:00:01Z');
  IF (SELECT count(*) FROM public.event_email_deliveries
    WHERE registration_id = moved_candidate_id AND kind = 'reminder' AND status = 'sent') <> 2 THEN
    RAISE EXCEPTION 'rescheduling lost the prior sent reminder';
  END IF;
  result := public.events_check_in(moved_event_id, moved_candidate_id, false, actor_id, '2027-01-12T03:00:00Z');
  IF (result->>'donation_received')::boolean IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'non-donation event recorded phantom donation';
  END IF;

  BEGIN
    PERFORM public.events_check_in(event_id, candidate_id, true, actor_id, '2027-01-11T02:59:59Z');
    RAISE EXCEPTION 'check-in accepted before local midnight';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'check_in_closed' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.events_check_in(event_id, candidate_id, false, actor_id, '2027-01-11T03:00:00Z');
    RAISE EXCEPTION 'accepted check-in without required donation';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'donation_required' THEN RAISE; END IF;
  END;
  result := public.events_check_in(event_id, candidate_id, true, actor_id, '2027-01-11T03:00:00Z');
  IF result->>'outcome' IS DISTINCT FROM 'recorded' THEN RAISE EXCEPTION 'valid check-in was not recorded'; END IF;
  result := public.events_check_in(event_id, candidate_id, false, actor_id, '2027-01-11T22:05:00Z');
  IF result->>'outcome' IS DISTINCT FROM 'already_checked_in'
    OR (result->>'checked_in_at')::timestamptz IS DISTINCT FROM '2027-01-11T03:00:00Z'::timestamptz
    OR (result->>'donation_received')::boolean IS DISTINCT FROM true
    OR (SELECT donation_amount FROM public.event_check_ins WHERE registration_id = candidate_id) IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'repeated scan changed entry evidence';
  END IF;

  result := to_jsonb(public.events_save(NULL, draft || '{"slug":"evento-concorrente","capacity":1,"donation_amount":3,"donation_unit":"item"}', '2027-01-09T11:00:00Z'));
  race_event_id := (result->>'id')::uuid;
  PERFORM public.events_publish(race_event_id, '2027-01-09T11:00:00Z');
  FOR position IN 1..20 LOOP
    PERFORM public.events_submit('evento-concorrente', submitted || jsonb_build_object('email', 'corrida' || position || '@empresa.test'),
      'ip-race', '2027-01-10T12:30:00Z');
  END LOOP;
  BEGIN
    PERFORM public.events_submit('evento-concorrente', submitted || '{"email":"limite@empresa.test"}', 'ip-race', '2027-01-10T12:39:59Z');
    RAISE EXCEPTION 'submission exceeded per-IP rate limit';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN
    IF SQLERRM <> 'rate_limited' THEN RAISE; END IF;
  END;
  PERFORM public.events_submit('evento-concorrente', submitted || '{"email":"limite@empresa.test"}', 'ip-race', '2027-01-10T12:40:00Z');
  FOR position IN 1..2 LOOP
    PERFORM public.events_verify(race_event_id,
      (SELECT id FROM public.event_registrations WHERE email = 'corrida' || position || '@empresa.test'), 1,
      '2027-01-10T12:41:00Z');
  END LOOP;
END
$test$;
COMMIT;
