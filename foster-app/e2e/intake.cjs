// Run against the production build configured for https://pilot.invalid.
const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

async function intake(t, mode, bulk = false) {
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH, channel: process.env.BROWSER_CHANNEL,
	});
	t.after(() => browser.close());
	const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 740 } });
	page.setDefaultTimeout(10000);
	page.on("pageerror", err => t.diagnostic(err.message));
	await page.addInitScript(() => localStorage.setItem("sb-pilot-auth-token", JSON.stringify({
		user: { id: "lead" }, access_token: "fixture", refresh_token: "fixture",
		expires_at: Math.floor(Date.now() / 1000) + 3600,
	})));
	const state = { inserts: [], checks: [], patches: [], uploads: [], groupWrites: [], rows: new Map() };
	await page.route("**/*", async route => {
		const req = route.request();
		const url = new URL(req.url());
		if (url.origin === "https://app.invalid") {
			const file = req.isNavigationRequest() ? "index.html" : url.pathname.slice(1);
			return route.fulfill({ path: path.join(__dirname, "../dist", file) }).catch(() => route.abort());
		}
		if (url.origin !== "https://pilot.invalid") return route.abort();
		const reply = (json, status = 200) => route.fulfill({ json, status });
		if (url.pathname.startsWith("/storage/v1/object/photos/") && req.method() === "POST") {
			state.uploads.push(url.pathname);
			if (mode === "partial-upload" && state.uploads.length === 2) return reply({ message: "Failed" }, 400);
			return reply({ Key: url.pathname, Id: "file" });
		}
		const params = url.searchParams;
		if (url.pathname === "/rest/v1/profiles" && params.get("id") === "eq.lead") {
			return reply({ role: "coordinator", organization_id: "rescue" });
		}
		if (url.pathname === "/rest/v1/rpc/save_group_membership") {
			const body = req.postDataJSON();
			state.groupWrites.push(body);
			if (mode === "move") return reply({ code: "P0001", message: "An animal changed. Refresh and review the selected animals." }, 400);
			if (state.groupWrites.length === 1) return route.abort("failed");
			return reply(body.p_group_id);
		}
		if (mode === "move" || mode === "group" || mode === "assign") {
			if (mode === "assign" && url.pathname === "/rest/v1/profiles") {
				const id = params.get("id").slice(3);
				return reply({ id, role: "foster", full_name: "Home " + id });
			}
			if (!["GET", "HEAD"].includes(req.method())) {
				state.inserts.push(url.pathname);
				return reply({}, 400);
			}
			if (url.pathname === "/rest/v1/animal_groups") {
				if (params.get("id")?.startsWith("eq.")) {
					return reply({ id: "dest", name: "Pair", updated_at: "group-v1", animal_ids: ["a"] });
				}
				return reply([{ id: "source", name: "Other group" }, { id: "dest", name: "Pair" }]);
			}
			if (url.pathname === "/rest/v1/animals") {
				const rows = ["a","b"].map(id => ({ id, name: "Kitten " + id, updated_at: "v-" + id,
					group_id: mode === "assign" ? null : id === "a" ? "dest" : "source",
					current_foster_id: mode === "assign" ? id : null, status: "in_shelter", foster_visibility: "available_now" }));
				return reply(rows.filter(row => !params.get("id") || params.get("id").includes(row.id)));
			}
		}
		if (url.pathname !== "/rest/v1/animals") return reply([]);
		if (req.method() === "POST") {
			const rows = req.postDataJSON();
			state.inserts.push(rows);
			const first = state.inserts.length === 1;
			const accepted = first && mode === "partial" ? rows.slice(0, 1) : rows;
			for (const row of accepted) {
				if (state.rows.has(row.id)) return reply({ code: "23505" }, 409);
				state.rows.set(row.id, { ...row, photos: [], updated_at: "v1" });
			}
			if (first && mode === "lost") return route.abort("failed");
			return reply(accepted.map(({ id }) => ({ id })), 201);
		}
		if (params.get("id")?.startsWith("in.(")) {
			state.checks.push(params);
			if (state.hold) await state.hold;
			return reply([...state.rows.values()].filter(row => params.get("id").includes(row.id)));
		}
		const row = state.rows.get(params.get("id")?.slice(3));
		if (!row) return reply([]);
		if (req.method() === "PATCH") {
			state.patches.push(params);
			const first = state.patches.length === 1;
			if (first && mode === "concurrent") {
				row.photos = [{ url: "existing", uploaded_by: "another" }];
				row.updated_at = "v2";
			}
			if (params.get("updated_at") !== "eq." + row.updated_at || (first && mode === "rejected")) {
				return reply({ code: "PGRST116" }, 406);
			}
			row.photos = req.postDataJSON().photos;
			row.updated_at = "v" + (state.patches.length + 1);
			if (mode === "lost-patch" && first) return route.abort("failed");
			return reply({ id: row.id });
		}
		return reply(row);
	});
	await page.goto("https://app.invalid/" + (bulk ? "animals/bulk-add" : "animals/new"));
	const submit = page.getByRole("button", { name: /^Create / });
	await submit.waitFor();
	return { page, state, submit };
}

