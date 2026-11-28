import type { RunController, RunEvent, RunState, ServerEvent } from "@eisler/contracts";

const RING_SIZE = 500;
const HEARTBEAT_MS = 15_000;
/** A client whose unsent events exceed this is dropped; it reconnects and replays from its `Last-Event-ID`. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

const encoder = new TextEncoder();

const frame = (event: ServerEvent, withId: boolean): Uint8Array =>
	encoder.encode(`${withId ? `id: ${event.seq}\n` : ""}event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);

interface Client {
	readonly stream: ReadableStreamDefaultController<Uint8Array>;
	readonly heartbeat: NodeJS.Timeout;
}

/**
 * The live event stream of one project: numbers the controller's events, keeps the last {@link RING_SIZE} for
 * replay and fans them out to every connected browser. Holds no design state.
 */
export class ProjectEvents {
	readonly #project: string;
	readonly #ring: ServerEvent[] = [];
	readonly #clients = new Set<Client>();
	readonly #unsubscribe: () => void;
	/**
	 * Starts at the creation time in microseconds, so sequence numbers of a restarted server are always above the
	 * ones a reconnecting browser still holds, and its stale `Last-Event-ID` can never hide new events.
	 */
	#seq = Date.now() * 1000;

	constructor(project: string, controller: RunController, onEvent: (event: RunEvent) => void, log: (line: string) => void) {
		this.#project = project;
		this.#unsubscribe = controller.subscribe(project, (event) => {
			// Listeners on the controller must not throw.
			try {
				onEvent(event);
				this.#publish(event);
			} catch (error) {
				log(`events(${project}): dropped an event: ${error instanceof Error ? error.message : String(error)}`);
			}
		});
	}

	get clientCount(): number {
		return this.#clients.size;
	}

	#publish(event: RunEvent): void {
		const numbered = { seq: ++this.#seq, project: this.#project, at: new Date().toISOString(), ...event } as ServerEvent;
		// A live state replaces the one before it: one per conversation is kept, so a steady stream of them neither
		// pushes the activity out of the ring nor replays stale states to a client that reconnects.
		if (numbered.type === "live") {
			const { conversationId } = numbered.live;
			const stale = this.#ring.findIndex((event) => event.type === "live" && event.live.conversationId === conversationId);
			if (stale !== -1) this.#ring.splice(stale, 1);
		}
		this.#ring.push(numbered);
		if (this.#ring.length > RING_SIZE) this.#ring.shift();
		const bytes = frame(numbered, true);
		for (const client of [...this.#clients]) this.#send(client, bytes);
	}

	#send(client: Client, bytes: Uint8Array): void {
		try {
			if ((client.stream.desiredSize ?? 0) <= 0) return this.#drop(client); // slow reader: never buffer without bound
			client.stream.enqueue(bytes);
		} catch {
			this.#drop(client);
		}
	}

	#drop(client: Client): void {
		if (!this.#clients.delete(client)) return;
		clearInterval(client.heartbeat);
		try {
			client.stream.close();
		} catch {
			// already closed by the browser
		}
	}

	/**
	 * A `text/event-stream` body: a `run` snapshot first (without an `id:` line, so it never moves the browser's
	 * position), then every buffered event after `lastEventId`, then live events.
	 */
	open(lastEventId: number | undefined, snapshot: () => Promise<RunState>): ReadableStream<Uint8Array> {
		// Events published while the snapshot is being read must not be lost to a first-time client.
		const after = lastEventId ?? this.#seq;
		let client: Client | undefined;
		let cancelled = false;
		return new ReadableStream<Uint8Array>(
			{
				start: async (stream) => {
					const state = await snapshot();
					if (cancelled) return;
					stream.enqueue(frame({ seq: this.#seq, project: this.#project, at: new Date().toISOString(), type: "run", state }, false));
					for (const event of this.#ring) if (event.seq > after) stream.enqueue(frame(event, true));
					const heartbeat = setInterval(() => client && this.#send(client, encoder.encode(": heartbeat\n\n")), HEARTBEAT_MS);
					heartbeat.unref();
					client = { stream, heartbeat };
					this.#clients.add(client);
				},
				cancel: () => {
					cancelled = true;
					if (client) this.#drop(client);
				},
			},
			new ByteLengthQueuingStrategy({ highWaterMark: MAX_BUFFERED_BYTES }),
		);
	}

	close(): void {
		this.#unsubscribe();
		for (const client of [...this.#clients]) this.#drop(client);
	}
}
