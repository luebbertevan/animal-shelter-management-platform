// Run against a production build pointed at https://pilot.invalid.
const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const initial = "2026-01-01T00:00:00Z";

async function fixture(t, { assigned = true, reject = false } = {}) {
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH, channel: process.env.BROWSER_CHANNEL,
	});
	t.after(() => browser.close());
	const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 740 } });
	page.setDefaultTimeout(8000);
	page.on("pageerror", e => t.diagnostic(e.message));
	await page.addInitScript(() => localStorage.setItem("sb-pilot-auth-token", JSON.stringify({
		user: { id: "lead" }, access_token: "fixture", refresh_token: "fixture",
		expires_at: Math.floor(Date.now() / 1000) + 3600,
	})));
	const writes = [];
	const group = { id: "pair", name: "Kittens", animal_ids: ["a", "b"],
		current_foster_id: assigned ? "home" : null, updated_at: initial, created_at: initial };
	const animals = group.animal_ids.map(id => ({
		id, group_id: group.id, name: id === "a" ? "Bean" : "Pea", photos: [],
		status: assigned ? "in_foster" : "medical_hold", created_at: initial,
		foster_visibility: assigned ? "not_visible" : "available_future",
		current_foster_id: group.current_foster_id, updated_at: initial,
	}));
	let restored = false;
	await page.route("**/*", async route => {
		const req = route.request();
		const url = new URL(req.url());
		if (url.origin === "https://app.invalid") {
			const file = req.isNavigationRequest() ? "index.html" : url.pathname.slice(1);
			return route.fulfill({ path: path.join(__dirname, "../dist", file) }).catch(() => route.abort());
		}
		if (url.origin !== "https://pilot.invalid") return route.abort();
		const reply = (json, status = 200) => route.fulfill({ json, status });
		const target = url.pathname.split("/").pop();
		if (req.method() === "HEAD") return route.fulfill({ status: 200, headers: { "content-range": "0-1/2" } });
		if (req.method() !== "GET") {
			const data = req.postDataJSON();
			if (target === "list_record_archive") return reply(restored ? [] : [
				{ id: "pair", name: "Kittens".repeat(14), archived_at: initial },
			]);
			writes.push({ target, data });
			if (!url.pathname.startsWith("/rest/v1/rpc/")) return reply({}, 400);
			if (reject && writes.length === 1) {
				return reply({ code: "P0001", message: "Group members changed. Refresh and review placement." }, 400);
			}
			if (target === "restore_archived_record") restored = true;
			return reply(data.p_id);
		}
		const id = url.searchParams.get("id");
		if (target === "profiles") {
			if (id === "eq.lead") return reply({ organization_id: "rescue", role: "coordinator" });
			return reply({ id: "home", full_name: "Demo Foster", role: "foster" });
		}
		if (target === "animal_groups") return reply(id === "eq.pair" ? group : []);
		if (target === "animals") return reply(id === "eq.a" ? animals[0] : animals);
		return reply([]);
	});
	const button = name => page.getByRole("button", { name, exact: true });
	const open = route => page.goto("https://app.invalid" + route);
	return { page, writes, open, button };
}

test("terminal edit requires confirmation and keeps the draft after a stale rejection", async t => {
	const { page, writes, open, button } = await fixture(t, { reject: true });
	await open("/animals/a/edit");
	const status = page.getByLabel("Status", { exact: true });
	await status.selectOption("deceased");
	await button("Update Animal").click();
	await page.getByText(/will be removed from/).waitFor();
	await button("Cancel").last().click();
	assert.deepEqual(writes, []);
	await button("Update Animal").click();
	await button("Confirm").click();
	await page.getByText(/Group members changed/).waitFor();
	assert.equal(await status.inputValue(), "deceased");
	assert.equal(writes.length, 1);
	assert.equal(writes[0].target, "review_animal_edit");
	const data = writes[0].data;
	assert.equal(data.p_fields.status, "deceased");
	assert.equal(data.p_archive, false);
	assert.equal(data.p_group, "pair");
	assert.equal(data.p_version, initial);
	assert.equal(data.p_group_version, initial);
	assert.deepEqual(data.p_versions, { a: initial, b: initial });
});

test("Only change saves one animal even without a visibility conflict", async t => {
	const { page, writes, open, button } = await fixture(t, { assigned: false });
	await open("/animals/a/edit");
	await page.getByLabel("Status", { exact: true }).selectOption("transferring");
	await button("Update Animal").click();
	await page.getByRole("button", { name: /^Only change Bean/ }).click();
	await page.waitForURL("**/animals/a");
	assert.equal(writes.length, 1);
	assert.equal(writes[0].target, "review_animal_edit");
	const data = writes[0].data;
	assert.equal(data.p_all_status, false);
	assert.equal(data.p_all_visibility, false);
	assert.equal(data.p_fields.status, "transferring");
});

