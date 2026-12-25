// From foster-app after a production build with dependencies installed and Playwright + Chromium available:
// node --test tests/mobile-chat.test.mjs (optional CHROMIUM_PATH for system Chromium).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");

let server, browser, origin;
before(async () => {
	server = await createServer({
		configFile: false,
		envFile: false,
		define: {
			"import.meta.env.VITE_SUPABASE_URL": JSON.stringify("https://fixture.invalid"),
			"import.meta.env.VITE_SUPABASE_ANON_KEY": JSON.stringify("fixture"),
		},
		server: { host: "127.0.0.1", port: 0, hmr: false },
		optimizeDeps: { entries: ["tests/chat-fixture.jsx"], include: ["react/jsx-dev-runtime"] },
	});
	await server.listen();
	origin = server.resolvedUrls.local[0];
	browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
});
after(async () => {
	await browser?.close();
	await server?.close();
});

const longName = "Foster".repeat(40);
const chats = ["a", "b"].map(id => ({
	id, type: "foster_chat", foster_profile_id: id, organization_id: "rescue",
	profiles: { full_name: id === "a" ? longName : "Foster B" },
}));

async function openChat(t, width, mode = "") {
	const page = await browser.newPage({
		viewport: { width, height: 640 }, hasTouch: width < 1024,
	});
	t.after(() => page.close());
	page.setDefaultTimeout(8000);
	page.on("pageerror", err => t.diagnostic(err.stack));
	const posts = [], uploads = [], checks = [], inbox = [];
	const incoming = new Map();
	if (mode.includes("unread")) incoming.set("b", "initial");
	if (mode.includes("foster")) incoming.set("a", "initial");
	await page.routeWebSocket(/.*/, () => {});
	await page.route("**/*", async route => {
		const req = route.request();
		const url = new URL(req.url());
		if (url.href.startsWith(origin)) {
			if (req.isNavigationRequest()) return route.fulfill({
				contentType: "text/html",
				body: '<div id="root"></div><script type="module" src="/tests/chat-fixture.jsx"></script>',
			});
			return route.continue();
		}
		if (url.host !== "fixture.invalid") return route.abort();
		const reply = (json, status = 200) => route.fulfill({ json, status });
		const id = url.searchParams.get("id")?.slice(3);
		if (url.pathname.endsWith("/conversations")) {
			if (url.searchParams.has("messages.limit")) {
				inbox.push(url.searchParams);
				if (mode === "offline") return reply({ message: "unavailable" }, 403);
				return reply(chats.map(({ id }) => ({
					id, messages: incoming.has(id) ? [{ id: incoming.get(id) }] : [],
				})));
			}
			if (url.searchParams.get("select") === "id") return reply([{ id: "a" }]);
			if (mode.includes("foster")) {
				const actor = url.searchParams.get("foster_profile_id")?.slice(3);
				return reply({ ...chats[0], foster_profile_id: actor });
			}
			return reply(id ? chats.find(c => c.id === id) : chats);
		}
		if (url.pathname.startsWith("/storage/")) {
			uploads.push(url.pathname);
			if (url.pathname.endsWith(".jpg") && uploads.filter(path => path.endsWith(".jpg")).length === 1) return reply({ message: "fixture failure" }, 400);
			return reply({ Key: url.pathname });
		}
		if (!url.pathname.endsWith("/messages")) return reply([]);
		if (req.method() === "POST") {
			posts.push(req.postDataJSON());
			if (mode === "conflict") return reply({ code: "23505" }, 409);
			if (mode === "lost") {
				if (posts.length === 1) return route.abort();
				return reply({ code: "23505", message: "duplicate" }, 409);
			}
			if (mode === "reject" && posts.length === 1) return reply({ message: "denied" }, 403);
			return reply(null, 201);
		}
		if (id) {
			checks.push(url.searchParams);
			return reply(mode === "conflict" ? { ...posts[0], content: "different" } : posts[0]);
		}
		return reply([{
			conversation_id: url.searchParams.get("conversation_id")?.slice(3),
			id: "initial", sender_id: "other", profiles: { full_name: longName },
			content: "hello\n" + "x".repeat(500), created_at: "2026-01-01T12:00:00Z",
			message_links: [],
		}]);
	});
	if (mode === "switch") await page.clock.install();
	await page.goto(origin + "?" + mode);
	const input = page.getByRole("textbox", { name: "Message" });
	if (mode.includes("inbox")) await page.getByRole("textbox", { name: "Find a chat" }).waitFor();
	else await input.waitFor();
	return { page, input, posts, uploads, checks, inbox, incoming };
}

