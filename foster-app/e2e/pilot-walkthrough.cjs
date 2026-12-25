// Production browser bundle, simulated Auth/REST transport, real disposable
// database. No project URL or service key. Realtime is deliberately absent.
const { chromium } = require("playwright");
const { Client } = require("pg");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { fixture, withCluster } = require("../../supabase/tests/local-cluster.cjs");

const origin = "https://app.invalid";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const setup = fixture(path.join(__dirname, "../../supabase/tests/pilot_fixture.sql")) + `
	alter table messages add column created_at timestamptz default clock_timestamp(), add column photo_urls text[];
	alter table message_links add column id uuid primary key default gen_random_uuid(),
		add column foster_profile_id uuid, add check (num_nonnulls(group_id,animal_id,foster_profile_id)=1);
	-- Stand-ins for the legacy chat policies omitted from the minimal fixture.
	alter table conversations enable row level security;
	create policy test_threads on conversations for select using (
		foster_profile_id = auth.uid() or exists (select from profiles p where p.id=auth.uid()
			and p.role='coordinator' and p.organization_id=conversations.organization_id));
	alter table messages enable row level security;
	alter table message_links enable row level security;
	create policy test_link_read on message_links for select using (
		exists (select from messages m where m.id=message_id));
	create policy test_link_post on message_links for insert with check (
		exists (select from messages m where m.id=message_id and m.sender_id=auth.uid()));
	create policy test_post on messages for insert with check (sender_id=auth.uid()
		and exists (select from conversations c where c.id=conversation_id));
	create policy test_history on messages for select using (
		exists (select from conversations c where c.id=conversation_id));
`;

// Only fixed statements reach PostgreSQL. Preserve microsecond versions
// via JSON so changes to the reviewed membership cannot be rounded away.
const reads = {
	household_capacity: "select to_jsonb(h) as item from household_capacity h",
	profiles: "select to_jsonb(p) as item from profiles p",
	animals: "select to_jsonb(a) as item from animals a where created_by=md5('lead')::uuid",
	animal_groups: "select to_jsonb(g) as item from animal_groups g where created_by=md5('lead')::uuid",
	appointments: "select to_jsonb(a) as item from appointments a order by starts_at,id",
	foster_requests: `select to_jsonb(r) || jsonb_build_object('profiles',p,'animal_groups',g,'animals',a) as item
		from foster_requests r join profiles p on p.id=r.foster_profile_id
		left join animal_groups g on g.id=r.group_id left join animals a on a.id=r.animal_id`,
	conversations: `select to_jsonb(c) || jsonb_build_object('messages',array(
		select jsonb_build_object('id',m.id) from messages m where m.conversation_id=c.id
		and sender_id<>auth.uid() order by created_at desc,id desc limit 1)) as item from conversations c`,
	message_links: "select to_jsonb(l) as item from message_links l",
	messages: `select to_jsonb(m) || jsonb_build_object('profiles',p,'message_links',array(
		select to_jsonb(l) || jsonb_build_object('animal_groups',g,'animals',a)
		from message_links l left join animal_groups g on g.id=l.group_id
		left join animals a on a.id=l.animal_id where l.message_id=m.id))
		as item from messages m join profiles p on p.id=m.sender_id order by created_at desc`,
};
const calls = {
	confirm_household_capacity: ["org","foster","revision","attempt","availability","spaces","care","pause"],
	save_foster_phone: ["id","org","previous","phone"],
	edit_roster: ["org","versions","stage","priority"],
	save_group_membership: ["organization_id","group_id","save_id","draft"],
	archive_animal_group: ["org","id","version","versions","return"],
	restore_archived_record: ["org","kind","id","archived_at"],
	list_record_archive: ["org","kind"],
	schedule_appointment: ["foster_id","kind","starts_at","location","animal_id","id","revision"],
	foster_upload_receipt: ["id","org","version","path"],
	save_foster_materials: ["id","org","version","bio","remove","add"],
	change_animal_placement: ["organization_id","animal_id","expected_foster","animal_version",
		"foster_id","status","visibility","notify","message","include_tag"],
	change_group_placement: ["organization_id","group_id","expected_foster","group_version",
		"member_versions","foster_id","status","visibility","notify","message","include_tag"],
	submit_reviewed_request: ["organization_id","foster_id","animal_id","group_id","version","members","attempt","message"],
	review_placement_request: ["organization_id","request_id","coordinator_id","approve","message"],
	book_appointment: ["id","organization_id","coordinator_id","foster_id","kind","starts_at","location","animal_id"],
	respond_to_appointment: ["id","revision","status"],
};

