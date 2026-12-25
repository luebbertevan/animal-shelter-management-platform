// Local-only entry point shared with the services job. No exported sessions,
// real email, browser profiles, hosted endpoints or credentials on stdout.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const path = require("node:path");

module.exports = async function review(status, staff, first, second, db, listing, interactive) {
	const api = "http://127.0.0.1:54321";
	const origin = "http://127.0.0.1:4173";
	assert.equal(process.env.FOSTY_DISPOSABLE, "yes");
	assert.equal(status.API_URL, api);
	assert.ok(status.ANON_KEY);
	const root = path.resolve(__dirname, "..");
	execFileSync("bun", ["run", "build"], {
		cwd: root, stdio: "inherit",
		env: { ...process.env, VITE_SUPABASE_URL: api, VITE_SUPABASE_ANON_KEY: status.ANON_KEY },
	});
	const aged = await db.query(`update household_capacity set confirmed_at=now()-interval '31 days'
		where foster_id=$1 and availability='paused' and spaces=0 returning confirmed_at`, [first.id]);
	assert.equal(aged.rowCount, 1);
	const { preview } = await import("vite");
	const server = await preview({ root, configFile: false, envFile: false,
		preview: { host: "127.0.0.1", port: 4173, strictPort: true } });
	let browser;
	try {
		browser = await chromium.launch({ channel: "chrome", headless: !interactive });
		const sessions = [];
		for (const [actor, role, width] of [[second, "Second home", 390], [first, "Pilot home", 320], [staff, "Coordinator", 1100]]) {
			const context = await browser.newContext({
				viewport: { width, height: 720 }, hasTouch: width < 600, serviceWorkers: "block",
			});
			await context.route("**/*", route => [origin, api].includes(new URL(route.request().url()).origin)
				? route.continue() : route.abort());
			const page = await context.newPage();
			await page.goto(origin + "/login");
			await page.getByLabel("Email").fill(actor.email);
			await page.getByLabel("Password", { exact: true }).fill(actor.password);
			await page.getByRole("button", { name: "Log in", exact: true }).click();
			await page.waitForURL("**/dashboard");
			await page.getByRole("heading", { name: "Pilot Rescue" }).waitFor();
			const intake = page.getByRole("link", { name: "Add group", exact: true });
			if (actor === staff) await intake.waitFor();
			else {
				assert.equal(await intake.count(), 0);
				await page.goto(origin + "/fosters-needed");
				await page.locator('a[href^="/animals/' + listing.id + '"]').getByText("Bean", { exact: true }).waitFor();
				await page.goto(origin + "/dashboard");
				await page.getByRole("heading", { name: "Pilot Rescue" }).waitFor();
			}
			await page.evaluate(label => { document.title = "Fosty · " + label; }, role);
			sessions.push(page);
		}
		assert.equal(browser.contexts().length, 3);
		console.log("Owner review passed isolated coordinator, two foster homes and fallback listing");
		if (interactive) {
			console.log("Synthetic review only. Start in Coordinator. Quit this Chrome instance to finish.");
			await Promise.race([new Promise(resolve => browser.once("disconnected", resolve)),
				Promise.all(sessions.map(page => page.waitForEvent("close", { timeout: 0 })))]);
		}
	} finally {
		await browser?.close();
		await new Promise(resolve => server.httpServer.close(resolve));
	}
};
