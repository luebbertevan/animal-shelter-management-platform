// Run with node --test, pg installed, and PostgreSQL's bin directory on PATH.
// Start a fresh local cluster with a random loopback port and ephemeral password. Never use a project URL.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { setTimeout: sleep } = require("node:timers/promises");

const { fixture, withCluster } = require("./local-cluster.cjs");

function raceTest(name, setup, run) {
	test(name, () => withCluster(setup, run));
}

async function releaseAfterWait(first, second) {
	let blocked = false;
	for (let i = 0; i < 100 && !blocked; ++i) {
		const result = await first.query("select pg_backend_pid() = any(pg_blocking_pids($1)) as blocked", [second.processID]);
		blocked = result.rows[0].blocked;
		if (!blocked) await sleep(15);
	}
	await first.query("commit");
	assert.ok(blocked, "second session must actually wait on the database lock");
}

raceTest("only the winning decision changes placement and posts a linked notice",
	fixture(path.join(__dirname, "request_fixture.sql")), async (lead, home) => {
		const org = "md5('one')::uuid";
		const solo = "md5('solo')::uuid";
		const pair = "md5('group')::uuid";
		const decide = "select review_placement_request(" + org + ",$1,md5('lead')::uuid,$2,'Decision')";
		const cancel = "select cancel_foster_request(" + org + ",$1,'Change of plans')";
		for (const [winner, grouped] of [["cancelled", false], ["denied", false], ["approved", true]]) {
			const target = grouped ? "null," + pair : solo + ",null";
			const id = (await home.query("select id from create_foster_request(" + org + "," + target + ")")).rows[0].id;
			const first = winner === "cancelled" ? home : lead;
			const second = first === home ? lead : home;
			const before = (await first.query("select count(*)::int n from messages")).rows[0].n;
			await first.query("begin");
			if (first === home) await home.query(cancel, [id]);
			else await lead.query(decide, [id, winner === "approved"]);
			const waiting = (second === home ? home.query(cancel, [id]) : lead.query(decide, [id, true]))
				.then(() => "unexpected success", err => err.message);
			await releaseAfterWait(first, second);
			assert.match(await waiting, /Request is no longer pending/);
			const saved = await lead.query("select status, resolved_by=md5($2)::uuid as actor from foster_requests where id=$1",
				[id, first === home ? "foster" : "lead"]);
			assert.deepEqual(saved.rows, [{ status: winner, actor: true }]);
			const rows = await home.query("select current_foster_id=md5('foster')::uuid as assigned, foster_visibility from animals where " +
				(grouped ? "group_id=" + pair : "id=" + solo));
			assert.deepEqual(rows.rows, grouped ? Array(2).fill({ assigned: true, foster_visibility: "not_visible" }) :
				[{ assigned: null, foster_visibility: "available_future" }]);
			assert.equal((await home.query("select count(*)::int n from messages")).rows[0].n, before + 1);
			const linked = await home.query("select count(*)::int n from messages m join message_links l on l.message_id=m.id " +
				"where m.conversation_id=md5('chat')::uuid and m.sender_id=md5($1)::uuid and " +
				(grouped ? "l.group_id=" + pair : "l.animal_id=" + solo) + " and m.content like $2",
				[first === home ? "foster" : "lead", first === home ? "Change of plans" : "%Decision"]);
			assert.equal(linked.rows[0].n, 1);
		}
	});

raceTest("duplicate booking waits, stale cancellation and confirmation lose to rescheduling",
	fixture(path.join(__dirname, "lifecycle_fixture.sql")) +
	fixture(path.join(__dirname, "../migrations/20261217221500_retry_booking.sql")), async (lead, second) => {
		await second.query("select set_config('test.uid',md5('lead'),false)");
		const book = `select id,revision from book_appointment(md5('slot')::uuid,md5('one')::uuid,
			md5('lead')::uuid,md5('foster')::uuid,'surgery','2099-02-10T17:00:00Z','Clinic',md5('a')::uuid)`;
		await lead.query("begin");
		const saved = (await lead.query(book)).rows;
		const replay = second.query(book).then(r => r.rows, err => err.message);
		await releaseAfterWait(lead, second);
		assert.deepEqual(await replay, saved);
		assert.equal((await lead.query("select count(*)::int n from appointments")).rows[0].n, 1);
		const id = saved[0].id;
		for (const [rev, action, actor] of [[1, "cancelled", "lead"], [2, "confirmed", "foster"]]) {
			await second.query("select set_config('test.uid',md5($1),false)", [actor]);
			await lead.query("begin");
			const time = new Date(Date.UTC(2099, 1, 10 + rev, 17));
			await lead.query(`select schedule_appointment(md5('foster')::uuid,'surgery',$1,'Clinic',
				md5('a')::uuid,$2,$3)`, [time, id, rev]);
			const stale = second.query("select respond_to_appointment($1,$2,$3)", [id, rev, action])
				.then(() => "unexpected success", err => err.message);
			await releaseAfterWait(lead, second);
			assert.match(await stale, /Response unavailable/);
			const row = await second.query("select revision,starts_at,status from appointments where id=$1", [id]);
			assert.deepEqual(row.rows, [{ revision: rev+1, starts_at: time, status: "scheduled" }]);
		}
	});

