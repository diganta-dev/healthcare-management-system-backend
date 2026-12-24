import type { Request, Response } from "express";
import app from "../src/app";
import redisClient from "../src/app/lib/redis";

let redisConnectPromise: Promise<unknown> | null = null;

export default async function handler(req: Request, res: Response) {
	if (!redisClient.isOpen && !redisClient.isReady) {
		if (!redisConnectPromise) {
			redisConnectPromise = redisClient.connect().catch((err) => {
				redisConnectPromise = null;
				console.error("Lazy Redis connect failed:", err);
			});
		}
		await redisConnectPromise;
	}
	return app(req, res);
}
