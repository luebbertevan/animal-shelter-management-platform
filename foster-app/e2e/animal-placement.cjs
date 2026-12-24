// Run against a production build with VITE_SUPABASE_URL=https://pilot.invalid.
const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

async function openAnimal(t, role, pending = false, adoption = false, mode = "") {
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH, channel: process.env.BROWSER_CHANNEL,
	});
	t.after(() => browser.close());
	const page = await browser.newPage({ serviceWorkers: "block", timezoneId: "America/Denver", viewport: { width: 390, height: 700 } });
	page.setDefaultTimeout(8000);
	page.on("pageerror", e => t.diagnostic(e.message));
	const user = role === "foster" ? "home" : "lead";
	await page.addInitScript(id => localStorage.setItem("sb-pilot-auth-token", JSON.stringify({
		user: { id }, access_token: "fixture", refresh_token: "fixture",
		expires_at: Math.floor(Date.now() / 1000) + 3600,
	})), user);
	const writes = [];
	const initial = "2026-01-01T00:00:00Z";
	const animal = { id: "solo", organization_id: "rescue", archived_at: null, name: "Bean", group_id: null, status: "in_shelter",
		current_foster_id: null, updated_at: initial, created_at: initial,
		foster_visibility: pending ? "foster_pending" : "available_now" };
	const uploads = [];
	const receipts = [];
	const reads = [];
	if (mode === "listing") Object.assign(animal, {
		date_of_birth: "2026-10-15T00:00:00Z", medical_needs: "Twice daily drops",
		behavioral_needs: "Quiet room", bio: "Likes company", life_stage: "kitten",
		created_by: "staff-only", current_foster_id: "other", status: "in_foster",
		photos: [{ url: "https://app.invalid/icon-192.png", uploaded_by: "staff-only" }],
	});
	let checks = 0;
	if (mode === "group") animal.group_id = "pair";
	if (adoption) Object.assign(animal, {
		current_foster_id: user, status: "in_foster", foster_visibility: "not_visible",
		photos: [{ url: "mine.jpg", uploaded_by: user }, { url: "kept.jpg", uploaded_by: "lead" }],
	});
	const foster = { id: "home", full_name: "Demo Foster", role: "foster" };
	const request = { id: "request", animal_id: animal.id, foster_profile_id: foster.id,
		profiles: foster, status: "pending", created_at: initial, organization_id: "rescue" };
	await page.route("**/*", async route => {
		const req = route.request();
		const url = new URL(req.url());
		if (url.origin === "https://app.invalid") {
			const file = req.isNavigationRequest() ? "index.html" : url.pathname.slice(1);
			return route.fulfill({ path: path.join(__dirname, "../dist", file) }).catch(() => route.abort());
		}
		if (url.origin !== "https://pilot.invalid") return route.abort();
		const reply = (json, status = 200) => route.fulfill({ json, status });
		if (url.pathname.startsWith("/storage/v1/object/photos/") && req.method() === "POST") {
			uploads.push(url.pathname.split("/photos/")[1]);
			if (uploads.length === 2 && mode.startsWith("upload-")) return route.abort();
			if (uploads.length === 2) return reply({ message: "Failed" }, 400);
			return reply({ Key: url.pathname, Id: "file" });
		}
		const target = url.pathname.split("/").pop();
		reads.push({ target, params: url.searchParams });
		if (!["GET", "HEAD"].includes(req.method())) {
			const data = req.postDataJSON();
			if (target === "foster_upload_receipt") {
				receipts.push(data);
				assert.deepEqual(data, { p_id: "solo", p_org: "rescue", p_version: initial, p_path: uploads[1] });
				if (mode === "upload-uncertain" && receipts.length === 1) return route.abort();
				if (mode === "upload-foreign") return reply(uploads[0]);
				if (mode === "upload-moved") return reply("changed");
				return reply(mode.startsWith("upload-") ? data.p_path : "missing");
			}
			writes.push({ target, data });
			if (target === "save_foster_materials") {
				if (mode === "unsaved" && writes.length === 1) return route.abort("failed");
				if (uploads.length && !mode.startsWith("upload-")) return reply({ code: "P0001", message: "Animal or placement changed." }, 400);
				animal.bio = data.p_bio;
				animal.photos = animal.photos.filter(photo => !data.p_remove.includes(photo.url));
				if (mode === "uncertain" || mode === "different") {
					animal.updated_at = "2026-01-02T00:00:00Z";
					if (mode === "different") animal.bio = "Newer bio";
					return route.abort("failed");
				}
				return reply(animal.id);
			}
			if (target === "change_animal_placement") {
				Object.assign(animal, { current_foster_id: data.p_foster_id,
					status: data.p_status, foster_visibility: data.p_visibility,
					updated_at: "2026-01-02T00:00:00Z" });
			} else if (target === "review_placement_request" && data.p_approve) {
				return reply({ code: "P0001", message: "Placement changed. Review the current placement." }, 400);
			} else if (["submit_reviewed_request", "cancel_foster_request", "review_placement_request"].includes(target)) {
				if (mode === "stale") {
					return reply({ code: "P0001", message: "Availability or membership changed. Refresh and review the latest details." }, 400);
				}
				pending = target === "submit_reviewed_request";
				animal.foster_visibility = pending ? "foster_pending" : "available_now";
			} else return reply({}, 400);
			if (target === "submit_reviewed_request") {
				if (mode === "lost" && writes.length === 1) return route.abort("failed");
				return reply(data.p_attempt);
			}
			if (target === "review_placement_request") return reply({ request: {
				...request, status: "denied", resolved_by: user, coordinator_message: data.p_message,
			} });
			return reply(request);
		}
		if (target === "profiles") {
			const id = url.searchParams.get("id");
			if (id === "eq." + user) return reply({ organization_id: "rescue", role });
			return reply(id === "eq.home" ? foster : [foster]);
		}
		if (adoption && target === "animals" && url.searchParams.has("current_foster_id") && url.searchParams.has("id")) {
			assert.equal(url.searchParams.get("id"), "eq.solo");
			assert.equal(url.searchParams.get("organization_id"), "eq.rescue");
			assert.equal(url.searchParams.get("current_foster_id"), "eq.home");
			assert.equal(url.searchParams.get("archived_at"), "is.null");
			checks++;
			if (mode === "uncertain" && checks === 1) return reply({ message: "Offline" }, 400);
			if (mode === "moved") return reply([]);
			if (mode === "retry-moved" && checks > 2) return reply([{ ...animal, current_foster_id: "other" }]);
			return reply([animal]);
		}
		if (target === "animals") return reply(url.searchParams.has("id") ? animal : [animal]);
		if (target === "animal_groups" && mode === "group") return reply({
			id: "pair", name: "Litter".repeat(18), updated_at: "2026-01-03T00:00:00Z", animal_ids: ["solo","pea"],
		});
		if (target === "foster_requests" && mode === "wrong-household") return reply([{ ...request, foster_profile_id: "peer" }]);
		if (target === "foster_requests" && mode === "unavailable") return reply({}, 400);
		if (target === "foster_requests") return reply(pending ? [request] : []);
		return reply([]);
	});
	await page.goto("https://app.invalid/animals/solo");
	return { page, writes, uploads, receipts, reads, animal, button: name => page.getByRole("button", { name, exact: true }) };
}

