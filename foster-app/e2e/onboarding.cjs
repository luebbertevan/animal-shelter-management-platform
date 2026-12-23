// Production bundle with synthetic Auth and PostgREST. No Supabase connection.
const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const origin = "https://app.invalid";
const sessionKey = "sb-pilot-auth-token";

async function fixture(t, width = 390) {
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH, channel: process.env.BROWSER_CHANNEL,
	});
	t.after(() => browser.close());
	const context = await browser.newContext({ serviceWorkers: "block", viewport: { width, height: 700 } });
	context.setDefaultTimeout(10000);
	const state = { saves: [], reads: [], logouts: [], profiles: {
		lead: { role: "coordinator", organization_id: "one", organizations: { name: "First Rescue" } },
		home: { role: "foster", organization_id: "two", organizations: { name: "Second Rescue" } },
	} };
	await context.route("**/*", async route => {
		const req = route.request();
		const url = new URL(req.url());
		if (url.origin === origin) {
			const file = req.isNavigationRequest() ? "index.html" : url.pathname.slice(1);
			return route.fulfill({ path: path.join(__dirname, "../dist", file) }).catch(() => route.abort());
		}
		if (url.origin !== "https://pilot.invalid") return route.abort();
		const reply = (json, status = 200) => route.fulfill({ json, status });
		switch (url.pathname) {
			case "/auth/v1/user":
				return reply({ id: "home", email: "home@example.invalid" });
			case "/auth/v1/signup": {
				const { email, data } = req.postDataJSON();
				state.confirmationTarget = url.searchParams.get("redirect_to");
				state.registration = { email, data };
				return reply({ id: "home", email, identities: [] });
			}
			case "/auth/v1/token": {
				const { email } = req.postDataJSON();
				const id = email.split("@")[0];
				return reply({ access_token: "fixture-" + id, token_type: "bearer",
					refresh_token: "fixture", expires_in: 3600, user: { id, email } });
			}
			case "/auth/v1/logout":
				state.logouts.push(url.searchParams.get("scope"));
				if (state.failLogout) return reply({ message: "Unavailable" }, 500);
				return route.fulfill({ status: 204 });
		}
		if (url.pathname === "/rest/v1/rpc/save_foster_phone") {
			const payload = req.postDataJSON();
			state.saves.push(payload);
			if (state.failSave) return reply({ code: "P0001", message: "Rejected" }, 400);
			const home = state.profiles.home;
			if (payload.p_previous !== home.phone_number && payload.p_phone !== home.phone_number) {
				return reply({ code: "PT409", message: "Changed" }, 409);
			}
			home.phone_number = payload.p_phone;
			if (state.loseSave) return reply({ message: "Unknown" }, 400);
			return reply(payload.p_id);
		}
		state.reads.push(url);
		if (state.placements && url.searchParams.has("current_foster_id")) {
			const target = url.pathname.split("/").pop();
			const { animals, groups, fail } = state.placements;
			if (target === "animals") return reply(animals);
			if (target === "animal_groups") return fail ? reply({}, 400) : reply(groups);
		}
		if (url.pathname === "/rest/v1/profiles") {
			if (url.searchParams.get("select")?.includes("organizations(")) return reply({ code: "PGRST201" }, 300);
			if (state.failRead && url.searchParams.get("select") === "id,organization_id,role,phone_number") return reply({}, 400);
			if (req.method() === "HEAD") return route.fulfill({ status: 200, headers: { "content-range": "0-0/1" } });
			if (!url.searchParams.has("id")) return reply([state.profiles.home]);
		}
		if (url.pathname === "/rest/v1/profiles" && url.searchParams.get("id")?.startsWith("eq.")) {
			return reply(state.profiles[url.searchParams.get("id").slice(3)] ?? null);
		}
		return reply([]);
	});
	const page = await context.newPage();
	return { context, page, state };
}

async function login(page, id) {
	await page.goto(origin + "/login");
	await page.getByLabel("Email").fill(id + "@example.invalid");
	await page.getByLabel("Password").fill("fixture-only");
	await page.getByRole("button", { name: "Log in" }).click();
	await page.waitForURL("**/dashboard");
}