async function serve(route, sessions, admin) {
	const req = route.request();
	const url = new URL(req.url());
	if (url.origin === origin) {
		const file = req.isNavigationRequest() ? "index.html" : url.pathname.slice(1);
		return route.fulfill({ path: path.join(__dirname, "../dist", file) }).catch(() => route.abort());
	}
	if (url.origin !== "https://pilot.invalid") return route.abort();
	const reply = (json, status = 200) => route.fulfill({ json, status });
	if (url.pathname === "/auth/v1/signup") {
		const { email, data } = req.postDataJSON();
		assert.equal(email, "pilot@example.invalid");
		await admin.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,$3)",
			[sessions.pilot.id, email, data]);
		return reply({ id: sessions.pilot.id, email, identities: [{}] });
	}
	if (url.pathname === "/auth/v1/token") {
		const { email } = req.postDataJSON();
		const who = email.split("@")[0];
		return reply({ access_token: "fixture-" + who, token_type: "bearer", refresh_token: "fixture",
			expires_in: 3600, user: { id: sessions[who].id, email } });
	}
	assert.ok(!url.pathname.startsWith("/storage/v1/object/public/"), "Public photo request");
	const session = sessions[req.headers().authorization.replace(/^Bearer fixture-/, "")];
	if (session.offline) return route.abort("internetdisconnected");
	// Concurrent browser reads share one authenticated connection per actor.
	const query = (...args) => {
		const result = session.ready.then(() => session.db.query(...args));
		session.ready = result.catch(() => {});
		return result;
	};
	const bucket = "/storage/v1/object/photos/";
	if (url.pathname.startsWith(bucket)) {
		if (req.method() === "GET") {
			const key = decodeURIComponent(url.pathname.slice(bucket.length));
			const body = sessions.pilot.objects.get(key) ?? sessions.lead.objects.get(key);
			return body ? route.fulfill({ body, contentType: "image/png" }) : route.fulfill({ status: 404 });
		}
		assert.equal(req.method(), "POST");
		const name = url.pathname.slice(bucket.length);
		assert.equal(session, name.includes("/groups/") ? sessions.lead : sessions.pilot);
		session.uploads.push(name);
		if (session.uploads.length === 2) return reply({ message: "Interrupted" }, 400);
		const form = await new Response(req.postDataBuffer(), { headers: req.headers() }).formData();
		const file = [...form.values()].find(value => value instanceof File);
		assert.ok(file);
		assert.match(file.name, /^[0-9a-f-]{36}_photo\.(jpg|png|webp)$/);
		assert.ok(name.endsWith(file.name));
		assert.ok(!session.objects.has(name));
		session.objects.set(name, Buffer.from(await file.arrayBuffer()));
		await admin.query("insert into storage.objects values ('photos',$1,$2)", [name, session.id]);
		return reply({ Key: "photos/" + name });
	}
	const target = url.pathname.split("/").pop();
	if (req.method() === "POST") {
		if (target === "messages") {
			const row = req.postDataJSON();
			session.posts.push(row);
			try {
				await query("insert into messages(id,conversation_id,sender_id,content,photo_urls) values($1,$2,$3,$4,$5)",
					[row.id, row.conversation_id, row.sender_id, row.content, row.photo_urls]);
			} catch (error) {
				if (error.code === "23505") return reply({ code: error.code }, 409);
				throw error;
			}
			if (session === sessions.pilot && session.posts.length === 1) return route.abort("failed");
			return reply(null, 201);
		}
		if (target === "message_links") {
			assert.equal(session, sessions.lead);
			const links = req.postDataJSON();
			session.links.push(links);
			if (session.links.length === 1) return reply({ message: "Interrupted" }, 400);
			await query("insert into message_links select * from jsonb_populate_recordset(null::message_links,$1)",
				[JSON.stringify(links)]);
			// The second attempt committed, but the sender has to verify by reading.
			return route.abort("failed");
		}
		assert.ok(Object.hasOwn(calls, target));
		const body = req.postDataJSON();
		const keys = calls[target].map(k => "p_" + k);
		assert.deepEqual(Object.keys(body).sort(), [...keys].sort());
		const params = keys.map((k,i) => k + " => $" + (i+1)).join(",");
		if (target === "list_record_archive") {
			const result = await query("select to_jsonb(r) as item from list_record_archive($1,$2) r", [body.p_org, body.p_kind]);
			return reply(result.rows.map(row => row.item));
		}
		if (target === "save_group_membership") session.groups.push(body);
		if (target === "save_foster_phone") session.phoneWrites++;
		const edit = target === "save_foster_materials";
		if (edit) session.edits++;
		try {
			const result = await query(`select to_jsonb(${target}(${params})) as item`, keys.map(k => body[k]));
			if (target === "confirm_household_capacity" && ++session.capacityWrites === 1) return route.abort("failed");
			if (target === "save_group_membership" && session.groups.length === 1) return route.abort("failed");
			if (target === "save_foster_phone" && session.phoneWrites === 1) return route.abort("failed");
			if (edit && session.edits === 1) return route.abort("failed");
			return reply(result.rows[0].item);
		} catch (error) {
			if (target === "respond_to_appointment" && error.code === "P0001" &&
				error.message.startsWith("Response unavailable")) {
				session.rejectedResponses++;
				return reply({ code: error.code, message: error.message }, 400);
			}
			if (edit && error.code === "P0001" && error.message.startsWith("Animal or placement changed")) {
				return reply({ code: error.code, message: error.message }, 400);
			}
			throw error;
		}
	}
	if (!Object.hasOwn(reads, target)) return reply([]);
	const q = url.searchParams;
	let rows = (await query(reads[target])).rows.map(r => r.item);
	for (const [key, value] of q) {
		if (key === "or" && target === "appointments") {
			assert.equal(value, "(status.eq.change_requested,placement_review.eq.true)");
			rows = rows.filter(r => r.status === "change_requested" || r.placement_review);
		}
		if (key.includes(".")) continue;
		if (value.startsWith("neq.")) rows = rows.filter(r => String(r[key]) !== value.slice(4));
		if (value.startsWith("gt.") && key === "starts_at") rows = rows.filter(r => Date.parse(r.starts_at) > Date.parse(value.slice(3)));
		if (value === "is.null") rows = rows.filter(r => r[key] === null);
		if (value.startsWith("eq.")) rows = rows.filter(r => String(r[key]) === value.slice(3));
		if (value.startsWith("in.(")) rows = rows.filter(r => value.slice(4,-1).split(",").includes(r[key]));
	}
	if (req.method() === "HEAD") return route.fulfill({ status: 200, headers: {
		"access-control-expose-headers": "Content-Range", "content-range": "*/" + rows.length,
	} });
	if (req.headers().accept?.includes("vnd.pgrst.object")) {
		return rows.length === 1 ? reply(rows[0]) : reply({ code: "PGRST116" }, 406);
	}
	return reply(rows);
}

async function login(page, actor) {
	await page.goto(origin + "/login");
	await page.getByLabel("Email").fill(actor + "@example.invalid");
	await page.getByLabel("Password").fill("fixture-only");
	await button(page, "Log in").click();
	await page.waitForURL("**/dashboard");
}