for (const width of [320, 390, 768, 1280]) {
	test(`chat fits at ${width}px with long names and unbroken text`, async t => {
		const { page, input, posts } = await openChat(t, width, width === 390 ? "foster" : "");
		await page.getByText(/^hello/).waitFor();
		await input.fill("check");
		await input.press(width < 1024 ? "Enter" : "Shift+Enter");
		assert.equal(await input.inputValue(), "check\n");
		assert.equal(posts.length, 0);
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
		assert.ok(await page.getByText(/^hello/).evaluate(el => el.scrollWidth <= el.clientWidth));
		const send = page.getByRole("button", { name: "Send", exact: true });
		const box = await send.boundingBox();
		assert.ok(box.height >= 44 && box.x + box.width <= width && box.y + box.height <= 640);
		if (width < 1024) await send.click();
		else await input.press("Enter");
		await page.waitForFunction(() => document.querySelector("textarea").value === "");
		assert.equal(posts.length, 1);
	});
}

test("lost response retries with one id and scoped confirmation", async t => {
	const { page, input, posts, checks } = await openChat(t, 320, "lost");
	await input.fill("Synthetic update");
	await page.getByRole("button", { name: "Send" }).click();
	await page.getByRole("alert").waitFor();
	assert.equal(await input.inputValue(), "Synthetic update");
	await page.getByRole("button", { name: "Retry" }).click();
	await page.waitForFunction(() => document.querySelector("textarea").value === "");
	assert.equal(posts.length, 2);
	assert.ok(posts[0].id);
	assert.deepEqual(posts[0], posts[1]);
	assert.equal(checks[0].get("sender_id"), "eq.tester");
	assert.equal(checks[0].get("conversation_id"), "eq.a");
	assert.equal(checks[0].get("id"), "eq." + posts[0].id);
});

test("editing a rejected draft starts a new send", async t => {
	const { page, input, posts } = await openChat(t, 390, "reject");
	await input.fill("first");
	await page.getByRole("button", { name: "Send" }).click();
	await page.getByRole("alert").waitFor();
	await input.fill("revised");
	await page.getByRole("button", { name: "Send" }).click();
	await page.waitForFunction(() => document.querySelector("textarea").value === "");
	assert.notEqual(posts[0].id, posts[1].id);
	assert.equal(posts[1].content, "revised");
});

test("partial photo failure holds the message and reuses completed uploads", async t => {
	const { page, input, posts, uploads } = await openChat(t, 320);
	await input.fill("photos");
	await page.locator('input[type="file"]').setInputFiles(["a.png", "b.jpg"].map(name => ({
		name, mimeType: name.endsWith(".png") ? "image/png" : "image/jpeg", buffer: Buffer.from("synthetic"),
	})));
	await page.getByRole("button", { name: "Send" }).click();
	await page.getByText(/Photo upload failed/).waitFor();
	assert.equal(posts.length, 0);
	assert.equal(await page.getByRole("button", { name: /^Remove/ }).count(), 2);
	await page.getByRole("button", { name: "Retry" }).click();
	await page.waitForFunction(() => document.querySelector("textarea").value === "");
	assert.equal(uploads.length, 3);
	assert.equal(posts.length, 1);
	assert.equal(new Set(posts[0].photo_urls).size, 2);
	// The uploads run concurrently. Match by file type, never arrival order.
	const first = uploads.filter(url => url.endsWith(".png"));
	assert.equal(first.length, 1);
	assert.ok(posts[0].photo_urls[0].endsWith(first[0].split("/").pop()));
	assert.ok(posts[0].photo_urls[1].endsWith(uploads[2].split("/").pop()));
	for (const url of uploads) assert.match(url, /\/[0-9a-f-]{36}_photo\.(png|jpg)$/);
});

test("switching to a cached conversation never carries over a draft", async t => {
	const { page, input } = await openChat(t, 1280, "sidebar");
	await page.getByRole("button", { name: "Foster B" }).click();
	await page.getByRole("heading", { name: "Foster B" }).waitFor();
	await input.fill("B only");
	await page.getByRole("button", { name: longName }).click();
	await page.getByRole("heading", { name: longName }).waitFor();
	assert.equal(await input.inputValue(), "");
});

test("a conflicting id alone is not proof of delivery", async t => {
	const { page, input, checks } = await openChat(t, 320, "conflict");
	await input.fill("keep me");
	await page.getByRole("button", { name: "Send" }).click();
	await page.getByRole("alert").waitFor();
	assert.equal(checks.length, 1);
	assert.equal(await input.inputValue(), "keep me");
	assert.ok(await page.getByRole("button", { name: "Retry" }).isEnabled());
});