test("320px signup sends only a name, handles confirmation and supports keyboard submission", async t => {
	const { page, state } = await fixture(t, 320);
	await page.goto(origin + "/signup");
	await page.getByLabel("Name").fill("   ");
	await page.getByLabel("Email").fill("home@example.invalid");
	await page.getByLabel("Password", { exact: true }).fill("fixture-only");
	await page.getByLabel("Confirm Password").fill("fixture-only");
	await page.keyboard.press("Enter");
	await page.getByText("Enter your name.").waitFor();
	assert.equal(state.registration, undefined);
	assert.equal(await page.getByRole("switch").count(), 0);
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await page.getByLabel("Name").fill(" Demo Home ");
	await page.keyboard.press("Enter");
	await page.getByRole("heading", { name: "Check your email" }).waitFor();
	assert.equal(state.confirmationTarget, origin + "/");
	assert.deepEqual(state.registration, { email: "home@example.invalid", data: { full_name: "Demo Home" } });
	assert.equal(state.reads.length, 0);
	await page.getByRole("link", { name: "Log in" }).click();
	await page.waitForURL("**/login");
});

test("confirmation waits for the browser Auth lock before navigating", async t => {
	const { page, context, state } = await fixture(t, 320);
	await page.goto(origin + "/login");
	await page.evaluate(key => new Promise(resolve => {
		navigator.locks.request("lock:" + key, () => new Promise(release => {
			window.releaseAuth = release;
			resolve();
		}));
	}), sessionKey);
	const inbox = await context.newPage();
	await inbox.goto(origin + "/#access_token=fixture&refresh_token=fixture&token_type=bearer&expires_in=3600&type=signup");
	await inbox.locator("#root > *").first().waitFor();
	assert.equal(state.reads.length, 0);
	await page.evaluate(() => window.releaseAuth());
	await inbox.getByText("Second Rescue", { exact: true }).first().waitFor();
	assert.ok(inbox.url() === origin + "/dashboard");
});

test("a spent link cannot sign out a confirmed foster in another tab", async t => {
	const { page, context } = await fixture(t, 320);
	await login(page, "home");
	await page.getByText("Second Rescue", { exact: true }).first().waitFor();
	const replay = await context.newPage();
	await replay.goto(origin + "/#error=access_denied&error_code=otp_expired&error_description=fixture");
	await replay.getByRole("alert").getByText("This link is no longer valid.").waitFor();
	await page.reload();
	await page.getByText("Second Rescue", { exact: true }).first().waitFor();
	assert.ok(replay.url() === origin + "/login");
});

test("used email links give a safe way back to login without reflecting Auth details", async t => {
	const { page, state } = await fixture(t, 320);
	for (const separator of ["#", "?"]) {
		await page.goto(origin + "/" + separator + "error=access_denied&error_code=otp_expired&error_description=private-marker");
		await page.getByRole("alert").getByText("This link is no longer valid.").waitFor();
		assert.equal(page.url(), origin + "/login");
		assert.doesNotMatch(await page.locator("body").innerText(), /private-marker/);
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		assert.equal(state.reads.length, 0);
		await page.goto(origin + "/login");
	}
	await login(page, "home");
	await page.getByText("Second Rescue", { exact: true }).first().waitFor();
});

test("pending signup follows only the matching sign-in in a second tab", async t => {
	const { page, context } = await fixture(t, 320);
	await page.goto(origin + "/signup");
	await page.getByLabel("Name").fill("Home");
	await page.getByLabel("Email").fill("Home@example.invalid");
	await page.getByLabel("Password", { exact: true }).fill("fixture-only");
	await page.getByLabel("Confirm Password").fill("fixture-only");
	await page.keyboard.press("Enter");
	await page.getByText("No email yet?").waitFor();
	const second = await context.newPage();
	await login(second, "lead");
	await second.getByText("First Rescue", { exact: true }).first().waitFor();
	assert.equal(page.url(), origin + "/signup");
	await login(second, "home");
	await page.waitForURL("**/dashboard");
	await page.getByText("Second Rescue", { exact: true }).first().waitFor();
});

