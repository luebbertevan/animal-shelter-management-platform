// Run only in the empty CLI project started by pilot.yml. Never accept a
// database URL, project ref or credentials from the app or a linked project.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");
const { randomUUID } = require("node:crypto");
const { createClient } = require("@supabase/supabase-js");
const { Client } = require("pg");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { fixture } = require("../../supabase/tests/local-cluster.cjs");

// Reuse the transaction fixture but let Supabase provide roles, auth and storage.
// Minimal legacy tables and private bucket policies are synthetic.
function schema() {
	const sql = fixture(path.join(__dirname, "../../supabase/tests/pilot_fixture.sql"))
		.replace(/create role authenticated;[\s\S]*?grant usage on schema auth to authenticated;/, "")
		.replace(/create schema storage;[\s\S]*?create table storage.objects[^;]+;/, "")
		.replace(/create table auth.users[^;]+;/, "");
	assert.doesNotMatch(sql, /create (role|schema auth|table auth\.users|table storage\.objects|function auth\.uid)/i);
	return sql + `
		insert into pilot_foster_access(email,organization_id)
			values ('second@example.invalid',md5('one')::uuid),('lead@example.invalid',md5('one')::uuid);
		insert into storage.buckets(id,name,public) values ('photos','photos',false);
		create policy fixture_upload on storage.objects for insert to authenticated
			with check (bucket_id='photos' and owner_id=auth.uid()::text);
		create policy fixture_read on storage.objects for select to authenticated
			using (bucket_id='photos' and owner_id=auth.uid()::text);
		alter publication supabase_realtime add table public.foster_requests;
		notify pgrst, 'reload schema';
		commit;`;
}

async function ok(operation) {
	const { data, error } = await operation;
	if (error) throw new Error(error.code || error.message);
	return data;
}

