// Run from the project root: node --env-file=.env scripts/presentation-demo.mjs
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import { createClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
assert.ok(url && publishableKey, "Load the project's .env first.");
const makeClient = () => createClient(url, publishableKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});
const credentialsFile = ".env.presentation";
const groupName = "Mercado Family — Presentation Demo";
const timezone = "Asia/Manila";
const day = (timestamp) => new Intl.DateTimeFormat("en-CA", {
  timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
}).format(new Date(timestamp));

function checked(result) {
  if (result.error) throw new Error(result.error.message);
  return result.data;
}

async function run() {
  let credentials;
  try {
    credentials = parseEnv(await readFile(credentialsFile, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    const email = "presenter." + randomBytes(5).toString("hex") + "@example.org";
    const password = randomBytes(24).toString("base64url") + "aA1!";
    await writeFile(credentialsFile, `DEMO_PROJECT=${url}\nDEMO_EMAIL=${email}\nDEMO_PASSWORD=${password}\n`, { flag: "wx", mode: 0o600 });
    credentials = { DEMO_PROJECT: url, DEMO_EMAIL: email, DEMO_PASSWORD: password };
  }
  assert.equal(credentials.DEMO_PROJECT, url, "The saved presentation login belongs to another project.");
  const login = { email: credentials.DEMO_EMAIL, password: credentials.DEMO_PASSWORD };
  const client = makeClient();
  const signIn = await client.auth.signInWithPassword(login);
  if (signIn.error?.code === "invalid_credentials") {
    const settings = await fetch(url + "/auth/v1/settings", { headers: { apikey: publishableKey } });
    assert.ok(settings.ok && (await settings.json()).mailer_autoconfirm, "This fictional login requires instant sign-up or an administrator-created account.");
    const created = checked(await client.auth.signUp({ ...login, options: { data: {
      full_name: "Mara Mercado", avatar_id: "woman", terms_version: "1", privacy_version: "1", accepted_at: new Date().toISOString(),
    } } }));
    assert.ok(created.session, "The presentation login is awaiting email confirmation.");
  } else checked(signIn);
  console.log("Authenticated the fictional presenter.");
  let groupId;
  const workspace = async () => checked(await client.rpc("group_workspace", { g: groupId ?? null }));
  const act = async (op, patient = null, fields = {}) =>
    checked(await client.rpc("care_action", { op, g: groupId ?? null, p: patient, x: fields }));
  let data = await workspace();
  assert.ok(data.groups.every((g) => g.name === groupName && g.role === "admin"), "This account is not dedicated to the presentation.");
  groupId = data.groups[0]?.id ?? (await act("create", null, { name: groupName, timezone })).id;
  checked(await client.rpc("select_care_group", { g: groupId }));
  data = await workspace();
  const today = day(data.now);
  const demonstrationTime = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(data.now));
  for (const [name, preferred, schedules] of [
    ["Elena Mercado", "Lola Elena", [
      ["Amlodipine", "5 mg (as besilate/camsylate)", "5", [demonstrationTime]],
      ["Metformin", "500 mg (as hydrochloride)", "167", ["08:00", "18:00"]],
    ]],
    ["Tomas Mercado", "Lolo Tomas", [
      ["Amlodipine", "5 mg (as besilate/camsylate)", "5", ["09:00"]],
    ]],
  ]) {
    const patientId = data.patients.find((p) => p.name === name)?.id ?? (await act("patient", null, {
      name, preferred, authorized: "yes", relationship: "Grandparent", notes: "Fictional profile for the BantayDose presentation.",
    })).id;
    for (const [drug, strength, row, times] of schedules) {
      if (data.medications.some((m) => m.patient_id === patientId && m.name === drug)) continue;
      await act("medication", patientId, {
        name: drug, strength, form: "tablet", dosage: "1 tablet (fictional example)", frequency: "daily", interval: 1,
        times, start: today, end: "", instructions: "Presentation example only.", remind: "yes",
        gamot_catalog_id: "gamot-2026-0018-a2-" + row, gamot_verified: "yes",
      });
    }
  }
  data = await workspace();
  if (data.groups.find((g) => g.id === groupId).setup_step === 3) await act("continue_medications");
  await act("finish");
  await act("tick");
  data = await workspace();
  const elena = data.patients.find((p) => p.name === "Elena Mercado");
  const example = data.medications.find((m) => m.patient_id === elena.id && m.name === "Amlodipine");
  if (!data.events.some((e) => e.kind === "confirm")) {
    const dose = data.doses.find((d) => d.medication_id === example.id && !d.outcome && Date.parse(d.scheduled_at) <= Date.parse(data.now));
    assert.ok(dose, "No elapsed demonstration dose is available to record.");
    if (!dose.owner_id) await act("claim", elena.id, { id: dose.id });
    await act("given", elena.id, { id: dose.id, actual: dose.scheduled_at, notes: "Fictional administration for the presentation." });
  }
  const presenter = makeClient();
  checked(await presenter.auth.signInWithPassword(login));
  const verified = checked(await presenter.rpc("group_workspace", { g: groupId }));
  assert.ok(verified.groups.some((g) => g.id === groupId && g.role === "admin" && g.setup_step >= 5));
  assert.ok(verified.patients.length >= 2 && verified.medications.length >= 3 && verified.events.some((e) => e.kind === "confirm"));
  const daily = verified.doses.filter((d) => !d.cancelled && day(d.scheduled_at) === day(verified.now));
  assert.ok(daily.length > 0);
  console.log(`Verified fresh sign-in: ${verified.patients.length} patients, ${verified.medications.length} schedules, ${daily.length} doses today, ${verified.events.length} history events. Login saved in ${credentialsFile}.`);
}
run().catch((error) => { console.error(error.message); process.exitCode = 1; });