test("foster cannot open coordinator pages via direct URLs", async t => {
	const { page } = await fixture(t);
	await login(page, "home");
	await page.getByText("Second Rescue", { exact: true }).first().waitFor();
	for (const route of ["animals", "animals/new", "animals/bulk-add", "animals/solo/edit",
		"groups", "groups/new", "groups/demo/edit", "chats", "fosters", "fosters/neighbor", "foster-requests"]) {
		await page.goto(origin + "/" + route);
		await page.waitForURL("**/fosters-needed");
	}
});

test("switching accounts in another tab replaces the protected view and logout closes both tabs", async t => {
	const { page, context, state } = await fixture(t, 1280);
	await login(page, "lead");
	await page.getByText("First Rescue", { exact: true }).first().waitFor();
	const second = await context.newPage();
	await login(second, "home");
	for (const tab of [page, second]) {
		await tab.getByText("Second Rescue", { exact: true }).first().waitFor();
		assert.doesNotMatch(await tab.locator("body").innerText(), /First Rescue|lead@example/);
	}
	await second.getByRole("button", { name: "Log out" }).click();
	await Promise.all([page.waitForURL("**/login"), second.waitForURL("**/login")]);
	assert.deepEqual(state.logouts, ["local"]);
	assert.equal(await page.evaluate(key => localStorage.getItem(key), sessionKey), null);
	await page.goto(origin + "/dashboard");
	await page.waitForURL("**/login");
});

test("missing, malformed and unscoped profiles fail closed and can recover", async t => {
	const { page, state } = await fixture(t, 768);
	const valid = state.profiles.lead;
	for (const profile of [null, { ...valid, role: "unknown" }, { ...valid, organization_id: "" }]) {
		state.profiles.lead = profile;
		await login(page, "lead");
		await page.getByRole("alert").waitFor();
		assert.equal(await page.getByRole("navigation").count(), 0);
		assert.ok(state.reads.every(url => url.pathname === "/rest/v1/profiles"));
	}
	state.profiles.lead = valid;
	await page.getByRole("button", { name: "Try again" }).click();
	await page.getByText("First Rescue", { exact: true }).first().waitFor();
});

for (const offline of [true, false]) {
	test((offline ? "offline profile gate" : "failed server signout") + " clears only the active project locally", async t => {
		const { page, context, state } = await fixture(t);
		await login(page, "lead");
		await page.getByText("First Rescue", { exact: true }).first().waitFor();
		const second = await context.newPage();
		await second.goto(origin + "/dashboard");
		await second.getByText("First Rescue", { exact: true }).first().waitFor();
		await page.evaluate(() => localStorage.setItem("unrelated", "preserve"));
		if (offline) {
			// Serve the shell from the fixture with the browser offline signal set.
			await page.route("https://pilot.invalid/**", route => route.abort("internetdisconnected"));
			await page.addInitScript(() => Object.defineProperty(navigator, "onLine", { value: false }));
			await page.reload();
			await page.getByRole("alert").waitFor();
		} else {
			state.failLogout = true;
		}
		await page.getByRole("button", { name: "Log out" }).click();
		await page.getByText(/Signed out on this browser/).waitFor();
		await second.waitForURL("**/login");
		assert.deepEqual(state.logouts, offline ? [] : ["local"]);
		assert.equal(await page.evaluate(key => localStorage.getItem(key), sessionKey), null);
		assert.equal(await page.evaluate(() => localStorage.getItem("unrelated")), "preserve");
		await page.goto(origin + "/animals/new");
		await page.waitForURL("**/login");
	});
}

async function contact(t, initial = null) {
	const { context, page, state } = await fixture(t, 320);
	Object.assign(state.profiles.home, { id: "home", full_name: "Demo Home", phone_number: initial });
	await login(page, "home");
	const button = name => page.getByRole("button", { name, exact: true });
	const toggle = button("My phone number");
	await toggle.waitFor();
	const input = page.getByLabel("Phone number (optional)");
	return { context, page, state, button, toggle, input, save: button("Save number") };
}

