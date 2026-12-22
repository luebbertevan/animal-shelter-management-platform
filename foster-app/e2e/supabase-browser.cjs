// Only called after the local CLI guard and synthetic signups in local-supabase.cjs.
// No service key, stored browser state, request logs or external project.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const compose = page => page.getByRole("textbox", { name: "Message" });

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

async function checkPhoto(image) {
	await image.evaluate(img => img.decode());
	assert.ok((await image.getAttribute("src")).startsWith("blob:"));
}

async function recordPhotos(origin, staff, home, next, b, lead, listing, db) {
	const url = origin + "/animals/" + listing.id;
	await home.goto(url);
	await button(home, "Update Adoption Photos & Bio").tap();
	const dialog = home.getByRole("dialog", { name: "Adoption details" });
	await checkPhoto(dialog.getByAltText("Photo 1", { exact: true }));
	const story = "Bean likes climbing shelves";
	await dialog.getByRole("textbox", { name: "Adoption Bio" }).fill(story);
	await dialog.locator('input[type="file"]').setInputFiles({
		name: "shelves.png", mimeType: "image/png", buffer: pixel,
	});
	await dialog.getByAltText("shelves.png").waitFor();
	await button(dialog, "Save").tap();
	await dialog.waitFor({ state: "hidden" });
	await home.getByText(story, { exact: true }).waitFor();
	const { rows: [record] } = await db.query("select photos from animals where id=$1", [listing.id]);
	assert.equal(record.photos.length, 2);
	const storage = actor => actor.client.storage.from("photos");
	for (const { url: key } of record.photos) assert.ok((await storage(b).download(key)).error);
	await staff.goto(url);
	await staff.getByText(story, { exact: true }).waitFor();
	const second = button(staff, "Open photo 2");
	await second.scrollIntoViewIfNeeded();
	await checkPhoto(second.locator("img"));
	await second.tap();
	await checkPhoto(staff.getByAltText("Photo 2 of 2"));
	await button(staff, "Close lightbox").tap();

	// Publish both members of the seeded pair, then withdraw one. A copied
	// group object key must stop working on the next household download.
	const { rows: [group] } = await db.query("select id from animal_groups where id=md5('group')::uuid");
	const key = listing.organization_id + "/groups/" + group.id + "/shared.png";
	assert.ok(!(await storage(lead).upload(key, pixel, { contentType: "image/png" })).error);
	await db.query("update animal_groups set group_photos=$1::jsonb,current_foster_id=null where id=$2",
		[JSON.stringify([{ url: storage(lead).getPublicUrl(key).data.publicUrl }]), group.id]);
	assert.ok((await storage(b).download(key)).error);
	await db.query("update animals set photos='[]'::jsonb,current_foster_id=null,status='in_shelter',foster_visibility='available_now' where group_id=$1", [group.id]);
	assert.ok((await storage(b).download(key)).data?.size);
	await next.goto(origin + "/groups/" + group.id);
	await checkPhoto(next.getByRole("region", { name: "Group details" }).getByAltText("Photo 1 of 1"));
	await db.query("update animals set foster_visibility='not_visible' where id=md5('a')::uuid");
	assert.ok((await storage(b).download(key)).error);
	assert.ok((await storage(lead).download(key)).data?.size);
	return record.photos;
}