test("direct placement and return submit the version shown and one notice instruction per action", async t => {
	const { page, writes, button } = await openAnimal(t, "coordinator");
	await button("Assign Foster").click();
	await page.getByRole("button", { name: /Demo Foster/ }).click();
	await page.locator("#assignment-message").fill("  Welcome  ");
	await button("Confirm").click();
	await button("Unassign").click();
	await button("Confirm").click();
	await button("Assign Foster").waitFor();
	assert.deepEqual(writes.map(w => w.target), ["change_animal_placement", "change_animal_placement"]);
	assert.deepEqual(writes[0].data, {
		p_animal_id: "solo", p_organization_id: "rescue", p_animal_version: "2026-01-01T00:00:00Z",
		p_expected_foster: null, p_foster_id: "home", p_status: "in_foster", p_visibility: "not_visible",
		p_notify: true, p_include_tag: true, p_message: "Welcome",
	});
	assert.equal(writes[1].data.p_animal_version, "2026-01-02T00:00:00Z");
	assert.equal(writes[1].data.p_expected_foster, "home");
	assert.equal(writes[1].data.p_foster_id, null);
});

test("foster submits and cancels without separate message or tag writes", async t => {
	const { page, writes, button } = await openAnimal(t, "foster");
	await button("Request to Foster").click();
	await page.locator("#request-message").fill(" Available ");
	await button("Submit Request").click();
	await button("Requested").click();
	await page.locator("#cancel-request-message").fill(" Plans changed ");
	await button("Cancel Request").click();
	await button("Request to Foster").waitFor();
	assert.deepEqual(writes, [
		{ target: "submit_reviewed_request", data: { p_foster_id: "home", p_organization_id: "rescue",
			p_animal_id: "solo", p_group_id: null, p_message: "Available",
			p_version: "2026-01-01T00:00:00Z", p_members: ["solo"], p_attempt: writes[0].data.p_attempt } },
		{ target: "cancel_foster_request", data: { p_request_id: "request",
			p_organization_id: "rescue", p_message: "Plans changed" } },
	]);
});

