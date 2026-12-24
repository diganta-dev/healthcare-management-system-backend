import config from "../config";
import redisClient from "./redis";

export const getBkashIdToken = async (allowRefresh = true): Promise<string> => {
	try {
		const IdTokenKey = "bkash:idToken";
		const RefreshTokenKey = "bkash:refreshToken";

		let bkashIdToken = await redisClient.get(IdTokenKey);
		const bkashIdTokenTTL = await redisClient.ttl(IdTokenKey);

		const bkashRefreshToken = await redisClient.get(RefreshTokenKey);
		const bkashRefreshTokenTTL = await redisClient.ttl(RefreshTokenKey);

		if (
			allowRefresh &&
			(bkashIdTokenTTL <= 600 || !bkashIdToken) &&
			bkashRefreshToken &&
			bkashRefreshTokenTTL > 600
		) {
			const refreshTokenResponse = await fetch(
				`${config.bkash_base_url}/tokenized/checkout/token/refresh`,
				{
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						Accept: "application/json",
						username: config.bkash_username,
						password: config.bkash_password,
					},
					body: JSON.stringify({
						app_key: config.bkash_app_key,
						app_secret: config.bkash_app_secret,
						refresh_token: bkashRefreshToken,
					}),
				},
			);
			if (!refreshTokenResponse.ok) {
				throw new Error("Bkash Access Token Refresh Failed");
			}

			const bkashRefreshTokenResult = await refreshTokenResponse.json();

			// bKash returns HTTP 200 even on failure — check statusCode and token fields
			if (
				bkashRefreshTokenResult.statusCode !== "0000" ||
				typeof bkashRefreshTokenResult.id_token !== "string" ||
				!bkashRefreshTokenResult.id_token ||
				typeof bkashRefreshTokenResult.refresh_token !== "string" ||
				!bkashRefreshTokenResult.refresh_token
			) {
				await redisClient.del(RefreshTokenKey);
				await redisClient.del(IdTokenKey);
				return getBkashIdToken(false);
			}

			const newIdToken: string = bkashRefreshTokenResult.id_token;
			const newRefreshToken: string = bkashRefreshTokenResult.refresh_token;

			await redisClient.set(IdTokenKey, newIdToken, {
				expiration: {
					type: "EX",
					value: 60 * 60,
				},
			});
			await redisClient.set(RefreshTokenKey, newRefreshToken, {
				expiration: {
					type: "EX",
					value: 60 * 60 * 24 * 28,
				},
			});

			return newIdToken;
		}

		if (bkashIdTokenTTL > 600 && bkashIdToken) {
			return bkashIdToken;
		}

		const response = await fetch(
			`${config.bkash_base_url}/tokenized/checkout/token/grant`,
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					Accept: "application/json",
					username: config.bkash_username,
					password: config.bkash_password,
				},
				body: JSON.stringify({
					app_key: config.bkash_app_key,
					app_secret: config.bkash_app_secret,
				}),
			},
		);

		if (!response.ok) {
			throw new Error("Bkash Access Token Grant Failed");
		}

		const result = await response.json();
		if (result.statusCode && result.statusCode !== "0000") {
			throw new Error(
				result.statusMessage || "Bkash Access Token Grant Failed",
			);
		}
		if (typeof result.id_token !== "string" || !result.id_token) {
			throw new Error("Bkash did not return a valid access token");
		}
		if (typeof result.refresh_token !== "string" || !result.refresh_token) {
			throw new Error("Bkash did not return a valid refresh token");
		}

		await redisClient.set(IdTokenKey, result.id_token, {
			expiration: {
				type: "EX",
				value: 60 * 60,
			},
		});

		await redisClient.set(RefreshTokenKey, result.refresh_token, {
			expiration: {
				type: "EX",
				value: 60 * 60 * 24 * 28,
			},
		});

		return result.id_token;
	} catch (error: unknown) {
		throw new Error(
			error instanceof Error ? error.message : "Bkash request failed",
		);
	}
};
