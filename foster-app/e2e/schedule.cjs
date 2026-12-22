// Exercise a production build with synthetic API responses. No hosted credentials.
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const path = require("node:path");
const dist = path.resolve(__dirname, "../dist");

async function check(browser, role) {
	const page = await browser.newPage({
		serviceWorkers: "block",
		timezoneId: "America/New_York",
		viewport: { width: 320, height: 720 },
	});
	page.setDefaultTimeout(8000);
	page.on("pageerror", (e) => console.error(e.message));
	await page.addInitScript((userRole) => {
		localStorage.setItem(
			"sb-pilot-auth-token",
			JSON.stringify({
				user: { id: userRole },
				access_token: "fixture",
				refresh_token: "fixture",
				expires_at: Math.floor(Date.now() / 1000) + 3600,
			})
		);
	}, role);
	const animal = { id: "kitten", name: "Bean", current_foster_id: "foster" };
	const foster = { id: "foster", full_name: "Example Foster" };
	let rows =
		role === "coordinator"
			? []
			: [
					{
						id: "demo", organization_id: "rescue",
						revision: 1,
						placement_review: false, status: "scheduled",
						kind: "surgery",
						foster_id: foster.id,
						animal_id: animal.id,
						location: "Clinic",
						starts_at: "2099-01-20T15:30:00Z",
					},
				];
	await page.route("**/*", async (route) => {
		const req = route.request();
		const url = new URL(req.url());
		if (url.origin === "https://app.invalid") {
			const file =
				url.pathname === "/schedule" ? "index.html" : url.pathname.slice(1);
			return route
				.fulfill({ path: path.join(dist, file) })
				.catch(() => route.abort());
		}
		if (url.origin !== "https://pilot.invalid") return route.abort();
		const target = url.pathname.split("/").pop();
		let json = [];
		if (target === "profiles")
			json = url.searchParams.has("id")
				? { organization_id: "rescue", role }
				: [foster];
		if (target === "animals") json = [animal];
		if (target === "appointments") json = rows;
		if (target === "schedule_appointment" || target === "book_appointment") {
			const data = req.postDataJSON();
			assert.equal(
				data.p_starts_at,
				data.p_revision ? "2099-01-21T15:30:00.000Z" : "2099-01-20T15:30:00.000Z"
			);
			assert.equal(data.p_revision, rows[0]?.revision);
			if (rows.length) assert.equal(data.p_id, rows[0].id);
			else {
				assert.equal(target, "book_appointment");
				assert.equal(data.p_organization_id, "rescue");
				assert.equal(data.p_coordinator_id, "coordinator");
				assert.match(data.p_id, /^[a-f0-9-]{36}$/);
			}
			assert.equal(data.p_animal_id, animal.id);
			assert.equal(data.p_foster_id, foster.id);
			rows = [
				{
					id: data.p_id, organization_id: "rescue",
					revision: (data.p_revision ?? 0) + 1,
					placement_review: false, status: "scheduled",
					kind: data.p_kind,
					animal_id: data.p_animal_id,
					foster_id: data.p_foster_id,
					location: data.p_location,
					starts_at: data.p_starts_at,
				},
			];
			json = rows[0];
		}
		if (target === "respond_to_appointment") {
			const data = req.postDataJSON();
			assert.equal(data.p_revision, rows[0].revision);
			assert.equal(data.p_id, rows[0].id);
			rows[0].status = data.p_status;
			rows[0].revision++;
			json = rows[0];
		}
		return route.fulfill({
			json,
			headers: { "access-control-allow-origin": "*" },
		});
	});
	const button = (name) => page.getByRole("button", { name, exact: true });
	async function widths() {
		for (const width of [320, 390, 768, 1280]) {
			await page.setViewportSize({ width, height: 720 });
			assert.ok(
				await page.evaluate(
					() => document.documentElement.scrollWidth <= innerWidth
				),
				role + " overflow at " + width
			);
		}
		await page.setViewportSize({ width: 320, height: 720 });
	}
	await page.goto("https://app.invalid/schedule");
	if (role === "coordinator") {
		await button("New appointment").click();
		await page.getByRole("combobox", { name: "Foster" }).selectOption("foster");
		await page.getByRole("combobox", { name: "Animal" }).selectOption("kitten");
		await page.getByLabel("Date and time (Mountain)").fill("2099-01-20T08:30");
		await page.getByLabel("Location", { exact: true }).fill("Clinic");
		await widths();
		await page.setViewportSize({ width: 320, height: 568 });
		const save = await button("Save appointment").boundingBox();
		assert.ok(save.height >= 44 && save.y + save.height <= 568);
		await button("Save appointment").click();
	}
	await page.getByText("Surgery · Bean").waitFor();
	await widths();
	if (role === "coordinator") {
		await button("Reschedule").click();
		await page.getByLabel("Date and time (Mountain)").fill("2099-01-21T08:30");
		await page.getByLabel("Location", { exact: true }).fill("Second clinic");
		await button("Save appointment").click();
		await page.getByText("Second clinic", { exact: true }).waitFor();
		await button("Cancel appointment").click();
		await button("Confirm cancellation").click();
		await page.getByText("Cancelled", { exact: true }).waitFor();
	} else {
		assert.equal(await button("New appointment").count(), 0);
		await button("Confirm").click();
		await page.getByText("Confirmed", { exact: true }).waitFor();
		await button("Request change").click();
		await page.getByText("Change requested", { exact: true }).waitFor();
	}
	await page.close();
	console.log(role + " schedule passed");
}

(async () => {
	const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL, executablePath: process.env.CHROMIUM_PATH });
	try {
		await check(browser, "coordinator");
		await check(browser, "foster");
	} finally {
		await browser.close();
	}
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
