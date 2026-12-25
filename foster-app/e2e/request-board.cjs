// Production bundle, synthetic PostgREST and two roles. Never contacts a real service.
const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const origin = "https://app.invalid";
const longName = "Litter".repeat(18);
const animalName = "Bean".repeat(20);
const fosterName = "Household".repeat(10);

async function board(t, role = "foster", mode = "") {
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH, channel: process.env.BROWSER_CHANNEL,
	});
	t.after(() => browser.close());
	const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 700 } });
	page.setDefaultTimeout(6000);
	page.on("pageerror", error => t.diagnostic(error.message));
	const user = role === "foster" ? "home" : "lead";
	await page.addInitScript(id => localStorage.setItem("sb-pilot-auth-token", JSON.stringify({
		user: { id }, access_token: "fixture", refresh_token: "fixture",
		expires_at: Math.floor(Date.now() / 1000) + 3600,
	})), user);
	const created_at = "2026-01-01T00:00:00Z";
	const solo = { organization_id: "one", id: "a", name: animalName, status: "in_shelter", created_at,
		foster_visibility: "foster_pending", photos: [], group_id: null, priority: true };
	const member = { ...solo, name: "Pea", id: "b", group_id: "pair" };
	const group = { organization_id: "one", id: "pair", name: longName, animal_ids: ["b"], group_photos: [], created_at };
	const request = { id: "r1", animal_id: "a", group_id: null, animals: solo,
		profiles: { id: "home", full_name: fosterName }, foster_profile_id: "home", organization_id: "one",
		status: "pending", created_at };
	const pair = { ...request, id: "r2", animal_id: null, animals: null, group_id: "pair", animal_groups: group };
	const state = { solo, member, group, mode, writes: [], checks: [], rows: [request, pair] };
	if (mode === "multiple") state.rows.push({ ...pair, id: "r3", foster_profile_id: "neighbor" });
	await page.route("**/*", async route => {
		const req = route.request();
		const url = new URL(req.url());
		if (url.origin === origin) {
			const file = req.isNavigationRequest() ? "index.html" : url.pathname.slice(1);
			return route.fulfill({ path: path.join(__dirname, "../dist", file) }).catch(() => route.abort());
		}
		if (url.origin !== "https://pilot.invalid") return route.abort();
		const reply = (json, status = 200) => route.fulfill({ json, status });
		const target = url.pathname.split("/").pop();
		const params = url.searchParams;
		if (req.method() === "POST") {
			const data = req.postDataJSON();
			state.writes.push({ target, data });
			if (target !== "cancel_foster_request") return reply({}, 400);
			if (state.mode === "rejected") return reply({ code: "P0001", message: "Request is no longer pending." }, 400);
			pair.status = "cancelled";
			member.foster_visibility = "available_now";
			if (state.mode === "wrong-receipt") pair.foster_profile_id = "another";
			if (state.mode === "lost" || state.mode === "wrong-receipt") return route.abort("failed");
			return route.fulfill({ status: 204 });
		}
		if (target === "profiles") return reply({ id: user, organization_id: "one", role });
		if (target === "animals") return reply(params.get("id") === "eq.a" ? solo : [solo, member]);
		if (target === "animal_groups") return reply([group]);
		if (target === "foster_requests") {
			state.checks.push(Object.fromEntries(params));
			if (state.mode === "unavailable") return reply({}, 400);
			if (params.get("id")) return reply(state.rows.filter(row => "eq." + row.id === params.get("id")));
			return reply(state.rows.filter(row => row.status === "pending"));
		}
		return reply([]);
	});
	const button = name => page.getByRole("button", { name, exact: true });
	const visit = route => page.goto(origin + route);
	return { page, state, button, visit };
}

