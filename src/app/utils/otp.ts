import crypto from "node:crypto";
import redisClient from "../lib/redis";

const MAX_OTP_ATTEMPTS = 5;

export const normalizeEmail = (email: string): string =>
	email.trim().toLowerCase();

export const generateOtp = (): string =>
	crypto.randomInt(100000, 1000000).toString();

export const hashOtp = (otp: string): string =>
	crypto.createHash("sha256").update(otp).digest("hex");

export const timingSafeOtpMatch = (
	providedOtp: string,
	storedValue: string,
): boolean => {
	const providedHash = Buffer.from(hashOtp(providedOtp), "utf8");
	const storedHash = Buffer.from(storedValue, "utf8");
	if (providedHash.length === storedHash.length) {
		return crypto.timingSafeEqual(providedHash, storedHash);
	}
	return false;
};

export const storeHashedOtp = async (
	key: string,
	otp: string,
	ttlSeconds: number,
): Promise<void> => {
	await redisClient.set(key, hashOtp(otp), {
		expiration: {
			type: "EX",
			value: ttlSeconds,
		},
	});
	await redisClient.del(`${key}:attempts`);
};

export const verifyHashedOtp = async (
	key: string,
	providedOtp: string,
	ttlSeconds: number,
): Promise<"VALID" | "EXPIRED" | "INVALID" | "LOCKED"> => {
	const attemptsKey = `${key}:attempts`;
	const attemptsRaw = await redisClient.get(attemptsKey);
	const attempts = attemptsRaw ? Number(attemptsRaw) : 0;

	if (attempts >= MAX_OTP_ATTEMPTS) {
		await redisClient.del(key);
		await redisClient.del(attemptsKey);
		return "LOCKED";
	}

	const storedHash = await redisClient.get(key);
	if (!storedHash) {
		return "EXPIRED";
	}

	if (!timingSafeOtpMatch(providedOtp, storedHash)) {
		const nextAttempts = attempts + 1;
		if (nextAttempts >= MAX_OTP_ATTEMPTS) {
			await redisClient.del(key);
			await redisClient.del(attemptsKey);
			return "LOCKED";
		}
		await redisClient.set(attemptsKey, String(nextAttempts), {
			expiration: {
				type: "EX",
				value: ttlSeconds,
			},
		});
		return "INVALID";
	}

	await redisClient.del(key);
	await redisClient.del(attemptsKey);
	return "VALID";
};