raceTest("transfer waits for a reschedule and blocks a concurrent former foster confirmation",
	fixture(path.join(__dirname, "lifecycle_fixture.sql")) +
	fixture(path.join(__dirname, "../migrations/20261217221500_retry_booking.sql")) +
	fixture(path.join(__dirname, "../migrations/20261218041500_surgery_handoff.sql")), async (lead, second) => {
		const org = "md5('one')::uuid";
		const move = `select change_animal_placement(${org},md5('solo')::uuid,md5($1)::uuid,
			(select updated_at from animals where id=md5('solo')::uuid),md5($2)::uuid,
			'in_foster','not_visible',false,null,false)`;
		await lead.query(move, [null, "foster"]);
		const book = `select id from book_appointment(md5($1)::uuid,${org},md5('lead')::uuid,
			md5($2)::uuid,'surgery','2099-03-02T17:00:00Z','Clinic',md5('solo')::uuid)`;
		const first = (await lead.query(book, ["first", "foster"])).rows[0].id;
		await second.query("select set_config('test.uid',md5('lead'),false)");
		await lead.query("begin");
		await lead.query(`select schedule_appointment(md5('foster')::uuid,'surgery',
			'2099-03-03T17:00:00Z','Rescheduled',md5('solo')::uuid,$1,1)`, [first]);
		const transfer = second.query(move, ["foster", "neighbor"]).then(() => "saved", err => err.message);
		await releaseAfterWait(lead, second);
		assert.equal(await transfer, "saved");
		const result = await lead.query("select revision,placement_review,location from appointments where id=$1", [first]);
		assert.deepEqual(result.rows, [{ revision: 3, placement_review: true, location: "Rescheduled" }]);

		await lead.query("select respond_to_appointment($1,3,'cancelled')", [first]);
		const next = (await lead.query(book, ["next", "neighbor"])).rows[0].id;
		await second.query("select set_config('test.uid',md5('neighbor'),false)");
		await lead.query("begin");
		await lead.query(move, ["neighbor", "foster"]);
		const confirm = second.query("select respond_to_appointment($1,1,'confirmed')", [next])
			.then(() => "unexpected success", err => err.message);
		await releaseAfterWait(lead, second);
		assert.match(await confirm, /Response unavailable/);
		const rows = await second.query("select id,revision,placement_review,status from appointments");
		assert.deepEqual(rows.rows, [{ id: next, revision: 2, placement_review: true, status: "scheduled" }]);
	});

raceTest("a group transfer and a foster adoption edit cannot overwrite each other",
	fixture(path.join(__dirname, "pilot_fixture.sql")), async (lead, home) => {
		const edit = `select save_foster_materials(md5('a')::uuid,md5('one')::uuid,$1,'Playful','{}','{}')`;
		const move = `select change_group_placement(md5('one')::uuid,md5('group')::uuid,md5('foster')::uuid,
			$1,$2,md5('neighbor')::uuid,'in_foster','not_visible',false,null,false)`;
		const snapshot = async () => (await lead.query(`select review_snapshot() as review,
			(to_jsonb(a)->>'updated_at') as stamp from animals a where id=md5('a')::uuid`)).rows[0];
		const before = await snapshot();
		await home.query("begin");
		await home.query(edit, [before.stamp]);
		const transfer = lead.query(move, [before.review.group, before.review.versions])
			.then(() => "unexpected success", err => err.message);
		await releaseAfterWait(home, lead);
		assert.match(await transfer, /Group members changed/);
		const current = await snapshot();
		await lead.query("begin");
		await lead.query(move, [current.review.group, current.review.versions]);
		const stale = home.query(`select save_foster_materials(md5('a')::uuid,md5('one')::uuid,$1,'Old draft','{}','{}')`,
			[current.stamp]).then(() => "unexpected success", err => err.message);
		await releaseAfterWait(lead, home);
		assert.match(await stale, /Animal or placement changed/);
		const rows = await lead.query(`select bio,photos,current_foster_id=md5('neighbor')::uuid as transferred
			from animals where group_id=md5('group')::uuid order by id=md5('a')::uuid desc`);
		assert.deepEqual(rows.rows, ["Playful", null].map(bio => ({ bio, photos: [{ url: "demo" }], transferred: true })));
	});