test("an animal cancellation waits for reconnect and cannot switch to another request", async t => {
	const { page, writes, button, reads } = await openAnimal(t, "foster", true);
	await page.setViewportSize({ width: 320, height: 480 });
	await button("Requested").click();
	const dialog = page.getByRole("dialog");
	const input = dialog.getByRole("textbox");
	await input.fill("Unsent draft");
	const write = button("Cancel Request");
	await page.context().setOffline(true);
	await dialog.getByText(/Reconnect/).waitFor();
	assert.ok(await write.isDisabled());
	const gate = Promise.withResolvers();
	await page.route("**/rest/v1/foster_requests?**", async route => {
		await gate.promise;
		return route.fulfill({ json: [{ id: "another", status: "pending", animal_id: "solo", group_id: null,
			foster_profile_id: "home", organization_id: "rescue" }] });
	});
	await page.context().setOffline(false);
	await dialog.getByText(/Checking your request/).waitFor();
	assert.ok(await write.isDisabled());
	gate.resolve();
	await dialog.getByText(/no longer pending/).waitFor();
	assert.ok(await write.isDisabled());
	assert.equal(await input.inputValue(), "Unsent draft");
	assert.ok(await input.evaluate(el => el.readOnly));
	assert.equal(reads.find(r => r.target === "foster_requests").params.get("select"),
		"id,organization_id,foster_profile_id,status,animal_id,group_id");
	await button("Close").click();
	await button("Requested").click();
	assert.equal(await input.inputValue(), "");
	assert.deepEqual(writes, []);
});

test("a mismatched household does not expose an animal cancellation or a second offer", async t => {
	const { button, writes } = await openAnimal(t, "foster", true, false, "wrong-household");
	await button("Retry request status").waitFor();
	assert.equal(await button("Requested").count(), 0);
	assert.equal(await button("Request to Foster").count(), 0);
	assert.deepEqual(writes, []);
});

test("stale approval stays open with draft intact and no follow-up send", async t => {
	const { page, writes, button } = await openAnimal(t, "coordinator", true);
	await button("Accept").click();
	await page.locator("#approval-message").fill("First draft");
	await button("Approve Request").click();
	await page.getByText(/Placement changed/).waitFor();
	assert.equal(await page.locator("#approval-message").inputValue(), "First draft");
	await button("Cancel").click();
	await button("Deny").click();
	await button("Deny Request").click();
	await button("Accept").waitFor({ state: "detached" });
	assert.deepEqual(writes.map(w => w.target), ["review_placement_request", "review_placement_request"]);
	assert.deepEqual(writes.map(w => w.data.p_approve), [true, false]);
	assert.equal(writes[0].data.p_message, "First draft");
	assert.equal(writes[0].data.p_coordinator_id, "lead");
});