// Use the actual coordinator form and household responses. Only reassignment
// itself is driven by the SDK so the three browsers can stay on their agendas.
async function surgeryHandoff(origin, staff, home, next, a, b, lead, listing) {
	const open = async page => {
		await page.goto(origin + "/schedule");
		await button(page, "Upcoming").waitFor();
	};
	const book = async (id, location, time) => {
		await button(staff, "New appointment").tap();
		await staff.getByRole("combobox", { name: "Foster" }).selectOption(id);
		await staff.getByRole("combobox", { name: "Animal" }).selectOption(listing.id);
		await staff.getByLabel("Date and time (Mountain)").fill(time);
		await staff.getByLabel("Location", { exact: true }).fill(location);
		await button(staff, "Save appointment").tap();
		await staff.getByText(location, { exact: true }).waitFor();
	};
	const agenda = async actor => {
		const { data, error } = await actor.client.from("appointments").select("id,status,revision,placement_review");
		assert.ok(!error);
		return data;
	};
	await open(staff);
	await book(a.id, "Original clinic", "2099-02-10T10:00");
	await open(home);
	await button(home, "Confirm").tap();
	await home.getByText("Confirmed", { exact: true }).waitFor();
	const [original] = await agenda(a);
	assert.equal(original.status, "confirmed");
	const { data: pet } = await lead.client.from("animals").select("updated_at,current_foster_id").eq("id", listing.id).single();
	assert.equal(pet.current_foster_id, a.id);
	const change = {
		p_organization_id: listing.organization_id, p_animal_id: listing.id,
		p_expected_foster: a.id, p_animal_version: pet.updated_at, p_foster_id: b.id,
		p_status: "in_foster", p_visibility: "not_visible", p_notify: false, p_message: null, p_include_tag: false,
	};
	assert.ok((await a.client.rpc("change_animal_placement", change)).error);
	assert.ok(!(await lead.client.rpc("change_animal_placement", change)).error);
	assert.ok((await lead.client.rpc("change_animal_placement", change)).error);
	assert.deepEqual(await agenda(b), []);
	const [flagged] = await agenda(a);
	assert.ok(flagged.placement_review && flagged.revision > original.revision);
	for (const actor of [a,b]) {
		assert.ok((await actor.client.rpc("respond_to_appointment", {
			p_id: original.id, p_revision: flagged.revision, p_status: "change_requested",
		})).error);
	}
	await open(home);
	await home.getByText(/visit is on hold/).waitFor();
	assert.equal(await button(home, "Request change").count(), 0);
	assert.doesNotMatch(await home.locator("main").innerText(), /Original clinic|Bean/);
	await open(staff);
	await button(staff, "Needs review").tap();
	await staff.getByText("Current foster · second").waitFor();
	await staff.getByText("Originally booked with pilot").waitFor();
	await button(staff, "Cancel appointment").tap();
	await button(staff, "Confirm cancellation").tap();
	await staff.getByText("No appointments need review.").waitFor();
	await book(b.id, "Replacement clinic", "2099-02-11T10:00");
	await open(next);
	await next.getByText("Replacement clinic", { exact: true }).waitFor();
	await button(next, "Request change").tap();
	await next.getByText("Change requested", { exact: true }).waitFor();
	await open(staff);
	await button(staff, "Needs review").tap();
	await button(staff, "Reschedule").tap();
	await staff.getByLabel("Date and time (Mountain)").fill("2099-02-11T14:00");
	await button(staff, "Save appointment").tap();
	await staff.getByText("Awaiting confirmation", { exact: true }).waitFor();
	await open(next);
	await button(next, "Confirm").tap();
	await next.getByText("Confirmed", { exact: true }).waitFor();
	assert.doesNotMatch(await next.locator("main").innerText(), /Original clinic|Cancelled/);
	await open(home);
	await home.getByText("Cancelled", { exact: true }).waitFor();
	assert.doesNotMatch(await home.locator("main").innerText(), /Original clinic|Replacement clinic/);
	const old = await agenda(a), current = await agenda(b);
	assert.deepEqual(old.map(row => row.status), ["cancelled"]);
	assert.deepEqual(current.map(row => row.status), ["confirmed"]);
	assert.notEqual(old[0].id, current[0].id);
	console.log("Surgery handoff passed with isolated agendas, cancellation, rebooking, change and confirmation");
}