const offers = fixture(path.join(__dirname, "request_fixture.sql")) +
	fixture(path.join(__dirname, "../migrations/20261217102000_reviewed_request.sql")) +
	fixture(path.join(__dirname, "../migrations/20261220101500_household_offers.sql")) +
	"insert into profiles values(md5('staff')::uuid,md5('one')::uuid,'coordinator','Staff',null);";

raceTest("two homes, one assignment under competing reviews and a simultaneous withdrawal", offers, async (lead, second) => {
	const org = "md5('one')::uuid";
	const act = who => second.query("select set_config('test.uid',md5($1),false)", [who]);
	const approve = `select approve_foster_request(${org},$1,auth.uid(),'Welcome') as receipt`;
	const count = async () => (await lead.query("select count(*)::int n from messages")).rows[0].n;
	for (const grouped of [false, true]) {
		const target = grouped ? "null,md5('group')::uuid" : "md5('solo')::uuid,null";
		const snapshot = async () => (await lead.query("select id,placement_version,updated_at::text,foster_visibility from animals order by id")).rows;
		const before = await snapshot();
		const submit = async who => {
			await act(who);
			return (await second.query(`select id from create_foster_request(${org},${target})`)).rows[0].id;
		};
		const first = await submit("foster");
		await assert.rejects(submit("foster"), /already have a pending/);
		const withdraw = await submit("neighbor");
		await second.query(`select cancel_foster_request(${org},$1)`, [withdraw]);
		const decline = await submit("neighbor");
		await lead.query(`select deny_foster_request(${org},$1,auth.uid())`, [decline]);
		const rival = await submit("neighbor");
		assert.deepEqual(await snapshot(), before);
		const sent = await count();
		if (grouped) {
			await lead.query("begin; update animals set group_id=null where id=md5('a')::uuid");
			await assert.rejects(lead.query(approve, [first]), /Placement changed/);
			await lead.query("rollback");
		}
		await lead.query("set test.fail='message_links'");
		await assert.rejects(lead.query(approve, [first]), { code: "23514" });
		await lead.query("reset test.fail");
		assert.equal(await count(), sent);
		assert.equal((await lead.query("select from foster_requests where status='pending'")).rowCount, 2);
		if (!grouped) await act("staff");
		await lead.query("begin");
		const { receipt } = (await lead.query(approve, [first])).rows[0];
		assert.deepEqual(receipt.auto_denied_request_ids, [rival]);
		const waiting = second.query(grouped ? `select cancel_foster_request(${org},$1)` : approve, [rival])
			.then(() => "unexpected success", err => err.message);
		await releaseAfterWait(lead, second);
		assert.match(await waiting, /no longer pending/);
		await assert.rejects(lead.query(approve, [first]), /no longer pending/);
		assert.equal(await count(), sent + 2);
		assert.equal((await lead.query("select from foster_requests where status='pending'")).rowCount, 0);
		assert.equal((await lead.query("select from animals where current_foster_id=md5('foster')::uuid")).rowCount, grouped ? 3 : 1);
	}
});

raceTest("silent group placement beats an approval without duplicating notices", offers, async (lead, second) => {
	const org = "md5('one')::uuid";
	const pair = "md5('group')::uuid";
	const submit = `select id from create_foster_request(${org},null,${pair})`;
	const { id } = (await second.query(submit)).rows[0];
	await second.query("select set_config('test.uid',md5('neighbor'),false)");
	await second.query(submit);
	await second.query("select set_config('test.uid',md5('staff'),false)");
	await lead.query("begin");
	await lead.query(`select change_group_placement(${org},${pair},null,(select updated_at from animal_groups where id=${pair}),
		(select jsonb_object_agg(id,updated_at) from animals where group_id=${pair}),
		md5('neighbor')::uuid,'in_foster','not_visible',false,null,false)`);
	const waiting = second.query(`select approve_foster_request(${org},$1,auth.uid())`, [id])
		.then(() => "unexpected success", err => err.message);
	await releaseAfterWait(lead, second);
	assert.match(await waiting, /no longer pending/);
	assert.deepEqual((await lead.query("select status,foster_profile_id=md5('neighbor')::uuid chosen from foster_requests where automatic_resolution order by status")).rows,
		[{ status: "approved", chosen: true }, { status: "denied", chosen: false }]);
	assert.equal((await lead.query("select from messages")).rowCount, 2);
	assert.equal((await lead.query("select from animals where current_foster_id=md5('neighbor')::uuid")).rowCount, 2);
});
