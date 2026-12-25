// Two isolated browser sessions sharing only synthetic API responses.
// The real SQL transaction and lock ordering are tested separately.
const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const origin = "https://app.invalid";

async function setup(t, grouped, mode = "") {
	const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, channel: process.env.BROWSER_CHANNEL });
	t.after(() => browser.close());
	const created_at = "2026-01-01T00:00:00Z";
	const foster = { id: "home", organization_id: "one", role: "foster", full_name: "Household".repeat(8) };
	const lead = { ...foster, id: "lead", role: "coordinator", full_name: "Demo Lead" };
	const group = { organization_id: "one", id: "pair", name: "Kittens", animal_ids: ["a","b"], group_photos: [], created_at };
	const bean = { organization_id: "one", id: "a", name: "Bean", group_id: grouped ? group.id : null, photos: [],
		status: "in_shelter", foster_visibility: "foster_pending", created_at };
	const animals = grouped ? [bean, { ...bean, id: "b", name: "Pea" }] : [bean];
	const request = { id: "r", status: "pending", organization_id: "one", foster_profile_id: "home",
		profiles: foster, message: "Ready on Friday", animal_id: grouped ? null : bean.id, group_id: bean.group_id,
		animals: grouped ? null : bean, animal_groups: grouped ? group : null, created_at };
	const chat = { id: "thread", organization_id: "one", type: "foster_chat", foster_profile_id: "home", profiles: foster };
	const state = { mode, request, writes: [], messages: [], checks: [], polls: 0 };
	async function session(profile) {
		const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 600 } });
		page.setDefaultTimeout(5500);
		page.on("pageerror", e => t.diagnostic(e.message));
		await page.clock.install();
		await page.routeWebSocket(/.*/, () => {});
		await page.addInitScript(id => localStorage.setItem("sb-pilot-auth-token", JSON.stringify({
			user: { id }, access_token: "fixture", refresh_token: "fixture", expires_at: Math.floor(Date.now()/1000)+3600,
		})), profile.id);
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
			const q = url.searchParams;
			if (req.method() !== "GET" && req.method() !== "HEAD") {
				const data = req.postDataJSON();
				state.writes.push({ target, data });
				if (target !== "review_placement_request") return reply({}, 400);
				if (state.mode === "cancelled") {
					request.status = "cancelled";
					return reply({ code: "P0001", message: "Request is no longer pending." }, 400);
				}
				Object.assign(request, { status: data.p_approve ? "approved" : "denied",
					resolved_by: state.mode === "other" ? "other" : profile.id, coordinator_message: data.p_message });
				for (const animal of animals) {
					animal.foster_visibility = data.p_approve ? "not_visible" : "available_now";
					if (data.p_approve) Object.assign(animal, { current_foster_id: "home", status: "in_foster" });
				}
				if (grouped && data.p_approve) group.current_foster_id = "home";
				state.messages.push({ id: "notice", sender_id: "lead", conversation_id: "thread", profiles: lead,
					content: data.p_approve ? data.p_message : "Unable to assign. " + data.p_message, created_at,
					message_links: [{ id: "link", animal_id: request.animal_id, group_id: request.group_id,
						animals: request.animals, animal_groups: request.animal_groups }] });
				if (["lost", "other", "note", "automatic"].includes(state.mode)) return route.abort("failed");
				return reply({ request });
			}
			switch (target) {
				case "profiles": return reply(q.has("id") ? (q.get("id")==="eq.home" ? foster : lead) : [foster]);
				case "animals":
				case "animal_groups": {
					const rows = target === "animals" ? animals : grouped ? [group] : [];
					if (q.get("id")?.startsWith("eq.")) return reply(rows.find(row => "eq."+row.id===q.get("id")));
					if (q.get("current_foster_id")?.startsWith("eq.")) return reply(rows.filter(row => "eq."+row.current_foster_id===q.get("current_foster_id")));
					return reply(rows);
				}
				case "foster_requests":
					if (state.mode === "offline") return reply({}, 400);
					if (q.has("id")) {
						state.checks.push(Object.fromEntries(q));
						if (state.mode === "automatic") return reply([{ ...request, automatic_resolution: true }]);
						if (state.mode === "note") return reply([{ ...request, coordinator_message: "Other note" }]);
						return reply([request]);
					}
					return reply(request.status === "pending" ? [request] : []);
				case "conversations":
					if (q.has("messages.limit")) {
						if (profile.id === "home") state.polls++;
						return reply([{ id: chat.id, messages: state.messages.filter(m => m.sender_id !== profile.id) }]);
					}
					return reply(q.has("id") || q.has("foster_profile_id") ? chat : [chat]);
				case "messages": return reply(state.messages);
				default: return reply([]);
			}
		});
		return page;
	}
	return { state, lead: await session(lead), foster: () => session(foster) };
}

const button = (page, name) => page.getByRole("button", { name, exact: true });
const heading = (page, name) => page.getByRole("heading", { name, exact: true });