test("optional phone works by keyboard, stays scoped and clears with a blank save", async t => {
	const { page, state, input, toggle, save } = await contact(t);
	await toggle.press("Enter");
	await input.waitFor();
	const read = state.reads.find(url => url.searchParams.get("select") === "id,organization_id,role,phone_number");
	assert.equal(read.searchParams.get("id"), "eq.home");
	assert.equal(read.searchParams.get("organization_id"), "eq.two");
	assert.equal(read.searchParams.get("role"), "eq.foster");
	for (const width of [320, 390, 768, 1280]) {
		await page.setViewportSize({ width, height: 640 });
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
		assert.ok((await save.boundingBox()).height >= 44);
	}
	await page.setViewportSize({ width: 320, height: 560 });
	await input.fill("555");
	await input.press("Enter");
	await page.getByText(/Use 7 to 15 digits/).waitFor();
	assert.deepEqual(state.saves, []);
	await input.fill(" (303) 555-0100 ");
	await input.press("Enter");
	await page.getByText("Phone number saved.").waitFor();
	assert.deepEqual(state.saves, [{ p_id: "home", p_org: "two", p_previous: null, p_phone: "(303) 555-0100" }]);
	await page.reload();
	await toggle.click();
	assert.equal(await input.inputValue(), "(303) 555-0100");
	await input.fill("   ");
	await save.click();
	await page.getByText("Phone number removed.").waitFor();
	assert.equal(state.saves[1].p_phone, null);
	assert.equal(state.profiles.home.phone_number, null);
});

test("phone read and save failures preserve drafts and a lost reply needs no replay", async t => {
	const { page, input, state, button, toggle, save } = await contact(t, "3035550101");
	state.failRead = true;
	await toggle.click();
	await page.getByText(/Could not load your number/).waitFor();
	assert.equal(await input.count(), 0);
	state.failRead = false;
	await button("Try again").click();
	await input.fill("3035550102");
	state.failSave = true;
	await save.click();
	await page.getByText(/Could not confirm the save/).waitFor();
	assert.equal(await input.inputValue(), "3035550102");
	assert.equal(state.profiles.home.phone_number, "3035550101");
	state.failSave = false;
	state.loseSave = true;
	await save.click();
	await page.getByText("Phone number saved.").waitFor();
	assert.equal(state.profiles.home.phone_number, "3035550102");
	assert.deepEqual(state.saves, Array(2).fill(state.saves[0]));
});

test("a stale draft waits for explicit reload, and cancel never writes", async t => {
	const { page, state, input, toggle, save, button } = await contact(t);
	await toggle.click();
	await input.fill("3035550103");
	state.profiles.home.phone_number = "3035550104";
	await save.click();
	await page.getByText(/Your number changed elsewhere/).waitFor();
	assert.equal(await input.inputValue(), "3035550103");
	assert.equal(await input.isEditable(), false);
	await button("Reload number").click();
	await page.waitForFunction(() => document.querySelector('input[type="tel"]')?.value === "3035550104");
	await input.fill("3035550105");
	await button("Cancel").click();
	assert.equal(state.saves.length, 1);
	assert.equal(state.profiles.home.phone_number, "3035550104");
});

test("switching accounts discards the draft and coordinator contact views are read only", async t => {
	const { page, context, state, input, toggle } = await contact(t, "3035550106");
	await toggle.click();
	await input.fill("3035550107");
	state.profiles.lead.organization_id = state.profiles.home.organization_id;
	state.profiles.home.full_name = "LongName".repeat(10);
	state.profiles.home.email = "contact".repeat(8) + "@example.invalid";
	const other = await context.newPage();
	await login(other, "lead");
	await page.getByText("First Rescue", { exact: true }).first().waitFor();
	assert.equal(await input.count(), 0);
	assert.equal(await toggle.count(), 0);
	for (const path of ["/fosters", "/fosters/home"]) {
		await page.goto(origin + path);
		await page.getByText("3035550106", { exact: true }).waitFor();
		assert.equal(await page.locator('input[type="tel"]').count(), 0);
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path);
	}
	assert.deepEqual(state.saves, []);
});