test("IME confirmation does not send and back-to-back submissions insert once", async t => {
	const { input, posts, page } = await openChat(t, 1280);
	await input.fill("draft");
	const composing = await input.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown", {
		key: "Enter", isComposing: true, bubbles: true, cancelable: true,
	})));
	assert.equal(composing, true);
	await input.evaluate(el => {
		el.form.requestSubmit();
		el.form.requestSubmit();
	});
	await page.waitForFunction(() => document.querySelector("textarea").value === "");
	assert.equal(posts.length, 1);
});

test("inbox shows unread chats, survives reload and isolates accounts", async t => {
	const { page, inbox, incoming } = await openChat(t, 1280, "sidebar-unread");
	const badge = page.getByRole("button", { name: "Chat, 1 unread conversation", exact: true });
	const clear = page.getByRole("button", { name: "Chat", exact: true });
	await badge.waitFor();
	assert.equal(inbox[0].get("messages.sender_id"), "neq.tester");
	assert.equal(inbox[0].get("organization_id"), "eq.rescue");
	assert.equal(inbox[0].get("messages.limit"), "1");
	assert.equal(inbox[0].get("messages.order"), "created_at.desc,id.desc");
	assert.equal(inbox[0].get("select"), "id,messages(id)");
	await page.getByRole("button", { name: "Foster B Unread" }).click();
	await clear.waitFor();
	await page.reload();
	await page.getByRole("button", { name: "Foster B", exact: true }).waitFor();
	await page.waitForFunction(() => localStorage.getItem("fosty:read:rescue:tester:b") === "initial");
	await page.goto(origin + "?sidebar-unread-second");
	await badge.waitFor();
	assert.equal(inbox.at(-1).get("messages.sender_id"), "neq.second");
	incoming.set("b", "newer");
	await page.goto(origin + "?sidebar-unread");
	await badge.waitFor();
	await page.getByRole("button", { name: "Foster B Unread" }).click();
	await page.getByRole("heading", { name: "Foster B" }).waitFor();
	await page.getByText(/^hello/).waitFor();
	// The inbox is ahead of the message list. Opening a stale thread cannot clear it.
	assert.ok(await badge.isVisible());
	assert.equal(await page.evaluate(() => localStorage.getItem("fosty:read:rescue:tester:b")), "initial");
});

test("mobile foster reads only their own thread and only in a visible tab", async t => {
	const { page, inbox } = await openChat(t, 320, "foster");
	await page.waitForFunction(() => localStorage.getItem("fosty:read:rescue:tester:a") === "initial");
	assert.equal(inbox[0].get("type"), "eq.foster_chat");
	assert.equal(inbox[0].get("foster_profile_id"), "eq.tester");
	await page.addInitScript(() => {
		Object.defineProperty(document, "hidden", { value: true, configurable: true });
	});
	await page.goto(origin + "?foster-second");
	await page.getByRole("button", { name: /1 unread/ }).waitFor();
	await page.getByText(/^hello/).waitFor();
	assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
	await page.evaluate(() => {
		delete document.hidden;
		document.dispatchEvent(new Event("visibilitychange"));
	});
	await page.waitForFunction(() => localStorage.getItem("fosty:read:rescue:second:a") === "initial");
});

test("alert lookup failure keeps chat usable and exposes unknown status", async t => {
	const { page, input } = await openChat(t, 390, "offline");
	await page.getByRole("button", { name: "Chat, unread status unavailable" }).waitFor();
	await input.fill("still usable");
	assert.equal(await input.inputValue(), "still usable");
});

test("polling finds a missed insert and a live account switch isolates cached chat and drafts", async t => {
	const { page, input, incoming } = await openChat(t, 390, "switch");
	await page.getByText(/^hello/).waitFor();
	await input.fill("first account only");
	incoming.set("a", "initial");
	await page.clock.fastForward(31_000);
	await page.waitForFunction(() => localStorage.getItem("fosty:read:rescue:tester:a") === "initial");
	// Hold the next account's lookup. Neither the previous data nor draft may appear.
	let release;
	const blocked = new Promise(resolve => { release = resolve; });
	await page.route("**/rest/v1/conversations?*", async route => {
		if (new URL(route.request().url()).searchParams.get("id")) await blocked;
		return route.fallback();
	});
	await page.evaluate(() => window.dispatchEvent(new Event("switch-account")));
	await page.getByRole("button", { name: /1 unread/ }).waitFor();
	assert.equal(await page.getByText(/^hello/).count(), 0);
	assert.equal(await input.count(), 0);
	release();
	await input.waitFor();
	assert.equal(await input.inputValue(), "");
	await page.waitForFunction(() => localStorage.getItem("fosty:read:rescue:second:a") === "initial");
});

