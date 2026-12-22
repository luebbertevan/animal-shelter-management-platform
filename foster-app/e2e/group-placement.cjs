// Run after a production build with VITE_SUPABASE_URL=https://pilot.invalid.
const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

test("group assignment, rejected write, retry and return use one versioned RPC each", async t => {
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH,
		channel: process.env.BROWSER_CHANNEL,
	});
	t.after(() => browser.close());
	const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 700 } });
	page.setDefaultTimeout(6000);
	page.on("pageerror", e => t.diagnostic(e.message));
	await page.addInitScript(() => localStorage.setItem("sb-pilot-auth-token", JSON.stringify({
		user: { id: "lead" }, access_token: "fixture", refresh_token: "fixture",
		expires_at: Math.floor(Date.now() / 1000) + 3600,
	})));
	const writes = [];
	const labels = [];
	const initial = "2026-01-01T00:00:00Z";
	const group = { id: "pair", name: "Kittens", animal_ids: ["a", "b"],
		current_foster_id: null, updated_at: initial, created_at: initial };
	const animals = group.animal_ids.map(id => ({
		id, group_id: group.id, name: "Kitten " + id, status: "in_shelter",
		foster_visibility: "available_now", current_foster_id: null, updated_at: initial,
	}));
	const foster = { id: "home", full_name: "Demo Foster", role: "foster" };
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
		if (!["GET", "HEAD"].includes(req.method())) {
			const data = req.postDataJSON();
			writes.push({ target, data });
			if (target !== "change_group_placement") return reply({}, 400);
			if (writes.length === 1) {
				return reply({ code: "P0001", message: "No chat found. Check the recipient or turn off Notify foster." }, 400);
			}
			group.current_foster_id = data.p_foster_id;
			group.updated_at = "2026-01-02T00:00:00Z";
			for (const animal of animals) Object.assign(animal, {
				current_foster_id: group.current_foster_id, updated_at: group.updated_at,
				status: data.p_status, foster_visibility: data.p_visibility,
			});
			return route.fulfill({ status: 204 });
		}
		if (target === "profiles") {
			const id = url.searchParams.get("id");
			if (id === "eq.home") labels.push(url.searchParams.get("select"));
			if (id === "eq.lead") return reply({ organization_id: "rescue", role: "coordinator" });
			return reply(id === "eq.home" ? foster : [foster]);
		}
		if (target === "animal_groups") return reply(url.searchParams.get("id") === "eq.pair" ? group : [group]);
		if (target === "animals") return reply(animals);
		return reply([]);
	});
	await page.goto("https://app.invalid/groups/pair");
	const button = name => page.getByRole("button", { name, exact: true });
	async function checkDialog() {
		const dialog = page.getByRole("dialog");
		await dialog.waitFor();
		for (const width of [320, 390, 768, 1280]) {
			await page.setViewportSize({ width, height: 568 });
			const box = await button("Confirm").boundingBox();
			assert.ok(box && box.y >= 0 && box.y + box.height <= 568 && box.height >= 44);
			assert.ok(box.x >= 0 && box.x + box.width <= width);
			assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
		}
		await page.setViewportSize({ width: 320, height: 568 });
	}
	await button("Assign Foster").click();
	await page.getByRole("button", { name: /Demo Foster/ }).click();
	await checkDialog();
	await page.locator("#assignment-message").fill("  Ready for pickup  ");
	await button("Confirm").click();
	await page.getByRole("alert").filter({ hasText: "No chat found" }).waitFor();
	assert.equal(await page.locator("#assignment-message").inputValue(), "  Ready for pickup  ");
	assert.deepEqual(writes, [{ target: "change_group_placement", data: {
		p_group_id: "pair", p_organization_id: "rescue", p_expected_foster: null,
		p_group_version: initial, p_member_versions: { a: initial, b: initial },
		p_foster_id: "home", p_status: "in_foster", p_visibility: "not_visible",
		p_notify: true, p_include_tag: true, p_message: "Ready for pickup",
	} }]);
	await button("Confirm").click();
	await button("Unassign").click();
	assert.deepEqual(writes[0], writes[1]);
	await checkDialog();
	assert.ok(labels.length && labels.every(fields => fields === "id,full_name,email"));
	const release = page.getByRole("dialog", { name: "Confirm unassignment" });
	await release.getByText("Lists now on Fosters Needed · Sends chat").waitFor();
	const link = release.getByRole("switch", { name: "Include link to group in message" });
	await link.scrollIntoViewIfNeeded();
	const box = await link.boundingBox();
	assert.ok(box.y + box.height <= (await release.getByRole("status").last().boundingBox()).y);
	await release.getByLabel("Visibility on Fosters Needed").selectOption("not_visible");
	await release.getByRole("switch", { name: "Notify foster" }).press("Space");
	await release.getByText("Hidden from Fosters Needed · No chat").waitFor();
	await page.keyboard.press("Escape");
	await release.waitFor({ state: "hidden" });
	assert.equal(writes.length, 2);
	assert.ok(await button("Unassign").evaluate(el => document.activeElement === el));
	await button("Unassign").press("Enter");
	await release.getByText("Lists now on Fosters Needed · Sends chat").waitFor();
	await button("Confirm").click();
	await button("Assign Foster").waitFor();
	assert.equal(writes.length, 3);
	const { target, data } = writes[2];
	assert.equal(target, "change_group_placement");
	assert.equal(data.p_expected_foster, "home");
	assert.equal(data.p_foster_id, null);
	assert.equal(data.p_group_version, "2026-01-02T00:00:00Z");
	assert.deepEqual(data.p_member_versions, { a: data.p_group_version, b: data.p_group_version });
	assert.equal(data.p_status, "in_shelter");
	assert.equal(data.p_visibility, "available_now");
});
