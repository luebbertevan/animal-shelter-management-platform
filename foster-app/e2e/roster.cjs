// Run against a production build pointed at https://pilot.invalid.
const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const initial = "2026-01-01T00:00:00Z";

async function fixture(t, mode) {
	const browser = await chromium.launch({
		executablePath: process.env.CHROMIUM_PATH, channel: process.env.BROWSER_CHANNEL,
	});
	t.after(() => browser.close());
	const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 320, height: 740 } });
	page.setDefaultTimeout(8000);
	page.on("pageerror", e => t.diagnostic(e.message));
	await page.addInitScript(() => localStorage.setItem("sb-pilot-auth-token", JSON.stringify({
		user: { id: "lead" }, access_token: "fixture", refresh_token: "fixture",
		expires_at: Math.floor(Date.now() / 1000) + 3600,
	})));
	const writes = [];
	const rows = Array.from({ length: 30 }, (_, i) => ({
		id: String(i + 1), name: "Kitten " + (i + 1), photos: [], organization_id: "rescue",
		created_at: initial, updated_at: initial, life_stage: "kitten", status: "in_shelter",
		foster_visibility: "available_now", group_id: null, current_foster_id: null,
	}));
	if (mode === "foreign") rows[0].organization_id = "other";
	if (mode === "group") {
		rows[0].group_id = "pair";
		rows[0].name = "Kitten".repeat(30);
		rows[1].name = "";
	}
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
		const id = url.searchParams.get("id");
		if (req.method() === "HEAD") return route.fulfill({ status: 200, headers: { "content-range": "0-29/30" } });
		if (target === "profiles" && id === "eq.lead") return reply({ organization_id: "rescue", role: "coordinator" });
		if (target === "animal_groups") return reply([{ id: "pair", name: "Other rescue", organization_id: "other" }]);
		if (target === "animals" && req.method() === "GET") {
			return reply(id?.startsWith("eq.") ? rows.find(row => row.id === id.slice(3)) : rows);
		}
		if (req.method() === "POST") {
			const data = req.postDataJSON();
			writes.push({ target, data });
			if (target === "review_animal_edit") {
				Object.assign(rows.find(row => row.id === data.p_id), data.p_fields);
				return reply(data.p_id);
			}
			if (target === "edit_roster") {
				if (mode === "changed" && writes.length === 1) {
					Object.assign(rows[1], { updated_at: "2026-01-02T00:00:00.000002Z", name: "Pumpkin", priority: true });
					rows.reverse();
					return reply({ code: "PT409", message: "private backend detail" }, 409);
				}
				if (mode === "changed") return reply(["1", "2"]);
				if (mode === "stale") return reply({ code: "PT409", message: "private backend detail" }, 409);
				return reply(["1", "3"]);
			}
		}
		return reply([]);
	});
	const address = "https://app.invalid/animals" + (mode ? "" : "?search=Kitten&life_stage=kitten");
	await page.goto(address);
	const button = name => page.getByRole("button", { name, exact: true });
	return { page, button, writes, rows, address };
}

test("filtered animal list fits phones and restores position and focus on cancel, save and Back", async t => {
	const { page, button, writes, address } = await fixture(t);
	const edit = page.getByRole("link", { name: "Edit Kitten 19", exact: true });
	await edit.waitFor();
	await page.evaluate(() => document.fonts.ready);
	for (const width of [390, 768, 1280, 320]) {
		await page.setViewportSize({ width, height: 740 });
		assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		assert.ok(await page.locator("a h2").evaluateAll(links =>
			links.filter(el => el.getBoundingClientRect().bottom <= innerHeight).length >= 4));
	}
	await edit.evaluate(el => el.scrollIntoView({ block: "center" }));
	const y = (await edit.boundingBox()).y;
	for (const action of ["Cancel", "Back", "Update Animal"]) {
		await edit.click();
		const status = page.getByLabel("Status", { exact: true });
		await status.waitFor();
		assert.equal(await page.evaluate(() => scrollY), 0);
		if (action === "Update Animal") {
			const visibility = page.getByLabel("Visibility on Fosters Needed Page", { exact: true });
			await visibility.selectOption("not_visible");
			await status.selectOption("medical_hold");
			assert.equal(await visibility.inputValue(), "not_visible");
		}
		if (action === "Back") await page.goBack();
		else await button(action).first().click();
		await page.waitForFunction(() => document.activeElement?.hasAttribute("data-edit"));
		assert.equal(page.url(), address);
		assert.ok(Math.abs((await edit.boundingBox()).y - y) <= 1);
	}
	assert.equal(writes.length, 1);
	assert.equal(writes[0].target, "review_animal_edit");
	assert.equal(writes[0].data.p_id, "19");
	assert.equal(writes[0].data.p_fields.foster_visibility, "not_visible");
});