test("local Auth, household offer RLS, Realtime decisions and private Storage", { timeout: 90000 }, async t => {
	assert.equal(process.env.FOSTY_DISPOSABLE, "yes");
	const status = JSON.parse(readFileSync(0, "utf8"));
	assert.equal(status.API_URL, "http://127.0.0.1:54321");
	assert.ok(status.ANON_KEY);
	const db = new Client({ host: "127.0.0.1", port: 54322, database: "postgres",
		user: "postgres", password: "postgres", ssl: false });
	await db.connect();
	t.after(() => db.end());
	assert.equal((await db.query("select to_regclass('public.profiles') existing")).rows[0].existing, null);
	assert.equal((await db.query("select from auth.users limit 1")).rowCount, 0);
	await db.query(schema());
	const clients = [];
	t.after(async () => {
		for (const client of clients) {
			await client.removeAllChannels();
			client.realtime.disconnect();
		}
	});
	async function signup(name) {
		const client = createClient(status.API_URL, status.ANON_KEY, {
			auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
		});
		clients.push(client);
		const { session, user } = await ok(client.auth.signUp({
			email: name + "@example.invalid", password: randomUUID() + "Aa1!",
		}));
		assert.ok(session, "Use the CLI default local email auto-confirmation");
		return { client, id: user.id };
	}
	const a = await signup("pilot");
	const b = await signup("second");
	const lead = await signup("lead");
	await db.query("update profiles set role='coordinator' where id=$1", [lead.id]);
	// Same coordinator RPC as the roster, via real local Auth and PostgREST.
	const pair = (await db.query("select id,organization_id,updated_at::text stamp from animals where group_id=md5('group')::uuid order by id")).rows;
	assert.equal(pair.length, 2);
	const batch = { p_org: pair[0].organization_id, p_stage: "kitten", p_priority: true,
		p_versions: Object.fromEntries(pair.map(row => [row.id, row.stamp])) };
	assert.ok((await a.client.rpc("edit_roster", batch)).error);
	assert.deepEqual(await ok(lead.client.rpc("edit_roster", batch)), pair.map(row => row.id));
	assert.equal((await lead.client.rpc("edit_roster", batch)).error?.code, "PT409");
	const checked = await ok(lead.client.from("animals").select("id,priority,life_stage,foster_visibility").in("id", pair.map(row => row.id)));
	assert.equal(checked.length, 2);
	assert.ok(checked.every(row => row.priority && row.life_stage === "kitten" && row.foster_visibility === "not_visible"));
	const listing = (await db.query("select id,organization_id,updated_at::text stamp from animals where id=md5('solo')::uuid")).rows[0];
	// Availability is advisory. A paused home with no space may offer and
	// win this particular placement. The second home never fills in a profile.
	const preference = {
		p_org: listing.organization_id, p_foster: a.id, p_revision: 0, p_attempt: randomUUID(),
		p_availability: "paused", p_spaces: 0, p_care: "Kittens", p_pause: "2099-01-15",
	};
	const confirm = (actor, args) => actor.client.rpc("confirm_household_capacity", args);
	const capacity = actor => ok(actor.client.from("household_capacity")
		.select("foster_id,availability,spaces,care,confirmed_at,revision"));
	assert.equal(await ok(confirm(a, preference)), preference.p_attempt);
	const saved = await capacity(a);
	assert.equal(saved.length, 1);
	assert.equal(saved[0].revision, 1);
	assert.equal(saved[0].spaces, 0);
	assert.equal(await ok(confirm(a, preference)), preference.p_attempt);
	assert.deepEqual(await capacity(lead), saved);
	assert.deepEqual(await capacity(b), []);
	for (const actor of [lead, b]) {
		assert.ok((await confirm(actor, { ...preference, p_revision: 1, p_attempt: randomUUID() })).error);
	}
	assert.ok((await a.client.from("household_capacity").update({ spaces: 8 }).eq("foster_id", a.id)).error);
	const conflict = await confirm(a, { ...preference, p_attempt: randomUUID(), p_spaces: 5 });
	assert.equal(conflict.error?.code, "PT409");
	assert.deepEqual(await capacity(a), saved);
	const seen = [];
	const inserts = [];
	await a.client.realtime.setAuth();
	// SUBSCRIBED acknowledges the channel join. A cold local stack can
	// still be starting the database subscription at that point.
	const filter = { schema: "public", table: "foster_requests" };
	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("Database subscription not ready")), 30000);
		timer.unref();
		a.client.channel("own-decisions")
			.on("system", {}, event => {
				if (event.extension === "postgres_changes" && event.status === "ok") {
					clearTimeout(timer);
					resolve();
				}
			})
			.on("postgres_changes", { ...filter, event: "INSERT" }, event => inserts.push(event.new.id))
			.on("postgres_changes", { ...filter, event: "UPDATE" }, event => seen.push(event.new))
			.subscribe(state => {
				if (["CHANNEL_ERROR","TIMED_OUT"].includes(state)) reject(new Error(state));
			}, 15000);
	});
	for (const { client, id } of [a,b]) {
		const args = { p_organization_id: listing.organization_id, p_foster_id: id, p_animal_id: listing.id,
			p_group_id: null, p_version: listing.stamp, p_members: [listing.id], p_attempt: randomUUID(), p_message: null };
		assert.equal(await ok(client.rpc("submit_reviewed_request", args)), args.p_attempt);
		assert.equal(await ok(client.rpc("submit_reviewed_request", args)), args.p_attempt);
	}
	const rows = client => ok(client.from("foster_requests").select("id,foster_profile_id,status"));
	const requests = await rows(lead.client);
	assert.equal(requests.length, 2);
	const chosen = requests.find(row => row.foster_profile_id === a.id);
	for (let i = 0; i < 60 && !inserts.length; i++) await delay(250);
	assert.deepEqual(inserts, [chosen.id], "Expected only the signed-in household’s offer");
	await ok(lead.client.rpc("review_placement_request", { p_organization_id: listing.organization_id,
		p_request_id: chosen.id, p_coordinator_id: lead.id, p_approve: true, p_message: null }));
	for (const [home, result] of [[a,"approved"],[b,"denied"]]) {
		const own = await rows(home.client);
		assert.equal(own.length, 1);
		assert.equal(own[0].foster_profile_id, home.id);
		assert.equal(own[0].status, result);
	}
	const photo = listing.organization_id + "/animals/" + listing.id + "/demo.png";
	const storage = home => home.client.storage.from("photos");
	await ok(storage(a).upload(photo, Buffer.from("synthetic"), { contentType: "image/png" }));
	assert.equal(await (await ok(storage(a).download(photo))).text(), "synthetic");
	assert.ok((await storage(b).download(photo)).error);
	const { stamp } = (await db.query("select updated_at::text stamp from animals where id=$1", [listing.id])).rows[0];
	assert.equal(await ok(a.client.rpc("save_foster_materials", { p_org: listing.organization_id, p_id: listing.id,
		p_version: stamp, p_bio: "Synthetic", p_remove: [], p_add: [photo] })), listing.id);
	for (let i = 0; i < 60 && !seen.some(row => row.status === "approved"); i++) await delay(250);
	await delay(500);
	assert.deepEqual(inserts, [chosen.id]);
	// submit_reviewed_request attaches the submission ID in a pending-row update.
	assert.deepEqual(seen.map(row => [row.id,row.status]), [[chosen.id,"pending"], [chosen.id,"approved"]]);
	assert.deepEqual(await capacity(a), saved);
	await ok(a.client.auth.signOut());
	const privateRow = await a.client.from("household_capacity").select("foster_id");
	assert.ok(privateRow.error || privateRow.data.length === 0);
	assert.equal((await a.client.auth.getSession()).data.session, null);
	const signedOut = await a.client.from("foster_requests").select("id");
	assert.ok(signedOut.error || signedOut.data.length === 0);
});
