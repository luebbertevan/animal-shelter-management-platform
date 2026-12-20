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
	const listing = (await db.query("select id,organization_id,updated_at::text stamp from animals where id=md5('solo')::uuid")).rows[0];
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
	await ok(a.client.auth.signOut());
	assert.equal((await a.client.auth.getSession()).data.session, null);
	const signedOut = await a.client.from("foster_requests").select("id");
	assert.ok(signedOut.error || signedOut.data.length === 0);
});