async function checkCards(page) {
	for (const width of [320, 390, 768, 1280]) {
		await page.setViewportSize({ width, height: 660 });
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
		for (const title of [longName, animalName]) {
			const heading = page.getByRole("heading", { name: title });
			const box = await heading.boundingBox();
			assert.ok(box.height > 0 && box.height <= 60);
		}
		assert.equal(await page.locator("a button, a a").count(), 0);
	}
	await page.setViewportSize({ width: 320, height: 568 });
}

test("populated board supports long names, keyboard filters and Escape", async t => {
	const { page, visit, button } = await board(t);
	await visit("/fosters-needed");
	await button("Cancel request for " + longName).waitFor();
	await checkCards(page);
	const filters = page.getByRole("button", { name: /^Filters/ });
	await filters.press("Enter");
	const only = page.getByRole("switch", { name: /Groups Only/ });
	await only.press("Space");
	await page.waitForURL(url => url.searchParams.get("type") === "groups");
	await page.getByRole("heading", { name: animalName }).waitFor({ state: "hidden" });
	await page.getByRole("combobox", { name: "All Availability" }).selectOption("foster_pending");
	await page.keyboard.press("Escape");
	assert.equal(await filters.getAttribute("aria-expanded"), "false");
	assert.ok(await filters.evaluate(el => document.activeElement === el));
	await filters.press("Enter");
	await button("Clear All Filters").click();
	await page.getByRole("heading", { name: animalName }).waitFor();
});

test("failed status reads offer retry and never leave an old cancellation active", async t => {
	const { page, state, visit, button } = await board(t);
	await visit("/fosters-needed");
	const cancel = button("Cancel request for " + longName);
	await cancel.waitFor();
	state.mode = "unavailable";
	await button("Refresh fosters needed").click();
	await page.getByText(/pending requests could not be verified/).waitFor();
	assert.equal(await cancel.count(), 0);
	state.mode = "";
	await button("Retry request status").click();
	await cancel.waitFor();
	assert.equal(state.checks.at(-1).foster_profile_id, "eq.home");
	assert.equal(state.checks.at(-1).organization_id, "eq.one");
	assert.deepEqual(state.writes, []);
});

for (const mode of ["lost", "rejected", "wrong-receipt"]) {
	test("group cancellation with " + mode + " reply checks only the original request", async t => {
		const { page, visit, button, state } = await board(t, "foster", mode);
		await visit("/fosters-needed");
		await page.setViewportSize({ width: 320, height: 500 });
		const cancel = button("Cancel request for " + longName);
		await cancel.click();
		const dialog = page.getByRole("dialog", { name: "Cancel Request" });
		await dialog.waitFor();
		const note = dialog.getByRole("textbox");
		await note.fill(" Plans changed ");
		assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
		await dialog.getByRole("button", { name: "Cancel Request", exact: true }).click();
		if (mode === "lost") {
			await dialog.waitFor({ state: "hidden" });
			await cancel.waitFor({ state: "hidden" });
			await button("Cancel request for " + animalName).waitFor();
		} else {
			await dialog.getByRole("alert").waitFor();
			assert.equal(await note.inputValue(), " Plans changed ");
			await page.keyboard.press("Escape");
			await dialog.waitFor({ state: "hidden" });
		}
		const read = state.checks.find(check => check.id === "eq.r2");
		assert.equal(read.foster_profile_id, "eq.home");
		assert.equal(read.organization_id, "eq.one");
		assert.deepEqual(state.writes, [{ target: "cancel_foster_request",
			data: { p_organization_id: "one", p_request_id: "r2", p_message: "Plans changed" } }]);
	});
}

test("coordinator can open a requester separately and filter without a false empty queue", async t => {
	const { page, visit } = await board(t, "coordinator", "multiple");
	await visit("/foster-requests");
	await page.getByText("2 requests", { exact: true }).waitFor();
	await checkCards(page);
	assert.equal(await page.getByRole("link", { name: "Requested by " + fosterName }).getAttribute("href"), "/fosters/home");
	await page.getByText("3 pending requests", { exact: true }).waitFor();
	const input = page.getByRole("searchbox", { name: "Search requests" });
	await input.fill("not-a-match");
	await input.press("Enter");
	await page.getByText(/No pending requests match/).waitFor();
	assert.equal(await page.getByText("No pending foster requests.").count(), 0);
});

