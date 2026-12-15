// From foster-app with dependencies installed and Playwright + Chromium available:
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
	const posts = [], uploads = [], checks = [];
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
			return reply(id ? chats.find(c => c.id === id) : chats);
		}
		if (url.pathname.startsWith("/storage/")) {
			uploads.push(url.pathname);
			if (uploads.length === 2) return reply({ message: "fixture failure" }, 400);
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
			id: "initial", sender_id: "other", profiles: { full_name: longName },
			content: "hello\n" + "x".repeat(500), created_at: "2026-01-01T12:00:00Z",
			message_links: [],
		}]);
	});
	await page.goto(origin + "?" + mode);
	const input = page.getByRole("textbox", { name: "Message" });
	await input.waitFor();
	return { page, input, posts, uploads, checks };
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
	await page.locator('input[type="file"]').setInputFiles(["a.png", "b.png"].map(name => ({
		name, mimeType: "image/png", buffer: Buffer.from("synthetic"),
	})));
	await page.getByRole("button", { name: "Send" }).click();
	await page.getByText(/Photo upload failed/).waitFor();
	assert.equal(posts.length, 0);
	assert.equal(await page.getByRole("button", { name: /^Remove/ }).count(), 2);
	await page.getByRole("button", { name: "Retry" }).click();
	await page.waitForFunction(() => document.querySelector("textarea").value === "");
	assert.equal(uploads.length, 3);
	assert.equal(posts.length, 1);
	assert.match(posts[0].photo_urls[0], /_a.png$/);
	assert.match(posts[0].photo_urls[1], /_b.png$/);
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