async function fits(page) {
	for (const width of [320, 390, 768, 1280]) {
		await page.setViewportSize({ width, height: 740 });
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
			"Intake overflow at " + width);
	}
}

test("lost create response checks the original scoped ID without another insert", async t => {
	const { page, state, submit } = await intake(t, "lost");
	await page.getByLabel("Name", { exact: true }).fill("  Bean  ");
	await fits(page);
	await submit.click();
	await page.getByText(/Could not confirm every animal/).waitFor();
	await submit.click();
	await page.waitForURL("**/animals");
	assert.equal(state.inserts.length, 1);
	const [animal] = state.inserts[0];
	assert.equal(animal.name, "Bean");
	assert.ok(animal.id);
	assert.equal(state.checks[1].get("id"), "in.(" + animal.id + ")");
	assert.equal(state.checks[1].get("organization_id"), "eq.rescue");
	assert.equal(state.checks[1].get("created_by"), "eq.lead");
});

test("partial batch retries only the missing littermate, including unnamed animals", async t => {
	const { page, state, submit } = await intake(t, "partial", true);
	const count = page.getByLabel("Number of animals");
	await count.fill("2");
	await count.press("Enter");
	await page.getByRole("textbox", { name: "Name for animal 2" }).waitFor();
	await fits(page);
	await submit.click();
	await page.getByRole("alert").waitFor();
	await submit.click();
	await page.waitForURL("**/animals");
	const [one, two] = state.inserts[0];
	assert.notEqual(one.id, two.id);
	assert.deepEqual(state.inserts[1], [two]);
	assert.equal(state.rows.size, 2);
});

test("edited draft after a lost reply neither duplicates nor overwrites the saved animal", async t => {
	const { page, state, submit } = await intake(t, "lost");
	const name = page.getByLabel("Name", { exact: true });
	await name.fill("Bean");
	await submit.click();
	await page.getByText(/Could not confirm every animal/).waitFor();
	await name.fill("Peanut");
	await submit.click();
	await page.getByText(/differs from this draft/).waitFor();
	assert.equal(await name.inputValue(), "Peanut");
	assert.equal(state.inserts.length, 1);
	assert.equal(state.patches.length, 0);
});

for (const mode of ["partial-upload", "rejected", "lost-patch", "concurrent"]) {
	test("photo retry after " + mode + " preserves the animal and confirmed uploads", async t => {
		const { page, state, submit } = await intake(t, mode);
		const png = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
		const files = ["a.png", "b.png"].map(name => ({ name, mimeType: "image/png", buffer: Buffer.from(png, "base64") }));
		await page.locator('input[type="file"]').setInputFiles(files);
		await page.getByAltText("b.png").waitFor();
		await submit.click();
		await page.getByRole("alert").waitFor();
		const [animal] = state.rows.values();
		assert.equal(await page.getByRole("link", { name: "Review saved animal" }).getAttribute("href"), "/animals/" + animal.id);
		assert.equal(state.uploads.length, 2);
		assert.equal(state.patches[0].get("updated_at"), "eq.v1");
		await page.getByRole("button", { name: "Retry photos" }).click();
		if (mode === "concurrent") {
			await page.getByText(/Photos changed/).waitFor();
			assert.equal(state.patches.length, 1);
			assert.equal(animal.photos[0].url, "existing");
		} else {
			await page.waitForURL("**/animals");
			assert.equal(new Set(animal.photos.map(photo => photo.url)).size, 2);
			assert.equal(state.patches.length, mode === "lost-patch" ? 1 : 2);
		}
		assert.equal(state.uploads.length, mode === "partial-upload" ? 3 : 2);
		assert.equal(state.inserts.length, 1);
	});
}