test("a long group name keeps cancellation controls reachable after an offline decision", async t => {
	const { page, visit, button, state } = await board(t);
	await visit("/fosters-needed");
	await button("Cancel request for " + longName).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("textbox").fill("Private draft");
	await page.context().setOffline(true);
	await dialog.getByText(/Reconnect/).waitFor();
	state.rows[1].status = "approved";
	await page.context().setOffline(false);
	await dialog.getByText(/no longer pending/).waitFor();
	for (const width of [320,390,768,1280]) {
		await page.setViewportSize({ width, height: 380 });
		for (const control of [button("Close"), dialog.getByRole("link", { name: "View Home" }), button("Cancel Request")]) {
			const box = await control.boundingBox();
			assert.ok(box.y >= 0 && box.height >= 44 && box.y + box.height <= 380);
			assert.ok(box.x >= 0 && box.x + box.width <= width);
		}
	}
	assert.ok(await button("Cancel Request").isDisabled());
	await dialog.getByRole("link", { name: "View Home" }).click();
	await page.waitForURL("**/dashboard");
	assert.deepEqual(state.writes, []);
});

test("a replacement request cannot inherit an open cancellation draft", async t => {
	const { page, visit, button, state } = await board(t);
	await page.clock.install();
	await visit("/fosters-needed");
	const cancel = button("Cancel request for " + longName);
	await cancel.click();
	const dialog = page.getByRole("dialog");
	const input = dialog.getByRole("textbox");
	await input.fill("Draft for the first request");
	state.rows[1] = { ...state.rows[1], id: "replacement" };
	await page.clock.fastForward(31_000);
	await dialog.getByText(/no longer pending/).waitFor();
	assert.ok(await dialog.getByRole("button", { name: "Cancel Request", exact: true }).isDisabled());
	assert.equal(await input.inputValue(), "Draft for the first request");
	await page.keyboard.press("Escape");
	await cancel.click();
	assert.equal(await input.inputValue(), "");
	assert.ok(await dialog.getByRole("button", { name: "Cancel Request", exact: true }).isEnabled());
	assert.deepEqual(state.writes, []);
});

test("a partial group stays off the board without hiding unrelated animals or leaking a member", async t => {
	const { page, visit, button, state } = await board(t);
	state.member.group_id = null;
	await visit("/fosters-needed");
	const refresh = button("Refresh availability");
	await refresh.waitFor();
	await button("Cancel request for " + animalName).waitFor();
	assert.equal(await page.getByRole("heading", { name: "Pea" }).count(), 0);
	assert.equal(await page.getByRole("heading", { name: longName }).count(), 0);
	state.member.group_id = "pair";
	await refresh.click();
	await button("Cancel request for " + longName).waitFor();
	assert.equal(await refresh.count(), 0);
});

test("wrong organization or household responses hide cached cards or cancellation controls until verified", async t => {
	const { page, visit, button, state } = await board(t);
	await visit("/fosters-needed");
	const cancel = button("Cancel request for " + longName);
	await cancel.waitFor();
	state.group.organization_id = "two";
	await button("Refresh fosters needed").click();
	await page.getByText(/Could not verify availability/).waitFor();
	assert.equal(await page.getByRole("heading", { name: longName }).count(), 0);
	state.group.organization_id = "one";
	state.rows[1].foster_profile_id = "neighbor";
	await button("Try Again").click();
	await button("Retry request status").waitFor();
	assert.equal(await cancel.count(), 0);
	state.rows[1].foster_profile_id = "home";
	await button("Retry request status").click();
	await cancel.waitFor();
	assert.deepEqual(state.writes, []);
});