test("the production service worker keeps private REST responses out of the offline cache", async t => {
	const { preview } = await import("vite");
	const app = await preview({
		configFile: false, envFile: false,
		preview: { host: "127.0.0.1", port: 0 },
	});
	t.after(() => app.close());
	const page = await browser.newPage();
	t.after(() => page.close());
	const local = app.resolvedUrls.local[0];
	const api = "https://pilot-fixture.supabase.co/rest/v1/messages";
	let online = true;
	await page.context().route("**/*", route => {
		const url = route.request().url();
		if (url.startsWith(local)) return route.continue();
		if (url !== api || !online) return route.abort();
		return route.fulfill({
			json: [{ id: "synthetic" }],
			headers: { "access-control-allow-origin": "*" },
		});
	});
	// Start with a blank same-origin document and install the built worker.
	await page.goto(local + "manifest.json");
	await page.evaluate(async () => {
		await navigator.serviceWorker.register("/sw.js");
		await navigator.serviceWorker.ready;
	});
	await page.waitForFunction(() => !!navigator.serviceWorker.controller, null, { timeout: 8000 });
	const fetchInbox = () => page.evaluate(async url => {
		try { return await (await fetch(url)).json(); }
		catch { return null; }
	}, api);
	assert.deepEqual(await fetchInbox(), [{ id: "synthetic" }]);
	assert.equal(await page.evaluate(async url => !!(await caches.match(url)), api), false);
	await page.evaluate(async url => {
		const legacy = await caches.open("supabase-data");
		await legacy.put(url, Response.json([{ id: "previous-user" }]));
	}, api);
	online = false;
	assert.equal(await fetchInbox(), null);
	assert.ok(await page.evaluate(async () => !!(await caches.match("/index.html", { ignoreSearch: true }))));
});

test("a stale household or staff chat response never mounts the reader or composer", async t => {
	const { page, input } = await openChat(t, 390, "foster");
	await page.waitForFunction(() => localStorage.getItem("fosty:read:rescue:tester:a") === "initial");
	let reads = 0;
	await page.route("**/messages?*", route => {
		reads++;
		return route.fulfill({ json: [] });
	});
	let stale;
	await page.route("**/conversations?*", route => {
		const q = new URL(route.request().url()).searchParams;
		if (!q.has("id")) return route.fallback();
		assert.equal(q.get("foster_profile_id"), "eq.tester");
		assert.equal(q.get("type"), "eq.foster_chat");
		return route.fulfill({ json: { ...chats[0], foster_profile_id: "tester", ...stale } });
	});
	for (stale of [{ foster_profile_id: "previous" }, { type: "coordinator_group" },
		{ organization_id: "different" }, { id: "b" }]) {
		await page.reload();
		await page.getByText("Could not open this chat for your account.").waitFor();
		assert.equal(await input.count(), 0);
		assert.equal(reads, 0);
	}
	stale = {};
	await page.getByRole("button", { name: "Retry" }).click();
	await input.waitFor();
});

test("a mixed message page never displays another thread's text", async t => {
	const { page } = await openChat(t, 390, "foster");
	await page.route("**/messages?*", route => route.fulfill({
		json: [{ id: "wrong", conversation_id: "b", content: "Previous household" }],
	}));
	await page.reload();
	await page.getByText(/Could not verify the messages/).waitFor();
	assert.equal(await page.getByText("Previous household").count(), 0);
});

async function interruptedTags(t, width) {
	const { page, input, posts } = await openChat(t, width);
	const animal = { id: "bean", organization_id: "rescue", name: "Bean", status: "in_foster" };
	const batches = [];
	const state = { animal, receipt: "wrong", batches };
	await page.route("**/rest/v1/animals?*", route => {
		const single = new URL(route.request().url()).searchParams.has("id");
		return route.fulfill({ json: single ? state.animal : [animal] });
	});
	await page.route("**/rest/v1/message_links*", route => {
		const req = route.request();
		if (req.method() === "POST") {
			batches.push(req.postDataJSON());
			return route.fulfill({ status: 409, json: { code: "23505" } });
		}
		const [link] = batches[0];
		const q = new URL(req.url()).searchParams;
		assert.equal(q.get("message_id"), "eq." + posts[0].id);
		assert.equal(q.get("id"), "in.(" + link.id + ")");
		return route.fulfill({ json: state.receipt === "wrong" ? [{ ...link, animal_id: "pea" }] : [link] });
	});
	const button = name => page.getByRole("button", { name, exact: true });
	await button("Tag animal or group").click();
	const dialog = page.getByRole("dialog");
	await dialog.waitFor();
	await page.keyboard.press("Escape");
	await dialog.waitFor({ state: "detached" });
	await button("Tag animal or group").click();
	await button("Tag animal Bean").press("Space");
	await input.fill("Bean is settling in.");
	await button("Send").click();
	const retry = button("Retry tags only");
	await retry.waitFor();
	return { state, page, input, posts, retry, button };
}