test("leaving during verification prevents the pending insert", async t => {
	const { page, state, submit } = await intake(t, "cancel");
	let release;
	state.hold = new Promise(resolve => { release = resolve; });
	const check = page.waitForRequest(req => req.url().includes("id=in."));
	await submit.click();
	const request = await check;
	await page.getByRole("button", { name: "Cancel", exact: true }).click();
	await page.waitForURL("**/animals");
	release();
	await (await request.response()).finished();
	await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
	assert.equal(state.inserts.length, 0);
});

test("group creation retries one transaction with stable intake, group and save IDs", async t => {
	const { page, state } = await intake(t, "group");
	await page.goto("https://app.invalid/groups/new");
	const count = page.getByLabel("Number of animals");
	await count.fill("2");
	await count.press("Enter");
	const create = page.getByRole("button", { name: "Create Group", exact: true });
	await create.click();
	await page.getByText(/Could not confirm the group save/).waitFor();
	await create.click();
	await page.waitForURL("**/groups/" + state.groupWrites[0].p_group_id);
	assert.equal(state.groupWrites.length, 2);
	assert.deepEqual(state.groupWrites[0], state.groupWrites[1]);
	assert.deepEqual(state.inserts, []);
	const { p_draft, p_group_id, p_save_id } = state.groupWrites[0];
	assert.ok(p_group_id && p_save_id);
	assert.equal(p_draft.intake.length, 2);
	assert.deepEqual(p_draft.animal_ids, p_draft.intake.map(row => row.id));
	assert.equal(new Set(p_draft.animal_ids).size, 2);
});

test("keyboard move requires confirmation and stale rejection keeps the edited group open", async t => {
	const { page, state } = await intake(t, "move");
	await page.goto("https://app.invalid/groups/dest/edit");
	const kitten = page.getByRole("checkbox", { name: "Kitten b" });
	await kitten.press("Space");
	await page.getByRole("button", { name: "Cancel", exact: true }).last().click();
	assert.equal(await kitten.getAttribute("aria-checked"), "false");
	await kitten.press("Enter");
	await page.getByRole("button", { name: "Move to new" }).click();
	assert.equal(await kitten.getAttribute("aria-checked"), "true");
	await page.getByRole("button", { name: "Update Group", exact: true }).click();
	await page.getByText(/An animal changed/).waitFor();
	assert.equal(new URL(page.url()).pathname, "/groups/dest/edit");
	assert.equal(await kitten.getAttribute("aria-checked"), "true");
	assert.equal(state.groupWrites.length, 1);
	const { p_draft, p_group_id } = state.groupWrites[0];
	assert.equal(p_group_id, "dest");
	assert.equal(p_draft.updated_at, "group-v1");
	assert.deepEqual(p_draft.animal_ids, ["a", "b"]);
	assert.deepEqual(p_draft.versions, { a: "v-a", b: "v-b" });
	assert.deepEqual(state.inserts, []);
});

test("canceling after a return decision sends nothing until final assignment confirmation", async t => {
	const { page, state } = await intake(t, "assign");
	await page.goto("https://app.invalid/groups/new");
	await page.getByText("Existing animals", { exact: true }).click();
	for (const name of ["Kitten a", "Kitten b"]) {
		await page.getByRole("checkbox", { name }).press("Enter");
	}
	const dialog = page.getByRole("dialog");
	for (const action of ["Cancel", "Confirm"]) {
		await page.getByRole("button", { name: "Create Group", exact: true }).click();
		await page.getByRole("button", { name: "Assign group to Home a" }).click();
		await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
		await page.getByText("Confirm Assignment", { exact: true }).waitFor();
		assert.deepEqual(state.inserts, []);
		assert.equal(state.groupWrites.length, 0);
		await dialog.getByRole("button", { name: action, exact: true }).click();
	}
	await dialog.getByRole("alert").waitFor();
	assert.equal(state.groupWrites.length, 1);
	const { assignment, releases } = state.groupWrites[0].p_draft;
	assert.equal(assignment.foster, "a");
	assert.equal(releases.length, 1);
	assert.equal(releases[0].foster, "b");
	assert.deepEqual(releases[0].ids, ["b"]);
	assert.deepEqual(state.inserts, []);
});

