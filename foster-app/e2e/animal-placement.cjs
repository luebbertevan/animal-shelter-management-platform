// Run against a production build with VITE_SUPABASE_URL=https://pilot.invalid.
const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

async function openAnimal(t, role, pending = false) {
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH, channel: process.env.BROWSER_CHANNEL,
	});
	t.after(() => browser.close());
	const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 390, height: 700 } });
	page.setDefaultTimeout(8000);
	page.on("pageerror", e => t.diagnostic(e.message));
	const user = role === "foster" ? "home" : "lead";
	await page.addInitScript(id => localStorage.setItem("sb-pilot-auth-token", JSON.stringify({
		user: { id }, access_token: "fixture", refresh_token: "fixture",
		expires_at: Math.floor(Date.now() / 1000) + 3600,
	})), user);
	const writes = [];
	const initial = "2026-01-01T00:00:00Z";
	const animal = { id: "solo", name: "Bean", group_id: null, status: "in_shelter",
		current_foster_id: null, updated_at: initial, created_at: initial,
		foster_visibility: pending ? "foster_pending" : "available_now" };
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
		const target = url.pathname.split("/").pop();
		if (!["GET", "HEAD"].includes(req.method())) {
			const data = req.postDataJSON();
			writes.push({ target, data });
			if (target === "change_animal_placement") {
				Object.assign(animal, { current_foster_id: data.p_foster_id,
					status: data.p_status, foster_visibility: data.p_visibility,
					updated_at: "2026-01-02T00:00:00Z" });
			} else if (target === "review_placement_request" && data.p_approve) {
				return reply({ code: "P0001", message: "Placement changed. Review the current placement." }, 400);
			} else if (["submit_placement_request", "cancel_foster_request", "review_placement_request"].includes(target)) {
				pending = target === "submit_placement_request";
				animal.foster_visibility = pending ? "foster_pending" : "available_now";
			} else return reply({}, 400);
			return reply(request);
		}
		if (target === "profiles") {
			const id = url.searchParams.get("id");
			if (id === "eq." + user) return reply({ organization_id: "rescue", role });
			return reply(id === "eq.home" ? foster : [foster]);
		}
		if (target === "animals") return reply(animal);
		if (target === "foster_requests") return reply(pending ? [request] : []);
		return reply([]);
	});
	await page.goto("https://app.invalid/animals/solo");
	return { page, writes, button: name => page.getByRole("button", { name, exact: true }) };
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
		{ target: "submit_placement_request", data: { p_foster_id: "home", p_organization_id: "rescue",
			p_animal_id: "solo", p_group_id: null, p_message: "Available" } },
		{ target: "cancel_foster_request", data: { p_request_id: "request",
			p_organization_id: "rescue", p_message: "Plans changed" } },
	]);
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