test("foster removes only their own reference and saves the reviewed bio without deleting files", async t => {
	const { page, writes, button } = await openAnimal(t, "foster", false, true);
	await page.setViewportSize({ width: 320, height: 640 });
	await button("Update Adoption Photos & Bio").click();
	const dialog = page.getByRole("dialog", { name: "Adoption details" });
	await dialog.waitFor();
	assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
	assert.equal(await button("Remove photo").count(), 1);
	await button("Remove photo").click();
	await dialog.getByRole("textbox").fill(" Playful ");
	await button("Save").click();
	await dialog.waitFor({ state: "hidden" });
	await page.getByText("Playful", { exact: true }).waitFor();
	assert.deepEqual(writes, [{ target: "save_foster_materials", data: {
		p_id: "solo", p_org: "rescue", p_version: "2026-01-01T00:00:00Z",
		p_bio: "Playful", p_remove: ["mine.jpg"], p_add: [],
	} }]);
});

test("partial foster upload holds the bio, retry reuses the first file and stale rejection keeps the draft", async t => {
	const { page, writes, uploads, button } = await openAnimal(t, "foster", false, true);
	await button("Update Adoption Photos & Bio").click();
	const dialog = page.getByRole("dialog", { name: "Adoption details" });
	await dialog.getByRole("textbox").fill("Loves toys");
	const png = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
	const files = ["a.png", "b.png"].map(name => ({ name, mimeType: "image/png", buffer: Buffer.from(png, "base64") }));
	await dialog.locator('input[type="file"]').setInputFiles(files);
	await dialog.getByAltText("b.png").waitFor();
	await button("Save").click();
	await dialog.getByRole("alert").filter({ hasText: /Photo upload failed .2 of 2 new/ }).waitFor();
	await dialog.getByAltText("a.png").locator("..").getByText("Ready").waitFor();
	await dialog.getByAltText("b.png").locator("..").getByText("Retry").waitFor();
	for (const width of [320, 390, 768, 1280]) {
		await page.setViewportSize({ width, height: 568 });
		assert.ok(await dialog.getByRole("textbox").evaluate(el => {
			const bounds = el.closest(".overflow-y-auto").getBoundingClientRect();
			const box = el.getBoundingClientRect();
			return box.top >= bounds.top && box.bottom <= bounds.bottom;
		}), "Bio should stay visible after an interrupted upload at " + width);
		const save = await button("Save").boundingBox();
		assert.ok(save.height >= 44 && save.y + save.height <= 568);
		assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
	}
	await page.setViewportSize({ width: 320, height: 568 });
	assert.deepEqual(writes, []);
	assert.equal(uploads.length, 2);
	await button("Save").click();
	await dialog.getByText(/Animal or placement changed/).waitFor();
	assert.equal(uploads.length, 3);
	assert.equal(uploads[1], uploads[2]);
	assert.equal(writes.length, 1);
	assert.equal(writes[0].target, "save_foster_materials");
	assert.deepEqual(writes[0].data.p_add, [uploads[0], uploads[2]]);
	assert.equal(await dialog.getByRole("img").count(), 0);
	await button("Select bio").click();
	const bio = dialog.getByRole("textbox");
	assert.ok(!await bio.isEditable());
	assert.equal(await bio.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), "Loves toys");
	assert.equal(writes.length, 1);
});

