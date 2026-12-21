// Only called after the local CLI guard and synthetic signups in local-supabase.cjs.
// No service key, stored browser state, request logs or external project.
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { execFileSync } = require("node:child_process");
const path = require("node:path");
const button = (page, name) => page.getByRole("button", { name, exact: true });
const compose = page => page.getByRole("textbox", { name: "Message" });

module.exports = async function browserJourney(api, anon, a, b, lead, db) {
	assert.equal(process.env.FOSTY_DISPOSABLE, "yes");
	assert.equal(api, "http://127.0.0.1:54321");
	const root = path.resolve(__dirname, "..");
	execFileSync("bun", ["run", "build"], {
		cwd: root, stdio: "inherit",
		env: { ...process.env, VITE_SUPABASE_URL: api, VITE_SUPABASE_ANON_KEY: anon },
	});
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
		async function login(page, actor) {
			await page.goto(origin + "/login");
			await page.getByLabel("Email").fill(actor.email);
			await page.getByLabel("Password").fill(actor.password);
			await button(page, "Log in").click();
			await page.waitForURL("**/dashboard", { timeout: 12000 });
			await page.getByRole("heading", { name: "Pilot Rescue" }).waitFor({ timeout: 12000 });
		}
		const home = await phone();
		const staff = await phone();
		await login(home, a);
		await login(staff, lead);
		await staff.getByRole("link", { name: "Add animal" }).waitFor();
		assert.equal(await home.getByRole("link", { name: "Add animal" }).count(), 0);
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
		await compose(home).fill(question);
		await button(home, "Send").tap();
		await button(home, "Retry").waitFor();
		assert.ok(committed);
		await button(home, "Retry").tap();
		await home.waitForFunction(() => document.querySelector('textarea[aria-label="Message"]')?.value === "");
		await staff.getByText(question, { exact: true }).waitFor();
		assert.equal(posts, 2);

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
	} finally {
		await browser?.close();
		await new Promise(resolve => server.httpServer.close(resolve));
	}
};
