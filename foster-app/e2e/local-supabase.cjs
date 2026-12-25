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
			values ('second@example.invalid',md5('one')::uuid),('lead@example.invalid',md5('one')::uuid),
				('valleystaff@example.invalid',md5('two')::uuid),('valleyhome@example.invalid',md5('two')::uuid);
		insert into storage.buckets(id,name,public) values ('photos','photos',false);
		create policy fixture_upload on storage.objects for insert to authenticated
			with check (bucket_id='photos' and owner_id=auth.uid()::text);
		-- Disposable audiences only. Record photos require a saved reference,
		-- even for the uploader. Storage checks access on every new request.
		create policy fixture_record_photos on storage.objects for select to authenticated
		using (bucket_id='photos' and exists (
			select from public.profiles me where me.id=auth.uid() and (
				exists (select from public.animals a
					where a.organization_id=me.organization_id and a.archived_at is null
					and storage.objects.name like a.organization_id::text || '/animals/' || a.id::text || '/%'
					and exists (select from jsonb_array_elements(a.photos) item
						where item->>'url' in (storage.objects.name,
							'http://127.0.0.1:54321/storage/v1/object/public/photos/' || storage.objects.name))
					and (me.role='coordinator' or a.current_foster_id=me.id
						or a.foster_visibility in ('available_now','available_future')))
				or exists (select from public.animal_groups g
					where g.organization_id=me.organization_id and g.archived_at is null
					and storage.objects.name like g.organization_id::text || '/groups/' || g.id::text || '/%'
					and exists (select from jsonb_array_elements(g.group_photos) item
						where item->>'url' in (storage.objects.name,
							'http://127.0.0.1:54321/storage/v1/object/public/photos/' || storage.objects.name))
					and (me.role='coordinator' or g.current_foster_id=me.id or (
						cardinality(g.animal_ids)>0 and not exists (
							select from unnest(g.animal_ids) member_id
							where not exists (select from public.animals a
								where a.id=member_id and a.organization_id=g.organization_id
								and a.group_id=g.id and a.archived_at is null
								and a.foster_visibility in ('available_now','available_future'))))))
			)
		));
		-- The disposable fixture has no historical chat schema. Exercise the
		-- intended audience without installing policies in a hosted project.
		alter table public.messages add column created_at timestamptz default clock_timestamp(),
			add column edited_at timestamptz, add column photo_urls text[],
			add foreign key (sender_id) references public.profiles(id),
			add foreign key (conversation_id) references public.conversations(id);
		-- Supply the legacy relationships used by the real PostgREST embeds.
		alter table public.organizations add column name text default 'Pilot Rescue';
		grant select on public.organizations to authenticated;
		update public.organizations set name='Valley Rescue' where id=md5('two')::uuid;
		alter table public.profiles add foreign key (organization_id) references public.organizations(id),
			add column created_at timestamptz default now(), add column full_address text,
			add column home_inspection text, add column experience_level text;
		alter table public.conversations add column created_at timestamptz default now(),
			add column updated_at timestamptz default now(),
			add foreign key (foster_profile_id) references public.profiles(id);
		alter table public.animals add column created_at timestamptz default now();
		alter table public.animal_groups add column created_at timestamptz default now();
		alter table public.message_links add column id uuid primary key default gen_random_uuid(),
			add column foster_profile_id uuid references public.profiles(id),
			add foreign key (animal_id) references public.animals(id),
			add foreign key (group_id) references public.animal_groups(id),
			add check (num_nonnulls(group_id,animal_id,foster_profile_id)=1);
		alter table public.conversations enable row level security;
		alter table public.messages enable row level security;
		alter table public.message_links enable row level security;
		create policy fixture_conversation on public.conversations for select to authenticated
			using (exists (select from public.profiles p where p.id=auth.uid()
				and p.organization_id=conversations.organization_id
				and (p.role='coordinator' or (conversations.type='foster_chat' and conversations.foster_profile_id=p.id))));
		create policy fixture_history on public.messages for select to authenticated
			using (exists (select from public.conversations c where c.id=messages.conversation_id));
		create policy fixture_send on public.messages for insert to authenticated
			with check (sender_id=auth.uid() and exists (
				select from public.conversations c where c.id=messages.conversation_id));
		create policy fixture_links on public.message_links for select to authenticated
			using (exists (select from public.messages m where m.id=message_links.message_id));
		create policy fixture_attach on public.message_links for insert to authenticated
			with check (exists (select from public.messages m where m.id=message_links.message_id and m.sender_id=auth.uid()));
		-- A recipient only receives a chat object linked to a message they
		-- can already read. This isolated fixture makes no hosted policy changes.
		create policy fixture_chat_photo on storage.objects for select to authenticated
			using (bucket_id='photos' and exists (
				select from public.messages m join public.conversations c on c.id=m.conversation_id
				where storage.objects.name = any(m.photo_urls)
				and storage.objects.name like c.organization_id::text || '/messages/' || c.id::text || '/%'
			));
		alter publication supabase_realtime add table public.foster_requests, public.messages;
		notify pgrst, 'reload schema';
		commit;`;
}

async function ok(operation) {
	const { data, error } = await operation;
	if (error) throw new Error(error.code || error.message);
	return data;
}

// A joined channel may still be waiting for the underlying database subscription.
async function subscribe(client, topic, { table, insert, update }) {
	await client.realtime.setAuth();
	const filter = { schema: "public", table };
	const channel = client.channel(topic);
	await new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("Database subscription not ready")), 30000);
		timer.unref();
		channel.on("system", {}, event => {
			if (event.extension === "postgres_changes" && event.status === "ok") {
				clearTimeout(timer);
				resolve();
			}
		}).on("postgres_changes", { ...filter, event: "INSERT" }, event => insert(event.new));
		if (update) channel.on("postgres_changes", { ...filter, event: "UPDATE" }, event => update(event.new));
		channel.subscribe(state => {
			if (["CHANNEL_ERROR","TIMED_OUT"].includes(state)) {
				clearTimeout(timer);
				reject(new Error(state));
			}
		}, 15000);
	});
	return channel;
}

async function chatDelivery(home, other, lead, org) {
	const thread = async actor => (await ok(actor.client.from("conversations").select("id")
		.eq("organization_id", org).eq("type", "foster_chat").eq("foster_profile_id", actor.id).single())).id;
	const own = await thread(home);
	const neighbor = await thread(other);
	const send = (actor, message) => actor.client.from("messages").insert(message);
	const row = (sender, conversation) => ({
		id: randomUUID(), conversation_id: conversation, sender_id: sender.id, content: "Synthetic update",
	});
	const first = row(lead, own);
	const hidden = row(lead, neighbor);
	const missed = row(lead, own);
	const reply = row(home, own);
	const ids = [first.id, hidden.id, missed.id, reply.id];
	const history = async actor => (await ok(actor.client.from("messages").select("id")
		.in("id", ids).order("created_at"))).map(item => item.id);
	assert.equal((await send(other, row(other, own))).error?.code, "42501");
	assert.equal((await send(home, row(lead, own))).error?.code, "42501");

	const events = [];
	// Deliberately omit the channel filter. RLS must isolate household events.
	const watch = topic => subscribe(home.client, topic, { table: "messages", insert: message => {
		if (ids.includes(message.id)) events.push(message.id);
	} });
	async function received(id) {
		for (let i = 0; i < 60 && !events.includes(id); i++) await delay(200);
		assert.ok(events.includes(id), "Expected a live message");
	}
	await watch("chat-before");
	await ok(send(lead, hidden));
	await ok(send(lead, first));
	await received(first.id);
	assert.deepEqual(events, [first.id]);
	// Tear down the socket as well as the decision and chat subscriptions.
	await home.client.removeAllChannels();
	assert.equal(home.client.realtime.isConnected(), false);
	await ok(send(lead, missed));
	assert.equal((await send(lead, missed)).error?.code, "23505");
	for (let i = 0; i < 40 && home.client.realtime.isDisconnecting(); i++) await delay(25);
	await watch("chat-after");

	// Same limited incoming ID query used by the navigation badge.
	const latest = await ok(home.client.from("conversations").select("id,messages(id)")
		.eq("organization_id", org).eq("type", "foster_chat").eq("foster_profile_id", home.id)
		.neq("messages.sender_id", home.id)
		.order("created_at", { referencedTable: "messages", ascending: false })
		.order("id", { referencedTable: "messages", ascending: false })
		.limit(1, { referencedTable: "messages" }));
	assert.deepEqual(latest, [{ id: own, messages: [{ id: missed.id }] }]);
	await ok(send(home, reply));
	await received(reply.id);
	assert.deepEqual(events, [first.id, reply.id]);
	assert.deepEqual(await history(home), [first.id, missed.id, reply.id]);
	assert.deepEqual(await history(other), [hidden.id]);
	assert.deepEqual(await history(lead), [hidden.id, first.id, missed.id, reply.id]);
}

const interactive = process.env.FOSTY_OWNER_REVIEW === "yes" && !process.env.CI;

test("local Auth, household offer RLS, Realtime decisions, chat resubscription and private Storage", interactive ? {} : { timeout: 300000 }, async t => {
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
	async function signup(name, metadata = {}) {
		const client = createClient(status.API_URL, status.ANON_KEY, {
			auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
		});
		clients.push(client);
		const email = name + "@example.invalid";
		const password = randomUUID() + "Aa1!";
		const { session, user } = await ok(client.auth.signUp({
			email, password, options: { data: { full_name: name, ...metadata } },
		}));
		assert.equal(session === null, true, "Local email confirmation must be enabled");
		assert.equal((await db.query("select from profiles where id=$1", [user.id])).rowCount, 0);
		await require("./local-mail.cjs").confirmFixture(email);
		const signedIn = await ok(client.auth.signInWithPassword({ email, password }));
		assert.ok(signedIn.session && signedIn.user.id === user.id);
		return { client, id: user.id, email, password };
	}
	const { rows: [orgs] } = await db.query("select md5('one')::uuid as first, md5('two')::uuid as second");
	const a = await signup("pilot", { role: "coordinator", organization_id: orgs.second });
	// Re-check the effective identity and RLS after a real token refresh.
	const refreshed = await ok(a.client.auth.refreshSession());
	assert.ok(refreshed.session && refreshed.user.id === a.id);
	const me = await ok(a.client.from("profiles").select("role,organization_id").eq("id", a.id).single());
	assert.equal(me.role, "foster");
	assert.equal(me.organization_id, orgs.first);
	assert.ok((await a.client.from("pilot_foster_access").select("organization_id")).error);
	assert.ok((await a.client.from("profiles").update({ role: "coordinator" }).eq("id", a.id)).error);
	assert.ok((await a.client.from("profiles").update({ phone_number: "3035550100" }).eq("id", a.id)).error);
	const guest = createClient(status.API_URL, status.ANON_KEY, {
		auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
	});
	clients.push(guest);
	assert.ok((await guest.from("profiles").select("id").eq("id", a.id)).error);
	const blocked = await guest.auth.signUp({ email: "unlisted@example.invalid", password: randomUUID()+"Aa1!" });
	assert.ok(blocked.error && !blocked.data.session);
	assert.equal((await db.query("select from auth.users where email='unlisted@example.invalid'")).rowCount, 0);
	const b = await signup("second");
	const lead = await signup("lead");
	const remote = await signup("valleystaff");
	await db.query("update profiles set role='coordinator' where id in ($1,$2)", [lead.id, remote.id]);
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
	await require("./owner-review.cjs")(status, lead, a, b, db, listing, interactive);
	if (interactive) return;
	const aged = await capacity(a);
	assert.equal(aged[0].revision, saved[0].revision);
	assert.ok(Date.now() - Date.parse(aged[0].confirmed_at) > 30 * 86400000);
	const seen = [];
	const inserts = [];
	await subscribe(a.client, "own-decisions", { table: "foster_requests", insert: row => inserts.push(row.id),
		update: row => seen.push(row) });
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
	const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
	await ok(storage(a).upload(photo, pixel, { contentType: "image/png" }));
	assert.ok((await storage(a).download(photo)).error, "Unlinked upload");
	assert.ok((await storage(b).download(photo)).error);
	const { stamp } = (await db.query("select updated_at::text stamp from animals where id=$1", [listing.id])).rows[0];
	assert.equal(await ok(a.client.rpc("save_foster_materials", { p_org: listing.organization_id, p_id: listing.id,
		p_version: stamp, p_bio: "Synthetic", p_remove: [], p_add: [photo] })), listing.id);
	assert.deepEqual(Buffer.from(await (await ok(storage(a).download(photo))).arrayBuffer()), pixel);
	assert.ok((await storage(b).download(photo)).error);
	assert.ok((await ok(storage(lead).download(photo))).size);
	assert.ok(!(await fetch(storage(a).getPublicUrl(photo).data.publicUrl)).ok);
	for (let i = 0; i < 60 && !seen.some(row => row.status === "approved"); i++) await delay(250);
	await delay(500);
	assert.deepEqual(inserts, [chosen.id]);
	// submit_reviewed_request attaches the submission ID in a pending-row update.
	assert.deepEqual(seen.map(row => [row.id,row.status]), [[chosen.id,"pending"], [chosen.id,"approved"]]);
	assert.deepEqual(await capacity(a), aged);
	await chatDelivery(a, b, lead, listing.organization_id);
	// The composite household_capacity key creates a second relationship.
	// Reproduce the previous sign-in failure before exercising the direct FK.
	const ambiguous = await a.client.from("profiles").select("organizations(name)").eq("id", a.id).single();
	assert.equal(ambiguous.error?.code, "PGRST201");
	const profile = await ok(a.client.from("profiles").select("role, organization_id, organizations!organization_id(name)").eq("id", a.id).single());
	assert.equal(profile.organizations?.name, "Pilot Rescue");
	// Introduce a second local coordinator after the single-coordinator journeys.
	const secondCoordinator = async () => {
		await db.query("insert into pilot_foster_access(email,organization_id) values ($1,$2)",
			["roster@example.invalid", listing.organization_id]);
		const actor = await signup("roster");
		await db.query("update profiles set role='coordinator' where id=$1", [actor.id]);
		return actor;
	};
	await require("./supabase-browser.cjs")(status.API_URL, a, b, lead, db, listing, remote, secondCoordinator);
	await ok(a.client.auth.signOut());
	const history = await a.client.from("messages").select("id");
	assert.ok(history.error || history.data.length === 0);
	const privateRow = await a.client.from("household_capacity").select("foster_id");
	assert.ok(privateRow.error || privateRow.data.length === 0);
	assert.equal((await a.client.auth.getSession()).data.session, null);
	const signedOut = await a.client.from("foster_requests").select("id");
	assert.ok(signedOut.error || signedOut.data.length === 0);
});
