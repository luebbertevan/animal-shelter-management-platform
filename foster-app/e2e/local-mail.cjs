// Only the disposable CLI's loopback Mailpit. Keep bodies, links and
// redirect fragments out of assertion diffs, traces and navigation errors.
const assert = require("node:assert/strict");
const { setTimeout: delay } = require("node:timers/promises");

async function mailbox(path) {
	const response = await fetch("http://127.0.0.1:54324/api/v1/" + path, {
		redirect: "error", signal: AbortSignal.timeout(4000),
	});
	assert.ok(response.ok, "Local mailbox unavailable");
	return response.json();
}

async function signupLink(email) {
	assert.equal(process.env.FOSTY_DISPOSABLE, "yes");
	assert.ok(/^[a-z]+@example\.invalid$/.test(email));
	for (let attempt = 0; attempt < 40; attempt++) {
		const { messages } = await mailbox("messages");
		const message = messages.find(item => item.To.length === 1 && item.To[0].Address === email);
		if (message) {
			const { HTML } = await mailbox("message/" + encodeURIComponent(message.ID));
			const href = HTML.match(/href=["']([^"']+)["']/i)?.[1]?.replaceAll("&amp;", "&");
			assert.ok(href && URL.canParse(href), "Missing signup link");
			const url = new URL(href);
			assert.ok(url.origin === "http://127.0.0.1:54321" && url.pathname === "/auth/v1/verify"
				&& !url.username && !url.password && url.searchParams.get("type") === "signup"
				&& url.searchParams.get("token"), "Unexpected confirmation target");
			return href;
		}
		await delay(250);
	}
	throw new Error("Signup message did not reach the disposable mailbox");
}

async function confirmFixture(email) {
	const href = await signupLink(email);
	const response = await fetch(href, { redirect: "manual" }).catch(() => null);
	const redirect = response?.headers.get("location");
	assert.ok(redirect && URL.canParse(redirect)
		&& new URL(redirect).origin === "http://127.0.0.1:4173"
		&& new URLSearchParams(new URL(redirect).hash.slice(1)).has("access_token"),
		"Local Auth did not confirm fixture");
}

module.exports = { signupLink, confirmFixture };
