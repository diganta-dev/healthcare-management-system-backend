import { createClient } from "redis";
import config from "../config";

const socketOptions = {
	connectTimeout: 4000,
	reconnectStrategy: (retries: number) => {
		if (retries >= 2) {
			return false;
		}
		return Math.min(200 * (retries + 1), 1000);
	},
};

export const redisClient = config.redis_url
	? createClient({
			url: config.redis_url,
			socket: socketOptions,
		})
	: createClient({
			username: config.redis_username,
			password: config.redis_password,
			socket: {
				...socketOptions,
				host: config.redis_host,
				port: Number(config.redis_port) || 6379,
			},
		});

redisClient.on("error", (err) => {
	console.error("Redis Client Error:", err);
});

export default redisClient;
