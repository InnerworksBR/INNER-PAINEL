import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

// The integration suite owns a disposable container with no published ports or network.
const container = "inner-events-db-" + randomUUID();
const actor = "'20270000-0000-4000-8000-000000000010'";
const event = "(select id from public.events where slug = 'evento-concorrente')";
const firstCandidate = "(select id from public.event_registrations where email = 'corrida1@empresa.test')";
const secondCandidate = "(select id from public.event_registrations where email = 'corrida2@empresa.test')";
const processes = new Set();

function docker(args, { input, quiet = false } = {}) {
  const result = spawnSync("docker", args, { input, encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    throw new Error(result.error?.message || result.stderr || result.stdout || "Docker execution failed");
  }
  if (!quiet && result.stderr) process.stderr.write(result.stderr);
  return result.stdout.trim();
}

function psql(sql) {
  return docker(
    ["exec", "-i", container, "psql", "-X", "-qAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"],
    { input: sql }
  );
}

function session(name, sql) {
  const process = spawn("docker", [
    "exec", "-i", container, "psql", "-X", "-qAt", "-U", "postgres", "-v", "ON_ERROR_STOP=1"
  ], { windowsHide: true });
  processes.add(process);
  const output = { stdout: "", stderr: "", error: undefined, finished: false };
  process.stdout.setEncoding("utf8").on("data", (data) => { output.stdout += data; });
  process.stderr.setEncoding("utf8").on("data", (data) => { output.stderr += data; });
  process.stdin.on("error", (error) => { output.error = error; });
  process.on("error", (error) => { output.error = error; });
  const result = new Promise((resolve) => process.on("close", (status) => {
    processes.delete(process);
    output.finished = true;
    resolve({ ...output, status });
  }));
  process.stdin.write("SET application_name='" + name + "';\nSET ROLE service_role;\n" + sql + "\n");
  return { process, output, result };
}

async function until(predicate, describe, maxWait = 12_000) {
  const deadline = Date.now() + maxWait;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(100);
  }
  throw new Error("Timed out: " + describe);
}

async function concurrent({ name, first, second, expected, waits = true }) {
  const firstConnection = session(name + "_first", "BEGIN;\n" + first + "\nSELECT 'first_ready';");
  await until(() => {
    if (firstConnection.output.error || firstConnection.output.finished) {
      throw Error(firstConnection.output.stderr || firstConnection.output.error?.message || "First connection closed");
    }
    return firstConnection.output.stdout.includes("first_ready");
  }, "first connection ready for " + name);

  const secondConnection = session(name + "_second", second);
  secondConnection.process.stdin.end();

  if (waits) {
    await until(() => {
      if (secondConnection.output.finished) {
        throw Error(secondConnection.output.stderr || "Second connection completed before waiting on the first");
      }
      return psql("SELECT count(*) FROM pg_stat_activity WHERE application_name = '" + name +
        "_second' AND wait_event_type = 'Lock';") === "1";
    }, "second connection waiting on the first for " + name);
  } else {
    await until(() => secondConnection.output.finished, "second worker skipped the delivery locked by the first");
  }

  firstConnection.process.stdin.end("COMMIT;\n");
  const [firstResult, secondResult] = await Promise.all([firstConnection.result, secondConnection.result]);
  assert.equal(firstResult.status, 0, firstResult.stderr);
  assert.equal(secondResult.status, 0, secondResult.stderr);
  assert.ok(secondResult.stdout.trim().split("\n").includes(expected), secondResult.stdout);
}

