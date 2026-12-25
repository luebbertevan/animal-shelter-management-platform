// Production UI with separate browser contexts and one synthetic PostgREST fixture.
const { chromium } = require("playwright");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const origin = "https://app.invalid";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const badge = (page, name) => page.getByRole("link", { name, exact: true });
const slot = {
	id: "surgery", placement_review: false, organization_id: "one", foster_id: "home", animal_id: "bean", kind: "surgery",
	starts_at: "2099-02-10T17:00:00Z", location: "Clinic", revision: 1, status: "scheduled",
};

async function setup(t, appointments = [{ ...slot }]) {
	const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, channel: process.env.BROWSER_CHANNEL });
	t.after(() => browser.close());
	const state = { placement: "home", appointments, writes: [], checks: [], counts: [], lost: false, failReceipt: false, failReads: false };
	async function session(id, pathname = "/schedule") {
		const role = ["home", "next", "other"].includes(id) ? "foster" : "coordinator";
		const page = await browser.newPage({
			viewport: { width: 320, height: 620 }, timezoneId: "America/New_York", serviceWorkers: "block",
		});
		page.setDefaultTimeout(7000);
		page.on("pageerror", error => t.diagnostic(error.message));
		await page.clock.install();
		await page.routeWebSocket(/.*/, () => {});
		await page.addInitScript(id => localStorage.setItem("sb-pilot-auth-token", JSON.stringify({
			user: { id }, access_token: "fixture", refresh_token: "fixture", expires_at: Math.floor(Date.now()/1000)+3600,
		})), id);
		await page.route("**/*", async route => {
			const req = route.request();
			const url = new URL(req.url());
			if (url.origin === origin) {
				const file = req.isNavigationRequest() ? "index.html" : url.pathname.slice(1);
				return route.fulfill({ path: path.join(__dirname, "../dist", file) }).catch(() => route.abort());
			}
			if (url.origin !== "https://pilot.invalid") return route.abort();
			const target = url.pathname.split("/").pop();
			const q = Object.fromEntries(url.searchParams);
			const reply = (json, status = 200) => route.fulfill({ json, status });
			if (req.method() === "POST") {
				const data = req.postDataJSON();
				state.writes.push({ target, id, data });
				let row = appointments.find(a => a.id === data.p_id);
				if (target === "book_appointment") {
					if (!row) {
						row = { ...slot, id: data.p_id, foster_id: data.p_foster_id, animal_id: data.p_animal_id,
							location: data.p_location, starts_at: data.p_starts_at, kind: data.p_kind };
						appointments.push(row);
					}
				} else {
					if (!row || row.revision !== data.p_revision || row.status === "cancelled" ||
						(row.placement_review && data.p_status !== "cancelled")) {
						return reply({ code: "P0001", message: "Refresh" }, 400);
					}
					if (target === "schedule_appointment") {
						Object.assign(row, { starts_at: data.p_starts_at, location: data.p_location, status: "scheduled" });
					} else if (target === "respond_to_appointment") row.status = data.p_status;
					else return reply({}, 400);
					row.revision++;
				}
				return state.lost ? route.abort("failed") : reply(row);
			}
			if (target === "profiles") return reply(q.id ? { id, role, organization_id: "one" } : [
				{ id: "home", full_name: "Test Foster" }, { id: "next", full_name: "Next Household" },
			]);
			if (target === "animals") {
				if (role === "foster" && q.current_foster_id !== "eq." + state.placement) return reply([]);
				return reply([{ id: "bean", current_foster_id: state.placement, name: "Bean" }]);
			}
			if (target !== "appointments") return reply([]);
			const rows = appointments.filter(a => q.organization_id === "eq." + a.organization_id &&
				(!q.foster_id || q.foster_id === "eq." + a.foster_id) && (!q.status || (q.status === "neq.cancelled" ? a.status !== "cancelled" : q.status === "eq." + a.status)) &&
				(!q.or || a.status === "change_requested" || a.placement_review) &&
				(!q.placement_review || q.placement_review === "eq." + a.placement_review) &&
				(!q.id || q.id === "eq." + a.id) && (!q.starts_at || Date.parse(a.starts_at) > Date.parse(q.starts_at.slice(3))));
			if (req.method() === "HEAD") {
				state.counts.push({ id, q });
				return route.fulfill({ status: state.failReads ? 503 : 200, headers: { "access-control-expose-headers": "Content-Range", "content-range": "*/" + rows.length } });
			}
			if (q.id) state.checks.push(q);
			if (state.failReads || (q.id && state.failReceipt)) return reply({}, 400);
			return reply(rows);
		});
		await page.goto(origin + pathname);
		if (pathname === "/schedule") await page.getByRole("button", { name: "Upcoming" }).waitFor();
		return page;
	}
	return { session, state };
}

