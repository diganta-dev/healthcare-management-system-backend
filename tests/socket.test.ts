import assert from "node:assert/strict";
import http from "node:http";
import { describe, it } from "node:test";
import { io as ioClient } from "socket.io-client";
import { Role, UserStatus } from "../src/generated/prisma/enums";
import config from "../src/app/config";
import { prisma } from "../src/app/lib/prisma";
import {
	closeSocketServer,
	emitToScheduleRoom,
	emitToUser,
	initSocketServer,
} from "../src/app/lib/socket";
import { jwtUtils } from "../src/app/utils/jwt";

describe("Task 6: Socket.IO Real-Time Updates", () => {
	it("rejects unauthenticated sockets and delivers user + schedule room events to authenticated sockets", async () => {
		const prevSecret = config.jwt_access_secret;
		config.jwt_access_secret = "socket-test-secret-key-only";
		const origFindUnique = prisma.user.findUnique;

		(prisma.user as unknown as { findUnique: unknown }).findUnique =
			async () => ({
				id: "u-live-1",
				email: "live@test.com",
				name: "Live User",
				role: Role.PATIENT,
				status: UserStatus.ACTIVE,
				isDeleted: false,
			});

		const server = http.createServer();
		initSocketServer(server);
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const addr = server.address();
		assert.ok(addr && typeof addr === "object");
		const url = `http://127.0.0.1:${addr.port}`;

		try {
			// Unauthenticated connection must be rejected
			await assert.rejects(
				() =>
					new Promise<void>((resolve, reject) => {
						const badClient = ioClient(url, {
							transports: ["websocket"],
							reconnection: false,
						});
						badClient.on("connect", () => {
							badClient.disconnect();
							resolve();
						});
						badClient.on("connect_error", (err) => {
							badClient.disconnect();
							reject(err);
						});
					}),
				/Authentication required/,
			);

			const token = jwtUtils.createToken(
				{
					userId: "u-live-1",
					email: "live@test.com",
					name: "Live User",
					role: Role.PATIENT,
				},
				config.jwt_access_secret,
				"1h",
			);

			const client = ioClient(url, {
				transports: ["websocket"],
				reconnection: false,
				auth: { token },
			});

			await new Promise<void>((resolve, reject) => {
				client.on("connect", () => resolve());
				client.on("connect_error", reject);
			});

			const userEventPromise = new Promise<Record<string, unknown>>(
				(resolve) => {
					client.once("appointment:confirmed", (payload) => resolve(payload));
				},
			);
			const slotEventPromise = new Promise<Record<string, unknown>>(
				(resolve) => {
					client.once("schedule:slot-updated", (payload) => resolve(payload));
				},
			);

			client.emit("schedule:subscribe", "doc-99");
			await new Promise((r) => setTimeout(r, 80));

			emitToUser("u-live-1", "appointment:confirmed", {
				appointmentId: "appt-99",
				serialNumber: 1,
			});
			emitToScheduleRoom("doc-99", "schedule:slot-updated", {
				scheduleId: "sch-99",
				availableSlots: 4,
			});

			const [userEvent, slotEvent] = await Promise.all([
				userEventPromise,
				slotEventPromise,
			]);
			assert.equal(userEvent.appointmentId, "appt-99");
			assert.equal(slotEvent.availableSlots, 4);

			client.disconnect();
		} finally {
			await closeSocketServer();
			await new Promise<void>((resolve) => server.close(() => resolve()));
			config.jwt_access_secret = prevSecret;
			(prisma.user as unknown as { findUnique: unknown }).findUnique =
				origFindUnique;
		}
	});
});