for (const mode of ["upload-stored", "upload-uncertain", "upload-foreign", "upload-moved"]) {
	test("lost adoption upload response protects the draft and stored file: " + mode, async t => {
		const { page, writes, uploads, receipts, button } = await openAnimal(t, "foster", false, true, mode);
		await page.setViewportSize({ width: 320, height: 568 });
		await button("Update Adoption Photos & Bio").click();
		const dialog = page.getByRole("dialog");
		await dialog.getByRole("textbox").fill("Likes the windowsill");
		const png = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
		const files = [1, 2].map(() => ({ name: "private.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") }));
		await dialog.locator('input[type="file"]').setInputFiles(files);
		await dialog.getByAltText("private.png").nth(1).waitFor();
		await button("Save").click();
		if (mode === "upload-moved") {
			await dialog.getByText(/Animal or placement changed/).waitFor();
			assert.equal(await dialog.getByRole("img").count(), 0);
			assert.equal(await dialog.getByRole("textbox").inputValue(), "Likes the windowsill");
			assert.equal(writes.length, 0);
			return;
		}
		if (mode !== "upload-stored") {
			await dialog.getByRole("alert").filter({ hasText: /Upload unconfirmed/ }).waitFor();
			assert.equal(await button("Save").count(), 0);
			for (const width of [320, 390, 768, 1280]) {
				await page.setViewportSize({ width, height: 568 });
				assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
				const box = await button("Check photo").boundingBox();
				assert.ok(box.height >= 44 && box.y + box.height <= 568);
			}
			await button("Check photo").press("Enter");
			if (mode === "upload-foreign") {
				await button("Check photo").waitFor();
				assert.equal(receipts.length, 2);
				assert.equal(uploads.length, 2);
				assert.equal(writes.length, 0);
				return;
			}
			await button("Save").waitFor();
			assert.equal(writes.length, 0);
			await button("Save").click();
		}
		await dialog.waitFor({ state: "hidden" });
		assert.equal(uploads.length, 2);
		assert.notEqual(uploads[0], uploads[1]);
		assert.ok(uploads.every(key => !key.includes("private")));
		assert.equal(receipts.length, mode === "upload-stored" ? 1 : 2);
		assert.equal(writes.length, 1);
		assert.equal(writes[0].target, "save_foster_materials");
		assert.deepEqual(writes[0].data.p_add, uploads);
		assert.equal(writes[0].data.p_bio, "Likes the windowsill");
	});
}

test("keyboard users can leave Paste and remove the failed file without losing the ready photo", async t => {
	const { page, writes, uploads, button } = await openAnimal(t, "foster", false, true);
	await button("Update Adoption Photos & Bio").click();
	const dialog = page.getByRole("dialog");
	const paste = dialog.getByLabel("Click or right-click to paste photos");
	await paste.focus();
	await page.keyboard.press("Tab");
	assert.ok(await dialog.getByRole("textbox").evaluate(el => el === document.activeElement));
	const png = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
	const files = ["first.png", "next.png"].map(name => ({ name, mimeType: "image/png", buffer: Buffer.from(png, "base64") }));
	await dialog.locator('input[type="file"]').setInputFiles(files);
	await dialog.getByAltText("next.png").waitFor();
	await button("Save").click();
	await dialog.getByText(/Photo upload failed/).waitFor();
	await button("Remove new photo 2").press("Enter");
	await dialog.getByRole("alert").waitFor({ state: "detached" });
	await dialog.getByText("Ready").waitFor();
	await button("Save").click();
	await dialog.getByText(/Animal or placement changed/).waitFor();
	assert.equal(uploads.length, 2);
	assert.equal(writes.length, 1);
	assert.deepEqual(writes[0].data.p_add, [uploads[0]]);
	assert.equal(await dialog.getByRole("img").count(), 0);
	assert.equal(await dialog.getByRole("textbox").count(), 0);
});

test("request controls stay hidden when a foster's pending status cannot be verified", async t => {
	const { page, button, writes } = await openAnimal(t, "foster", false, false, "unavailable");
	await page.getByText(/pending requests could not be verified/).waitFor();
	assert.equal(await button("Request to Foster").count(), 0);
	assert.deepEqual(writes, []);
});

for (const mode of ["lost", "stale", "group"]) {
	test("reviewed foster submission handles " + mode, async t => {
		const { page, writes, button } = await openAnimal(t, "foster", false, false, mode);
		await page.setViewportSize({ width: 320, height: 560 });
		await button("Request to Foster").click();
		const dialog = page.getByRole("dialog");
		const message = dialog.getByRole("textbox");
		await message.fill("Available for this placement");
		if (mode === "group") {
			await dialog.getByText(/requesting the entire group/).waitFor();
			await dialog.getByText(/2 animals/).waitFor();
			assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
		}
		await button("Submit Request").click();
		if (mode === "stale") {
			await dialog.getByText(/membership changed/).waitFor();
			assert.equal(await message.inputValue(), "Available for this placement");
			assert.equal(writes.length, 1);
			return;
		}
		if (mode === "lost") {
			await dialog.getByText(/Retry this draft unchanged/).waitFor();
			await button("Submit Request").click();
		}
		await dialog.waitFor({ state: "hidden" });
		assert.equal(writes.length, mode === "lost" ? 2 : 1);
		assert.equal(writes[0].target, "submit_reviewed_request");
		assert.match(writes[0].data.p_attempt, /^[a-f0-9-]{36}$/);
		if (mode === "lost") assert.deepEqual(writes[0], writes[1]);
		if (mode === "group") {
			assert.equal(writes[0].data.p_animal_id, null);
			assert.equal(writes[0].data.p_group_id, "pair");
			assert.equal(writes[0].data.p_version, "2026-01-03T00:00:00Z");
			assert.deepEqual(writes[0].data.p_members, ["solo", "pea"]);
		}
	});
}

