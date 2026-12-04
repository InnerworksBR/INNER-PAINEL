BEGIN;

DO $$
BEGIN
  IF has_function_privilege('anon', 'public.events_microsoft_mail(text,jsonb)', 'EXECUTE')
    OR has_function_privilege('authenticated', 'public.events_microsoft_mail(text,jsonb)', 'EXECUTE')
    OR has_schema_privilege('service_role', 'events_private', 'USAGE')
    OR has_table_privilege('service_role', 'events_private.microsoft_mail', 'SELECT') THEN
    RAISE EXCEPTION 'Events mail credentials must be available only through the service RPC';
  END IF;
END $$;

SET LOCAL ROLE service_role;
DO $$
DECLARE
  identity jsonb := '{"actor":"20270000-0000-4000-8000-000000000010","stateHash":"first-state"}';
  pending jsonb;
  credentials jsonb;
  connection jsonb;
BEGIN
  PERFORM public.events_microsoft_mail('begin', identity || '{
    "mailbox":"eventos@empresa.test","username":"operador@empresa.test","verifier":"pkce"
  }');
  IF public.events_microsoft_mail('take', identity || '{"actor":"20270000-0000-4000-8000-000000000011"}') IS NOT NULL
    OR public.events_microsoft_mail('take', identity || '{"stateHash":"other-state"}') IS NOT NULL THEN
    RAISE EXCEPTION 'OAuth state accepted an incorrect actor or state';
  END IF;
  pending := public.events_microsoft_mail('take', identity);
  IF pending->>'username' IS DISTINCT FROM 'operador@empresa.test' OR pending->>'verifier' IS DISTINCT FROM 'pkce'
    OR public.events_microsoft_mail('take', identity) IS NOT NULL THEN
    RAISE EXCEPTION 'OAuth state was not consumed once with the correct login';
  END IF;

  connection := jsonb_build_object('id', pending->>'id', 'mailbox', pending->>'mailbox', 'encryptedGrant', 'sealed');
  IF public.events_microsoft_mail('connect', connection) IS DISTINCT FROM 'true'::jsonb
    OR public.events_microsoft_mail('connect', connection) IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'A consumed callback must create one connection';
  END IF;
  IF public.events_microsoft_mail('status', '{}') IS DISTINCT FROM
    '{"connected":true,"mailbox":"eventos@empresa.test","username":"operador@empresa.test"}'::jsonb THEN
    RAISE EXCEPTION 'Status should identify the sender without returning the grant';
  END IF;
  credentials := public.events_microsoft_mail('credentials', '{}');
  IF credentials->>'encryptedGrant' IS DISTINCT FROM 'sealed' THEN
    RAISE EXCEPTION 'The mail worker could not read the encrypted grant';
  END IF;
  IF public.events_microsoft_mail('reserve', credentials) IS DISTINCT FROM 'true'::jsonb
    OR public.events_microsoft_mail('reserve', credentials) IS DISTINCT FROM 'false'::jsonb
    OR public.events_microsoft_mail('credentials', '{}') IS NOT NULL THEN
    RAISE EXCEPTION 'A second worker bypassed the mailbox limit';
  END IF;
  IF public.events_microsoft_mail('renew', credentials || '{"previous":"sealed","encryptedGrant":"renewed"}') IS DISTINCT FROM 'true'::jsonb
    OR public.events_microsoft_mail('invalidate', credentials) IS DISTINCT FROM 'false'::jsonb THEN
    RAISE EXCEPTION 'A stale worker removed the refreshed grant';
  END IF;
  PERFORM public.events_microsoft_mail('invalidate', credentials || '{"encryptedGrant":"renewed"}');
  IF public.events_microsoft_mail('status', '{}')->>'connected' IS DISTINCT FROM 'false'
    OR public.events_microsoft_mail('status', '{}')->>'mailbox' IS DISTINCT FROM 'eventos@empresa.test' THEN
    RAISE EXCEPTION 'A rejected credential should require reconnection and preserve the address';
  END IF;
  PERFORM public.events_microsoft_mail('disconnect', '{}');
  IF public.events_microsoft_mail('status', '{}')->>'mailbox' IS NOT NULL THEN
    RAISE EXCEPTION 'Disconnect did not clear the sender';
  END IF;
END $$;

ROLLBACK;
