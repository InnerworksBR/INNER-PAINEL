BEGIN;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  tested_event_id uuid := (SELECT id FROM public.events WHERE slug = 'link-publico-antigo');
  other_event_id uuid;
  first_code uuid;
  second_code uuid;
  started_at constant timestamptz := '2027-03-01T12:00:00Z';
  detail constant jsonb := '{
    "slug":"link-publico-antigo","title":"Evento compartilhável","description":"Detalhes do evento",
    "cover_url":"https://example.test/banner.webp","starts_at":"2027-03-02T14:00:00Z","ends_at":"2027-03-02T16:00:00Z",
    "venue_name":"Auditório","venue_address":"Rua do evento","suitable_audience":"Gestores",
    "program":[{"time":"11:00","title":"Abertura"}],"capacity":12,"registration_deadline":"2027-03-02T13:00:00Z"
  }';
  contact constant jsonb := '{
    "full_name":"Pessoa Teste","phone":"11999999999","company":"Teste","job_title":"Analista",
    "marketing_opt_in":false,"marketing_consent_version":"events-v1"
  }';
  verified_at constant timestamptz := '2027-03-01T12:05:00Z';
  participant record;
  code_list jsonb;
BEGIN
  IF public.events_read_published('link-publico-antigo') IS NOT NULL THEN
    RAISE EXCEPTION 'draft exposed';
  END IF;

  PERFORM public.events_save(tested_event_id, detail, started_at);
  PERFORM public.events_publish(tested_event_id, started_at);
  PERFORM public.events_save(tested_event_id, detail || '{"slug":"link-publico-novo"}'::jsonb, started_at);
  IF public.events_read_published('link-publico-antigo')->>'slug' IS DISTINCT FROM 'link-publico-novo'
    OR public.events_read_published('link-publico-novo')->>'slug' IS DISTINCT FROM 'link-publico-novo'
  THEN
    RAISE EXCEPTION 'published links did not resolve to the same current event';
  END IF;
  BEGIN
    PERFORM public.events_save(NULL, '{"slug":"link-publico-antigo","title":"Outro"}', started_at);
    RAISE EXCEPTION 'alias unexpectedly available';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'slug_taken' THEN RAISE; END IF;
  END;

  other_event_id := (public.events_save(NULL, '{"slug":"link-rascunho","title":"Outro"}', started_at)->>'id')::uuid;
  PERFORM public.events_save(other_event_id, '{"slug":"link-rascunho-novo","title":"Outro"}', started_at);
  IF EXISTS (SELECT 1 FROM public.event_slugs WHERE slug = 'link-rascunho') THEN
    RAISE EXCEPTION 'unused draft link was retained';
  END IF;

  first_code := (public.events_create_promo_code(tested_event_id, repeat('a', 43), '•••ABC', 'Parceiros', started_at)->>'id')::uuid;
  second_code := (public.events_create_promo_code(tested_event_id, repeat('b', 43), '•••DEF', 'Equipe', started_at)->>'id')::uuid;
  code_list := public.events_list_promo_codes(tested_event_id);
  IF jsonb_array_length(code_list) <> 3 OR code_list::text LIKE '%code_hash%'
    OR NOT (code_list @> '[{"label":"Código anterior","revoked_at":null}]'::jsonb)
  THEN
    RAISE EXCEPTION 'legacy code or management projection is incorrect';
  END IF;

  FOR participant IN SELECT * FROM (VALUES
    ('legacy@test.example', 'l', true),
    ('primeiro@test.example', 'a', true),
    ('segundo@test.example', 'b', true),
    ('revogacao@test.example', 'b', false)
  ) AS inputs(email, hash_char, confirm_now)
  LOOP
    PERFORM public.events_submit_with_promo('link-publico-antigo',
      contact || jsonb_build_object('email', participant.email, 'promo_code_hash', repeat(participant.hash_char, 43)),
      participant.email, started_at);
    IF participant.confirm_now AND NOT public.events_verify_with_promo(tested_event_id,
      (SELECT id FROM public.event_registrations WHERE email = participant.email), 1, verified_at)
    THEN
      RAISE EXCEPTION 'active promotional code did not approve a registration';
    END IF;
  END LOOP;

  BEGIN
    PERFORM public.events_revoke_promo_code(other_event_id, second_code, verified_at);
    RAISE EXCEPTION 'revocation crossed events';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'promo_code_not_found' THEN RAISE; END IF;
  END;
  PERFORM public.events_revoke_promo_code(tested_event_id, second_code, verified_at);
  PERFORM public.events_revoke_promo_code(tested_event_id, second_code, verified_at + interval '1 minute');
  IF public.events_verify_with_promo(tested_event_id,
    (SELECT id FROM public.event_registrations WHERE email = 'revogacao@test.example'), 1, verified_at)
  THEN
    RAISE EXCEPTION 'revoked code approved a pending registration';
  END IF;

  PERFORM public.events_submit_with_promo('link-publico-novo',
    contact || jsonb_build_object('email', 'depois@test.example', 'promo_code_hash', repeat('b', 43)), 'after', verified_at);
  IF EXISTS (SELECT 1 FROM public.event_registrations WHERE email = 'depois@test.example' AND promo_code_hash IS NOT NULL)
    OR (SELECT count(*) FROM public.event_registrations r WHERE r.event_id = tested_event_id AND approved_automatically) <> 3
    OR (SELECT revoked_at FROM public.event_promo_codes WHERE id = second_code) IS DISTINCT FROM verified_at
    OR (SELECT revoked_at FROM public.event_promo_codes WHERE id = first_code) IS NOT NULL
  THEN
    RAISE EXCEPTION 'revocation changed other codes or approved registrations';
  END IF;

  BEGIN
    PERFORM public.events_create_promo_code(tested_event_id, repeat('b', 43), '•••DEF', NULL, started_at);
    RAISE EXCEPTION 'revoked code unexpectedly reactivated';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'promo_code_taken' THEN RAISE; END IF;
  END;

  PERFORM public.events_delete(tested_event_id);
  IF public.events_read_published('link-publico-antigo') IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.event_promo_codes WHERE event_promo_codes.event_id = tested_event_id)
    OR EXISTS (SELECT 1 FROM public.event_slugs WHERE event_slugs.event_id = tested_event_id)
  THEN
    RAISE EXCEPTION 'event sharing data was not removed';
  END IF;
END;
$$;

ROLLBACK;