test("foster search supports touch, clear, IME and keyboard across pilot widths", async t => {
	const { page } = await fixture(t, 320);
	await login(page, "home");
	await page.goto(origin + "/fosters-needed");
	const input = page.getByRole("searchbox", { name: "Search animals and groups" });
	const search = page.getByRole("button", { name: "Search", exact: true });
	const clear = page.getByRole("button", { name: "Clear search" });
	await input.fill("  Bean  ");
	for (const width of [320, 390, 768, 1280]) {
		await page.setViewportSize({ width, height: 640 });
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width));
		for (const control of [search, clear]) {
			const box = await control.boundingBox();
			assert.ok(box.width >= 44 && box.height >= 44);
		}
	}
	await page.setViewportSize({ width: 320, height: 640 });
	await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
	assert.equal(new URL(page.url()).searchParams.has("search"), false);
	await search.click();
	await page.waitForURL(url => url.searchParams.get("search") === "Bean");
	for (const term of ["Pea", "Bean", "Pea"]) {
		await clear.click();
		await page.waitForURL(url => !url.searchParams.has("search"));
		assert.equal(await input.inputValue(), "");
		await input.fill(term);
		await input.press("Enter");
		await page.waitForURL(url => url.searchParams.get("search") === term);
	}
});

test("coordinator search and intake controls have accessible names at 320px", async t => {
	const { page, state } = await fixture(t, 320);
	Object.assign(state.profiles.home, { id: "home", organization_id: "one", full_name: "Demo Home" });
	await login(page, "lead");
	for (const [route, name] of [["animals", "Search animals"], ["groups", "Search groups"],
		["fosters", "Search fosters"], ["foster-requests", "Search requests"], ["groups/new", "Search animals"]]) {
		await page.goto(origin + "/" + route);
		if (route === "groups/new") {
			const existing = page.getByText("Existing animals", { exact: true });
			await existing.waitFor();
			assert.equal(await page.getByRole("searchbox", { name, exact: true }).count(), 0);
			await existing.press("Enter");
		}
		await page.getByRole("searchbox", { name, exact: true }).waitFor();
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route);
	}
	await page.goto(origin + "/animals/new");
	const priority = page.getByRole("switch", { name: "High Priority" });
	await priority.press("Space");
	assert.equal(await priority.getAttribute("aria-checked"), "true");
	await page.getByText("High Priority", { exact: true }).click();
	assert.equal(await priority.getAttribute("aria-checked"), "false");
	await page.getByRole("spinbutton", { name: "Age Estimate" }).waitFor();
	await page.getByRole("combobox", { name: "Age unit" }).waitFor();
	for (const field of ["Primary Breed", "Physical Characteristics"]) {
		await page.getByRole("button", { name: "Show " + field + " suggestions" }).waitFor();
	}
});

test("an uncertain phone removal retries just the read, even when the saved value is null", async t => {
	const { page, state, toggle, input, button, save } = await contact(t, "3035550108");
	await toggle.click();
	await input.fill("");
	state.loseSave = state.failRead = true;
	await save.click();
	await page.getByText(/Could not verify your number/).waitFor();
	assert.equal(await input.isEditable(), false);
	assert.equal(state.profiles.home.phone_number, null);
	state.failRead = false;
	await button("Check save").press("Enter");
	await page.getByText("Phone number removed.").waitFor();
	assert.equal(state.saves.length, 1);
});

test("the phone editor rejects a different household's reply and recovers without a write", async t => {
	const { page, state, toggle, input, button } = await contact(t, "3035550108");
	state.profiles.home.id = "another";
	await toggle.click();
	await page.getByText(/Could not load your number/).waitFor();
	assert.equal(await input.count(), 0);
	state.profiles.home.id = "home";
	await button("Try again").click();
	assert.equal(await input.inputValue(), "3035550108");
	assert.equal(state.saves.length, 0);
});

test("a mismatched directory or detail refresh removes cached contact data until verified", async t => {
	const { page, state } = await fixture(t, 390);
	await page.clock.install();
	Object.assign(state.profiles.home, { id: "home", organization_id: "one",
		full_name: "Pilot Home", phone_number: "3035550108" });
	await login(page, "lead");
	const phone = page.getByText("3035550108", { exact: true });
	for (const [path, field, retry] of [["/fosters", "organization_id", "Try Again"],
		["/fosters/home", "id", "Retry contact"]]) {
		await page.goto(origin + path);
		await phone.waitFor();
		const expected = state.profiles.home[field];
		state.profiles.home[field] = "different";
		await page.clock.fastForward(31_000);
		const recover = page.getByRole("button", { name: retry });
		await recover.waitFor();
		assert.equal(await phone.count(), 0);
		assert.doesNotMatch(await page.locator("body").innerText(), /Pilot Home/);
		state.profiles.home[field] = expected;
		await recover.click();
		await phone.waitFor();
	}
});