module.exports = async function browserJourney(api, anon, a, b, lead, db, listing) {
	assert.equal(process.env.FOSTY_DISPOSABLE, "yes");
	assert.equal(api, "http://127.0.0.1:54321");
	const root = path.resolve(__dirname, "..");
	execFileSync("bun", ["run", "build"], {
		cwd: root, stdio: "inherit",
		env: { ...process.env, VITE_SUPABASE_URL: api, VITE_SUPABASE_ANON_KEY: anon },
	});
	const { preview } = await import("vite");
	const server = await preview({ root, configFile: false, envFile: false,
		preview: { host: "127.0.0.1", port: 4173, strictPort: true } });
	const origin = "http://127.0.0.1:4173";
	let browser;
	try {
		browser = await chromium.launch({ channel: "chrome" });
		const phone = async () => {
			const context = await browser.newContext({ viewport: { width: 320, height: 640 },
				hasTouch: true, serviceWorkers: "block" });
			context.setDefaultTimeout(42000);
			await context.route("**/*", route => [origin, api].includes(new URL(route.request().url()).origin)
				? route.continue() : route.abort());
			context.on("response", async response => {
				if (!response.url().startsWith(api + "/") || response.ok()) return;
				const endpoint = new URL(response.url()).pathname.split("/")[3];
				const code = await response.json().then(body => body?.code).catch(() => null);
				console.log("Local HTTP", response.status(), /^[a-z_]+$/.test(endpoint) ? endpoint : "other",
					/^(PGRST|[0-9])[A-Z0-9]{3,5}$/.test(code) ? code : "");
			});
			context.on("requestfailed", request => {
				if (request.url().startsWith(api + "/")) console.log("Local network interruption", request.method());
			});
			return context.newPage();
		};
		async function login(page, actor) {
			await page.goto(origin + "/login");
			await page.getByLabel("Email").fill(actor.email);
			await page.getByLabel("Password").fill(actor.password);
			await button(page, "Log in").click();
			await page.waitForURL("**/dashboard", { timeout: 12000 });
			await page.getByRole("heading", { name: "Pilot Rescue" }).waitFor({ timeout: 12000 });
		}
		const home = await phone();
		const staff = await phone();
		await login(home, a);
		await login(staff, lead);
		await staff.getByRole("link", { name: "Add animal" }).waitFor();
		assert.equal(await home.getByRole("link", { name: "Add animal" }).count(), 0);
		const replacement = await phone();
		await login(replacement, b);
		const materials = await recordPhotos(origin, staff, home, replacement, b, lead, listing, db);
		await surgeryHandoff(origin, staff, home, replacement, a, b, lead, listing);
		for (const { url: key } of materials) {
			assert.ok((await a.client.storage.from("photos").download(key)).error);
			assert.ok((await b.client.storage.from("photos").download(key)).data?.size);
		}
		await replacement.goto(origin + "/animals/" + listing.id);
		await checkPhoto(replacement.getByRole("region", { name: "Animal details" }).getByAltText("Photo 1 of 2"));
		console.log("Record photos passed with private adoption uploads, group visibility and reassignment");
		await replacement.context().close();

		await home.goto(origin + "/chat");
		await compose(home).waitFor();
		await home.getByText("Synthetic update", { exact: true }).first().waitFor();
		const thread = home.url();
		await staff.goto(thread);
		await staff.getByRole("heading", { name: "pilot", exact: true }).waitFor();
		const question = "Which carrier should I use?";
		const reply = "Use the small carrier.";
		// Commit the first request, then lose its HTTP response. The real retry
		// must recover from a primary key conflict without duplicating the post.
		let posts = 0, committed = false;
		await home.route(api + "/rest/v1/messages", async route => {
			if (route.request().method() !== "POST" || ++posts !== 1) return route.continue();
			committed = (await route.fetch()).ok();
			await route.abort();
		});
		// A synthetic one-pixel PNG. Interrupt the message, not the upload.
		let uploads = 0;
		home.on("request", request => {
			if (request.method() === "POST" && request.url().startsWith(api + "/storage/v1/object/photos/")) uploads++;
		});
		await home.locator('input[type="file"]').setInputFiles({
			name: "synthetic-original.png", mimeType: "image/png", buffer: pixel,
		});
		await home.getByRole("button", { name: /^Remove/ }).waitFor();
		await compose(home).fill(question);
		await button(home, "Send").tap();
		await button(home, "Retry").waitFor();
		assert.ok(committed);
		await button(home, "Retry").tap();
		await home.waitForFunction(() => document.querySelector('textarea[aria-label="Message"]')?.value === "");
		await staff.getByText(question, { exact: true }).waitFor();
		assert.equal(posts, 2);
		assert.equal(uploads, 1);
		const image = page => button(page, "Open photo 1").locator("img");
		await image(staff).waitFor();
		await button(staff, "Open photo 1").tap();
		const full = staff.getByRole("img", { name: "Photo 1 of 1" });
		await full.waitFor();
		assert.ok(await full.evaluate(async img => { await img.decode(); return img.src.startsWith("blob:") && img.naturalWidth === 1; }));
		await button(staff, "Close lightbox").tap();
		const key = (await db.query("select photo_urls[1] as key from messages where content=$1", [question])).rows[0].key;
		assert.ok(key.startsWith(listing.organization_id + "/messages/" + thread.split("/").pop() + "/"));
		assert.ok(!key.includes("synthetic-original"));
		const photos = actor => actor.client.storage.from("photos");
		assert.ok((await photos(b).download(key)).error);
		assert.ok(!(await fetch(photos(a).getPublicUrl(key).data.publicUrl)).ok);
		const originalURL = await image(home).getAttribute("src");
		const readable = () => home.evaluate(url => fetch(url).then(r => r.ok).catch(() => false), originalURL);
		assert.ok(await readable());

		// Interrupt only the first tag write. All reads and subsequent writes
		// use PostgREST with the coordinator's own access token.
		let attempts = 0;
		await staff.route(api + "/rest/v1/message_links*", route =>
			route.request().method() === "POST" && ++attempts === 1 ? route.abort() : route.continue());
		await compose(staff).fill(reply);
		await button(staff, "Tag animal or group").tap();
		await button(staff, "Tag animal Bean").tap();
		await button(staff, "Send").tap();
		await button(staff, "Retry tags only").waitFor();
		await home.getByText(reply, { exact: true }).waitFor();
		await compose(staff).fill("Unsent draft");
		await button(staff, "Retry tags only").tap();
		await staff.getByText("Tags confirmed.").waitFor();
		assert.equal(await compose(staff).inputValue(), "Unsent draft");
		assert.equal(attempts, 2);
		const rows = await db.query(`select m.id, m.content, l.animal_id=md5('solo')::uuid as tagged
			from messages m left join message_links l on l.message_id=m.id
			where m.content in ($1,$2) order by m.created_at`, [question, reply]);
		assert.deepEqual(rows.rows.map(r => [r.content,r.tagged]), [[question,null],[reply,true]]);
		const hidden = await b.client.from("message_links").select("id").eq("message_id", rows.rows[1].id);
		assert.ok(!hidden.error && hidden.data.length === 0);

		await compose(home).fill("Private draft");
		const next = await home.context().newPage();
		await login(next, b);
		await home.getByRole("link", { name: "Open my chat" }).waitFor();
		assert.equal(await compose(home).count(), 0);
		assert.equal(await readable(), false);
		console.log("Private chat photos passed authenticated access, interrupted send, denial and switch cleanup");
		await home.getByRole("link", { name: "Open my chat" }).tap();
		await compose(home).waitFor();
		assert.notEqual(home.url(), thread);
		assert.equal(await compose(home).inputValue(), "");
		await home.getByText("Synthetic update", { exact: true }).first().waitFor();
		for (const text of [question, reply]) assert.equal(await home.getByText(text).count(), 0);
		await button(next, "Log out").click();
		await Promise.all([home, next].map(page => page.waitForURL("**/login")));
		assert.equal(await compose(home).count(), 0);
		console.log("Production browser passed local sign-in, lost reply, tag recovery, account switch and logout");
	} finally {
		await browser?.close();
		await new Promise(resolve => server.httpServer.close(resolve));
	}
};