for (const mode of ["moved", "retry-moved"]) {
	test("placement verification stops stale uploads before storage: " + mode, async t => {
		const { page, button, writes, uploads } = await openAnimal(t, "foster", false, true, mode);
		const open = button("Update Adoption Photos & Bio");
		await open.click();
		const modal = page.getByRole("dialog", { name: "Adoption details" });
		const png = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
		const files = ["a.png", "b.png"].map(name => ({ name, mimeType: "image/png", buffer: Buffer.from(png, "base64") }));
		await modal.locator('input[type="file"]').setInputFiles(files);
		await modal.getByAltText("b.png").waitFor();
		await button("Save").click();
		if (mode === "retry-moved") {
			await modal.getByText(/Photo upload failed/).waitFor();
			await button("Save").click();
		}
		await modal.getByRole("alert").filter({ hasText: /Animal or placement changed/ }).waitFor();
		assert.equal(uploads.length, mode === "moved" ? 0 : 2);
		assert.equal(writes.length, 0);
		assert.equal(await button("Save").count(), 0);
		await page.keyboard.press("Escape");
		await modal.waitFor({ state: "hidden" });
		assert.ok(await open.evaluate(el => el === document.activeElement));
	});
}

for (const mode of ["uncertain", "different", "unsaved"]) {
	test("lost adoption response requires a matching profile: " + mode, async t => {
		const { page, button, writes } = await openAnimal(t, "foster", false, true, mode);
		await button("Update Adoption Photos & Bio").click();
		const modal = page.getByRole("dialog", { name: "Adoption details" });
		const bio = modal.getByRole("textbox");
		await bio.fill("Playful");
		await button("Remove photo").click();
		await button("Save").click();
		const alert = modal.getByRole("alert");
		await alert.waitFor();
		assert.equal(writes.length, 1);
		assert.equal(await bio.inputValue(), "Playful");
		if (mode === "different") {
			await alert.filter({ hasText: /Animal or placement changed/ }).waitFor();
			assert.equal(await button("Save").count(), 0);
			await button("Close editor").click();
			await page.getByText("Newer bio", { exact: true }).waitFor();
			assert.equal(writes.length, 1);
			return;
		}
		if (mode === "uncertain") {
			assert.ok(!await bio.isEditable());
			assert.equal(await button("Save").count(), 0);
			for (const width of [320, 390, 768, 1280]) {
				await page.setViewportSize({ width, height: 568 });
				assert.ok(await modal.evaluate(el => el.scrollWidth <= el.clientWidth));
				const box = await button("Check save").boundingBox();
				assert.ok(box.y >= 0 && box.height >= 44 && box.y + box.height <= 568);
			}
			await button("Check save").press("Enter");
		} else {
			await alert.filter({ hasText: /previous version/ }).waitFor();
			assert.ok(await bio.isEditable());
			await button("Save").click();
		}
		await modal.waitFor({ state: "hidden" });
		await page.getByText("Playful", { exact: true }).waitFor();
		assert.equal(writes.length, mode === "uncertain" ? 1 : 2);
	});
}

test("published detail keeps calendar dates and care visible without requesting another household profile", async t => {
	const { page, reads, writes } = await openAnimal(t, "foster", false, false, "listing");
	const details = page.getByRole("region", { name: "Animal details" });
	await details.getByText("Oct 15, 2026").waitFor();
	await page.evaluate(() => document.fonts.ready);
	for (const width of [320, 390, 768, 1280]) {
		await page.setViewportSize({ width, height: 740 });
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		const care = await details.getByText("Twice daily drops").boundingBox();
		assert.ok(care.y + care.height <= 740);
	}
	assert.equal(reads.some(r => r.target === "profiles" && r.params.get("id") === "eq.other"), false);
	assert.deepEqual(writes, []);
});