async function capacityWalkthrough(home, lead, sessions, admin) {
	const id = sessions.pilot.id;
	// The URL can change before the first tab has resolved its profile and capacity.
	const initial = page => page.getByText("Availability unknown", { exact: true }).waitFor({ timeout: 15000 });
	await initial(home);
	const stale = await home.context().newPage();
	await stale.setViewportSize({ width: 320, height: 640 });
	await stale.goto(origin + "/dashboard");
	const open = async page => {
		await initial(page);
		await button(page, "My availability").press("Enter");
	};
	await open(stale);
	await stale.getByLabel("Care preferences").fill("Unsent draft");
	await open(home);
	const status = home.getByRole("combobox", { name: "Availability", exact: true });
	await status.selectOption("open");
	await home.getByLabel("Additional animals").fill("2.5");
	await button(home, "Confirm availability").click();
	await home.getByText(/Enter a whole number/).waitFor();
	await home.getByLabel("Additional animals").fill("2");
	await home.getByLabel("Care preferences").fill("Bottle feeding");
	await button(home, "Confirm availability").click();
	await home.getByText("Availability saved.").waitFor();
	await home.getByText("Open to fostering · 2 more").waitFor();
	assert.equal(sessions.pilot.capacityWrites, 1);
	await stale.clock.fastForward(31000);
	await stale.getByText(/Availability changed elsewhere/).waitFor();
	assert.equal(await stale.getByLabel("Care preferences").inputValue(), "Unsent draft");
	await button(stale, "Reload availability").click();
	assert.equal(await stale.getByLabel("Care preferences").inputValue(), "Bottle feeding");
	assert.ok(await stale.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await stale.close();
	assert.equal(sessions.pilot.capacityWrites, 1, "reloading a draft must not reconfirm it");

	await lead.goto(origin + "/fosters");
	await lead.getByText("Open to fostering · 2 more").waitFor();
	await lead.getByRole("link", { name: "Pilot Home", exact: true }).click();
	await lead.getByText(/Care · Bottle feeding/).waitFor();
	for (const session of [sessions.neighbor, sessions.other]) {
		assert.equal((await session.db.query("select from household_capacity")).rowCount, 0);
	}
	await button(home, "My availability").click();
	await status.selectOption("paused");
	await home.getByLabel("Additional animals").fill("0");
	await home.getByLabel(/Pause through/).fill("2099-01-15");
	await button(home, "Confirm availability").click();
	await home.getByText("Availability saved.").waitFor();
	await lead.clock.fastForward(31000);
	await lead.getByText("Paused through 2099-01-15").waitFor();
	assert.equal(sessions.pilot.capacityWrites, 2);
	await admin.query("update household_capacity set pause_through=current_date-2, confirmed_at=now()-interval '4 days' where foster_id=$1", [id]);
	await lead.clock.fastForward(31000);
	await lead.getByText("Pause ended · check first").waitFor();
	await admin.query("update household_capacity set pause_through=null, confirmed_at=now()-interval '31 days' where foster_id=$1", [id]);
	await lead.clock.fastForward(31000);
	await lead.getByText("Out of date · check first").waitFor();
}

async function contactWalkthrough(home, lead, other, sessions) {
	const phone = "(303) 555-0100";
	const toggle = button(home, "My phone number");
	const field = home.getByLabel("Phone number (optional)");
	await toggle.click();
	await field.fill("555");
	await field.press("Enter");
	await home.getByText(/Use 7 to 15 digits/).waitFor();
	assert.equal(sessions.pilot.phoneWrites, 0);
	await field.fill(phone);
	await field.press("Enter");
	// The first reply was lost after commit. Verify by reading, never replay.
	await home.getByText("Phone number saved.").waitFor();
	assert.equal(sessions.pilot.phoneWrites, 1);

	const detail = origin + "/fosters/" + sessions.pilot.id;
	const directory = await lead.context().newPage();
	await directory.clock.install();
	await directory.goto(origin + "/fosters");
	await lead.goto(detail);
	for (const page of [directory, lead]) {
		await page.getByText(phone, { exact: true }).waitFor();
		assert.equal(await page.locator('input[type="tel"]').count(), 0);
	}
	// Check the profile policy without URL filters, then the deep link in
	// a separate coordinator session from the other organization.
	for (const actor of [sessions.other, sessions.neighbor]) {
		const result = await actor.db.query("select phone_number from profiles where id=$1", [sessions.pilot.id]);
		assert.equal(result.rowCount, 0);
	}
	await login(other, "other");
	await other.goto(detail);
	await other.getByText("Could not verify this contact.").waitFor();
	assert.doesNotMatch(await other.locator("body").innerText(), /555-0100|Pilot Home|pilot@example/);
	await other.context().close();

	await toggle.click();
	await field.waitFor();
	assert.equal(await field.inputValue(), phone);
	await field.fill("");
	await field.press("Enter");
	await home.getByText("Phone number removed.").waitFor();
	assert.equal(sessions.pilot.phoneWrites, 2);
	for (const page of [directory, lead]) {
		await page.clock.fastForward(31_000);
		await page.getByText(phone, { exact: true }).waitFor({ state: "detached" });
		await page.getByText("Pilot Home", { exact: true }).first().waitFor();
	}
	await directory.close();
}

async function checkPreview(lead, card) {
	const trigger = button(lead, "Foster preview");
	const dialog = lead.getByRole("dialog", { name: "Foster preview" });
	const original = lead.url();
	await trigger.click();
	if (card) {
		const preview = dialog.getByRole("article");
		await preview.waitFor();
		// Per-view blob URLs differ. Compare the decoded pixels, not the addresses.
		const snapshot = async locator => {
			for (const placeholder of await locator.locator('[aria-label="Loading photo"]').all()) {
				if (await placeholder.count()) await placeholder.waitFor({ state: "detached" });
			}
			return locator.evaluate(async el => ({
				text: el.innerText.replace(/\s+/g, " ").trim(),
				photos: await Promise.all(Array.from(el.querySelectorAll("img"), async img => {
					await img.decode();
					const c = document.createElement("canvas");
					c.width = img.naturalWidth;
					c.height = img.naturalHeight;
					c.getContext("2d").drawImage(img, 0, 0);
					return c.toDataURL();
				})),
			}));
		};
		assert.deepEqual(await snapshot(preview), await snapshot(card));
		assert.doesNotMatch(await dialog.innerText(), /Free tonight|Room for Bean|Pilot Home|neighbor|@|Current foster|Assign Foster/);
		assert.equal(await dialog.locator("a, input, textarea").count(), 0);
		const household = await card.page().context().newPage();
		await household.goto(new URL(await card.getAttribute("href"), origin).href);
		const group = original.includes("/groups/");
		const name = group ? "Group details" : "Animal details";
		const live = household.getByRole("region", { name });
		await live.waitFor();
		await button(dialog, "Details").click();
		const published = dialog.getByRole("region", { name });
		await published.waitFor();
		assert.deepEqual(await snapshot(published), await snapshot(live));
		if (group) {
			assert.equal(await live.getByRole("link").count(), 6);
			assert.equal(await published.getByRole("article").count(), 6);
			assert.equal(await live.getByRole("link", { name: /Member 6, Unnamed/i }).count(), 1);
			// Keep the same member count but move one kitten between the two reads.
			await household.route("**/rest/v1/animals?**", route => {
				const ids = new URL(route.request().url()).searchParams.get("id");
				if (!ids?.startsWith("in.(")) return route.fallback();
				return route.fulfill({ json: ids.slice(4, -1).split(",").map((id, index) => ({
					id, group_id: index ? original.split("/").pop() : "moved", foster_visibility: "available_now",
				})) });
			});
			await household.reload();
			await household.getByText(/Group membership changed/).waitFor();
			assert.equal(await button(household, "Request to Foster").count(), 0);
		}
		assert.doesNotMatch(await dialog.innerText(), /Free tonight|Room for Bean|Pilot Home|neighbor|@|Current foster|Assign Foster|Created by|Updated at/);
		assert.equal(await dialog.locator("a, input, textarea").count(), 0);
		assert.equal(await dialog.getByRole("button").count(), 3);
		assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
		await button(dialog, "Card").click();
		await preview.waitFor();
		await household.close();
	} else {
		await dialog.getByText(/No separate listing/).waitFor();
		assert.equal(await dialog.getByRole("article").count(), 0);
	}
	assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
	await lead.keyboard.press("Escape");
	await dialog.waitFor({ state: "hidden" });
	assert.ok(await trigger.evaluate(el => document.activeElement === el));
	assert.equal(lead.url(), original);
}

async function litterIntake(lead, home, sessions, admin) {
	await lead.setViewportSize({ width: 320, height: 740 });
	await lead.goto(origin + "/dashboard");
	await lead.getByRole("link", { name: "Add group", exact: true }).click();
	const count = lead.getByLabel("Number of animals");
	await count.fill("6");
	await count.press("Enter");
	await button(lead, "Kitten").click();
	const png = await lead.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
	await lead.locator('input[type="file"]').setInputFiles({
		name: "synthetic-household.png", mimeType: "image/png", buffer: Buffer.from(png, "base64"),
	});
	await lead.getByAltText("synthetic-household.png").waitFor();
	await lead.getByText("Available now on Fosters Needed").waitFor();
	const before = sessions.lead.groups.length;
	await button(lead, "Create Group").click();
	await lead.waitForURL(/groups\/[0-9a-f-]+$/);
	assert.equal(sessions.lead.groups.length, before + 1);
	const id = sessions.lead.groups[before].p_group_id;
	const { rows: [group] } = await admin.query("select name, animal_ids, group_photos from animal_groups where id=$1", [id]);
	assert.equal(group.name, "Group of 6");
	assert.equal(new Set(group.animal_ids).size, 6);
	assert.equal(group.group_photos.length, 1);
	assert.equal(sessions.lead.uploads.length, 1);
	const photo = group.group_photos[0].url;
	assert.ok(photo.endsWith(sessions.lead.uploads[0]));
	assert.doesNotMatch(photo, /synthetic-household/);
	const rows = await admin.query("select id,name,date_of_birth,life_stage,foster_visibility from animals where group_id=$1", [id]);
	assert.equal(rows.rowCount, 6);
	assert.ok(rows.rows.every(a => group.animal_ids.includes(a.id) && a.name === null &&
		a.date_of_birth === null && a.life_stage === "kitten" && a.foster_visibility === "available_now"));
	await home.goto(origin + "/fosters-needed");
	const card = home.locator('a[href="/groups/' + id + '"]');
	await card.getByText("Group of 6", { exact: true }).waitFor();
	await card.locator("img").first().waitFor();
	await card.getByText("6 kittens", { exact: true }).waitFor();
	await card.locator("img").first().scrollIntoViewIfNeeded();
	await home.waitForFunction(id => document.querySelector('a[href="/groups/' + id + '"] img')?.naturalWidth > 0, id);
	assert.equal(await button(home, "Foster preview").count(), 0);
	await checkPreview(lead, card);

	// Review two unnamed littermates on the actual coordinator list.
	await lead.goto(origin + "/animals");
	await button(lead, "Bulk edit").click();
	const selected = group.animal_ids.slice(0, 2);
	for (const member of selected) {
		await lead.getByRole("checkbox", { name: "Select Unnamed · " + member.slice(0, 6) }).check();
	}
	await button(lead, "Review (2)").click();
	const review = lead.getByRole("dialog", { name: "Review animal edits" });
	await review.getByLabel("Priority").selectOption("high");
	await button(review, "Save changes").click();
	await lead.getByText("Updated 2 animals.").waitFor();
	const updated = await admin.query("select id,priority,group_id,life_stage,foster_visibility from animals where group_id=$1", [id]);
	assert.equal(updated.rowCount, 6);
	for (const pet of updated.rows) {
		assert.equal(!!pet.priority, selected.includes(pet.id));
		assert.equal(pet.life_stage, "kitten");
		assert.equal(pet.foster_visibility, "available_now");
	}
	assert.equal((await admin.query("select priority from animal_groups where id=$1", [id])).rows[0].priority, false);
}

async function groupIntake(lead, sessions, admin) {
	await lead.goto(origin + "/dashboard");
	const menu = button(lead, "Menu");
	await menu.press("Enter");
	await lead.getByRole("link", { name: "Fosters", exact: true }).waitFor();
	await lead.keyboard.press("Escape");
	assert.equal(await menu.getAttribute("aria-expanded"), "false");
	assert.ok(await menu.evaluate(el => el === document.activeElement));
	await lead.getByRole("link", { name: "Add group", exact: true }).click();
	await lead.getByLabel("Group Name").fill("Bean and Pea");
	const count = lead.getByLabel("Number of animals");
	const create = button(lead, "Create Group");
	await count.fill("2.5");
	await create.click();
	await lead.getByText(/Enter a whole number/).waitFor();
	assert.equal(sessions.lead.groups.length, 0);
	await count.fill("2");
	await count.press("Enter");
	await lead.getByText("Individual details (2)").click();
	const name = index => lead.getByRole("textbox", { name: "Name for animal " + index, exact: true });
	await name(1).fill("Bean");
	await name(2).fill("Pea");
	await count.fill("1");
	await count.press("Enter");
	await lead.getByText(/would discard animal details/).waitFor();
	await button(lead, "Keep current count (2)").click();
	assert.equal(await name(2).inputValue(), "Pea");
	await create.click();
	await lead.getByText(/Could not confirm the group save/).waitFor();
	await create.click();
	const pair = sessions.lead.groups[0].p_group_id;
	await lead.waitForURL("**/groups/" + pair);
	assert.equal(sessions.lead.groups.length, 2);
	assert.deepEqual(sessions.lead.groups[0], sessions.lead.groups[1]);
	const groups = await admin.query("select id,animal_ids from animal_groups where created_by=$1", [sessions.lead.id]);
	const animals = await admin.query("select id,name,group_id,status,foster_visibility from animals where created_by=$1 order by name", [sessions.lead.id]);
	assert.deepEqual(animals.rows.map(row => row.name), ["Bean", "Pea"]);
	assert.ok(animals.rows.every(row => row.group_id === pair && row.status === "in_shelter" &&
		row.foster_visibility === "available_now"));
	const [bean, pea] = animals.rows.map(row => row.id);
	assert.deepEqual(groups.rows, [{ id: pair, animal_ids: [bean, pea] }]);
	return { pair, bean, pea };
}

const visit = (page, kind) => page.locator("main li").filter({ has: page.getByRole("heading", { name: kind }) });
const badge = (page, name) => page.getByRole("link", { name, exact: true });

async function chatWalkthrough(home, lead, sessions, admin, pair, bean) {
	const thread = home.url();
	const unread = "Chat, 1 unread conversation";
	const compose = page => page.getByRole("textbox", { name: "Message" });
	const question = "Can Bean and Pea share a carrier?";
	const answer = "Please bring two carriers.";
	const staff = await lead.context().newPage();
	await staff.clock.install();
	await staff.setViewportSize({ width: 320, height: 640 });
	await staff.goto(thread);
	await staff.getByText(/Available for both/).waitFor();
	await button(staff, "Chat").waitFor();
	await button(staff, "Home").click();
	await staff.waitForURL("**/dashboard");
	assert.equal(await button(home, "Tag animal or group").count(), 0);
	await compose(home).fill(question);
	await button(home, "Send").click();
	await button(home, "Retry").click();
	await home.waitForFunction(() => document.querySelector('textarea[aria-label="Message"]')?.value === "");
	await home.getByText(question, { exact: true }).waitFor();
	assert.equal(sessions.pilot.posts.length, 2);
	assert.deepEqual(sessions.pilot.posts[0], sessions.pilot.posts[1]);
	await staff.clock.fastForward(31_000);
	await button(staff, unread).waitFor();
	await staff.goto(thread);
	await staff.getByText(question, { exact: true }).waitFor();
	await button(staff, "Chat").waitFor();
	await button(home, "Home").click();
	await home.waitForURL("**/dashboard");

	await compose(staff).fill(answer);
	const tag = button(staff, "Tag animal or group");
	await tag.click();
	const picker = staff.getByRole("dialog", { name: "Tag Animal or Group" });
	await button(picker, "Tag animal Bean").press("Enter");
	await tag.click();
	await picker.getByRole("tab", { name: "Groups" }).click();
	await button(picker, "Tag group Bean and Pea").click();
	await button(staff, "Send").click();
	const retry = button(staff, "Retry tags only");
	await retry.waitFor();
	assert.equal(await compose(staff).inputValue(), "");
	await compose(staff).fill("Next draft");
	assert.ok(await tag.isDisabled());
	assert.ok(await staff.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

	// Read the message before tags recover. A late tag must not create an alert.
	await home.clock.fastForward(31_000);
	await button(home, unread).click();
	await home.getByText(answer, { exact: true }).waitFor();
	await button(home, "Chat").waitFor();
	const animal = home.locator('a[href^="/animals/' + bean + '"]');
	assert.equal(await animal.count(), 0);
	await retry.press("Enter");
	await staff.getByText("Tags confirmed.").waitFor();
	assert.equal(await compose(staff).inputValue(), "Next draft");
	assert.equal(sessions.lead.posts.length, 1);
	assert.equal(sessions.lead.links.length, 2);
	assert.deepEqual(sessions.lead.links[0], sessions.lead.links[1]);
	await home.clock.fastForward(31_000);
	await animal.waitFor();
	await button(home, "Chat").waitFor();
	const result = await admin.query("select id,content from messages where content=any($1) order by created_at", [[question,answer]]);
	assert.deepEqual(result.rows, [{ id: sessions.pilot.posts[0].id, content: question },
		{ id: sessions.lead.posts[0].id, content: answer }]);
	const id = result.rows[1].id;
	const links = await admin.query("select animal_id,group_id from message_links where message_id=$1 order by animal_id", [id]);
	assert.deepEqual(links.rows, [{ animal_id: bean, group_id: null }, { animal_id: null, group_id: pair }]);
	for (const actor of [sessions.other, sessions.neighbor]) {
		assert.equal((await actor.db.query("select from messages where id=$1", [id])).rowCount, 0);
		assert.equal((await actor.db.query("select from message_links where message_id=$1", [id])).rowCount, 0);
	}
	await staff.close();
}

async function bookPairVisits(lead, foster, bean) {
	await lead.goto(origin + "/schedule");
	await button(lead, "New appointment").click();
	await lead.getByRole("combobox", { name: "Foster" }).selectOption(foster);
	await lead.getByRole("combobox", { name: "Animal" }).selectOption(bean);
	await lead.getByLabel("Date and time (Mountain)").fill("2099-01-20T08:30");
	await lead.getByLabel("Location", { exact: true }).fill("Pilot Clinic");
	await button(lead, "Save appointment").click();
	await lead.getByText("Surgery · Bean").waitFor();

	await button(lead, "New appointment").click();
	await lead.getByLabel("Appointment type").selectOption("supply_pickup");
	await lead.getByRole("combobox", { name: "Foster" }).selectOption(foster);
	assert.equal(await lead.getByRole("combobox", { name: "Animal" }).count(), 0);
	await lead.getByLabel("Date and time (Mountain)").fill("2099-01-19T10:00");
	await lead.getByLabel("Location", { exact: true }).fill("East desk");
	await button(lead, "Save appointment").click();
	await visit(lead, "Supply pickup").getByText("East desk").waitFor();
}

async function reviewVisits(lead, schedule, admin, sessions) {
	await schedule.clock.install();
	await schedule.goto(origin + "/schedule");
	const surgery = visit(schedule, /Surgery/);
	const pickup = visit(schedule, "Supply pickup");
	await surgery.getByText("Pilot Clinic").waitFor();
	await button(surgery, "Confirm").click();
	await surgery.getByText("Confirmed", { exact: true }).waitFor();
	await badge(schedule, "Schedule, 1 awaiting confirmation").waitFor();
	await button(schedule, "To confirm").click();
	assert.equal(await surgery.count(), 0);
	await button(pickup, "Request change").click();
	await schedule.getByText("No appointments need confirmation.").waitFor();
	await schedule.getByRole("status").filter({ hasText: "Change requested · Supply pickup" }).waitFor();
	await button(schedule, "Upcoming").click();
	await pickup.getByText("Change requested", { exact: true }).waitFor();
	await lead.clock.fastForward(31_000);
	await badge(lead, "Schedule, 1 appointment to review").waitFor();
	await button(lead, "Needs review").click();
	const coordinatorPickup = visit(lead, "Supply pickup");
	await coordinatorPickup.getByText("Change requested", { exact: true }).waitFor();
	assert.equal(await visit(lead, /Surgery/).count(), 0);
	await button(coordinatorPickup, "Reschedule").click();
	await lead.getByLabel("Date and time (Mountain)").fill("2099-01-21T11:00");
	await lead.getByLabel("Location", { exact: true }).fill("West desk");
	await button(lead, "Save appointment").click();
	await coordinatorPickup.getByText("West desk").waitFor();
	await badge(lead, "Schedule").waitFor();

	// The original tab still shows revision 2. Its reply must fail even
	// though it is the correct household and the new slot is unconfirmed.
	await pickup.getByText("East desk").waitFor();
	await button(pickup, "Confirm").click();
	await pickup.getByRole("alert").filter({ hasText: /Review the latest schedule/ }).waitFor();
	await pickup.getByText("West desk").waitFor();
	assert.equal(sessions.pilot.rejectedResponses, 1);
	assert.equal((await admin.query("select status from appointments where kind='supply_pickup'")).rows[0].status, "scheduled");
	for (const row of [pickup, coordinatorPickup]) {
		assert.equal(Date.parse(await row.locator("time").getAttribute("datetime")), Date.parse("2099-01-21T18:00:00Z"));
		assert.match(await row.locator("time").innerText(), /11:00 AM MST/);
	}
	await button(pickup, "Confirm").click();
	await pickup.getByText("Confirmed", { exact: true }).waitFor();
	await button(surgery, "Request change").click();
	await surgery.getByText("Change requested", { exact: true }).waitFor();
	await lead.clock.fastForward(31_000);
	await badge(lead, "Schedule, 1 appointment to review").waitFor();
	await coordinatorPickup.getByText("Confirmed", { exact: true }).waitFor();
	await visit(lead, /Surgery/).getByText("Change requested", { exact: true }).waitFor();
}

async function checkTransfer(lead, schedule, admin, foster) {
	const rows = async () => (await admin.query(`select kind,status,revision,placement_review,foster_id
		from appointments order by kind`)).rows;
	const supply = { kind: "supply_pickup", status: "confirmed", revision: 4, placement_review: false, foster_id: foster };
	const hold = { kind: "surgery", status: "change_requested", revision: 4, placement_review: true, foster_id: foster };
	assert.deepEqual(await rows(), [supply, hold]);
	await lead.goto(origin + "/schedule");
	await schedule.clock.fastForward(31_000);
	await visit(schedule, /Surgery/).getByText(/visit is on hold/).waitFor();
	assert.doesNotMatch(await schedule.locator("main").innerText(), /Pilot Clinic|Bean|neighbor/i);
	await visit(schedule, "Supply pickup").getByText("West desk").waitFor();
	await badge(lead, "Schedule, 1 appointment to review").waitFor();
	await button(lead, "Needs review").click();
	await lead.getByText("1 surgery needs placement review").waitFor();
	assert.equal(await visit(lead, "Supply pickup").count(), 0);
	await button(lead, "Cancel appointment").click();
	await button(lead, "Confirm cancellation").click();
	await lead.getByText("No appointments need review.").waitFor();
	await lead.getByRole("status").filter({ hasText: "Cancelled · Surgery" }).waitFor();
	await badge(lead, "Schedule").waitFor();
	await button(lead, "Upcoming").click();
	await schedule.clock.fastForward(31_000);
	for (const page of [lead, schedule]) {
		await visit(page, /Surgery/).getByText("Cancelled", { exact: true }).waitFor();
		await visit(page, "Supply pickup").getByText("Confirmed", { exact: true }).waitFor();
	}
	assert.deepEqual(await rows(), [supply, { ...hold, status: "cancelled", revision: 5 }]);
}

async function archiveAndRestore(lead, admin, pair, bean, pea, foster) {
	const members = async () => (await admin.query(`select id,bio,photos,current_foster_id,status,foster_visibility
		from animals where id in ($1,$2) order by id`, [bean, pea])).rows;
	const notices = async () => (await admin.query("select id from messages order by id")).rows;
	const before = await members();
	assert.equal(before.length, 2);
	assert.ok(before.every(row => row.current_foster_id === foster));
	assert.equal(before.find(row => row.id === bean).photos.length, 2);
	const sent = await notices();
	await lead.goto(origin + "/groups/" + pair + "/edit");
	await button(lead, "Archive Group").click();
	assert.equal(await lead.getByRole("checkbox", { name: /Return all animals/ }).isChecked(), false);
	await button(lead, "Archive Group").click();
	await lead.waitForURL("**/groups");
	await button(lead, "Archived groups").click();
	await button(lead, "Restore").waitFor();
	assert.deepEqual(await members(), before);
	await button(lead, "Restore").click();
	await lead.getByText("Restored to the active list.").waitFor();
	await lead.getByText("No archived groups.").waitFor();
	assert.deepEqual(await members(), before);
	assert.deepEqual(await notices(), sent);
	assert.equal((await admin.query("select from animals where group_id=$1", [pair])).rowCount, 0);
	assert.equal((await admin.query(`select from animal_groups where id=$1 and archived_at is null
		and cardinality(animal_ids)=0 and current_foster_id is null`, [pair])).rowCount, 1);
}

async function adoptionHandoff(home, lead, sessions, admin, pair, bean) {
	const editor = await home.context().newPage();
	await editor.setViewportSize({ width: 320, height: 568 });
	const url = origin + "/animals/" + bean;
	await editor.goto(url);
	const open = button(editor, "Update Adoption Photos & Bio");
	await open.click();
	const modal = editor.getByRole("dialog", { name: "Adoption details" });
	const bio = modal.getByRole("textbox", { name: "Adoption Bio" });
	const story = "Bean loves chasing ribbons";
	await bio.fill(story);
	const png = await editor.evaluate(() => {
		const canvas = document.createElement("canvas");
		canvas.width = canvas.height = 12;
		const context = canvas.getContext("2d");
		return ["red", "blue"].map(color => {
			context.fillStyle = color;
			context.fillRect(0, 0, 12, 12);
			return canvas.toDataURL().split(",")[1];
		});
	});
	const files = png.map((data, i) => ({ name: "bean " + i + ".png",
		mimeType: "image/png", buffer: Buffer.from(data, "base64") }));
	await modal.locator('input[type="file"]').setInputFiles(files);
	await modal.getByAltText(files[1].name).waitFor();
	assert.ok(await bio.evaluate(field => {
		const box = field.getBoundingClientRect();
		const body = field.closest(".overflow-y-auto");
		return body && box.top >= body.getBoundingClientRect().top && box.bottom <= body.getBoundingClientRect().bottom;
	}), "The full bio field fits above the actions with two photos at 320 × 568");
	await button(modal, "Save").click();
	await modal.getByText(/Photo upload failed/).waitFor();
	assert.equal(await bio.inputValue(), story);
	assert.equal(sessions.pilot.uploads.length, 2);
	const snapshot = async () => (await admin.query("select bio,photos,current_foster_id from animals where id=$1", [bean])).rows[0];
	const partial = await snapshot();
	assert.equal(partial.bio, null);
	assert.equal(partial.photos?.length ?? 0, 0);
	assert.equal(sessions.pilot.edits, 0);
	assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth));
	const retry = await button(modal, "Save").boundingBox();
	assert.ok(retry.height >= 44 && retry.y + retry.height <= 568);
	// Simulate a commit whose HTTP reply never arrives.
	await button(modal, "Save").click();
	await modal.waitFor({ state: "hidden" });
	await editor.getByText(story, { exact: true }).waitFor();
	assert.equal(sessions.pilot.edits, 1);
	const { uploads, objects } = sessions.pilot;
	assert.equal(uploads.length, 3);
	assert.equal(uploads[1], uploads[2]);
	const saved = await snapshot();
	assert.equal(saved.bio, story);
	assert.deepEqual(saved.photos.map(p => p.url), [uploads[0], uploads[2]]);
	assert.equal(objects.size, 2);
	await lead.goto(url);
	await lead.getByText(story, { exact: true }).waitFor();
	for (const [index, photo] of saved.photos.entries()) {
		assert.equal(photo.uploaded_by, sessions.pilot.id);
		assert.deepEqual(objects.get(photo.url), files[index].buffer);
		const image = lead.getByAltText("Photo " + (index + 1), { exact: true });
		await lead.getByRole("button", { name: "Open photo " + (index + 1) }).scrollIntoViewIfNeeded();
		await image.evaluate(img => img.decode());
		assert.ok((await image.getAttribute("src")).startsWith("blob:"));
		const bytes = await image.evaluate(async img => [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())]);
		assert.deepEqual(Buffer.from(bytes), files[index].buffer);
	}

	// Keep the original editor open while the coordinator moves the pair.
	await open.click();
	await bio.fill("Former household draft");
	await lead.goto(origin + "/groups/" + pair);
	await lead.getByRole("link", { name: "Pilot Home" }).waitFor();
	await button(lead, "Unassign").click();
	await button(lead, "Confirm").click();
	await button(lead, "Assign Foster").click();
	await lead.getByRole("button", { name: /neighbor/i }).click();
	await button(lead, "Confirm").click();
	await lead.getByRole("link", { name: /neighbor/i }).waitFor();
	await button(modal, "Save").click();
	await modal.getByText(/Animal or placement changed/).waitFor();
	assert.equal(await bio.inputValue(), "Former household draft");
	assert.equal(await button(modal, "Save").count(), 0);
	assert.equal(sessions.pilot.edits, 2);
	assert.deepEqual(await snapshot(), { ...saved, current_foster_id: sessions.neighbor.id });
	assert.equal((await admin.query("select from animals where group_id=$1 and current_foster_id=$2",
		[pair, sessions.neighbor.id])).rowCount, 2);
	await button(modal, "Close editor").click();
	await open.waitFor({ state: "detached" });
	await editor.close();
}