for (const viewer of ["home", "lead"]) {
	test(viewer + " placement cards recover from mismatched or failed reads without showing stale assignments", async t => {
		const { page, state } = await fixture(t, 320);
		await page.clock.install();
		const org = viewer === "lead" ? "one" : "two";
		Object.assign(state.profiles.home, { id: "home", organization_id: org, full_name: "Pilot Home" });
		const animal = { id: "one-cat", organization_id: org, current_foster_id: "home",
			name: "Clover", status: "in_foster", group_id: null, photos: [] };
		state.placements = { animals: [animal], groups: [] };
		await login(page, viewer);
		if (viewer === "lead") await page.goto(origin + "/fosters/home");
		const title = page.getByRole("heading", { name: "Currently Fostering" });
		const card = page.getByText("Clover", { exact: true });
		const retry = page.getByRole("button", { name: "Retry placements" });
		await card.waitFor();
		for (const field of ["organization_id", "current_foster_id"]) {
			const value = animal[field];
			animal[field] = "other";
			await page.clock.fastForward(31_000);
			await retry.waitFor();
			assert.equal(await card.count(), 0);
			assert.equal(await title.count(), 0);
			assert.equal(await page.getByText(/No animals or groups currently assigned/).count(), 0);
			animal[field] = value;
			await retry.click();
			await card.waitFor();
		}
		state.placements.fail = true;
		await page.clock.fastForward(31_000);
		await retry.waitFor();
		assert.equal(await card.count(), 0);
		state.placements.fail = false;
		await retry.click();
		await card.waitFor();
		await page.context().setOffline(true);
		if (viewer === "lead") {
			// The coordinator's entire contact, including placements, is hidden.
			await page.getByText("Reconnect to verify contact details.").waitFor();
			assert.equal(await page.getByText("Pilot Home", { exact: true }).count(), 0);
			assert.equal(await retry.count(), 0);
		} else {
			await page.getByText("Reconnect to check current placements.").waitFor();
			assert.ok(await retry.isDisabled());
		}
		assert.equal(await card.count(), 0);
		state.placements.animals = [];
		await page.context().setOffline(false);
		await retry.waitFor({ state: "detached" });
		if (viewer === "lead") await page.getByText(/No animals or groups currently assigned/).waitFor();
		await title.waitFor({ state: "detached" });
		assert.equal(await card.count(), 0);
		const keys = state.reads.filter(url => url.searchParams.get("current_foster_id") === "eq.home");
		for (const table of ["animals", "animal_groups"]) {
			assert.ok(keys.some(url => url.pathname.endsWith("/" + table) &&
				url.searchParams.get("organization_id") === "eq." + org));
		}
	});
}

