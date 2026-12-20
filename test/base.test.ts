// The update queue every key goes through: repeats dropped, bursts collapsed to the latest
// image within Elgato's ten-a-second limit, and the success tick kept on for a moment.
// Also when the keys that remember library items look them up again.
import assert from "node:assert/strict";
import test from "node:test";

import { PlayerAction } from "../src/actions/base";
import { FavouriteAction } from "../src/actions/favourite";
import { PlaylistAction } from "../src/actions/playlist";
import { messageKey, withTick } from "../src/render";
import { session, targetQueue } from "../src/shared";

class Probe extends PlayerAction {
	protected draw(): void {}
	show(action: object, image: string): void {
		this.setImage(action as never, image);
	}
	press(action: object): Promise<boolean> {
		return this.run(action as never, async () => undefined);
	}
}

function fakeKey() {
	const sent: string[] = [];
	return { sent, key: { id: "k", isKey: () => true, isDial: () => false, isInMultiAction: () => false, setImage: async (image: string) => void sent.push(image), showAlert: async () => undefined } };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const a = messageKey("A", "one");
const b = messageKey("B", "two");
const c = messageKey("C", "three");

test("drops repeats and collapses a burst into its latest image", async () => {
	const probe = new Probe();
	const { sent, key } = fakeKey();
	probe.show(key, a);
	probe.show(key, a);
	probe.show(key, b);
	probe.show(key, c);
	assert.equal(sent.length, 1, "the first goes out at once, the rest wait");
	await wait(150);
	assert.equal(sent.length, 2, "one more after 100 ms: the latest, not each in turn");
	assert.ok(sent[1].length > 0 && sent[1] !== sent[0]);
	probe.show(key, c);
	await wait(150);
	assert.equal(sent.length, 2, "the same image again isn't resent");
});

test("the success tick stays 0.8 s on whatever is drawn, then goes", async () => {
	const probe = new Probe();
	const { sent, key } = fakeKey();
	probe.show(key, a);
	await wait(150);
	assert.ok(await probe.press(key));
	assert.equal(sent.at(-1), withTick(sent[0]), "the tick goes out at once");
	// A press usually changes the key: the new drawing carries the tick.
	probe.show(key, b);
	await wait(150);
	const ticked = sent.at(-1)!;
	assert.equal(sent.length, 3);
	await wait(750);
	probe.show(key, b);
	await wait(150);
	assert.equal(sent.length, 4, "drawn again without it, though nothing else changed");
	assert.equal(withTick(sent[3]), ticked);
});

/** Counts lookups and answers with whatever `item` is, in place of the server. */
function stubLookups(item: () => object) {
	let lookups = 0;
	session.item = async () => (lookups++, item() as never);
	return () => lookups;
}

test("the heart looks again after any favourite changes, whatever URI it's announced under", async () => {
	let favorite = false;
	const lookups = stubLookups(() => ({ favorite, provider: "library", media_type: "track" }));
	const { sent, key } = fakeKey();
	const heart = new FavouriteAction() as unknown as { draw: (context: object) => Promise<void> };
	const draw = () => heart.draw({ action: key, name: null, caption: true, queue: { state: "playing", current_item: { media_item: { uri: "spotify--1://track/abc", media_type: "track" } } } });
	await draw();
	await draw();
	assert.equal(lookups(), 1, "kept while nothing changes");
	favorite = true;
	for (let i = 0; i < 500; i++) {
		session.emit("library", `library://track/${i}`);
		if (i % 100 === 0) await draw();
	}
	await wait(550);
	await draw();
	assert.equal(lookups(), 2, "once, however many changes a sync announces");
	assert.equal(sent.length, 2, "and the heart is redrawn filled");
});

test("a playlist key looks its playlist up again after a reconnect", async () => {
	const lookups = stubLookups(() => ({ name: "Mix", uri: "library://playlist/17" }));
	const { key } = fakeKey();
	const playlist = new PlaylistAction() as unknown as { draw: (context: object) => Promise<void> };
	const draw = () => playlist.draw({ action: key, settings: { playlistUri: "library://playlist/17" }, player: { available: true }, name: null, caption: true });
	await draw();
	await draw();
	assert.equal(lookups(), 1);
	session.emit("library");
	await draw();
	assert.equal(lookups(), 2);
});

test("a joined room plays on its leader's queue, even while the leader is on another source", () => {
	assert.equal(targetQueue({ player_id: "Kitchen", synced_to: "Office" } as never), "Office");
	assert.equal(targetQueue({ player_id: "Kitchen", active_group: "Everywhere" } as never), "Everywhere");
	assert.equal(targetQueue({ player_id: "Kitchen", synced_to: null } as never), "Kitchen");
});