// After restoring the empty group, Bean and Pea are separate placements.
// No Realtime subscription or incoming message can help these open tabs.
async function offer(page, path, message) {
	await page.goto(origin + "/fosters-needed");
	const card = page.locator('a[href^="' + path + '"]');
	await card.getByText("Available Now", { exact: true }).waitFor();
	await card.click();
	await page.waitForURL(url => url.pathname === path || url.pathname.startsWith(path + "/"));
	await button(page, "Request to Foster").click();
	const dialog = page.getByRole("dialog");
	await dialog.getByText(/Other homes can still offer/).waitFor();
	await dialog.getByRole("textbox").fill(message);
	await button(dialog, "Submit Request").click();
	await dialog.waitFor({ state: "hidden" });
	await page.goto(origin + "/dashboard");
	await page.getByRole("heading", { name: "Pending Requests" }).waitFor();
}

async function silentPlacement(home, lead, neighbor, admin, sessions, bean, pea) {
	const url = origin + "/animals/" + bean;
	const open = async (owner, path) => {
		const tab = await owner.context().newPage();
		await tab.goto(origin + path);
		return tab;
	};
	const section = page => page.getByRole("heading", { name: "Currently Fostering" }).locator("..");
	const animal = (page, id = bean) => page.locator('a[href^="/animals/' + id + '"]');
	const state = async () => (await admin.query(
		"select current_foster_id,status,foster_visibility,bio,photos from animals where id=$1", [bean])).rows[0];
	const history = async () => (await admin.query("select id from messages order by id")).rows;
	const before = await state();
	const original = await history();
	assert.equal(before.current_foster_id, sessions.neighbor.id);
	const returned = { ...before, current_foster_id: null, status: "in_shelter", foster_visibility: "available_now" };
	const quietConfirm = async () => {
		const notify = lead.getByRole("switch", { name: "Notify foster" });
		await notify.press("Space");
		assert.equal(await notify.getAttribute("aria-checked"), "false");
		await button(lead, "Confirm").click();
	};
	const release = async () => {
		await button(lead, "Unassign").click();
		await quietConfirm();
		await button(lead, "Assign Foster").waitFor();
		assert.deepEqual(await state(), returned);
	};
	const assign = async (name, id) => {
		await button(lead, "Assign Foster").click();
		const recipient = lead.getByRole("button", { name });
		if (id === sessions.pilot.id) await recipient.getByText("Out of date · check first").waitFor();
		await recipient.click();
		await quietConfirm();
		await button(lead, "Unassign").waitFor();
		assert.deepEqual(await state(), { ...before, current_foster_id: id });
	};

	await login(neighbor, "neighbor");
	await animal(section(neighbor)).waitFor();
	await animal(section(neighbor), pea).waitFor();
	const dashboard = await open(home, "/dashboard");
	const staff = await open(lead, "/dashboard");
	const detail = await open(lead, "/fosters/" + sessions.pilot.id);
	const board = await open(home, "/fosters-needed");
	await board.setViewportSize({ width: 320, height: 568 });
	await board.getByText(/No animals or groups need foster placement/).waitFor();
	await detail.getByText(/No animals or groups currently assigned/).waitFor();
	await lead.goto(url);
	await checkPreview(lead, null);
	await release();
	await neighbor.clock.fastForward(31_000);
	await animal(section(neighbor)).waitFor({ state: "detached" });
	await animal(section(neighbor), pea).waitFor();
	await board.clock.fastForward(31_000);
	await animal(board).getByText("Available Now").waitFor();
	await animal(dashboard).waitFor();

	assert.deepEqual(await history(), original);
	const volunteer = await home.context().newPage();
	await offer(volunteer, "/animals/" + bean, "Room for Bean");
	await offer(neighbor, "/animals/" + bean, "Free tonight");
	await lead.reload();
	await lead.getByText("Free tonight").waitFor();
	await lead.getByText("Room for Bean").waitFor();
	await checkPreview(lead, animal(board));
	const messages = await history();
	assert.equal(messages.length, original.length + 2);
	await assign(/Pilot Home/, sessions.pilot.id);
	await neighbor.clock.fastForward(31_000);
	await neighbor.getByText("Bean · Another home selected", { exact: true }).waitFor();
	await volunteer.clock.fastForward(31_000);
	await volunteer.getByText("Bean · Approved", { exact: true }).waitFor();
	await volunteer.close();
	await dashboard.clock.fastForward(31_000);
	await detail.clock.fastForward(31_000);
	await animal(section(dashboard)).waitFor();
	await animal(section(detail)).waitFor();
	await animal(board).waitFor({ state: "detached" });
	assert.equal(await animal(section(staff)).count(), 0);
	const editor = await open(home, "/animals/" + bean);
	await button(editor, "Update Adoption Photos & Bio").click();
	const modal = editor.getByRole("dialog", { name: "Adoption details" });
	const bio = modal.getByRole("textbox", { name: "Adoption Bio" });
	await bio.fill("Unsent after return");
	await release();
	await button(modal, "Save").click();
	await modal.getByText(/Animal or placement changed/).waitFor();
	assert.equal(await bio.inputValue(), "Unsent after return");
	assert.equal(await button(modal, "Save").count(), 0);
	assert.deepEqual(await state(), returned);
	await editor.close();
	await dashboard.clock.fastForward(31_000);
	await detail.clock.fastForward(31_000);
	await animal(section(dashboard)).waitFor({ state: "detached" });
	await dashboard.getByText("You have no current placements.").waitFor();
	await detail.getByText(/No animals or groups currently assigned/).waitFor();
	await animal(board).waitFor();

	// Coordinators can also foster. Check recovery after the foster board goes offline.
	await assign(/^lead/i, sessions.lead.id);
	await staff.clock.fastForward(31_000);
	await animal(section(staff)).waitFor();
	await board.clock.fastForward(31_000);
	await animal(board).waitFor({ state: "detached" });
	await board.context().setOffline(true);
	await board.waitForFunction(() => !navigator.onLine);
	await release();
	await board.context().setOffline(false);
	await board.waitForFunction(() => navigator.onLine);
	await animal(board).getByText("Available Now").waitFor();
	await staff.clock.fastForward(31_000);
	await animal(section(staff)).waitFor({ state: "detached" });
	assert.deepEqual(await history(), messages);
	await Promise.all([board.close(), dashboard.close(), detail.close(), staff.close(), neighbor.context().close()]);
}