for (const actor of ["lead", "home"]) {
	test(actor + " can reach daily work directly and return to personal placements across screen sizes", async t => {
		const { page, state } = await fixture(t, 320);
		const coordinator = actor === "lead";
		state.placements = { groups: [], animals: [{
			id: "clover", name: "Clover", organization_id: state.profiles[actor].organization_id,
			current_foster_id: actor, status: "in_foster", group_id: null, photos: [],
		}] };
		await login(page, actor);
		const nav = page.getByRole("navigation", { name: "Main" });
		const menu = nav.getByRole("button", { name: "Menu" });
		const link = name => nav.getByRole("link", { name, exact: true });
		const home = nav.getByRole("button", { name: "Home" });
		const mine = page.getByRole("heading", { name: "Currently Fostering" }).locator("..").getByText("Clover");
		await mine.waitFor();
		await page.evaluate(() => document.fonts.ready);
		for (const font of ["default", "DejaVu Sans"]) {
			// Simulate a wider system font when the web font is unavailable.
			if (font !== "default") await page.addStyleTag({ content: "nav * { font-family: 'DejaVu Sans', sans-serif !important }" });
			for (const width of [320, 360, 390, 640, 767, 768, 1024, 1280]) {
				await page.setViewportSize({ width, height: 740 });
				const compact = coordinator && width < 768;
				assert.equal(await menu.isVisible(), compact);
				for (const name of ["Animals", "Requests"]) assert.equal(await link(name).isVisible(), coordinator);
				assert.equal(await link("Fosters Needed").isVisible(), !compact);
				assert.equal(await nav.locator("a, button").evaluateAll(nodes => nodes.every(el => {
					const r = el.getBoundingClientRect();
					return !r.width || (r.width >= 44 && r.height >= 44 && r.left >= 0 &&
						r.right <= innerWidth && r.bottom <= el.closest("nav").getBoundingClientRect().bottom &&
						el.scrollWidth <= el.clientWidth + 1);
				})), true, "target size at " + width + " with " + font);
				assert.equal(await home.getAttribute("aria-current"), "page");
			}
		}
		await page.setViewportSize({ width: 320, height: 568 });
		if (coordinator) {
			await menu.press("Enter");
			await page.keyboard.press("Tab");
			assert.ok(await link("Groups").evaluate(el => el === document.activeElement));
			await page.keyboard.press("Escape");
			assert.ok(await menu.evaluate(el => el === document.activeElement));
			await menu.click();
			await page.setViewportSize({ width: 768, height: 740 });
			await page.waitForFunction(() => !document.getElementById("directories"));
			await page.setViewportSize({ width: 320, height: 568 });
			await menu.click();
			await link("Fosters Needed").click();
			await page.waitForURL("**/fosters-needed");
			assert.equal(await menu.getAttribute("aria-expanded"), "false");
			await menu.click();
			assert.equal(await link("Fosters Needed").getAttribute("aria-current"), "page");
			assert.equal(await link("Fosters").getAttribute("aria-current"), null);
			await page.keyboard.press("Escape");
			for (const [label, route] of [["Animals", "animals"], ["Requests", "foster-requests"]]) {
				await link(label).click();
				await page.waitForURL("**/" + route);
				await link(label).and(nav.locator('[aria-current="page"]')).waitFor();
			}
		} else {
			assert.equal(await nav.locator('a[href="/fosters"],a[href="/foster-requests"],a[href="/animals"],a[href="/groups"]').count(), 0);
			await link("Fosters Needed").click();
			await page.waitForURL("**/fosters-needed");
		}
		await home.click();
		await mine.waitFor();
	});
}

test("offline alerts suppress cached numbers and recover without exposing message text", async t => {
	const { page, context } = await fixture(t, 320);
	let count = 101;
	await context.route("**/rest/v1/appointments?**", route => route.request().method() === "HEAD"
		? route.fulfill({ status: 200, headers: { "content-range": "*/" + count, "access-control-expose-headers": "Content-Range" } })
		: route.fallback());
	await context.route("**/rest/v1/conversations?**", route => {
		const params = new URL(route.request().url()).searchParams;
		if (params.get("select") !== "id,messages(id)") return route.fallback();
		return route.fulfill({ json: Array.from({ length: count }, (_, i) => ({
			id: "chat-" + i, messages: [{ id: "note-" + i, content: "private fixture" }],
		})) });
	});
	await login(page, "lead");
	const nav = page.getByRole("navigation", { name: "Main" });
	const chat = name => nav.getByRole("button", { name, exact: true });
	const schedule = name => nav.getByRole("link", { name, exact: true });
	await chat("Chat, 101 unread conversations").waitFor();
	await schedule("Schedule, 101 appointments to review").waitFor();
	assert.doesNotMatch(await nav.evaluate(el => el.outerHTML), /private fixture|note-0/);
	await context.setOffline(true);
	await chat("Chat, unread status unavailable").waitFor();
	await schedule("Schedule, status unavailable").waitFor();
	assert.doesNotMatch(await nav.innerText(), /[0-9]/);
	count = 0;
	await context.setOffline(false);
	await chat("Chat").waitFor();
	await schedule("Schedule").waitFor();
});