test("a wrong tag receipt stays pending and a changed target blocks retry without replaying text", async t => {
	const { state, page, input, posts, retry, button } = await interruptedTags(t, 320);
	await input.fill("Next check-in");
	state.animal.organization_id = "elsewhere";
	await retry.click();
	await page.getByText(/Still unconfirmed/).waitFor();
	assert.equal(state.batches.length, 1);
	state.animal.organization_id = "rescue";
	state.receipt = "saved";
	await retry.click();
	await page.getByText("Tags confirmed.").waitFor();
	assert.equal(state.batches.length, 2);
	assert.deepEqual(state.batches[1], state.batches[0]);
	assert.equal(posts.length, 1);
	assert.equal(await input.inputValue(), "Next check-in");
	assert.ok(await button("Tag animal or group").isEnabled());
});

test("an unrelated send preserves the pending tag, switching accounts clears it", async t => {
	const { state, page, input, posts, retry, button } = await interruptedTags(t, 390);
	await input.fill("No photos yet.");
	await button("Send").click();
	await page.waitForFunction(() => document.querySelector("textarea").value === "");
	assert.equal(posts.length, 2);
	assert.ok(await retry.isVisible());
	await page.evaluate(() => window.dispatchEvent(new Event("switch-account")));
	await retry.waitFor({ state: "detached" });
	await input.waitFor();
	assert.equal(state.batches.length, 1);
	assert.ok(await button("Tag animal or group").isEnabled());
	assert.doesNotMatch(await page.locator("body").innerText(), /Bean/);
});

test("a refreshed chat follows the bottom but leaves an earlier reader and their alert in place", async t => {
	const { page, incoming } = await openChat(t, 320, "switch");
	const seen = id => page.waitForFunction(expected =>
		localStorage.getItem("fosty:read:rescue:tester:a") === expected, id);
	incoming.set("a", "initial");
	await page.clock.fastForward(31_000);
	await seen("initial");
	const start = page.getByText(/^hello/);
	const scroller = start.locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]');
	assert.ok(await scroller.evaluate(el => el.scrollHeight > el.clientHeight));
	const row = (id, content) => ({
		conversation_id: "a", id, sender_id: "other", profiles: { full_name: longName },
		content, created_at: "2026-01-01T12:00:00Z", message_links: [],
	});
	const rows = [row("initial", "hello\n" + "x".repeat(500))];
	await page.route("**/rest/v1/messages?*", route => route.fulfill({ json: rows }));
	const append = async id => {
		rows.unshift(row(id, id + " update ".repeat(32)));
		incoming.set("a", id);
		await page.clock.fastForward(31_000);
		await page.getByText(new RegExp("^" + id)).waitFor();
	};
	await append("second");
	await seen("second");
	await scroller.evaluate(el => {
		el.scrollTop = 0;
		el.dispatchEvent(new Event("scroll"));
	});
	await append("third");
	await page.getByRole("button", { name: /1 unread/ }).waitFor();
	assert.equal(await scroller.evaluate(el => el.scrollTop), 0);
	assert.equal(await page.evaluate(() => localStorage.getItem("fosty:read:rescue:tester:a")), "second");
	await scroller.evaluate(el => { el.scrollTop = el.scrollHeight; });
	await seen("third");
});

