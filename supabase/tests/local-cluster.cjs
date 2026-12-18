// Run with node --test, pg installed, and PostgreSQL's bin directory on PATH.
// Start a fresh local cluster with a random loopback port and ephemeral password. Never use a project URL.
const { Client } = require("pg");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function fixture(file) {
	return fs.readFileSync(file, "utf8").replace(/^\\set .*$/gm, "")
		.replace(/^\\ir (.*)$/gm, (_, relative) => fixture(path.resolve(path.dirname(file), relative)));
}

async function withCluster(setup, run) {
	const root = fs.mkdtempSync("/tmp/fosty-race-");
	const dir = path.join(root, "cluster");
	const { randomInt, randomBytes } = require("node:crypto");
	const port = randomInt(49152, 65536);
	const password = randomBytes(24).toString("hex");
	const passwordFile = path.join(root, "init");
	fs.writeFileSync(passwordFile, password, { mode: 0o600 });
	const config = { host: "127.0.0.1", user: "pilot", database: "postgres", port, password, ssl: false };
	const home = new Client(config);
	const lead = new Client(config);
	execFileSync("initdb", ["-D", dir, "-U", config.user, "--no-locale", "-E", "UTF8", "-A", "scram-sha-256", "--pwfile=" + passwordFile]);
	execFileSync("pg_ctl", ["-D", dir, "-l", path.join(root, "server.log"), "-o",
		"-p " + port + " -c listen_addresses=127.0.0.1 -c unix_socket_directories=''", "-w", "start"]);
	try {
		await Promise.all([lead.connect(), home.connect()]);
		await lead.query(setup + "\ncommit;");
		for (const [client, person] of [[lead, "lead"], [home, "foster"]]) {
			await client.query("set role authenticated; set statement_timeout='8s'");
			await client.query("select set_config('test.uid',md5($1),false)", [person]);
		}
		await run(lead, home, config);
	} finally {
		await Promise.allSettled([home.end(), lead.end()]);
		execFileSync("pg_ctl", ["-D", dir, "-w", "stop"]);
		fs.rmSync(root, { recursive: true });
	}
}

module.exports = { fixture, withCluster };