for (const approve of [true, false]) {
	test((approve ? "approve group" : "deny animal") + " after lost response updates both dashboards and one unread chat", async t => {
		const { lead, foster, state } = await setup(t, approve, "lost");
		const home = await foster();
		await Promise.all([lead.goto(origin + "/dashboard"), home.goto(origin + "/dashboard")]);
		await heading(home, "Pending Requests").waitFor();
		await heading(lead, "Pending Foster Requests").waitFor();
		await heading(home, approve ? "Kittens" : "Bean").first().waitFor();
		await home.waitForFunction(() => document.querySelector('button[aria-label="Chat"]'));
		assert.ok(state.polls > 0);
		for (const page of [home, lead]) {
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		}
		await lead.getByRole("link", { name: "View All", exact: true }).first().click();
		const name = approve ? "Kittens" : "Bean";
		await heading(lead, name).click();
		await lead.getByText("Ready on Friday").waitFor();
		assert.ok(await lead.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		await button(lead, approve ? "Accept" : "Deny").press("Enter");
		const dialog = lead.getByRole("dialog");
		if (approve) await dialog.getByText(/Entire group.*2 animals/).waitFor();
		assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
		await dialog.getByRole("textbox").fill("  Friday update  ");
		await button(dialog, approve ? "Approve Request" : "Deny Request").click();
		await lead.getByText(approve ? /Request approved/ : /Request denied/).waitFor();
		assert.equal(state.checks.length, 1);
		assert.equal(state.checks[0].id, "eq.r");
		assert.equal(state.checks[0].organization_id, "eq.one");
		assert.equal(state.checks[0].foster_profile_id, "eq.home");
		await lead.goBack();
		await lead.getByText(/No pending foster requests/).waitFor();
		await button(lead, "Home").click();
		await lead.waitForURL(origin + "/dashboard");
		await heading(lead, "Pending Foster Requests").waitFor({ state: "detached" });
		await home.clock.fastForward(31_000);
		const badge = button(home, "Chat, 1 unread conversation");
		await badge.waitFor();
		await heading(home, "Pending Requests").waitFor({ state: "detached" });
		if (approve) {
			await heading(home, "Currently Fostering").waitFor();
			await heading(home, name).waitFor();
		} else assert.equal(await heading(home, "Currently Fostering").count(), 0);
		await badge.click();
		await home.waitForURL(origin + "/chat/thread");
		await home.getByText(/Friday update/).waitFor();
		await home.locator('a[href="' + (approve ? "/groups/pair" : "/animals/a/bean") + '"]').first().waitFor();
		await home.waitForFunction(() => localStorage.getItem("fosty:read:one:home:thread")==="notice");
		await button(home, "Chat").waitFor();
		assert.deepEqual(state.writes, [{ target: "review_placement_request", data: {
			p_organization_id: "one", p_request_id: "r", p_coordinator_id: "lead",
			p_approve: approve, p_message: "Friday update",
		} }]);
	});
}

for (const mode of ["other", "note", "cancelled", "automatic"]) {
	test("a competing decision keeps the draft without replaying it: " + mode, async t => {
		const { lead, state } = await setup(t, false, mode);
		await lead.goto(origin + "/animals/a");
		await button(lead, "Accept").click();
		const dialog = lead.getByRole("dialog");
		const draft = mode === "automatic" ? "" : "Draft";
		await dialog.getByRole("textbox").fill(draft);
		await button(dialog, "Approve Request").click();
		await dialog.getByText(mode === "cancelled" ? /foster cancelled/ : /different decision/).waitFor();
		assert.equal(await dialog.getByRole("textbox").inputValue(), draft);
		assert.ok(await button(dialog, "Approve Request").isDisabled());
		await lead.keyboard.press("Escape");
		await dialog.waitFor({ state: "hidden" });
		assert.equal(await button(lead, "Accept").count(), 0);
		assert.equal(state.writes.length, 1);
	});
}

test("failed request lookup recovers to a group review link, never a solo decision", async t => {
	const { lead, state } = await setup(t, true, "offline");
	await lead.goto(origin + "/animals/a");
	await button(lead, "Retry pending requests").waitFor();
	state.mode = "";
	await button(lead, "Retry pending requests").click();
	const link = lead.getByRole("link", { name: /Review pending requests for the entire group/ });
	await link.waitFor();
	assert.equal(await button(lead, "Accept").count(), 0);
	await link.click();
	await button(lead, "Accept").waitFor();
	assert.equal(state.writes.length, 0);
});


test("dashboard request errors recover and successful review needs no follow-up send or receipt", async t => {
	const { lead, state } = await setup(t, false, "offline");
	await lead.goto(origin + "/dashboard");
	await button(lead, "Retry pending requests").waitFor();
	state.mode = "";
	await button(lead, "Retry pending requests").click();
	await lead.getByRole("link", { name: "View", exact: true }).click();
	await button(lead, "Deny").click();
	await button(lead, "Deny Request").click();
	await lead.getByText(/Request denied/).waitFor();
	assert.equal(state.checks.length, 0);
	assert.equal(state.writes.length, 1);
	assert.equal(state.writes[0].data.p_message, null);
});

test("long household names keep both group decision actions in reach on short screens", async t => {
	const { lead, state } = await setup(t, true);
	await lead.goto(origin + "/groups/pair");
	for (const [choice, action] of [["Accept", "Approve Request"], ["Deny", "Deny Request"]]) {
		await button(lead, choice).click();
		const dialog = lead.getByRole("dialog", { name: action });
		const note = dialog.getByRole("textbox");
		await note.fill("Friday at the front desk.");
		for (const width of [320, 390, 768, 1280]) {
			await lead.setViewportSize({ width, height: 420 });
			await lead.evaluate(() => document.fonts.ready);
			assert.equal(await note.inputValue(), "Friday at the front desk.");
			assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
			for (const name of ["Cancel", action]) {
				const box = await button(dialog, name).boundingBox();
				assert.ok(box.height >= 44 && box.y >= 0 && box.y + box.height <= 420, name);
				assert.ok(box.x >= 0 && box.x + box.width <= width, name);
			}
		}
		await lead.keyboard.press("Escape");
		await dialog.waitFor({ state: "hidden" });
	}
	assert.deepEqual(state.writes, []);
});
