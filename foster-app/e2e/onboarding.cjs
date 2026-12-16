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
	const state = { reads: [], logouts: [], profiles: {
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
			case "/auth/v1/signup": {
				const { email, data } = req.postDataJSON();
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
		state.reads.push(url);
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
	assert.deepEqual(state.registration, { email: "home@example.invalid", data: { full_name: "Demo Home" } });
	assert.equal(state.reads.length, 0);
	await page.getByRole("link", { name: "Log in" }).click();
	await page.waitForURL("**/login");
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