test("read-only details hide stale care, recover with a fresh listing and disappear when offline or unpublished", async t => {
	const { page, reads, writes, button, animal } = await openAnimal(t, "coordinator", false, false, "listing");
	await button("Foster preview").click();
	const dialog = page.getByRole("dialog", { name: "Foster preview" });
	await dialog.getByRole("article").waitFor();
	animal.updated_at = "2026-01-02T00:00:00Z";
	animal.medical_needs = "Revised instructions";
	await button("Details").click();
	await dialog.getByRole("alert").waitFor();
	assert.doesNotMatch(await dialog.innerText(), /Revised|Twice daily/);
	await dialog.getByText("Try again").click();
	await dialog.getByText("Revised instructions").waitFor();
	const latest = reads.filter(r => r.target === "animals" && r.params.has("updated_at")).at(-1).params;
	assert.equal(latest.get("id"), "eq.solo");
	assert.equal(latest.get("organization_id"), "eq.rescue");
	assert.equal(latest.get("group_id"), "is.null");
	assert.equal(latest.get("updated_at"), "eq." + animal.updated_at);
	assert.doesNotMatch(latest.get("select"), /\*|created_by|current_foster_id|profiles|requests/);
	assert.doesNotMatch(await dialog.evaluate(el => el.outerHTML), /staff-only|Demo Foster|Assign Foster/);
	await page.context().setOffline(true);
	await dialog.getByRole("alert").waitFor();
	assert.equal(await dialog.locator("img").count(), 0);
	assert.doesNotMatch(await dialog.innerText(), /Revised/);
	animal.foster_visibility = "not_visible";
	await page.context().setOffline(false);
	await dialog.getByText(/No separate listing/).waitFor();
	assert.equal(await dialog.locator("img").count(), 0);
	assert.deepEqual(writes, []);
});

test("record photos reject foreign references, retry privately and release the lightbox URL", async t => {
	const { page, animal, button } = await openAnimal(t, "foster", false, false, "listing");
	const requests = [];
	let allow = false;
	await page.route("**/storage/v1/**", route => {
		const req = route.request();
		requests.push([new URL(req.url()).pathname, !!req.headers().authorization]);
		if (!allow) return route.fulfill({ status: 403, json: { message: "Private failure details" } });
		return route.fulfill({ contentType: "image/png", body: Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64") });
	});
	const detail = page.getByRole("region", { name: "Animal details" });
	const base = "https://pilot.invalid/storage/v1/";
	for (const url of ["other/animals/solo/a.png", "rescue/animals/other/a.png",
		"https://else.invalid/storage/v1/object/public/photos/rescue/animals/solo/a.png",
		"data:image/jpeg;base64,AAA", "rescue/animals/solo/%2E%2E%2Fa.png", "%ZZ"]) {
		animal.photos = [{ url }];
		await page.reload();
		await detail.getByLabel("Photo unavailable").waitFor();
	}
	assert.deepEqual(requests, []);
	animal.photos = [{ url: base + "render/image/public/photos/rescue/animals/solo/bean.png?width=120" }];
	await page.reload();
	await detail.getByLabel("Photo unavailable").click();
	await button("Retry photo").waitFor();
	assert.doesNotMatch(await page.locator("body").innerText(), /Private failure details/);
	allow = true;
	await button("Retry photo").click();
	const url = await page.getByAltText("Photo 1 of 1").evaluate(async img => {
		await img.decode();
		return img.src;
	});
	assert.match(url, /^blob:/);
	assert.deepEqual(requests, Array(3).fill(["/storage/v1/object/photos/rescue/animals/solo/bean.png", true]));
	await page.keyboard.press("Escape");
	await button("Close lightbox").waitFor({ state: "detached" });
	assert.equal(await page.evaluate(src => fetch(src).then(() => true, () => false), url), false);
});
