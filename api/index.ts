import type { Request, Response } from "express";
import app from "../src/app";
import redisClient from "../src/app/lib/redis";

const REDIS_RETRY_COOLDOWN_MS = 30_000;
const REDIS_CONNECT_TIMEOUT_MS = 3_000;

let redisConnectPromise: Promise<void> | null = null;
let lastRedisFailureAt = 0;

async function ensureRedisConnected(): Promise<void> {
	if (redisClient.isReady) {
		return;
	}
	if (Date.now() - lastRedisFailureAt < REDIS_RETRY_COOLDOWN_MS) {
		return;
	}
	if (!redisConnectPromise) {
		let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
		const timeoutPromise = new Promise<never>((_, reject) => {
			timeoutHandle = setTimeout(
				() => reject(new Error("Redis connect timeout")),
				REDIS_CONNECT_TIMEOUT_MS,
			);
		});

		redisConnectPromise = Promise.race([
			redisClient.connect().then(() => undefined),
			timeoutPromise,
		])
			.catch((err) => {
				lastRedisFailureAt = Date.now();
				console.error("Lazy Redis connect failed:", err);
			})
			.finally(() => {
				if (timeoutHandle) clearTimeout(timeoutHandle);
				redisConnectPromise = null;
			});
	}
	await redisConnectPromise;
}

export default async function handler(req: Request, res: Response) {
	// Skip blocking on Redis for health checks and public read endpoints
	const url = req.url || "";
	const isPublicOrHealth =
		url === "/" || url.startsWith("/api/v1/doctor/public");
	if (!isPublicOrHealth) {
		await ensureRedisConnected();
	}
	return app(req, res);
}