test("onboarding, optional household capacity, scoped contact, group intake, six-kitten photo and foster preview, availability board, placement, two-way chat, scheduling, adoption, transfer, archive, silent placement and account switch", () =>
	withCluster(setup, async (leadDB, homeDB, config) => {
		const admin = new Client(config);
		const neighbor = new Client(config);
		const other = new Client(config);
		const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, channel: process.env.BROWSER_CHANNEL });
		try {
			await Promise.all([admin.connect(), neighbor.connect(), other.connect()]);
			await other.query("set role authenticated; select set_config('test.uid',md5('other'),false)");
			await neighbor.query("set role authenticated; select set_config('test.uid',md5('neighbor'),false)");
			await homeDB.query("select set_config('test.uid',md5('pilot'),false)");
			const sessions = {};
			for (const [name, db] of Object.entries({ lead: leadDB, pilot: homeDB, neighbor, other })) {
				sessions[name] = { db, posts: [], links: [], ready: Promise.resolve(), id: (await db.query("select auth.uid()")).rows[0].uid };
			}
			Object.assign(sessions.lead, { groups: [], objects: new Map(), uploads: [] });
			sessions.pilot.phoneWrites = 0;
			sessions.pilot.capacityWrites = 0;
			Object.assign(sessions.pilot, { rejectedResponses: 0, uploads: [], objects: new Map(), edits: 0 });
			const errors = [];
			async function mobile() {
				const ctx = await browser.newContext({ serviceWorkers: "block", viewport: { width: 360, height: 720 } });
				ctx.setDefaultTimeout(8000);
				ctx.on("page", page => page.on("pageerror", e => errors.push(e.message)));
				await ctx.routeWebSocket(/.*/, () => {});
				await ctx.route("**/*", route => serve(route, sessions, admin).catch(error => {
					errors.push(error.message);
					console.error(error.message);
					return route.abort();
				}));
				const page = await ctx.newPage();
				await page.clock.install();
				return page;
			}
			const home = await mobile();
			const lead = await mobile();
			await home.goto(origin + "/signup");
			await home.getByLabel("Name").fill("Pilot Home");
			await home.getByLabel("Email").fill("pilot@example.invalid");
			await home.getByLabel("Password", { exact: true }).fill("fixture-only");
			await home.getByLabel("Confirm Password").fill("fixture-only");
			await home.keyboard.press("Enter");
			await home.getByRole("heading", { name: "Check your email" }).waitFor();
			assert.equal((await homeDB.query("select from profiles where id=auth.uid()")).rowCount, 0);
			await admin.query("update auth.users set email_confirmed_at=now() where email='pilot@example.invalid'");
			await Promise.all([login(home, "pilot"), login(lead, "lead")]);

			await capacityWalkthrough(home, lead, sessions, admin);
			await contactWalkthrough(home, lead, await mobile(), sessions);
			// No incoming chat or Realtime event accompanies publication or our own request.
			const board = await home.context().newPage();
			await board.setViewportSize({ width: 320, height: 568 });
			await board.goto(origin + "/fosters-needed");
			const empty = board.getByText(/No animals or groups need foster placement/);
			await empty.waitFor();
			const { pair, bean, pea } = await groupIntake(lead, sessions, admin);
			await board.clock.fastForward(31_000);
			await board.getByText("Available Now", { exact: true }).waitFor();
			const card = page => page.locator('a[href="/groups/' + pair + '"]');
			assert.equal(await card(board).count(), 1);
			assert.equal(await board.locator('a[href^="/animals/"]').count(), 0);
			await home.getByRole("link", { name: "View more", exact: true }).click();
			await home.waitForURL("**/fosters-needed");
			// Wait for both board and request reads before focusing the card.
			await home.locator('button[aria-label="Refresh fosters needed"]:enabled').waitFor();
			await card(home).getByText("Available Now", { exact: true }).waitFor();
			await card(home).press("Enter");
			await home.waitForURL("**/groups/" + pair);
			await button(home, "Request to Foster").click();
			const request = home.getByRole("dialog");
			await request.getByRole("textbox").fill("Available for both");
			await button(request, "Submit Request").click();
			await request.waitFor({ state: "hidden" });
			await board.clock.fastForward(31_000);
			const second = await mobile();
			await login(second, "neighbor");
			await offer(second, "/groups/" + pair, "Can take the pair tonight");
			assert.doesNotMatch(await second.locator("body").innerText(), /Available for both|Pilot Home/);
			for (const db of [neighbor, homeDB]) {
				assert.deepEqual((await db.query("select foster_profile_id=auth.uid() own from foster_requests")).rows, [{ own: true }]);
			}
			await board.getByText("Requested", { exact: true }).waitFor();
			await button(board, "Cancel request for Bean and Pea").click();
			const cancel = board.getByRole("dialog", { name: "Cancel Request" });
			await cancel.getByRole("textbox").fill("Still considering");
			const confirm = button(cancel, "Cancel Request");
			await home.goto(origin + "/dashboard");
			const pending = home.getByRole("heading", { name: "Pending Requests" }).locator("..");
			await pending.getByText("Bean and Pea").waitFor();
			await button(home, "Chat").waitFor();
			sessions.pilot.offline = true;
			await home.context().setOffline(true);
			await home.waitForFunction(() => !navigator.onLine);
			await cancel.getByText(/Reconnect/).waitFor();
			assert.ok(await confirm.isDisabled());
			await lead.goto(origin + "/groups/" + pair);
			await lead.getByText("Available for both").waitFor();
			await lead.getByText("Can take the pair tonight").waitFor();
			await lead.getByText(/Choose one home/).waitFor();
			const chosen = lead.getByRole("listitem").filter({ hasText: "Available for both" });
			await chosen.getByText("Out of date · check first").waitFor();
			await chosen.getByText("Offered for this placement").waitFor();
			const accept = button(chosen, "Accept");
			const direct = button(lead, "Assign Foster");
			assert.ok((await accept.boundingBox()).y < (await direct.boundingBox()).y);
			await accept.press("Enter");
			const review = lead.getByRole("dialog");
			await review.getByRole("textbox").fill("Pair approved");
			await button(review, "Approve Request").click();
			await lead.getByText(/Request approved/).waitFor();
			assert.equal((await admin.query("select from animals where group_id=$1 and current_foster_id=$2", [pair,sessions.pilot.id])).rowCount, 2);

			await second.clock.fastForward(31_000);
			await second.getByText("Bean and Pea · Another home selected", { exact: true }).waitFor();
			await button(second, "Chat, 1 unread conversation").click();
			await second.getByText(/Another home was selected/).waitFor();
			assert.doesNotMatch(await second.locator("body").innerText(), /Pilot Home|Pair approved|Available for both/);
			// Read the second offer too, so the next unread badge tests the first home alone.
			await lead.goto(second.url());
			await lead.getByText("Can take the pair tonight", { exact: true }).waitFor();
			await button(lead, "Chat, 1 unread conversation").waitFor();
			await second.context().close();
			await bookPairVisits(lead, sessions.pilot.id, bean);
			await home.clock.fastForward(31_000);
			assert.equal(await button(home, "Chat, 1 unread conversation").count(), 0);
			assert.ok(await pending.getByText("Bean and Pea").isVisible());
			sessions.pilot.offline = false;
			await home.context().setOffline(false);
			await home.waitForFunction(() => navigator.onLine);
			await home.clock.fastForward(31_000);
			await home.getByRole("heading", { name: "Currently Fostering" }).locator("..").getByText("Bean and Pea").waitFor();
			await pending.waitFor({ state: "detached" });
			await cancel.getByText(/no longer pending/).waitFor();
			assert.ok(await confirm.isDisabled());
			assert.equal(await cancel.getByRole("textbox").inputValue(), "Still considering");
			await button(cancel, "Close").click();
			await empty.waitFor();
			assert.equal(await card(board).count(), 0);
			assert.deepEqual((await admin.query("select status from foster_requests where group_id=$1 order by status", [pair])).rows,
				[{ status: "approved" }, { status: "denied" }]);
			await board.close();
			await badge(home, "Schedule, 2 awaiting confirmation").waitFor();
			await button(home, "Chat, 1 unread conversation").click();
			await home.getByText(/Pair approved/).waitFor();
			await button(home, "Chat").waitFor();
			await chatWalkthrough(home, lead, sessions, admin, pair, bean);
			const input = home.getByRole("textbox", { name: "Message" });
			await input.fill("Private household draft");
			const schedule = await home.context().newPage();
			await reviewVisits(lead, schedule, admin, sessions);
			await adoptionHandoff(home, lead, sessions, admin, pair, bean);
			await checkTransfer(lead, schedule, admin, sessions.pilot.id);
			await archiveAndRestore(lead, admin, pair, bean, pea, sessions.neighbor.id);
			await silentPlacement(home, lead, await mobile(), admin, sessions, bean, pea);
			await login(await home.context().newPage(), "neighbor");
			await schedule.getByText("No upcoming appointments.").waitFor();
			await home.getByRole("link", { name: "Open my chat" }).waitFor();
			assert.equal(await input.count(), 0);
			for (const tab of [home, schedule]) {
				assert.doesNotMatch(await tab.locator("body").innerText(), /Pair approved|Pilot Clinic|Surgery · Bean|West desk|Supply pickup/);
			}
			await home.getByRole("link", { name: "Open my chat" }).click();
			await input.waitFor();
			assert.equal(await input.inputValue(), "");
			const own = (await admin.query("select md5('otherchat')::uuid id")).rows[0].id;
			assert.equal(home.url(), origin + "/chat/" + own);
			assert.equal(await home.getByText(/Pair approved/).count(), 0);
			await litterIntake(lead, home, sessions, admin);
			assert.deepEqual(errors, []);
		} finally {
			await browser.close();
			await Promise.allSettled([admin.end(), neighbor.end(), other.end()]);
		}
	}));