test("long mobile chat keeps the same passage through paging, a late tag, replies and reconnect", async t => {
	const { page, incoming } = await openChat(t, 320, "switch");
	const row = n => ({
		conversation_id: "a", id: String(n).padStart(4, "0"), sender_id: "other",
		profiles: { full_name: "Pilot household" }, content: "Carrier update " + n,
		// Two messages share each timestamp, including the first page boundary.
		created_at: new Date(Date.UTC(2026, 0, 1, 12, Math.floor(n / 2))).toISOString(),
		message_links: [],
	});
	const rows = Array.from({ length: 124 }, (_, i) => row(124 - i));
	const requests = [];
	await page.route("**/rest/v1/messages?*", route => {
		const params = new URL(route.request().url()).searchParams;
		requests.push(params);
		const cursor = params.get("or")?.match(/id\.lt\.([\w-]+)/)?.[1];
		const start = cursor ? rows.findIndex(r => r.id === cursor) + 1 : 0;
		return route.fulfill({ json: rows.slice(start, start + Number(params.get("limit"))) });
	});
	const update = n => page.getByText("Carrier update " + n, { exact: true });
	const seen = () => page.evaluate(() => localStorage.getItem("fosty:read:rescue:tester:a"));
	const tick = () => page.clock.fastForward(31_000);
	incoming.set("a", "0124");
	await page.reload();
	await update(124).waitFor();
	await page.waitForFunction(() => localStorage.getItem("fosty:read:rescue:tester:a") === "0124");
	const pane = update(124).locator('xpath=ancestor::div[contains(@class,"overflow-y-auto")][1]');
	await pane.evaluate(el => { el.scrollTop = 0; });
	const more = page.getByRole("button", { name: /load older messages/i });
	await more.waitFor();
	const top = async n => (await update(n).boundingBox()).y;
	await page.getByRole("button", { name: "Jump to latest" }).waitFor();
	const before = await top(25);

	await more.press("Enter");
	await update(1).waitFor();
	assert.ok(Math.abs(await top(25) - before) <= 2);
	assert.equal(await page.getByText(/^Carrier update/).count(), 124);
	assert.ok(requests.every(p => p.get("order") === "created_at.desc,id.desc" && p.get("conversation_id") === "eq.a"));
	const time = row(25).created_at;
	assert.equal(requests.at(-1).get("or"), `(created_at.lt.${time},and(created_at.eq.${time},id.lt.0025))`);
	rows.at(-2).message_links.push({ id: "link", foster_profile_id: "pilot", profiles: { full_name: "Pilot tag" } });
	await tick();
	await page.getByText("Pilot tag").waitFor();
	assert.ok(Math.abs(await top(25) - before) <= 2);
	rows.unshift(row(125));
	incoming.set("a", "0125");
	await tick();
	await update(125).waitFor();
	await page.getByRole("button", { name: /1 unread/ }).waitFor();
	assert.equal(await seen(), "0124");
	assert.ok(Math.abs(await top(25) - before) <= 2);
	await page.context().setOffline(true);
	await page.evaluate(() => window.dispatchEvent(new Event("offline")));
	rows.unshift(row(126));
	incoming.set("a", "0126");
	await page.context().setOffline(false);
	await page.evaluate(() => window.dispatchEvent(new Event("online")));
	await update(126).waitFor();
	assert.equal(await page.getByText(/^Carrier update/).count(), 126);
	assert.ok(Math.abs(await top(25) - before) <= 2);
	assert.equal(await seen(), "0124");

	await page.getByRole("button", { name: "Jump to latest" }).click();
	await page.waitForFunction(() => localStorage.getItem("fosty:read:rescue:tester:a") === "0126");
	rows.unshift(row(127));
	incoming.set("a", "0127");
	await tick();
	await page.waitForFunction(() => localStorage.getItem("fosty:read:rescue:tester:a") === "0127");
	assert.equal(await page.getByText(/^Carrier update/).count(), 127);
	assert.ok(await pane.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop <= 2));
});

test("an invalid older page never exposes a different household or repeats a page", async t => {
	const { page } = await openChat(t, 390);
	const rows = Array.from({ length: 101 }, (_, i) => ({
		id: String(101 - i).padStart(3, "0"), conversation_id: "a", sender_id: "other",
		profiles: { full_name: "Pilot household" }, content: "Delivery " + (101 - i),
		created_at: "2026-01-01T12:00:00.123456+00:00", message_links: [],
	}));
	let mode = "mixed";
	await page.route("**/rest/v1/messages?*", route => {
		const params = new URL(route.request().url()).searchParams;
		if (!params.has("or") || mode === "repeat") return route.fulfill({ json: rows });
		return route.fulfill({ json: mode === "mixed"
			? [{ ...rows.at(-1), conversation_id: "b", content: "Wrong household" }]
			: rows.slice(100) });
	});
	await page.reload();
	const more = page.getByRole("button", { name: /load older messages/i });
	const retry = page.getByRole("button", { name: "Try Again" });
	for (mode of ["mixed", "repeat"]) {
		await more.click();
		await retry.waitFor();
		assert.equal(await page.getByText("Wrong household").count(), 0);
		await retry.click();
		await more.waitFor();
	}
	mode = "valid";
	await more.click();
	await page.getByText("Delivery 1", { exact: true }).waitFor();
	assert.equal(await page.getByText(/^Delivery /).count(), 101);
	assert.equal(await more.count(), 0);
});

