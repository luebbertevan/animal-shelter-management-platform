// Only called after the local CLI guard and synthetic signups in local-supabase.cjs.
// No service key, stored browser state, request logs or external project.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const path = require("node:path");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const compose = page => page.getByRole("textbox", { name: "Message" });

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

async function checkPhoto(image) {
	await image.evaluate(img => img.decode());
	assert.ok((await image.getAttribute("src")).startsWith("blob:"));
}

// Exercise coordinator contact views with two actual Auth organizations.
async function contactBoundaries(origin, api, phone, login, home, staff, a, b, lead, remote, db, org) {
	const peer = await phone(), external = await phone(), join = await phone();
	const otherRescue = "Valley Rescue";
	await login(external, remote, otherRescue);
	await login(peer, b);
	const detail = origin + "/fosters/" + a.id;
	await peer.goto(detail);
	await peer.waitForURL("**/fosters-needed");
	assert.equal(await peer.locator('a[href^="tel:"]').count(), 0);
	await peer.context().close();

	await join.goto(origin + "/signup");
	const passphrase = require("node:crypto").randomUUID() + "Aa1!";
	await join.getByLabel("Name").fill("Valley volunteer");
	await join.getByLabel("Email").fill("valleyhome@example.invalid");
	await join.getByLabel("Password", { exact: true }).fill(passphrase);
	await join.getByLabel("Confirm Password").fill(passphrase);
	await join.keyboard.press("Enter");
	await join.getByRole("heading", { name: "Check your email" }).waitFor();
	const email = "valleyhome@example.invalid";
	const { rows: [pending] } = await db.query(`select u.email_confirmed_at, p.id, a.claimed_by
		from auth.users u join pilot_foster_access a on a.email=u.email
		left join profiles p on p.id=u.id where u.email=$1`, [email]);
	assert.deepEqual(pending, { email_confirmed_at: null, id: null, claimed_by: null });
	// Use a separate page with no session to check password login before confirmation.
	const blocked = await phone();
	await blocked.goto(origin + "/login");
	await blocked.getByLabel("Email").fill(email);
	await blocked.getByLabel("Password").fill(passphrase);
	await button(blocked, "Log in").tap();
	await blocked.getByRole("alert").getByText(/confirm your email first/).waitFor();
	await blocked.context().close();

	const href = await require("./local-mail.cjs").signupLink(email);
	const follow = page => page.goto(href).catch(() => { throw new Error("Local confirmation navigation failed"); });
	const inbox = await join.context().newPage();
	await follow(inbox);
	// Only report named states if the callback fails, never its URL.
	await inbox.getByRole("heading", { name: otherRescue }).waitFor({ timeout: 15000 }).catch(() => {
		const { pathname } = new URL(inbox.url());
		const view = ["/login", "/signup", "/dashboard", "/"].includes(pathname) ? pathname : "unexpected";
		throw new Error("Confirmation did not reach the rescue dashboard. Last view " + view);
	});
	assert.ok(inbox.url() === origin + "/dashboard");
	await inbox.close();
	await join.waitForURL("**/dashboard");
	const replay = await phone();
	await follow(replay);
	await replay.getByRole("alert").getByText(/link is no longer valid/).waitFor();
	assert.ok(replay.url() === origin + "/login");
	await replay.goto(origin + "/dashboard");
	await replay.waitForURL("**/login");
	await replay.context().close();
	// Tapping the same mail again must not clear this browser's valid session.
	const repeat = await join.context().newPage();
	await follow(repeat);
	await repeat.getByRole("alert").getByText(/link is no longer valid/).waitFor();
	await repeat.close();
	await join.reload();
	await join.getByRole("heading", { name: otherRescue }).waitFor();
	console.log("Local confirmation passed pending access, mailbox link, tab handoff and reuse denial");
	assert.equal(await join.getByRole("link", { name: "Add group" }).count(), 0);
	const { rows: [member] } = await db.query(`select p.id, p.role, p.organization_id as org
		from profiles p join pilot_foster_access a on p.id=a.claimed_by and p.organization_id=a.organization_id
		where a.email='valleyhome@example.invalid'`);
	assert.ok(member && member.role === "foster" && member.org !== org);
	const visible = async (actor, id) => {
		const { data, error } = await actor.client.from("profiles").select("id,phone_number").eq("id", id);
		assert.ok(!error);
		return data;
	};
	const edit = async (page, value) => {
		await button(page, "My phone number").tap();
		await page.getByLabel("Phone number (optional)").fill(value);
		await button(page, "Save number").tap();
		await page.getByText(value ? "Phone number saved." : "Phone number removed.").waitFor();
	};
	const original = "(303) 555-0100";
	await edit(join, "3035550101");
	assert.equal((await visible(remote, member.id))[0]?.phone_number, "3035550101");
	assert.deepEqual(await visible(lead, member.id), []);
	await join.context().close();

	// Commit the real RPC but interrupt its acknowledgement. The browser
	// must resolve uncertainty by reading the saved value exactly once.
	let writes = 0;
	await home.route(api + "/rest/v1/rpc/save_foster_phone", async route => {
		if (route.request().method() !== "POST" || ++writes !== 1) return route.continue();
		const committed = await route.fetch();
		assert.ok(committed.ok());
		await route.abort();
	});
	await edit(home, original);
	assert.equal(writes, 1);
	assert.equal((await visible(lead, a.id))[0]?.phone_number, original);
	for (const actor of [remote, b]) assert.deepEqual(await visible(actor, a.id), []);
	for (const actor of [remote, b, lead]) {
		const { error } = await actor.client.rpc("save_foster_phone", {
			p_id: a.id, p_org: org, p_previous: original, p_phone: null,
		});
		assert.equal(error?.code, "P0001");
	}
	await external.goto(detail);
	await external.getByText("Could not verify this contact.").waitFor();
	assert.equal(await external.locator('a[href^="tel:"]').count(), 0);
	assert.doesNotMatch(await external.locator("body").innerText(), /555-0100|pilot@example/);
	await external.context().close();

	const directory = await staff.context().newPage();
	await directory.goto(origin + "/fosters");
	await staff.goto(detail);
	const number = page => page.locator('a[href="tel:3035550100"]');
	for (const page of [staff, directory]) {
		await number(page).waitFor();
		assert.equal(await number(page).innerText(), original);
		assert.equal(await page.locator('input[type="tel"]').count(), 0);
	}
	await staff.context().setOffline(true);
	for (const page of [staff, directory]) {
		await page.getByText("Reconnect to verify contact details.").waitFor();
		assert.equal(await number(page).count(), 0);
	}
	await edit(home, "");
	assert.equal(writes, 2);
	assert.equal((await visible(lead, a.id))[0]?.phone_number, null);
	await staff.context().setOffline(false);
	for (const page of [staff, directory]) {
		await page.getByRole("heading", { name: "pilot", exact: true }).waitFor();
		assert.equal(await number(page).count(), 0);
	}
	await directory.close();
	console.log("Two rescues passed signup, scoped contact reads and writes, lost reply, removal and reconnect");
}