test("animal archive can be canceled and never saves unsaved fields", async t => {
	const { page, writes, open, button } = await fixture(t, { assigned: false });
	await open("/animals/a/edit");
	await button("Archive Animal").click();
	await button("Cancel").last().click();
	assert.deepEqual(writes, []);
	await button("Archive Animal").click();
	await button("Archive Animal").click();
	await page.waitForURL("**/animals");
	assert.equal(writes.length, 1);
	assert.equal(writes[0].target, "review_animal_edit");
	assert.equal(writes[0].data.p_archive, true);
	assert.deepEqual(writes[0].data.p_fields, {});
});

test("archiving a group keeps placements by default", async t => {
	const { page, writes, open, button } = await fixture(t);
	await page.setViewportSize({ width: 320, height: 568 });
	await open("/groups/pair/edit");
	await button("Archive Group").click();
	const review = page.getByRole("group", { name: "Review group archive" });
	await review.getByText(/keep their current placements/).waitFor();
	assert.ok(await review.evaluate(el => document.activeElement === el && el.getBoundingClientRect().bottom <= innerHeight));
	const release = page.getByRole("checkbox", { name: /Return all animals/ });
	assert.equal(await release.isChecked(), false);
	await button("Archive Group").click();
	await page.waitForURL("**/groups");
	assert.equal(writes.length, 1);
	assert.equal(writes[0].target, "archive_animal_group");
	assert.equal(writes[0].data.p_return, null);
});

test("group archive waits for return confirmation and restores only the archived version", async t => {
	const { page, writes, open, button } = await fixture(t);
	await open("/groups/pair/edit");
	await button("Archive Group").click();
	await page.getByRole("checkbox", { name: /Return all animals/ }).check();
	await button("Archive Group").click();
	await button("Confirm").waitFor();
	assert.deepEqual(writes, []);
	await button("Confirm").click();
	await page.waitForURL("**/groups");
	assert.equal(writes.length, 1);
	assert.equal(writes[0].target, "archive_animal_group");
	const data = writes[0].data;
	assert.equal(data.p_return.notify, true);
	assert.equal(data.p_return.status, "in_shelter");
	assert.deepEqual(data.p_versions, { a: initial, b: initial });
	await button("Archived groups").click();
	await button("Restore").waitFor();
	for (const width of [320, 390, 768, 1280]) {
		await page.setViewportSize({ width, height: 720 });
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
	}
	await button("Restore").click();
	await page.getByText("Restored to the active list.").waitFor();
	await page.getByText("No archived groups.").waitFor();
	assert.deepEqual(writes.slice(1), [{ target: "restore_archived_record",
		data: { p_id: "pair", p_kind: "group", p_org: "rescue", p_archived_at: initial } }]);
});

test("a disconnected archive hides entries until a fresh read, and rejects invalid snapshots", async t => {
	const { page, button, writes, open } = await fixture(t);
	await open("/groups");
	await button("Archived groups").click();
	await button("Restore").waitFor();
	await page.context().setOffline(true);
	await page.getByText("Reconnect to check the archive.").waitFor();
	assert.equal(await button("Restore").count(), 0);
	assert.doesNotMatch(await page.locator("body").innerText(), /Kittens/);
	const gate = Promise.withResolvers();
	await page.route("**/rpc/list_record_archive", async route => {
		await gate.promise;
		await route.fulfill({ json: [{ id: "pair", name: "Invalid snapshot", archived_at: "unknown" }] });
	}, { times: 1 });
	await page.context().setOffline(false);
	await page.getByText("Checking archive…").waitFor();
	assert.equal(await button("Restore").count(), 0);
	gate.resolve();
	await page.getByText(/Could not load the archive/).waitFor();
	assert.equal(await button("Restore").count(), 0);
	assert.doesNotMatch(await page.locator("body").innerText(), /Invalid snapshot|Kittens/);
	await button("Retry").click();
	await button("Restore").waitFor();
	assert.deepEqual(writes, []);
});

test("a lost animal restore response refreshes the archive without replaying a write", async t => {
	const { page, button, open } = await fixture(t);
	let changes = 0, reads = 0;
	await page.route("**/rpc/list_record_archive", route => {
		reads++;
		return route.fulfill({ json: changes ? [] : [{ id: "a", name: "Bean", archived_at: initial }] });
	});
	await page.route("**/rpc/restore_archived_record", route => {
		changes++;
		return route.abort();
	});
	await open("/animals");
	await button("Archived animals").click();
	await button("Restore").click();
	await page.getByText(/Could not confirm the restore/).waitFor();
	await page.getByText("No archived animals.").waitFor();
	assert.equal(await button("Restore").count(), 0);
	assert.equal(await page.getByText("Restored to the active list.").count(), 0);
	assert.equal(changes, 1);
	assert.equal(reads, 2);
});