let started = false;
try {
  docker(["run", "--rm", "-d", "--network", "none", "--name", container,
    "-e", "POSTGRES_PASSWORD=events-local-test", process.env.EVENTS_TEST_POSTGRES_IMAGE ?? "postgres:17-alpine"]);
  started = true;
  await until(() => {
    const result = spawnSync("docker", ["exec", container, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]);
    return result.status === 0;
  }, "isolated PostgreSQL startup", 30_000);
  psql("CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;");
  psql(readFileSync(new URL("../migration_033_events.sql", import.meta.url), "utf8"));
  psql(readFileSync(new URL("./events-db.integration.sql", import.meta.url), "utf8"));
  const mailMigration = readFileSync(new URL("../migration_034_events_microsoft_mail.sql", import.meta.url), "utf8");
  psql(mailMigration);
  psql(mailMigration);
  psql(readFileSync(new URL("./events-microsoft-mail.integration.sql", import.meta.url), "utf8"));
  // Stand in for the Supabase Storage catalog in this disposable PostgreSQL instance.
  psql("CREATE SCHEMA storage; CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean," +
    " file_size_limit bigint, allowed_mime_types text[]);");
  const managementMigration = readFileSync(new URL("../migration_035_events_management.sql", import.meta.url), "utf8");
  psql(managementMigration);
  psql(managementMigration);
  assert.equal(psql("SELECT public AND allowed_mime_types = ARRAY['image/webp'] FROM storage.buckets WHERE id = 'event-covers';"), "t");
  for (const role of ["anon", "authenticated"]) {
    assert.equal(psql("SELECT has_function_privilege('" + role + "', 'public.events_delete(uuid)', 'EXECUTE');"), "f");
  }

  psql(readFileSync(new URL("../migration_036_event_promotional_codes.sql", import.meta.url), "utf8"));
  for (const role of ["anon", "authenticated"]) {
    assert.equal(psql("SELECT has_function_privilege('" + role + "', 'public.events_verify_with_promo(uuid,uuid,integer,timestamptz)', 'EXECUTE');"), "f");
  }

  psql("INSERT INTO public.events (slug, title, promo_code_hash) VALUES ('link-publico-antigo', 'Evento legado', repeat('l', 43));");
  psql(readFileSync(new URL("../migration_037_event_links_and_promotions.sql", import.meta.url), "utf8"));
  psql(readFileSync(new URL("./events-sharing.integration.sql", import.meta.url), "utf8"));
  for (const role of ["anon", "authenticated"]) {
    assert.equal(psql("SELECT has_table_privilege('" + role + "', 'public.event_promo_codes', 'SELECT');"), "f");
    assert.equal(psql("SELECT has_function_privilege('" + role + "', 'public.events_read_published(text)', 'EXECUTE');"), "f");
    assert.equal(psql("SELECT has_function_privilege('" + role + "', 'public.events_revoke_promo_code(uuid,uuid,timestamptz)', 'EXECUTE');"), "f");
  }


  await concurrent({
    name: "events_approval_race",
    first: "SELECT public.events_decide(" + event + ", " + firstCandidate + ", 'approve', " + actor + ", '2027-01-10T12:42:00Z');",
    second: "DO $$ BEGIN BEGIN PERFORM public.events_decide(" + event + ", " + secondCandidate + ", 'approve', " + actor +
      ", '2027-01-10T12:43:00Z'); RAISE EXCEPTION 'unexpected approval';" +
      " EXCEPTION WHEN SQLSTATE 'P0001' THEN IF SQLERRM <> 'sold_out' THEN RAISE; END IF; END; END $$;\nSELECT 'sold_out';",
    expected: "sold_out",
  });
  assert.equal(psql("SELECT count(*) FROM public.event_registrations WHERE event_id = " + event + " AND ticket_id IS NOT NULL;"), "1");

  await concurrent({
    name: "events_checkin_race",
    first: "SELECT public.events_check_in(" + event + ", " + firstCandidate + ", true, " + actor + ", '2027-01-11T15:30:00Z');",
    second: "SELECT public.events_check_in(" + event + ", " + firstCandidate + ", true, " + actor +
      ", '2027-01-11T15:31:00Z')->>'outcome';",
    expected: "already_checked_in",
  });
  assert.equal(psql("SELECT count(*) FROM public.event_check_ins WHERE event_id = " + event + " AND donation_amount = 3" +
    " AND donation_unit = 'item' AND checked_in_at = '2027-01-11T15:30:00Z';"), "1");

  const mailId = psql("SELECT id FROM public.event_email_deliveries WHERE registration_id = " + firstCandidate + " AND kind = 'confirmation';");
  assert.match(mailId, /^[0-9a-f-]{36}$/);
  psql("UPDATE public.event_email_deliveries SET next_attempt_at = '2027-01-14T13:00:00Z' WHERE id <> '" + mailId +
    "' AND status = 'pending';");
  const firstWorker = "'20270000-0000-4000-8000-000000000020'";
  const secondWorker = "'20270000-0000-4000-8000-000000000021'";
  await concurrent({
    name: "events_email_race",
    first: "SELECT public.events_claim_delivery(" + firstWorker + ", '2027-01-10T12:44:00Z');",
    second: "SELECT CASE WHEN public.events_claim_delivery(" + secondWorker +
      ", '2027-01-10T12:44:00Z') IS NULL THEN 'not_claimed' ELSE 'duplicate_claim' END;",
    expected: "not_claimed",
    waits: false,
  });
  assert.equal(psql("SELECT status FROM public.event_email_deliveries WHERE id = '" + mailId + "';"), "sending");
  assert.equal(psql("SELECT public.events_claim_delivery(" + secondWorker + ", '2027-01-10T12:50:00Z') IS NULL;"), "t");
  assert.equal(psql("SELECT status FROM public.event_email_deliveries WHERE id = '" + mailId + "';"), "uncertain");
  assert.equal(psql("SELECT public.events_finish_delivery('" + mailId + "', " + firstWorker +
    ", 'sent', NULL, NULL, '2027-01-10T12:50:01Z');"), "f");

  const deletedEvent = psql("SELECT id FROM public.events WHERE slug = 'evento-concorrente';");
  assert.match(deletedEvent, /^[0-9a-f-]{36}$/);
  assert.equal(psql("SET ROLE service_role; SELECT public.events_delete('" + deletedEvent + "');"), "t");
  assert.equal(psql("SET ROLE service_role; SELECT public.events_delete('" + deletedEvent + "');"), "f");
  assert.equal(psql("SELECT count(*) FROM public.events WHERE id = '" + deletedEvent + "';"), "0");
  for (const table of ["event_registrations", "event_check_ins", "event_email_deliveries", "event_request_limits"]) {
    assert.equal(psql("SELECT count(*) FROM public." + table + " WHERE event_id = '" + deletedEvent + "';"), "0");
  }

  psql(readFileSync(new URL("./events-promo.integration.sql", import.meta.url), "utf8"));

  psql(`INSERT INTO public.events (slug, title, status, published_at, starts_at, ends_at, registration_deadline,
      capacity, promo_code_hash)
    VALUES ('promo-concorrente', 'Evento com uma vaga', 'published', '2027-02-01T12:00:00Z',
      '2027-02-02T14:00:00Z', '2027-02-02T16:00:00Z', '2027-02-02T13:00:00Z', 1, repeat('a', 43));
    SET ROLE service_role;
    SELECT public.events_submit_with_promo('promo-concorrente',
      jsonb_build_object('email', email, 'full_name', 'Teste', 'phone', '11999999999', 'company', 'Empresa',
        'job_title', 'Cargo', 'marketing_opt_in', false, 'marketing_consent_version', 'events-v1',
        'promo_code_hash', repeat('a', 43)), email, '2027-02-01T12:00:00Z')
    FROM (VALUES ('vip1@empresa.test'), ('vip2@empresa.test')) AS participants(email);`);
  const promoEvent = "(SELECT id FROM public.events WHERE slug = 'promo-concorrente')";
  const verifyPromotion = email => "SELECT public.events_verify_with_promo(" + promoEvent +
    ", (SELECT id FROM public.event_registrations WHERE email = '" + email + "'), 1, '2027-02-01T12:05:00Z');";
  await concurrent({
    name: "events_promo_race",
    first: verifyPromotion("vip1@empresa.test"),
    second: verifyPromotion("vip2@empresa.test"),
    expected: "f",
  });
  assert.equal(psql("SELECT count(*) FROM public.event_registrations WHERE event_id = " + promoEvent + " AND approved_automatically;"), "1");
  assert.equal(psql("SELECT count(*) FROM public.event_registrations WHERE event_id = " + promoEvent + " AND status = 'pending_review';"), "1");
  console.log("Events PostgreSQL integration passed, including approval, check-in, delivery races, deletion and promotional codes.");
} finally {
  for (const process of processes) {
    process.stdin.destroy();
    process.kill();
  }
  if (started) docker(["stop", "--time", "3", container], { quiet: true });
}