async function recordPhotos(origin, api, staff, home, next, b, lead, listing, db) {
	const url = origin + "/animals/" + listing.id;
	await home.goto(url);
	await button(home, "Update Adoption Photos & Bio").tap();
	const dialog = home.getByRole("dialog", { name: "Adoption details" });
	await checkPhoto(dialog.getByAltText("Photo 1", { exact: true }));
	const story = "Bean likes climbing shelves";
	await dialog.getByRole("textbox", { name: "Adoption Bio" }).fill(story);
	const snapshot = async () => (await db.query("select bio,photos,updated_at::text stamp from animals where id=$1", [listing.id])).rows[0];
	const original = await snapshot();
	const storage = actor => actor.client.storage.from("photos");
	const folder = listing.organization_id + "/animals/" + listing.id + "/";
	const upload = api + "/storage/v1/object/photos/";
	const save = api + "/rest/v1/rpc/save_foster_materials";
	const attempts = [];
	let saves = 0, committed = false;
	// Drop the first upload reply after Storage commits. Interrupt the second
	// file before Storage, then drop both its retry reply and the receipt.
	const receipt = api + "/rest/v1/rpc/foster_upload_receipt";
	const checks = [];
	const stored = [];
	await home.route(receipt, async route => {
		if (route.request().method() !== "POST") return route.continue();
		checks.push(route.request().postDataJSON());
		if (checks.length === 3) return route.abort();
		await route.continue();
	});
	await home.route(upload + folder + "*", async route => {
		if (route.request().method() !== "POST") return route.continue();
		attempts.push(route.request().url().slice(upload.length));
		if (attempts.length === 2) return route.abort();
		stored.push((await route.fetch()).ok());
		await route.abort();
	});
	await home.route(save, async route => {
		if (route.request().method() !== "POST") return route.continue();
		saves++;
		committed = (await route.fetch()).ok();
		await route.abort();
	});
	await dialog.locator('input[type="file"]').setInputFiles(["shelves.png", "basket.png"].map(name => ({
		name, mimeType: "image/png", buffer: pixel,
	})));
	await dialog.getByAltText("basket.png").waitFor();
	await button(dialog, "Save").tap();
	await dialog.getByRole("alert").filter({ hasText: /Photo upload failed/ }).waitFor();
	await dialog.getByText("Ready", { exact: true }).waitFor();
	await dialog.getByText("Retry", { exact: true }).waitFor();
	assert.equal(attempts.length, 2);
	assert.equal(saves, 0);
	assert.deepEqual(await snapshot(), original);
	assert.deepEqual(stored, [true]);
	assert.deepEqual(checks.map(row => row.p_path), attempts);
	for (const actor of [lead, b]) {
		assert.ok((await storage(actor).download(attempts[0])).error);
		const denied = await actor.client.rpc("foster_upload_receipt", checks[0]);
		assert.equal(denied.data, "changed");
	}
	await button(dialog, "Save").tap();
	await button(dialog, "Check photo").waitFor();
	assert.deepEqual(stored, [true, true]);
	assert.equal(attempts[1], attempts[2]);
	assert.equal(saves, 0);
	assert.deepEqual(await snapshot(), original);
	await button(dialog, "Check photo").tap();
	await button(dialog, "Save").waitFor();
	assert.equal(saves, 0);
	assert.equal(attempts.length, 3);
	assert.deepEqual(checks.map(row => row.p_path), [...attempts, attempts[2]]);
	await button(dialog, "Save").tap();
	await dialog.waitFor({ state: "hidden" });
	await home.getByText(story, { exact: true }).waitFor();
	assert.ok(committed);
	assert.equal(saves, 1);
	assert.equal(attempts.length, 3);
	const record = await snapshot();
	assert.equal(record.bio, story);
	assert.deepEqual(record.photos.map(photo => photo.url), [original.photos[0].url, attempts[0], attempts[2]]);
	const objects = await db.query("select count(*)::int as total from storage.objects where bucket_id='photos' and name like $1", [folder + "%"]);
	assert.equal(objects.rows[0].total, 3);
	for (const { url: key } of record.photos) assert.ok((await storage(b).download(key)).error);
	await home.unroute(upload + folder + "*");
	await home.unroute(save);
	await home.unroute(receipt);
	console.log("Adoption retry passed lost Storage replies, scoped receipts, missing file retry and lost profile response");
	await staff.goto(url);
	await staff.getByText(story, { exact: true }).waitFor();
	const second = button(staff, "Open photo 2");
	await second.scrollIntoViewIfNeeded();
	await checkPhoto(second.locator("img"));
	await second.tap();
	await checkPhoto(staff.getByAltText("Photo 2 of 3"));
	await button(staff, "Close lightbox").tap();
	await checkPhoto(button(staff, "Open photo 3").locator("img"));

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

// All workflow changes go through the production UI. Only the age of the
// synthetic capacity update is set directly so we can cross the 30-day mark.
async function litterPlacement(origin, staff, home, other, a, b, lead, db, org) {
	await staff.getByRole("link", { name: "Add group", exact: true }).tap();
	const count = staff.getByLabel("Number of animals");
	await count.fill("6");
	await count.press("Enter");
	await button(staff, "Kitten").tap();
	await staff.locator('input[type="file"]').setInputFiles({
		name: "litter.png", mimeType: "image/png", buffer: pixel,
	});
	await staff.getByAltText("litter.png").waitFor();
	await staff.getByText("Available now on Fosters Needed").waitFor();
	await button(staff, "Create Group").tap();
	await staff.waitForURL(/groups\/[0-9a-f-]+$/);
	const id = staff.url().split("/").pop();
	const card = page => page.locator('a[href="/groups/' + id + '"]');
	const placement = async (foster, status, visibility) => {
		const { rows: [group] } = await db.query("select name,current_foster_id,animal_ids from animal_groups where id=$1", [id]);
		assert.equal(group.name, "Group of 6");
		assert.equal(group.current_foster_id, foster);
		const { rows } = await db.query(`select id,name,date_of_birth,life_stage,current_foster_id,status,
			foster_visibility from animals where group_id=$1`, [id]);
		assert.equal(rows.length, 6);
		assert.deepEqual(rows.map(r => r.id).sort(), group.animal_ids.sort());
		assert.ok(rows.every(r => r.name === null && r.date_of_birth === null && r.life_stage === "kitten" &&
			r.current_foster_id === foster && r.status === status && r.foster_visibility === visibility));
	};
	await placement(null, "in_shelter", "available_now");
	await button(staff, "Foster preview").tap();
	const preview = staff.getByRole("dialog", { name: "Foster preview" });
	await checkPhoto(preview.getByRole("article").locator("img"));
	const openListing = async page => {
		await page.goto(origin + "/fosters-needed");
		const listing = card(page);
		await listing.getByText("6 kittens", { exact: true }).waitFor();
		await listing.scrollIntoViewIfNeeded();
		await checkPhoto(listing.locator("img"));
		return listing;
	};
	const first = await openListing(home);
	const summary = el => el.innerText.replace(/\s+/g, " ").trim();
	assert.equal(await preview.getByRole("article").evaluate(summary), await first.evaluate(summary));
	await staff.keyboard.press("Escape");
	const offer = async (page, listing, note) => {
		await listing.tap();
		await button(page, "Request to Foster").tap();
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("textbox").fill(note);
		await button(dialog, "Submit Request").tap();
		await dialog.waitFor({ state: "hidden" });
		await page.getByText(/You have a pending request/).waitFor();
	};
	await offer(home, first, "Room for six tonight");
	await offer(other, await openListing(other), "Ready with supplies");
	const requests = async actor => {
		const { data, error } = await actor.client.from("foster_requests")
			.select("id,foster_profile_id,status,message").eq("group_id", id);
		assert.ok(!error);
		return data;
	};
	for (const actor of [a,b]) {
		const own = await requests(actor);
		assert.equal(own.length, 1);
		assert.equal(own[0].foster_profile_id, actor.id);
		assert.equal(own[0].status, "pending");
	}
	const pending = await requests(lead);
	assert.equal(pending.length, 2);

	// Leave the request open in a second tab while this household loses
	// connectivity. The decision must reach both tabs without resubmission.
	const board = await home.context().newPage();
	await board.goto(origin + "/fosters-needed");
	await button(board, "Cancel request for Group of 6").tap();
	const draft = board.getByRole("dialog", { name: "Cancel Request" });
	await draft.getByRole("textbox").fill("Unsent household draft");
	const confirmCancel = button(draft, "Cancel Request");
	let attempts = 0;
	board.on("request", request => {
		if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/rpc/cancel_foster_request")) attempts++;
	});
	await home.goto(origin + "/dashboard");
	const waiting = home.getByRole("heading", { name: "Pending Requests" }).locator("..");
	await waiting.getByText("Group of 6").waitFor();
	await home.context().setOffline(true);
	await draft.getByText(/Reconnect/).waitFor();
	assert.ok(await confirmCancel.isDisabled());

	await staff.reload();
	const chosen = staff.getByRole("listitem").filter({ hasText: "Room for six tonight" });
	await chosen.getByText("Out of date · check first").waitFor();
	await staff.getByRole("listitem").filter({ hasText: "Ready with supplies" }).getByText("Availability unknown").waitFor();
	await button(chosen, "Accept").tap();
	const review = staff.getByRole("dialog");
	await review.getByRole("textbox").fill("Bring the large carrier");
	await button(review, "Approve Request").tap();
	await staff.getByText(/Request approved/).waitFor();
	await placement(a.id, "in_foster", "not_visible");
	const losing = pending.find(r => r.foster_profile_id === b.id);
	const replay = await lead.client.rpc("review_placement_request", {
		p_organization_id: org,
		p_request_id: losing.id, p_coordinator_id: lead.id, p_approve: true, p_message: null,
	});
	assert.equal(replay.error?.code, "P0001");
	assert.deepEqual((await requests(a)).map(r => r.status), ["approved"]);
	assert.deepEqual((await requests(b)).map(r => r.status), ["denied"]);
	await home.context().setOffline(false);
	await draft.getByText(/no longer pending/).waitFor();
	assert.ok(await confirmCancel.isDisabled());
	assert.equal(await draft.getByRole("textbox").inputValue(), "Unsent household draft");
	assert.ok(!await draft.getByRole("textbox").isEditable());
	await waiting.waitFor({ state: "detached" });
	await home.getByRole("heading", { name: "Currently Fostering" }).locator("..").getByText("Group of 6").waitFor();
	await button(draft, "Close").tap();
	await card(board).waitFor({ state: "detached" });
	assert.equal(attempts, 0);
	await board.close();

	// The decision should produce exactly one linked notice for this home.
	const linked = await db.query(`select count(*)::int total from messages m
		join message_links l on l.message_id=m.id
		join conversations c on c.id=m.conversation_id
		where l.group_id=$1 and c.foster_profile_id=$2 and m.sender_id=$3
			and m.content like '%Bring the large carrier%'`, [id, a.id, lead.id]);
	assert.equal(linked.rows[0].total, 1);
	await button(home, "Chat, 1 unread conversation").tap();
	await home.getByText(/Bring the large carrier/).waitFor();
	await button(home, "Chat").waitFor();
	await home.goto(origin + "/dashboard");
	await home.getByRole("heading", { name: "Currently Fostering" }).waitFor();
	await button(home, "Chat").waitFor();
	console.log("Approval notice passed linked delivery, unread clearing and dashboard return");

	const messages = async () => (await db.query("select count(*) from messages")).rows[0].count;
	const afterApproval = await messages();
	const staleCancel = await a.client.rpc("cancel_foster_request", {
		p_organization_id: org, p_request_id: pending.find(r => r.foster_profile_id === a.id).id, p_message: null,
	});
	assert.equal(staleCancel.error?.code, "P0001");
	assert.equal(await messages(), afterApproval);
	assert.deepEqual((await requests(a)).map(r => r.status), ["approved"]);
	await placement(a.id, "in_foster", "not_visible");
	console.log("Offline approval passed two-tab recovery, preserved draft and rejected cancellation");
	await other.goto(origin + "/dashboard");
	await other.getByText("Group of 6 · Another home selected", { exact: true }).waitFor();
	assert.doesNotMatch(await other.locator("body").innerText(), /Room for six tonight|Bring the large carrier/);
	await button(staff, "Unassign").tap();
	const release = staff.getByRole("dialog", { name: "Confirm unassignment" });
	await release.getByRole("switch", { name: "Notify foster" }).tap();
	const before = await messages();
	await button(release, "Confirm").tap();
	await button(staff, "Assign Foster").waitFor();
	await placement(null, "in_shelter", "available_now");
	assert.equal(await messages(), before);
	await home.reload();
	await home.getByText("You have no current placements.").waitFor();
	await home.getByText("Group of 6 · Approved", { exact: true }).waitFor();
	assert.equal(await home.getByRole("heading", { name: "Currently Fostering" }).locator("..").getByText("Group of 6").count(), 0);
	await openListing(other);
	console.log("Litter placement passed intake, preview, two private offers, one placement, stale decision and silent return");
	return id;
}

// Continue with the returned litter. Direct placement goes through the same
// versioned RPC as the coordinator form. Archive and restore use the UI.
async function archiveLitter(origin, staff, home, a, lead, remote, db, org, id) {
	const snapshot = async () => {
		const { rows: [group] } = await db.query(`select animal_ids, group_photos, current_foster_id,
			updated_at::text stamp, archived_at::text archived from animal_groups where id=$1`, [id]);
		return group;
	};
	const group = await snapshot();
	const members = async () => (await db.query(`select id, updated_at::text stamp, group_id,
		current_foster_id, status, foster_visibility from animals where id=any($1::uuid[]) order by id`,
		[group.animal_ids])).rows;
	const notices = async () => (await db.query("select id from messages order by id")).rows;
	const before = await notices();
	const versions = Object.fromEntries((await members()).map(row => [row.id, row.stamp]));
	assert.equal(Object.keys(versions).length, 6);
	assert.equal(group.group_photos.length, 1);
	const { rows: [photo] } = await db.query("select name from storage.objects where bucket_id='photos' and name like $1",
		[org + "/groups/" + id + "/%"]);
	const download = actor => actor.client.storage.from("photos").download(photo.name);
	assert.ok(!(await lead.client.rpc("change_group_placement", {
		p_organization_id: org, p_group_id: id, p_expected_foster: null,
		p_group_version: group.stamp, p_member_versions: versions, p_foster_id: a.id,
		p_status: "in_foster", p_visibility: "not_visible", p_notify: false, p_message: "", p_include_tag: false,
	})).error);
	assert.ok((await download(a)).data?.size);
	const stale = { p_org: org, p_id: id, p_version: group.stamp, p_versions: versions, p_return: null };
	assert.equal((await lead.client.rpc("archive_animal_group", stale)).error?.code, "P0001");
	assert.equal((await snapshot()).current_foster_id, a.id);

	await staff.goto(origin + "/groups/" + id + "/edit");
	await button(staff, "Archive Group").tap();
	const review = staff.getByRole("group", { name: "Review group archive" });
	assert.equal(await review.getByRole("checkbox", { name: /Return all animals/ }).isChecked(), false);
	await button(review, "Archive Group").tap();
	await staff.waitForURL("**/groups");
	await button(staff, "Archived groups").tap();
	const archived = await snapshot();
	assert.ok(archived.archived && !archived.current_foster_id && !archived.animal_ids.length);
	const kept = await members();
	assert.equal(kept.length, 6);
	assert.ok(kept.every(row => !row.group_id && row.current_foster_id === a.id &&
		row.status === "in_foster" && row.foster_visibility === "not_visible"));
	const scope = { p_org: org, p_kind: "group" };
	const restore = { ...scope, p_id: id, p_archived_at: archived.archived };
	for (const actor of [a, remote]) {
		const archive = await actor.client.rpc("list_record_archive", scope);
		assert.ok(!archive.error && archive.data.length === 0);
		assert.ok((await actor.client.rpc("restore_archived_record", restore)).error);
		assert.ok((await download(actor)).error);
	}
	assert.ok((await lead.client.rpc("restore_archived_record", {
		...restore, p_archived_at: group.stamp,
	})).error);
	await button(staff.getByRole("group", { name: "Group of 6", exact: true }), "Restore").tap();
	await staff.getByText("Restored to the active list.").waitFor();
	await staff.getByText("No archived groups.").waitFor();
	assert.ok((await lead.client.rpc("restore_archived_record", restore)).error);
	assert.ok((await lead.client.rpc("archive_animal_group", stale)).error);
	const restored = await snapshot();
	assert.ok(!restored.archived && !restored.current_foster_id && !restored.animal_ids.length);
	assert.deepEqual(restored.group_photos, group.group_photos);
	assert.ok((await download(lead)).data?.size);
	assert.ok((await download(a)).error);
	assert.deepEqual(await members(), kept);
	assert.deepEqual(await notices(), before);
	await home.goto(origin + "/dashboard");
	const current = home.getByRole("heading", { name: "Currently Fostering" }).locator("..");
	for (const row of kept) await current.locator('a[href^="/animals/' + row.id + '"]').waitFor();
	assert.equal(await current.locator('a[href="/groups/' + id + '"]').count(), 0);
	console.log("Group archive passed six individual placements, stale versions, cross-rescue denial, private photo and silent restore");
	return { kept, members, notices };
}

// Exercise one former littermate through the real coordinator dialogs.
// No new chat messages can serve as a refresh signal for these placements.
async function silentReturn(origin, staff, home, other, a, b, lead, org, { kept, members, notices }) {
	const [target, sibling] = kept;
	const current = page => page.getByRole("heading", { name: "Currently Fostering" }).locator("..");
	const link = (root, row = target) => root.locator('a[href^="/animals/' + row.id + '"]');
	const before = await notices();
	const check = async foster => {
		const [row, ...others] = await members();
		assert.deepEqual(others, kept.slice(1));
		assert.equal(row.id, target.id);
		assert.equal(row.group_id, null);
		assert.equal(row.current_foster_id, foster);
		assert.equal(row.status, foster ? "in_foster" : "in_shelter");
		assert.equal(row.foster_visibility, foster ? "not_visible" : "available_now");
		assert.deepEqual(await notices(), before);
	};
	const confirm = async () => {
		const notify = staff.getByRole("switch", { name: "Notify foster" });
		await notify.tap();
		assert.equal(await notify.getAttribute("aria-checked"), "false");
		await button(staff, "Confirm").tap();
	};
	const release = async () => {
		await button(staff, "Unassign").tap();
		await confirm();
		await button(staff, "Assign Foster").waitFor();
		await check(null);
	};
	await staff.goto(origin + "/animals/" + target.id);
	await link(current(home)).waitFor();
	await home.context().setOffline(true);
	await home.getByText(/Reconnect to check current placements/).waitFor();
	await release();
	await home.context().setOffline(false);
	await link(current(home), sibling).waitFor();
	await link(current(home)).waitFor({ state: "detached" });
	const board = await home.context().newPage();
	await board.goto(origin + "/fosters-needed");
	await link(board).getByText("Available Now").waitFor();

	await button(staff, "Assign Foster").tap();
	await staff.getByRole("button", { name: /^second/i }).tap();
	await confirm();
	await button(staff, "Unassign").waitFor();
	const stale = await lead.client.rpc("change_animal_placement", {
		p_organization_id: org, p_animal_id: target.id, p_expected_foster: a.id,
		p_animal_version: target.stamp, p_foster_id: null, p_status: "in_shelter",
		p_visibility: "available_now", p_notify: false, p_message: null, p_include_tag: false,
	});
	assert.ok(stale.error);
	await check(b.id);
	await other.goto(origin + "/dashboard");
	const detail = await staff.context().newPage();
	await detail.goto(origin + "/fosters/" + b.id);
	await link(current(other)).waitFor();
	await link(current(detail)).waitFor();
	await board.reload();
	await board.getByLabel("Search animals and groups", { exact: true }).waitFor();
	assert.equal(await link(board).count(), 0);

	await release();
	await Promise.all([board.reload(), other.reload(), detail.reload()]);
	await link(board).getByText("Available Now").waitFor();
	for (const page of [other, detail]) {
		// The second household still has the earlier surgery placement.
		await current(page).locator("a").first().waitFor();
		assert.equal(await link(current(page)).count(), 0);
	}
	console.log("Individual placement passed offline return, silent reassignment, stale return and sibling isolation");
}

// Use two independent local Auth sessions. One coordinator is reviewing
// two littermates while another adds the returned kitten to the restored group.
async function rosterHandoff(origin, staff, peer, foster, remote, db, org, groupId, { kept, notices }) {
	const ids = kept.map(row => row.id);
	const animals = async () => (await db.query(`select id, updated_at::text stamp, group_id, current_foster_id,
		status, foster_visibility, life_stage, priority from animals where id=any($1::uuid[]) order by id`, [ids])).rows;
	const group = async () => (await db.query(`select name, description, priority, animal_ids, group_photos,
		updated_at::text stamp from animal_groups where id=$1`, [groupId])).rows[0];
	const before = await animals();
	const messages = await notices();
	const empty = await group();
	assert.equal(empty.animal_ids.length, 0);
	assert.equal(before[0].current_foster_id, null);
	assert.equal(before[1].current_foster_id, foster.id);
	await staff.goto(origin + "/animals");
	await button(staff, "Bulk edit").tap();
	for (const id of ids.slice(0, 2)) {
		await staff.locator('[data-animal="' + id + '"]').getByRole("checkbox").check();
	}
	await button(staff, "Review (2)").tap();
	const dialog = staff.getByRole("dialog", { name: "Review animal edits" });
	const stage = dialog.getByLabel("Life stage");
	await stage.selectOption("adult");
	await dialog.getByLabel("Priority").selectOption("high");

	const membership = (row, stamp, members) => ({
		p_organization_id: org, p_group_id: groupId, p_save_id: require("node:crypto").randomUUID(),
		p_draft: {
			name: "Window kittens", description: row.description, priority: !!row.priority, photos: row.group_photos,
			updated_at: row.stamp, animal_ids: members, versions: { [ids[0]]: stamp }, releases: [], intake: [],
		},
	});
	const move = membership(empty, before[0].stamp, [ids[0]]);
	const save = (actor, args) => actor.client.rpc("save_group_membership", args);
	for (const actor of [foster, remote]) assert.equal((await save(actor, move)).error?.code, "P0001");
	assert.deepEqual(await group(), empty);
	assert.equal((await save(peer, move)).data, groupId);
	const moved = await animals();
	const grouped = await group();
	assert.deepEqual(grouped.animal_ids, [ids[0]]);
	assert.deepEqual(grouped.group_photos, empty.group_photos);
	assert.deepEqual(moved[0], { ...before[0], group_id: groupId, stamp: moved[0].stamp });
	assert.notEqual(moved[0].stamp, before[0].stamp);
	assert.deepEqual(moved.slice(1), before.slice(1));
	const remove = membership(grouped, moved[0].stamp, []);

	await button(dialog, "Save changes").tap();
	await dialog.getByRole("alert").filter({ hasText: /Nothing was saved/ }).waitFor();
	await dialog.getByRole("listitem").filter({ hasText: "Window kittens" }).getByText(/Updated/).waitFor();
	assert.deepEqual(await animals(), moved);
	await button(dialog, "Review latest").tap();
	assert.equal(await stage.inputValue(), "");
	assert.equal(await dialog.getByLabel("Priority").inputValue(), "");
	assert.ok(await button(dialog, "Save changes").isDisabled());
	await stage.selectOption("adult");
	await button(dialog, "Save changes").tap();
	await staff.getByText("Updated 2 animals.", { exact: true }).waitFor();

	const corrected = await animals();
	for (const i of [0, 1]) {
		assert.notEqual(corrected[i].stamp, moved[i].stamp);
		assert.deepEqual(corrected[i], { ...moved[i], life_stage: "adult", stamp: corrected[i].stamp });
	}
	assert.deepEqual(corrected.slice(2), before.slice(2));
	assert.equal((await save(peer, remove)).error?.code, "P0001");
	assert.deepEqual(await group(), grouped);
	assert.deepEqual(await animals(), corrected);
	assert.deepEqual(await notices(), messages);
	console.log("Roster handoff passed two coordinator sessions, fresh review, stale removal and four unchanged siblings");
}

// Use the actual coordinator form and household responses. Only reassignment
// itself is driven by the SDK so the three browsers can stay on their agendas.
async function surgeryHandoff(origin, staff, home, next, a, b, lead, listing, remote) {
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
		const { data, error } = await actor.client.from("appointments").select("id,status,revision,placement_review").eq("kind", "surgery");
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
	const pickup = page => page.locator("main li").filter({ has: page.getByRole("heading", { name: "Supply pickup" }) });
	const supplies = async actor => {
		const { data, error } = await actor.client.from("appointments")
			.select("id,status,revision,starts_at,location,placement_review").eq("kind", "supply_pickup");
		assert.ok(!error);
		return data;
	};
	await button(staff, "New appointment").tap();
	await staff.getByLabel("Appointment type").selectOption("supply_pickup");
	await staff.getByRole("combobox", { name: "Foster" }).selectOption(a.id);
	await staff.getByLabel("Date and time (Mountain)").fill("2099-02-09T10:00");
	await staff.getByLabel("Location", { exact: true }).fill("East desk");
	await button(staff, "Save appointment").tap();
	await pickup(staff).getByText("East desk").waitFor();
	await open(home);
	await home.getByRole("link", { name: "Schedule, 1 awaiting confirmation", exact: true }).waitFor();
	await button(pickup(home), "Request change").tap();
	await pickup(home).getByText("Change requested", { exact: true }).waitFor();
	const [requested] = await supplies(a);
	assert.equal(requested.status, "change_requested");
	assert.deepEqual(await supplies(b), []);
	assert.deepEqual(await supplies(remote), []);

	// Hold the foster's actual confirmation in transit until the coordinator
	// has moved the pickup. Only the network timing is controlled here.
	const endpoint = "**/rest/v1/rpc/respond_to_appointment";
	const pending = Promise.withResolvers();
	await home.route(endpoint, route => pending.resolve(route), { times: 1 });
	await button(pickup(home), "Confirm").tap();
	const held = await pending.promise;
	assert.equal(held.request().postDataJSON().p_revision, requested.revision);
	await open(staff);
	await staff.getByRole("link", { name: "Schedule, 1 appointment to review", exact: true }).waitFor();
	await button(staff, "Needs review").tap();
	await button(pickup(staff), "Reschedule").tap();
	await staff.locator("form").getByText("Supply pickup · pilot").waitFor();
	await staff.getByLabel("Date and time (Mountain)").fill("2099-02-09T15:30");
	await staff.getByLabel("Location", { exact: true }).fill("West desk");
	await button(staff, "Save appointment").tap();
	await pickup(staff).getByText("West desk").waitFor();
	const rejection = home.waitForResponse(r => r.request() === held.request());
	await held.continue();
	assert.ok((await rejection).status() >= 400);
	await pickup(home).getByRole("alert").getByText("Time and location changed.").waitFor();
	for (const page of [staff, home]) {
		await pickup(page).getByText("West desk").waitFor();
		assert.match(await pickup(page).locator("time").innerText(), /3:30 PM MST/);
		assert.doesNotMatch(await pickup(page).innerText(), /East desk/);
	}
	const [moved] = await supplies(a);
	assert.equal(moved.status, "scheduled");
	assert.equal(moved.revision, requested.revision + 1);
	assert.equal(Date.parse(moved.starts_at), Date.parse("2099-02-09T22:30:00Z"));
	assert.ok((await b.client.rpc("respond_to_appointment", {
		p_id: moved.id, p_revision: moved.revision, p_status: "confirmed",
	})).error);
	await button(pickup(home), "Confirm").tap();
	await pickup(home).getByText("Confirmed", { exact: true }).waitFor();
	const [confirmed] = await supplies(a);
	assert.equal(confirmed.status, "confirmed");
	assert.equal(confirmed.revision, moved.revision + 1);
	const { data: pet } = await lead.client.from("animals").select("updated_at,current_foster_id").eq("id", listing.id).single();
	assert.equal(pet.current_foster_id, a.id);
	const change = {
		p_organization_id: listing.organization_id, p_animal_id: listing.id,
		p_expected_foster: a.id, p_animal_version: pet.updated_at, p_foster_id: b.id,
		p_status: "in_foster", p_visibility: "not_visible", p_notify: false, p_message: null, p_include_tag: false,
	};
	assert.ok((await a.client.rpc("change_animal_placement", change)).error);
	// A valid editor can still race a transfer. Hold the old household's
	// profile save at the network boundary until after the handoff.
	const former = await home.context().newPage();
	await former.goto(origin + "/animals/" + listing.id);
	await button(former, "Update Adoption Photos & Bio").tap();
	const editor = former.getByRole("dialog", { name: "Adoption details" });
	await checkPhoto(editor.getByAltText("Photo 1", { exact: true }));
	const draft = editor.getByRole("textbox", { name: "Adoption Bio" });
	await draft.fill("Unpublished former household draft");
	const heldEdit = Promise.withResolvers();
	await former.route("**/rest/v1/rpc/save_foster_materials", route => {
		if (route.request().method() !== "POST") return route.continue();
		heldEdit.resolve(route);
	});
	await button(editor, "Save").tap();
	const edit = await heldEdit.promise;
	assert.ok(!(await lead.client.rpc("change_animal_placement", change)).error);
	const result = former.waitForResponse(response => response.request() === edit.request());
	await edit.continue();
	assert.equal((await (await result).json()).code, "P0001");
	await editor.getByRole("alert").filter({ hasText: /Animal or placement changed/ }).waitFor();
	assert.equal(await editor.getByRole("img").count(), 0);
	assert.equal(await button(editor, "Save").count(), 0);
	assert.equal(await draft.inputValue(), "Unpublished former household draft");
	assert.ok(!await draft.isEditable());
	await button(editor, "Close editor").tap();
	await button(former, "Update Adoption Photos & Bio").waitFor({ state: "detached" });
	await former.close();
	const handedOff = await b.client.from("animals").select("bio").eq("id", listing.id).single();
	assert.equal(handedOff.data?.bio, "Bean likes climbing shelves");
	console.log("Former household passed in-flight edit rejection, hidden previews and draft recovery");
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
	const heldVisit = home.locator("main li").filter({ hasText: "visit is on hold" });
	assert.equal(await button(heldVisit, "Request change").count(), 0);
	await pickup(home).getByText("Confirmed", { exact: true }).waitFor();
	assert.deepEqual(await supplies(a), [confirmed]);
	assert.deepEqual(await supplies(b), []);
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
	assert.equal(await pickup(next).count(), 0);
	await open(staff);
	await button(pickup(staff), "Cancel appointment").tap();
	await button(pickup(staff), "Confirm cancellation").tap();
	await pickup(staff).getByText("Cancelled", { exact: true }).waitFor();
	await open(home);
	await pickup(home).getByText("Cancelled", { exact: true }).waitFor();
	assert.equal(await pickup(home).getByRole("button").count(), 0);
	assert.deepEqual(await supplies(a), [{ ...confirmed, revision: confirmed.revision + 1, status: "cancelled" }]);
	assert.deepEqual(await agenda(b), current);
	console.log("Supply pickup passed alerts, delayed confirmation, household isolation, transfer and cancellation");
	console.log("Surgery handoff passed with isolated agendas, cancellation, rebooking, change and confirmation");
}

// Lose the replies after local PostgREST has committed. The app must
// retrieve the exact booking and response without repeating either write.
async function dropOff(origin, staff, home, a, b, remote) {
	const lost = [];
	const interrupt = async (page, rpc) => {
		await page.route("**/rest/v1/rpc/" + rpc, async route => {
			const response = await route.fetch();
			assert.ok(response.ok());
			lost.push(rpc);
			await route.abort();
		}, { times: 1 });
	};
	const delivery = page => page.locator("main li").filter({ hasText: "Supply drop-off" });
	const bookings = async actor => {
		const { data, error } = await actor.client.from("appointments")
			.select("starts_at,status,revision,animal_id").eq("kind", "supply_dropoff");
		assert.ok(!error);
		return data;
	};
	await button(staff, "New appointment").tap();
	await staff.getByLabel("Appointment type").selectOption("supply_dropoff");
	await staff.getByRole("combobox", { name: "Foster" }).selectOption(a.id);
	await staff.getByLabel("Date and time (Mountain)").fill("2099-07-12T16:30");
	await staff.getByLabel("Location", { exact: true }).fill("South desk");
	await interrupt(staff, "book_appointment");
	await button(staff, "Save appointment").tap();
	await delivery(staff).getByText("South desk").waitFor();
	await home.goto(origin + "/schedule");
	await button(home, "To confirm").tap();
	await delivery(home).getByText("South desk").waitFor();
	assert.match(await delivery(home).locator("time").innerText(), /4:30 PM MDT/);
	await interrupt(home, "respond_to_appointment");
	await button(delivery(home), "Request change").tap();
	await home.getByRole("status").filter({ hasText: "Change requested · Supply drop-off" }).waitFor();
	await staff.reload();
	await button(staff, "Needs review").tap();
	await delivery(staff).getByText("Change requested", { exact: true }).waitFor();
	assert.deepEqual(lost, ["book_appointment", "respond_to_appointment"]);
	const rows = await bookings(a);
	assert.equal(rows.length, 1);
	assert.equal(rows[0].revision, 2);
	assert.equal(rows[0].status, "change_requested");
	assert.equal(rows[0].animal_id, null);
	assert.equal(Date.parse(rows[0].starts_at), Date.parse("2099-07-12T22:30:00Z"));
	for (const actor of [b, remote]) assert.deepEqual(await bookings(actor), []);
	console.log("Supply drop-off passed lost booking and change replies, summer time and scoped agendas");
}

module.exports = async function browserJourney(api, a, b, lead, db, listing, remote, secondCoordinator) {
	assert.equal(process.env.FOSTY_DISPOSABLE, "yes");
	assert.equal(api, "http://127.0.0.1:54321");
	const root = path.resolve(__dirname, "..");
	// Reuse the exact production build already exercised by owner-review.cjs.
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
		async function login(page, actor, rescue = "Pilot Rescue") {
			await page.goto(origin + "/login");
			await page.getByLabel("Email").fill(actor.email);
			await page.getByLabel("Password").fill(actor.password);
			await button(page, "Log in").click();
			await page.waitForURL("**/dashboard", { timeout: 12000 });
			await page.getByRole("heading", { name: rescue }).waitFor({ timeout: 12000 });
		}
		const home = await phone();
		const staff = await phone();
		await login(home, a);
		await login(staff, lead);
		await staff.getByRole("link", { name: "Add animal" }).waitFor();
		assert.equal(await home.getByRole("link", { name: "Add animal" }).count(), 0);
		await contactBoundaries(origin, api, phone, login, home, staff, a, b, lead, remote, db, listing.organization_id);
		const replacement = await phone();
		await login(replacement, b);
		const materials = await recordPhotos(origin, api, staff, home, replacement, b, lead, listing, db);
		await surgeryHandoff(origin, staff, home, replacement, a, b, lead, listing, remote);
		await dropOff(origin, staff, home, a, b, remote);
		for (const { url: key } of materials) {
			assert.ok((await a.client.storage.from("photos").download(key)).error);
			assert.ok((await b.client.storage.from("photos").download(key)).data?.size);
		}
		await replacement.goto(origin + "/animals/" + listing.id);
		await checkPhoto(replacement.getByRole("region", { name: "Animal details" }).getByAltText("Photo 1 of 3"));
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

		// Fresh contexts keep chat fault injection and prior tab caches isolated.
		const coordinator = await phone(), firstHome = await phone(), secondHome = await phone();
		await login(coordinator, lead);
		await login(firstHome, a);
		await login(secondHome, b);
		const litter = await litterPlacement(origin, coordinator, firstHome, secondHome, a, b, lead, db, listing.organization_id);
		const preserved = await archiveLitter(origin, coordinator, firstHome, a, lead, remote, db, listing.organization_id, litter);
		await silentReturn(origin, coordinator, firstHome, secondHome, a, b, lead, listing.organization_id, preserved);
		await rosterHandoff(origin, coordinator, await secondCoordinator(), a, remote, db, listing.organization_id, litter, preserved);
	} finally {
		await browser?.close();
		await new Promise(resolve => server.httpServer.close(resolve));
	}
};