test("invalid intake counts block submission and never truncate entered littermates", async t => {
	const { page, state, submit } = await intake(t, "partial", true);
	const count = page.getByLabel("Number of animals");
	await count.fill("2");
	await count.press("Enter");
	const second = page.getByRole("textbox", { name: "Name for animal 2" });
	await second.fill("Pea");
	for (const value of ["31", "-2", "2.5", "1"]) {
		await count.fill(value);
		await submit.click();
		assert.equal(await count.getAttribute("aria-invalid"), "true");
		assert.equal(await count.evaluate(input => input.validity.valid), false);
		assert.equal(await second.inputValue(), "Pea");
		assert.equal(state.checks.length, 0);
		assert.equal(state.inserts.length, 0);
	}
	await page.getByRole("button", { name: "Keep current count (2)" }).click();
	await page.getByRole("button", { name: "Decrease count" }).click();
	await page.getByText(/would discard animal details/).waitFor();
	await fits(page);
	await count.press("Escape");
	assert.equal(await count.inputValue(), "2");
	assert.equal(await second.inputValue(), "Pea");
	assert.ok(await count.evaluate(input => input.validity.valid));
});

test("shared stage preserves individual exceptions, manual visibility and one group photo after retry", async t => {
	const { page, state } = await intake(t, "group");
	await page.goto("https://app.invalid/groups/new");
	const count = page.getByLabel("Number of animals");
	await count.fill("5");
	await count.press("Enter");
	const stage = name => page.getByRole("button", { name, exact: true });
	await stage("Kitten").click();
	await page.getByText("Individual details (5)").press("Enter");
	await page.getByLabel("Life stage for animal 1").selectOption("adult");
	await page.getByLabel("Life stage for animal 2").selectOption("unknown");
	await page.getByLabel("Name for animal 1").fill("Fern");
	await stage("Senior").click();
	await stage("Increase count").click();
	await stage("Kitten").click();
	await fits(page);
	await page.setViewportSize({ width: 320, height: 740 });
	await page.getByText(/Individual details \(6\).*2 custom stages/).click();
	const visibility = page.getByLabel("Visibility on Fosters Needed");
	await visibility.selectOption("not_visible");
	await page.getByLabel("Status for all animals").selectOption("medical_hold");
	assert.equal(await visibility.inputValue(), "not_visible");
	await page.getByText("Hidden from Fosters Needed").waitFor();
	const png = await page.evaluate(() => document.createElement("canvas").toDataURL().split(",")[1]);
	await page.locator('input[type="file"]').setInputFiles({
		name: "synthetic-home.png", mimeType: "image/png", buffer: Buffer.from(png, "base64"),
	});
	await page.getByAltText("synthetic-home.png").waitFor();
	await stage("Create Group").click();
	await page.getByText(/Could not confirm the group save/).waitFor();
	await stage("Create Group").click();
	await page.waitForURL("**/groups/" + state.groupWrites[0].p_group_id);
	assert.deepEqual(state.groupWrites[0], state.groupWrites[1]);
	assert.equal(state.uploads.length, 1);
	assert.doesNotMatch(state.uploads[0], /synthetic-home/);
	const { intake: rows, photos } = state.groupWrites[0].p_draft;
	assert.equal(photos.length, 1);
	assert.deepEqual(rows.map(a => a.life_stage), ["adult", null, "kitten", "kitten", "kitten", "kitten"]);
	assert.equal(rows[0].name, "Fern");
	assert.ok(rows.every(a => a.foster_visibility === "not_visible" && a.status === "medical_hold"));
});