for (const mode of ["stale", "inexact"]) {
	test("review protects the selected versions on " + mode + " response", async t => {
		const { page, button, writes } = await fixture(t, mode);
		await button("Bulk edit").click();
		await button("Select page").click();
		await button("Review (30)").waitFor();
		await button("Clear").click();
		for (const name of ["Select Kitten 1", "Select Kitten 2"]) {
			await page.getByRole("checkbox", { name, exact: true }).check();
		}
		await button("Review (2)").click();
		const dialog = page.getByRole("dialog");
		assert.ok(await button("Save changes").isDisabled());
		await page.keyboard.press("Escape");
		assert.deepEqual(writes, []);
		await button("Review (2)").click();
		await dialog.getByLabel("Life stage").selectOption("adult");
		await dialog.getByLabel("Priority").selectOption("high");
		await button("Save changes").click();
		await dialog.getByText(mode === "stale" ? /Nothing was saved/ : /Save unconfirmed/).waitFor();
		assert.ok(await button("Save changes").isDisabled());
		assert.doesNotMatch(await page.locator("body").innerText(), /private backend/);
		assert.deepEqual(writes, [{ target: "edit_roster", data: {
			p_org: "rescue", p_stage: "adult", p_priority: true, p_versions: { 1: initial, 2: initial },
		} }]);
	});
}

test("background changes require reselection and foreign group names stay hidden", async t => {
	const { page, button, rows, writes } = await fixture(t, "group");
	await page.getByText("View group").waitFor();
	await page.getByText("Unnamed · 2").waitFor();
	assert.doesNotMatch(await page.locator("body").innerText(), /Other rescue/);
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await button("Bulk edit").click();
	await page.getByRole("checkbox").first().check();
	rows[0].updated_at = "2026-01-02T00:00:00Z";
	await button("Refresh animals").click();
	await page.getByRole("alert").filter({ hasText: /Selection changed/ }).waitFor();
	assert.ok(await button("Review (1)").isDisabled());
	assert.deepEqual(writes, []);
});

test("a mismatched organization suppresses the entire list", async t => {
	const { page } = await fixture(t, "foreign");
	await page.getByText(/Unable to verify the animal list/).waitFor();
	assert.equal(await page.locator("[data-animal]").count(), 0);
});

test("a conflict needs fresh choices for exactly the same animals after a reorder", async t => {
	const { page, button, writes, address } = await fixture(t, "changed");
	await button("Bulk edit").click();
	for (const name of ["Select Kitten 1", "Select Kitten 2"]) {
		await page.getByRole("checkbox", { name, exact: true }).check();
	}
	await button("Review (2)").click();
	const dialog = page.getByRole("dialog");
	await dialog.getByLabel("Life stage").selectOption("adult");
	await dialog.getByLabel("Priority").selectOption("normal");
	await button("Save changes").click();
	await button("Review latest").waitFor();
	const changed = dialog.getByRole("listitem").first();
	assert.match(await changed.innerText(), /Updated.*Pumpkin.*was Kitten 2/);
	assert.match(await changed.innerText(), /high priority/);
	assert.equal(await button("Save changes").count(), 0);
	for (const width of [390, 768, 1280, 320]) {
		await page.setViewportSize({ width, height: 480 });
		assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
		const box = await button("Review latest").boundingBox();
		assert.ok(box.y >= 0 && box.height >= 44 && box.y + box.height <= 480);
	}
	await button("Review latest").press("Enter");
	assert.equal(writes.length, 1);
	assert.equal(await dialog.getByLabel("Life stage").inputValue(), "");
	assert.equal(await dialog.getByLabel("Priority").inputValue(), "");
	assert.ok(await button("Save changes").isDisabled());
	await dialog.getByLabel("Life stage").selectOption("adult");
	await button("Save changes").click();
	await page.getByText("Updated 2 animals.").waitFor();
	assert.equal(page.url(), address);
	assert.equal(writes.length, 2);
	assert.deepEqual(writes[1].data, { p_org: "rescue", p_stage: "adult", p_priority: null,
		p_versions: { 1: initial, 2: "2026-01-02T00:00:00.000002Z" } });
});

for (const mode of ["stale", "inexact"]) {
	test("no quick retry for " + mode + " when the selection cannot be verified", async t => {
		const { page, button, rows, writes } = await fixture(t, mode);
		await button("Bulk edit").click();
		await page.getByRole("checkbox").first().check();
		await button("Review (1)").click();
		await page.getByLabel("Life stage").selectOption("adult");
		if (mode === "stale") rows.shift();
		else rows[0].updated_at = "2026-01-02T00:00:00Z";
		await button("Save changes").click();
		await page.getByRole("dialog").getByRole("alert").waitFor();
		await page.locator('[data-animal="1"] input').waitFor({ state: mode === "stale" ? "detached" : "attached" });
		await page.locator("div.sticky").getByText(/Selection changed/).waitFor();
		assert.equal(await button("Review latest").count(), 0);
		assert.ok(await button("Save changes").isDisabled());
		await button("Close").click();
		assert.equal(writes.length, 1);
	});
}
