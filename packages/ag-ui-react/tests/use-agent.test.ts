import assert from "node:assert/strict";
import { test } from "node:test";
import type { AbstractAgent, AgentSubscriber, Message } from "@ag-ui/client";
import { agentStore } from "../src/use-agent.ts";

function fakeAgent() {
	const subscribers = new Set<AgentSubscriber>();
	const agent = {
		messages: [] as Message[],
		state: {} as Record<string, unknown>,
		isRunning: false,
		subscribe(subscriber: AgentSubscriber) {
			subscribers.add(subscriber);
			return { unsubscribe() { subscribers.delete(subscriber); } };
		},
		abortRun() {},
		emitMessages(messages: Message[]) {
			agent.messages = messages;
			for (const subscriber of subscribers) {
				subscriber.onMessagesChanged?.({
					messages: agent.messages,
					state: agent.state,
					agent: agent as unknown as AbstractAgent,
				});
			}
		},
	};
	return agent;
}

test("coalesces microtask bursts of agent updates into one macrotask notification", async () => {
	const agent = fakeAgent();
	const store = agentStore(agent as unknown as AbstractAgent);
	let notifications = 0;
	const unsubscribe = store.subscribe(() => { notifications++; });

	for (let index = 0; index < 80; index++) {
		await Promise.resolve();
		agent.emitMessages([{ id: `msg-${index}`, role: "assistant", content: String(index) }]);
	}
	assert.equal(notifications, 0);

	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(notifications, 1);
	assert.equal(store.getSnapshot().messages[0]?.id, "msg-79");

	unsubscribe();
});

test("cancels pending notification on unsubscribe", async () => {
	const agent = fakeAgent();
	const store = agentStore(agent as unknown as AbstractAgent);
	let notifications = 0;
	const unsubscribe = store.subscribe(() => { notifications++; });

	agent.emitMessages([{ id: "msg-1", role: "assistant", content: "hi" }]);
	unsubscribe();

	await new Promise((resolve) => setTimeout(resolve, 10));
	assert.equal(notifications, 0);
});
