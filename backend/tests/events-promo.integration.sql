BEGIN;
SET LOCAL ROLE service_role;

DO $$
DECLARE
  submitted_at constant timestamptz := '2027-02-01T12:00:00Z';
  checked_at constant timestamptz := '2027-02-01T12:05:00Z';
  first_code constant text := repeat('a', 43);
  other_code constant text := repeat('b', 43);
  event_input constant jsonb := '{
    "slug":"promo-vagas", "title":"Evento com código", "description":"Descrição",
    "cover_url":"https://example.test/cover.webp", "starts_at":"2027-02-02T14:00:00Z",
    "ends_at":"2027-02-02T16:00:00Z", "registration_deadline":"2027-02-02T13:00:00Z",
    "venue_name":"Auditório", "venue_address":"Rua da Praia, 20", "suitable_audience":"Gestores",
    "program":[{"time":"11:00","title":"Abertura"}], "capacity":1
  }';
  applicant constant jsonb := '{
    "full_name":"Participante Teste", "phone":"11999998888", "company":"Empresa Teste",
    "job_title":"Gestora", "marketing_opt_in":false, "marketing_consent_version":"events-v1"
  }';
  event_with_code uuid;
  event_rotated uuid;
  preferred uuid;
  overflow_registration uuid;
  incorrect_registration uuid;
  rotated_registration uuid;
BEGIN
  event_with_code := (public.events_save_with_promo(NULL,
    event_input || jsonb_build_object('promo_code_hash', first_code), submitted_at)->>'id')::uuid;
  PERFORM public.events_publish(event_with_code, submitted_at);
  PERFORM public.events_save(event_with_code, event_input, submitted_at);
  ASSERT (SELECT promo_code_hash FROM public.events WHERE id = event_with_code) = first_code,
    'ordinary changes must keep the event code';

  PERFORM public.events_submit_with_promo('promo-vagas',
    applicant || jsonb_build_object('email', 'vip@empresa.test', 'promo_code_hash', first_code), 'ip-one', submitted_at);
  PERFORM public.events_submit_with_promo('promo-vagas',
    applicant || jsonb_build_object('email', 'lotacao@empresa.test', 'promo_code_hash', first_code), 'ip-two', submitted_at);
  PERFORM public.events_submit_with_promo('promo-vagas',
    applicant || jsonb_build_object('email', 'revisao@empresa.test', 'promo_code_hash', other_code), 'ip-three', submitted_at);
  SELECT id INTO STRICT preferred FROM public.event_registrations WHERE event_id = event_with_code AND email = 'vip@empresa.test';
  SELECT id INTO STRICT overflow_registration FROM public.event_registrations WHERE event_id = event_with_code AND email = 'lotacao@empresa.test';
  SELECT id INTO STRICT incorrect_registration FROM public.event_registrations WHERE event_id = event_with_code AND email = 'revisao@empresa.test';

  ASSERT EXISTS (SELECT 1 FROM public.event_registrations WHERE id = preferred AND status = 'pending_email' AND ticket_id IS NULL),
    'a code does not bypass email verification';
  ASSERT public.events_verify_with_promo(event_with_code, preferred, 1, checked_at), 'valid code approves after verification';
  ASSERT public.events_verify_with_promo(event_with_code, preferred, 1, checked_at), 'repeating verification returns the same approval';
  ASSERT EXISTS (SELECT 1 FROM public.event_registrations WHERE id = preferred AND status = 'approved'
    AND approved_automatically AND decided_by IS NULL AND ticket_id IS NOT NULL), 'automated approval must have its own provenance';
  ASSERT (SELECT count(*) FROM public.event_email_deliveries WHERE registration_id = preferred AND kind = 'confirmation') = 1,
    'automatic approval must enqueue exactly one ticket';
  ASSERT NOT public.events_verify_with_promo(event_with_code, overflow_registration, 1, checked_at), 'full events cannot grant extra seats';
  ASSERT NOT public.events_verify_with_promo(event_with_code, incorrect_registration, 1, checked_at), 'incorrect code goes to manual review';
  ASSERT (SELECT count(*) FROM public.event_registrations WHERE id IN (overflow_registration, incorrect_registration)
    AND status = 'pending_review' AND event_registrations.verified_at IS NOT NULL) = 2, 'manual review keeps verified email';

  event_rotated := (public.events_save_with_promo(NULL,
    event_input || jsonb_build_object('slug', 'promo-trocado', 'promo_code_hash', first_code), submitted_at)->>'id')::uuid;
  PERFORM public.events_publish(event_rotated, submitted_at);
  PERFORM public.events_submit_with_promo('promo-trocado',
    applicant || jsonb_build_object('email', 'troca@empresa.test', 'promo_code_hash', first_code), 'ip-four', submitted_at);
  SELECT id INTO STRICT rotated_registration FROM public.event_registrations WHERE event_id = event_rotated;
  PERFORM public.events_save_with_promo(event_rotated,
    event_input || jsonb_build_object('slug', 'promo-trocado', 'promo_code_hash', other_code), checked_at);
  ASSERT NOT public.events_verify_with_promo(event_rotated, rotated_registration, 1, checked_at), 'a replaced code no longer approves';
  PERFORM public.events_save_with_promo(event_rotated,
    event_input || jsonb_build_object('slug', 'promo-trocado', 'promo_code_hash', NULL::text), checked_at);
  ASSERT (SELECT promo_code_hash IS NULL FROM public.events WHERE id = event_rotated), 'the code can be removed';
END;
$$;

ROLLBACK;