for (const width of [320, 390, 768, 1280]) {
	test(`chat search and unread filtering keep threads closed until chosen at ${width}px`, async t => {
		const { page, input } = await openChat(t, width, "inbox-unread");
		const find = page.getByRole("textbox", { name: "Find a chat" });
		const only = page.getByRole("button", { name: "Unread only" });
		const target = page.getByRole("button", { name: "Foster B Unread" });
		const list = page.getByRole("region", { name: "Chats" });
		await target.waitFor();
		assert.equal(await input.count(), 0);
		assert.equal(await list.getByRole("listitem").count(), 2);
		for (const el of [find, only, target]) {
			const box = await el.boundingBox();
			assert.ok(box.height >= 44 && box.width >= 44 && box.x >= 0 && box.x + box.width <= width);
		}
		await find.fill("  fOSTER b ");
		assert.equal(await list.getByRole("listitem").count(), 1);
		await find.press("Escape");
		assert.equal(await list.getByRole("listitem").count(), 2);
		if (width < 1024) await only.tap();
		else await only.press("Enter");
		assert.equal(await only.getAttribute("aria-pressed"), "true");
		assert.equal(await list.getByRole("listitem").count(), 1);
		await find.fill("no such chat");
		await list.getByText("No matching chats").waitFor();
		await list.getByRole("button", { name: "Clear search" }).click();
		assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
		await target.click();
		await input.waitFor();
		await page.getByRole("heading", { name: "Foster B" }).waitFor();
		await page.getByRole("button", { name: "Chat", exact: true }).waitFor();
	});
}

test("offline chat list keeps search and suppresses stale unread indicators", async t => {
	const { page } = await openChat(t, 320, "inbox-unread");
	const only = page.getByRole("button", { name: "Unread only" });
	await page.getByRole("button", { name: "Foster B Unread" }).waitFor();
	await only.tap();
	await page.context().setOffline(true);
	await page.getByText(/Unread status unavailable/).waitFor();
	assert.ok(await only.isDisabled());
	assert.equal(await page.getByRole("listitem").count(), 2);
	assert.equal(await page.getByText("Unread", { exact: true }).count(), 0);
	await page.context().setOffline(false);
	await page.getByRole("button", { name: "Foster B Unread" }).waitFor();
	assert.equal(await page.getByRole("listitem").count(), 1);
});

test("inbox rejects a mixed organization and keeps server diagnostics private on retry", async t => {
	const { page } = await openChat(t, 1280, "inbox");
	let mixed = true;
	await page.route("**/rest/v1/conversations?*", route => {
		const params = new URL(route.request().url()).searchParams;
		if (params.has("messages.limit")) return route.fallback();
		return mixed
			? route.fulfill({ json: [...chats, { ...chats[0], organization_id: "other", profiles: { full_name: "Other household" } }] })
			: route.fulfill({ status: 403, json: { message: "Private database detail" } });
	});
	await page.reload();
	await page.getByText("Could not load chats.").waitFor();
	assert.equal(await page.getByRole("listitem").count(), 0);
	mixed = false;
	await page.getByRole("button", { name: "Retry" }).click();
	await page.getByText("Could not load chats.").waitFor();
	assert.doesNotMatch(await page.locator("body").innerText(), /Private database detail|Other household/);
});

test("message history failure hides server diagnostics", async t => {
	const { page } = await openChat(t, 390, "foster");
	await page.route("**/rest/v1/messages?*", route =>
		route.fulfill({ status: 403, json: { message: "Private database detail" } }));
	await page.reload();
	await page.getByText(/Could not verify the messages/).waitFor();
	assert.doesNotMatch(await page.locator("body").innerText(), /Private database detail/);
});

const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");

async function withPhotos(t, paths) {
	const { page } = await openChat(t, 320, "foster");
	const reads = [];
	let denied = true;
	await page.route("**/rest/v1/messages?*", route => route.fulfill({ json: [{
		id: "initial", conversation_id: "a", sender_id: "other", content: "Carrier",
		created_at: "2026-01-01T12:00:00Z", photo_urls: paths, message_links: [],
	}] }));
	await page.route("**/storage/v1/**", route => {
		const path = new URL(route.request().url()).pathname;
		reads.push(path);
		if (denied && path.endsWith("private.png")) return route.fulfill({ status: 403, json: { message: "Staff only" } });
		return route.fulfill({ contentType: "image/png", body: pixel });
	});
	await page.reload();
	await page.getByText("Carrier", { exact: true }).waitFor();
	return { page, reads, allow: () => { denied = false; } };
}