async function reschedule(page, location) {
	await button(page, "Reschedule").click();
	await page.getByLabel("Date and time (Mountain)").fill("2099-02-12T09:30");
	await page.getByLabel("Location", { exact: true }).fill(location);
	await button(page, "Save appointment").click();
	await page.getByText(location, { exact: true }).waitFor();
}

test("a second coordinator reschedules during cancellation and the original prompt expires", async t => {
	const { session, state } = await setup(t);
	const first = await session("lead");
	const second = await session("backup");
	await button(first, "Cancel appointment").click();
	await button(first, "Confirm cancellation").waitFor();
	state.lost = true;
	await reschedule(second, "New clinic");
	await first.clock.fastForward(31_000);
	await first.getByText("New clinic", { exact: true }).waitFor();
	await first.getByText(/before cancelling/).waitFor();
	assert.equal(await button(first, "Confirm cancellation").count(), 0);
	assert.equal(state.writes.length, 1);
	await button(first, "Cancel appointment").click();
	await button(first, "Confirm cancellation").click();
	await first.getByText("Cancelled", { exact: true }).waitFor();
	assert.equal(state.writes[1].data.p_revision, 2);
	assert.equal(state.checks.length, 2);
	assert.equal(await first.getByRole("alert").count(), 0);
});

test("a stale foster confirmation fails and the new time requires a fresh response", async t => {
	const { session, state } = await setup(t);
	const home = await session("home");
	const lead = await session("lead");
	await button(home, "Confirm").waitFor();
	await reschedule(lead, "Updated location");
	await button(home, "Confirm").click();
	await home.getByText(/Review the latest schedule/).waitFor();
	await home.getByText("Updated location").waitFor();
	await home.getByRole("alert").getByText("Time and location changed.").waitFor();
	assert.doesNotMatch(await home.locator("main").innerText(), /Clinic/);
	assert.equal(state.appointments[0].status, "scheduled");
	state.lost = true;
	await button(home, "Confirm").click();
	await home.getByText("Confirmed", { exact: true }).waitFor();
	assert.deepEqual(state.writes.map(w => w.data.p_revision), [1,1,2]);
	assert.equal(await home.getByRole("alert").count(), 0);
	await badge(home, "Schedule").waitFor();
});