test("auth forms keep touch targets, password guidance and private error handling on a small phone", async t => {
	const { context, page } = await fixture(t, 320);
	await page.setViewportSize({ width: 320, height: 568 });
	await context.route("**/auth/v1/token?**", route => route.fulfill({
		status: 400, json: { message: "private auth detail", code: "invalid_credentials" },
	}));
	await page.goto(origin + "/login");
	await page.getByLabel("Email").fill("home@example.invalid");
	await page.getByLabel("Password").fill("fixture-only");
	await page.keyboard.press("Enter");
	await page.getByRole("alert").getByText(/Check your email and password/).waitFor();
	assert.doesNotMatch(await page.locator("body").innerText(), /private auth detail|invalid_credentials/);
	for (const route of ["login", "signup"]) {
		await page.goto(origin + "/" + route);
		await page.getByLabel("Email").waitFor();
		await page.evaluate(() => document.fonts.ready);
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
			Array.from(document.querySelectorAll("main :is(input,button,a)")).every(el => {
				const rect = el.getBoundingClientRect();
				return rect.height >= 44 && rect.width >= 44;
			})));
	}
	await page.getByText("Use at least 6 characters.").waitFor();
	assert.equal(await page.getByLabel("Password", { exact: true }).getAttribute("aria-describedby"), "password-tip");
});

test("directory and detail hide private data offline and wait for fresh verification on reconnect", async t => {
	const { page, context, state } = await fixture(t, 320);
	const home = state.profiles.home;
	Object.assign(home, { id: "home", organization_id: "one", full_name: "Poppy Home",
		email: "poppy@example.invalid", phone_number: "+1 (303) 555-0100" });
	await page.addInitScript(() => {
		const original = window.fetch;
		window.profileReads = [];
		window.fetch = function(input, init) {
			if (String(input).includes("/rest/v1/profiles?")) window.profileReads.push(init?.cache);
			return original(input, init);
		};
	});
	await login(page, "lead");
	for (const path of ["/fosters", "/fosters/home"]) {
		home.phone_number = "+1 (303) 555-0100";
		await page.goto(origin + path);
		const link = page.getByRole("link", { name: "Call Poppy Home at " + home.phone_number });
		await link.waitFor();
		assert.equal(await link.getAttribute("href"), "tel:+13035550100");
		assert.ok((await link.boundingBox()).height >= 44);
		const policies = await page.evaluate(() => window.profileReads);
		assert.ok(policies.length >= 2 && policies.every(policy => policy === "no-store"));
		await context.setOffline(true);
		await page.getByText("Reconnect to verify contact details.").waitFor();
		assert.doesNotMatch(await page.locator("body").innerText(), /555-0100|Poppy Home|poppy@/);
		assert.equal(await page.locator('a[href^="tel:"]').count(), 0);
		let release, received;
		const hold = new Promise(resolve => { release = resolve; });
		const checking = new Promise(resolve => { received = resolve; });
		await page.route("**/rest/v1/profiles?**", async route => {
			const fields = new URL(route.request().url()).searchParams.get("select");
			if (fields?.includes("phone_number")) {
				received();
				await hold;
			}
			return route.fallback();
		});
		home.phone_number = null;
		await context.setOffline(false);
		await Promise.race([checking, page.waitForTimeout(5000).then(() => { throw new Error("Contact refresh missing"); })]);
		try {
			assert.equal(await link.count(), 0);
			assert.doesNotMatch(await page.locator("body").innerText(), /Poppy Home|poppy@/);
		} finally {
			release();
		}
		await page.getByRole("heading", { name: "Poppy Home" }).waitFor();
		assert.equal(await page.locator('a[href^="tel:"]').count(), 0);
		await page.unroute("**/rest/v1/profiles?**");
	}
});

test("invalid legacy numbers stay plain text and service errors never appear as directory copy", async t => {
	const { page, state } = await fixture(t);
	Object.assign(state.profiles.home, { id: "home", organization_id: "one", full_name: "Demo Home", phone_number: "3035550100;ext=2" });
	await login(page, "lead");
	await page.goto(origin + "/fosters");
	await page.getByText(/3035550100/).waitFor();
	assert.equal(await page.locator('a[href^="tel:"]').count(), 0);
	await page.route("**/rest/v1/profiles?**", route =>
		new URL(route.request().url()).searchParams.get("select")?.includes("phone_number")
			? route.fulfill({ status: 400, json: { message: "Synthetic private details" } }) : route.fallback());
	await page.getByRole("button", { name: "Refresh fosters" }).click();
	await page.getByText("Unable to load fosters right now.").waitFor();
	assert.doesNotMatch(await page.locator("body").innerText(), /Synthetic private details|3035550100/);
});