test("chat uses authenticated object reads for new and legacy photos, with a private retry and keyboard viewer", async t => {
	const { page, reads, allow } = await withPhotos(t, [
		"rescue/messages/a/private.png",
		"https://fixture.invalid/storage/v1/object/public/photos/rescue/messages/a/old.png",
		"https://fixture.invalid/storage/v1/render/image/public/photos/rescue/messages/a/tiny.png?width=20",
	]);
	await page.getByText("Photo unavailable").waitFor();
	assert.doesNotMatch(await page.locator("body").innerText(), /Staff only/);
	assert.equal(reads.length, 3);
	allow();
	await page.getByRole("button", { name: "Retry photos" }).tap();
	const first = page.getByRole("button", { name: "Open photo 1" });
	await first.press("Enter");
	await page.getByRole("img", { name: "Photo 1 of 3" }).waitFor();
	await page.keyboard.press("ArrowRight");
	await page.getByRole("img", { name: "Photo 2 of 3" }).waitFor();
	await page.keyboard.press("Escape");
	await page.getByRole("button", { name: "Close lightbox" }).waitFor({ state: "hidden" });
	assert.ok(reads.every(path => path.startsWith("/storage/v1/object/photos/rescue/messages/a/")));
	assert.ok(await first.locator("img").evaluate(img => img.src.startsWith("blob:") && img.naturalWidth === 1));
});

test("untrusted photo references cannot fetch another thread, organization or outside URL", async t => {
	const { page, reads } = await withPhotos(t, [
		"rescue/messages/b/other.png", "elsewhere/messages/a/private.png", "rescue/messages/a/%2e%2e%2Fb.png",
		"rescue/messages/a/../outside.png", "https://outside.invalid/storage/v1/object/public/photos/rescue/messages/a/x.png",
		"data:image/png,invalid", "rescue/messages/a/%invalid", "rescue/messages/a/%252fescape.png",
	]);
	await page.getByText("Photo unavailable").first().waitFor();
	assert.equal(await page.getByText("Photo unavailable").count(), 8);
	assert.equal(await page.locator("img[src*='outside.invalid']").count(), 0);
	assert.deepEqual(reads, []);
});

test("the installed shell opens offline and signs out without exposing a session", async t => {
	const { preview } = await import("vite");
	const app = await preview({ configFile: false, envFile: false, preview: { host: "127.0.0.1", port: 0 } });
	t.after(() => app.close());
	const local = app.resolvedUrls.local[0];
	const context = await browser.newContext({ viewport: { width: 320, height: 500 }, hasTouch: true });
	t.after(() => context.close());
	await context.route("**/*", route => route.request().url().startsWith(local) ? route.continue() : route.abort());
	const page = await context.newPage();
	page.setDefaultTimeout(8000);
	await page.goto(local + "login");
	await page.waitForFunction(() => !!navigator.serviceWorker.controller);
	await page.evaluate(() => {
		localStorage.setItem("sb-pilot-auth-token", JSON.stringify({
			user: { id: "synthetic" }, access_token: "fixture", refresh_token: "fixture",
			expires_at: Math.floor(Date.now()/1000) + 3600,
		}));
	});
	await context.setOffline(true);
	const response = await page.goto(local);
	assert.ok(response.fromServiceWorker());
	await page.getByRole("heading", { name: "Offline" }).waitFor();
	assert.equal(await page.getByRole("navigation").count(), 0);
	assert.equal(await page.locator('link[rel="manifest"]').count(), 1);
	const manifest = await page.evaluate(async () => {
		const data = await (await fetch(document.querySelector('link[rel="manifest"]').href)).json();
		for (const icon of data.icons) {
			const image = new Image();
			image.src = icon.src;
			await image.decode();
			if (icon.sizes !== image.naturalWidth + "x" + image.naturalHeight) throw Error("Incorrect icon size");
		}
		return data;
	});
	assert.equal(manifest.name, "Fosty");
	assert.equal(manifest.display, "standalone");
	assert.equal(manifest.start_url, "/");
	assert.equal(manifest.theme_color, await page.locator('meta[name="theme-color"]').getAttribute("content"));
	assert.deepEqual(manifest.icons.map(icon => icon.sizes), ["192x192", "512x512"]);
	for (const width of [320, 390, 768, 1280]) {
		await page.setViewportSize({ width, height: 500 });
		for (const name of ["Try again", "Log out"]) {
			const box = await page.getByRole("button", { name }).boundingBox();
			assert.ok(box.x >= 0 && box.x + box.width <= width && box.height >= 44 && box.y + box.height <= 500);
		}
	}
	await page.getByRole("button", { name: "Log out" }).tap();
	await page.getByText(/Signed out on this browser/).waitFor();
	await page.getByRole("img", { name: "Colorado Kitty Coalition" }).evaluate(img => img.decode());
	assert.equal(await page.evaluate(() => localStorage.getItem("sb-pilot-auth-token")), null);
	await page.goto(local + "dashboard");
	await page.waitForURL("**/login");
	await context.setOffline(false);
	await page.reload();
	await page.getByRole("heading", { name: "Log in" }).waitFor();
	assert.equal(await page.getByRole("navigation").count(), 0);
});