for (const kind of ["supply_pickup", "supply_dropoff"]) {
	test(kind + " retries one booking, recovers a lost change request and updates both badges", async t => {
		const { session, state } = await setup(t, []);
		const lead = await session("lead");
		const home = await session("home");
		await home.getByText(/No upcoming/).waitFor();
		await button(lead, "New appointment").click();
		await lead.getByLabel("Appointment type").selectOption(kind);
		await lead.getByRole("combobox", { name: "Foster" }).selectOption("home");
		await lead.getByLabel("Date and time (Mountain)").fill("2099-02-10T10:00");
		await lead.getByLabel("Location", { exact: true }).fill("Office");
		state.lost = state.failReceipt = true;
		await button(lead, "Save appointment").click();
		await lead.getByText(/Could not verify/).waitFor();
		assert.equal(await lead.getByLabel("Location", { exact: true }).inputValue(), "Office");
		state.failReceipt = false;
		await button(lead, "Save appointment").click();
		await button(lead, "Reschedule").waitFor();
		assert.deepEqual(state.writes[0], state.writes[1]);
		assert.equal(state.writes[0].target, "book_appointment");
		assert.equal(state.writes[0].data.p_animal_id, null);
		assert.equal(state.appointments.length, 1);
		await home.clock.fastForward(31_000);
		await badge(home, "Schedule, 1 awaiting confirmation").waitFor();
		await home.getByText(kind === "supply_pickup" ? "Supply pickup" : "Supply drop-off").waitFor();
		await button(home, "Request change").click();
		await home.getByText("Change requested", { exact: true }).waitFor();
		await lead.clock.fastForward(31_000);
		await badge(lead, "Schedule, 1 appointment to review").waitFor();
		await lead.getByText("1 change request to review").waitFor();
		assert.equal(state.writes.length, 3);
		assert.equal(state.checks.length, 3);
		for (const q of state.checks) {
			assert.equal(q.id, "eq." + state.appointments[0].id);
			assert.equal(q.foster_id, "eq.home");
			assert.equal(q.organization_id, "eq.one");
		}
		assert.ok(state.counts.every(({ id, q }) => q.organization_id === "eq.one" &&
			q.starts_at.startsWith("gt.") && q.select === "id" && (id === "home" ?
				q.foster_id === "eq.home" && q.status === "eq.scheduled" && q.placement_review === "eq.false" :
					q.status === "neq.cancelled" && q.or === "(status.eq.change_requested,placement_review.eq.true)")));
		assert.ok(await lead.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	});
}

test("a pickup edit keeps the household visible and only offers time and location", async t => {
	const { session, state } = await setup(t, [{ ...slot, kind: "supply_pickup", animal_id: null }]);
	const lead = await session("lead");
	await button(lead, "Reschedule").press("Enter");
	const form = lead.locator("form");
	await form.getByText("Supply pickup · Test Foster").waitFor();
	assert.equal(await form.getByRole("combobox").count(), 0);
	for (const width of [320, 390, 768, 1280]) {
		await lead.setViewportSize({ width, height: 568 });
		assert.ok(await lead.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		const save = await button(form, "Save appointment").boundingBox();
		assert.ok(save.height >= 44 && save.y + save.height < 400);
	}
	await form.getByLabel("Location", { exact: true }).fill("West desk");
	await button(form, "Save appointment").click();
	await lead.getByText("West desk", { exact: true }).waitFor();
	assert.equal(state.writes.length, 1);
	assert.equal(state.writes[0].data.p_foster_id, "home");
	assert.equal(state.writes[0].data.p_kind, "supply_pickup");
	assert.equal(state.writes[0].data.p_animal_id, null);
});

test("a changed appointment blocks stale edits but preserves the location draft", async t => {
	const { session, state } = await setup(t);
	const lead = await session("lead");
	await button(lead, "Reschedule").click();
	const location = lead.getByLabel("Location", { exact: true });
	await location.fill("New draft");
	const home = await session("home");
	await button(home, "Request change").click();
	await home.getByText("Change requested").waitFor();
	await lead.clock.fastForward(31_000);
	await lead.getByText(/changed while you were editing/).waitFor();
	assert.equal(await location.inputValue(), "New draft");
	assert.ok(await button(lead, "Save appointment").isDisabled());
	await button(lead, "Discard").click();
	await button(lead, "Reschedule").waitFor();
	assert.equal(state.writes.length, 1);
});

test("failed polling marks the schedule unknown and blocks stale actions until retry", async t => {
	const { session, state } = await setup(t);
	const home = await session("home");
	await badge(home, "Schedule, 1 awaiting confirmation").waitFor();
	await button(home, "Confirm").waitFor();
	state.failReads = true;
	await home.clock.fastForward(31_000);
	await badge(home, "Schedule, status unavailable").waitFor();
	await button(home, "Retry").waitFor();
	assert.ok(await button(home, "Confirm").isDisabled());
	assert.doesNotMatch(await home.locator("main").innerText(), /Clinic|Bean/);
	state.failReads = false;
	await button(home, "Retry").click();
	await button(home, "Retry").waitFor({ state: "hidden" });
	await badge(home, "Schedule, 1 awaiting confirmation").waitFor();
	assert.ok(await button(home, "Confirm").isEnabled());
	assert.equal(state.writes.length, 0);
});

test("a coordinator sees a foster change request from the dashboard without opening the schedule", async t => {
	const { session, state } = await setup(t);
	const lead = await session("lead", "/dashboard");
	await badge(lead, "Schedule").waitFor();
	const home = await session("home");
	await button(home, "Request change").click();
	await home.getByText("Change requested", { exact: true }).waitFor();
	await lead.clock.fastForward(31_000);
	const pending = badge(lead, "Schedule, 1 appointment to review");
	await pending.waitFor();
	assert.equal(new URL(lead.url()).pathname, "/dashboard");
	assert.ok(await lead.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await pending.click();
	await lead.getByText("1 change request to review").waitFor();
	await reschedule(lead, "New location");
	await badge(lead, "Schedule").waitFor();
	assert.equal(state.writes.length, 2);
	await home.clock.fastForward(31_000);
	await home.getByText("New location", { exact: true }).waitFor();
	await badge(home, "Schedule, 1 awaiting confirmation").waitFor();
});

test("reassigned surgery stays with the original participant until cancelled and booked separately", async t => {
	const { session, state } = await setup(t);
	const home = await session("home");
	const lead = await session("lead");
	await button(home, "Confirm").waitFor();
	await button(lead, "Reschedule").waitFor();
	state.placement = "next";
	Object.assign(state.appointments[0], { placement_review: true, revision: 2 });
	await Promise.all([home.clock.fastForward(31_000), lead.clock.fastForward(31_000)]);
	await home.getByText(/visit is on hold/).waitFor();
	await badge(home, "Schedule").waitFor();
	assert.equal(await button(home, "Confirm").count(), 0);
	assert.equal(await button(home, "Request change").count(), 0);
	assert.doesNotMatch(await home.locator("main").innerText(), /Next Household|Clinic/);
	await badge(lead, "Schedule, 1 appointment to review").waitFor();
	await lead.getByText("Current foster · Next Household").waitFor();
	await lead.getByText("Originally booked with Test Foster").waitFor();
	assert.equal(await button(lead, "Reschedule").count(), 0);
	assert.equal(await lead.getByRole("link", { name: "Review animal" }).getAttribute("href"), "/animals/bean");
	assert.ok(await lead.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	const next = await session("next");
	await next.getByText("No upcoming appointments.").waitFor();
	await button(lead, "Cancel appointment").click();
	await button(lead, "Confirm cancellation").click();
	await lead.getByText("Cancelled", { exact: true }).waitFor();
	await badge(lead, "Schedule").waitFor();
	await button(lead, "New appointment").click();
	await lead.getByRole("combobox", { name: "Foster" }).selectOption("next");
	await lead.getByRole("combobox", { name: "Animal" }).selectOption("bean");
	await lead.getByLabel("Date and time (Mountain)").fill("2099-02-12T09:30");
	await lead.getByLabel("Location", { exact: true }).fill("Second office");
	await button(lead, "Save appointment").click();
	await lead.getByText("Second office").waitFor();
	await Promise.all([home.clock.fastForward(31_000), next.clock.fastForward(31_000)]);
	await home.getByText("Cancelled", { exact: true }).waitFor();
	assert.doesNotMatch(await home.locator("main").innerText(), /Second office|Next Household/);
	await next.getByText("Second office").waitFor();
	assert.doesNotMatch(await next.locator("main").innerText(), /Clinic|Cancelled|Test Foster/);
	await button(next, "Confirm").click();
	await next.getByText("Confirmed", { exact: true }).waitFor();
	const other = await session("other");
	await other.getByText("No upcoming appointments.").waitFor();
	assert.equal(state.appointments.length, 2);
	assert.equal(state.appointments[0].foster_id, "home");
	assert.equal(state.appointments[0].status, "cancelled");
	assert.equal(state.appointments[1].foster_id, "next");
	assert.notEqual(state.appointments[1].id, state.appointments[0].id);
	assert.equal(state.writes.length, 3);
});

test("a return during an open editor preserves the draft but prevents the old visit being saved", async t => {
	const { session, state } = await setup(t, [{ ...slot, status: "confirmed" }]);
	const lead = await session("lead");
	await button(lead, "Reschedule").click();
	const location = lead.getByLabel("Location", { exact: true });
	await location.fill("Draft only");
	state.placement = null;
	Object.assign(state.appointments[0], { placement_review: true, revision: 2 });
	await lead.clock.fastForward(31_000);
	await lead.getByText("No current foster.").waitFor();
	await lead.getByText("1 surgery needs placement review").waitFor();
	assert.equal(await location.inputValue(), "Draft only");
	assert.ok(await button(lead, "Save appointment").isDisabled());
	await button(lead, "Discard").click();
	await button(lead, "Cancel appointment").waitFor();
	assert.equal(await button(lead, "Reschedule").count(), 0);
	assert.equal(state.writes.length, 0);
});

test("a former foster cannot confirm from a stale tab before the next refresh", async t => {
	const { session, state } = await setup(t);
	const home = await session("home");
	await button(home, "Confirm").waitFor();
	state.placement = "next";
	Object.assign(state.appointments[0], { placement_review: true, revision: 2 });
	await button(home, "Confirm").click();
	await home.getByText(/visit is on hold/).waitFor();
	await home.getByText(/Review the latest schedule/).waitFor();
	assert.equal(state.writes[0].data.p_revision, 1);
	assert.equal(state.appointments[0].status, "scheduled");
	assert.equal(await button(home, "Confirm").count(), 0);
});

test("an unverified placement never offers a response", async t => {
	const { session, state } = await setup(t);
	state.placement = null;
	const home = await session("home");
	await home.getByText(/Placement could not be verified/).waitFor();
	assert.equal(await button(home, "Confirm").count(), 0);
	assert.equal(state.writes.length, 0);
});

test("a mixed agenda separates review from confirmation and keeps a conflict with its booking", async t => {
	const pickup = { ...slot, id: "pickup", kind: "supply_pickup", animal_id: null, location: "Supply desk" };
	const drop = { ...pickup, id: "drop", kind: "supply_dropoff", status: "change_requested", location: "South entrance" };
	const { session, state } = await setup(t, [
		{ ...slot, placement_review: true, status: "change_requested" }, pickup, drop,
		{ ...pickup, id: "old", location: "Old office", status: "cancelled" },
	]);
	const lead = await session("lead");
	const home = await session("home");
	await badge(lead, "Schedule, 2 appointments to review").waitFor();
	await badge(home, "Schedule, 1 awaiting confirmation").waitFor();
	await button(lead, "Needs review").press("Enter");
	await lead.getByText("1 surgery needs placement review").waitFor();
	await lead.getByText("1 change request to review").waitFor();
	assert.equal(await lead.locator("main li").count(), 2);
	assert.doesNotMatch(await lead.locator("main").innerText(), /Supply desk|Old office/);
	await button(home, "To confirm").click();
	await home.getByRole("group", { name: /Supply pickup.*Supply desk/ }).waitFor();
	assert.equal(await home.locator("main li").count(), 1);
	for (const width of [320, 390, 768, 1280]) {
		for (const page of [lead, home]) {
			await page.setViewportSize({ width, height: 568 });
			assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
		}
	}
	await button(home, "Upcoming").click();
	await home.getByText(/visit is on hold/).waitFor();
	Object.assign(pickup, { revision: 2, location: "North entrance" });
	const row = home.locator("main li").filter({ hasText: "Supply pickup" });
	await button(row, "Confirm").click();
	const conflict = row.getByRole("alert");
	await conflict.getByText("Location changed.").waitFor();
	await row.getByText("North entrance").waitFor();
	assert.ok(await conflict.evaluate(el => document.activeElement === el));
	assert.equal(await home.getByRole("alert").count(), 1);
	await button(row, "Confirm").click();
	await row.getByText("Confirmed", { exact: true }).waitFor();
	await button(home, "To confirm").click();
	await home.getByText("No appointments need confirmation.").waitFor();
	await badge(home, "Schedule").waitFor();
	assert.deepEqual(state.writes.map(w => [w.data.p_id, w.data.p_revision]), [["pickup",1],["pickup",2]]);
	assert.equal(drop.status, "change_requested");
});

test("unverified surgery details stay hidden while a supply drop-off remains actionable", async t => {
	const { session, state } = await setup(t, [
		{ ...slot }, { ...slot, id: "drop", kind: "supply_dropoff", animal_id: null, location: "Lobby" },
	]);
	state.placement = "next";
	const home = await session("home");
	await home.getByText(/Placement could not be verified/).waitFor();
	assert.doesNotMatch(await home.locator("main").innerText(), /Clinic|Bean/);
	await home.getByText("Lobby").waitFor();
	await button(home, "Confirm").click();
	await home.getByText("Confirmed", { exact: true }).waitFor();
	assert.deepEqual(state.writes.map(w => w.data.p_id), ["drop"]);
});

test("a filtered receipt expires when a reschedule requires a new confirmation", async t => {
	const { session, state } = await setup(t, [
		{ ...slot, kind: "supply_dropoff", animal_id: null, location: "Door A" },
	]);
	const home = await session("home");
	await button(home, "To confirm").click();
	await button(home, "Confirm").click();
	const receipt = home.getByRole("status").filter({ hasText: "Confirmed · Supply drop-off" });
	await receipt.waitFor();
	await home.getByText("No appointments need confirmation.").waitFor();
	Object.assign(state.appointments[0], { revision: 3, status: "scheduled", location: "Door B" });
	await home.clock.fastForward(31_000);
	await home.getByText("Door B").waitFor();
	assert.equal(await receipt.count(), 0);
	await button(home, "Confirm").waitFor();
	assert.equal(state.writes.length, 1);
});

test("a malformed appointment time cannot leave an actionable or empty schedule", async t => {
	const { session, state } = await setup(t, [{ ...slot, starts_at: "invalid" }]);
	const home = await session("home");
	await button(home, "Retry").waitFor();
	assert.equal(await home.getByText("No upcoming appointments.").count(), 0);
	assert.equal(await button(home, "Confirm").count(), 0);
	state.appointments[0].starts_at = slot.starts_at;
	await button(home, "Retry").click();
	await button(home, "Confirm").waitFor();
	assert.equal(state.writes.length, 0);
});

test("a pending change is distinct from a new time, including after reload", async t => {
	const { session } = await setup(t);
	const home = await session("home");
	await button(home, "Request change").click();
	const guidance = home.getByText(/The time hasn’t changed/);
	await guidance.waitFor();
	await home.reload();
	await guidance.waitFor();
	await button(home, "Confirm").click();
	await home.getByText("Confirmed", { exact: true }).waitFor();
	assert.equal(await guidance.count(), 0);
});

test("malformed appointment details never appear or offer actions", async t => {
	const { session } = await setup(t, [{ ...slot, animal_id: null }]);
	const page = await session("home");
	await button(page, "Retry").waitFor();
	assert.doesNotMatch(await page.locator("main").innerText(), /Clinic|Bean/);
	assert.equal(await button(page, "Confirm").count(), 0);
});
