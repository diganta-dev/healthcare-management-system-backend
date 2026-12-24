import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { NextFunction, Request, Response } from "express";
import multer from "multer";
import { z } from "zod";
import { Role, UserStatus } from "../src/generated/prisma/enums";
import config from "../src/app/config";
import { prisma } from "../src/app/lib/prisma";
import { auth } from "../src/app/middleware/checkAuth";
import { globalErrorHandler } from "../src/app/middleware/globalErrorHandler";
import { validateRequest } from "../src/app/middleware/validateRequest";
import { AppError } from "../src/app/utils/AppError";
import { jwtUtils } from "../src/app/utils/jwt";

function createMockRes() {
	let statusCode = 200;
	let body: unknown;
	const res = {
		status(code: number) {
			statusCode = code;
			return res;
		},
		json(payload: unknown) {
			body = payload;
			return res;
		},
	};
	return {
		res: res as unknown as Response,
		getStatus: () => statusCode,
		getBody: () => body as Record<string, unknown>,
	};
}

describe("Task 1: Core Infrastructure", () => {
	it("validateRequest returns AppError 400 on invalid body and invalid JSON data field", async () => {
		const schema = z.object({ email: z.email() });
		const middleware = validateRequest(schema);

		let capturedErr: unknown;
		await new Promise<void>((resolve) => {
			middleware(
				{ body: { email: "not-an-email" } } as Request,
				{} as Response,
				((err?: unknown) => {
					capturedErr = err;
					resolve();
				}) as NextFunction,
			);
		});
		assert.ok(capturedErr instanceof AppError);
		assert.equal(capturedErr.statusCode, 400);

		let jsonErr: unknown;
		await new Promise<void>((resolve) => {
			middleware(
				{ body: { data: "{invalid-json" } } as Request,
				{} as Response,
				((err?: unknown) => {
					jsonErr = err;
					resolve();
				}) as NextFunction,
			);
		});
		assert.ok(jsonErr instanceof AppError);
		assert.equal(jsonErr.statusCode, 400);
	});

	it("globalErrorHandler preserves operational AppError messages in production and hides unexpected 500 details", async () => {
		const prevEnv = config.node_env;
		config.node_env = "production";
		try {
			const op = createMockRes();
			await globalErrorHandler(
				new AppError(403, "Custom forbidden message"),
				{} as Request,
				op.res,
				(() => {}) as NextFunction,
			);
			assert.equal(op.getStatus(), 403);
			assert.equal(op.getBody().message, "Custom forbidden message");
			assert.equal(op.getBody().stack, undefined);

			const unexpected = createMockRes();
			await globalErrorHandler(
				new Error("secret database crash"),
				{} as Request,
				unexpected.res,
				(() => {}) as NextFunction,
			);
			assert.equal(unexpected.getStatus(), 500);
			assert.equal(unexpected.getBody().message, "Internal Server Error");
			assert.equal(unexpected.getBody().stack, undefined);

			const multerErr = createMockRes();
			await globalErrorHandler(
				new multer.MulterError("LIMIT_FILE_SIZE"),
				{} as Request,
				multerErr.res,
				(() => {}) as NextFunction,
			);
			assert.equal(multerErr.getStatus(), 400);
			assert.match(String(multerErr.getBody().message), /size limit/i);
		} finally {
			config.node_env = prevEnv;
		}
	});

	it("checkAuth rejects soft-deleted users and uses fresh DB role even if user name changed", async () => {
		const prevSecret = config.jwt_access_secret;
		config.jwt_access_secret = "test-secret-for-unit-tests-only";
		const origFindUnique = prisma.user.findUnique;

		try {
			const token = jwtUtils.createToken(
				{
					userId: "user-1",
					email: "a@b.com",
					name: "Old Name",
					role: Role.PATIENT,
				},
				config.jwt_access_secret,
				"1h",
			);

			// Soft-deleted user must be rejected with 401
			(prisma.user as unknown as { findUnique: unknown }).findUnique =
				async () => ({
					id: "user-1",
					email: "a@b.com",
					name: "Old Name",
					role: Role.PATIENT,
					status: UserStatus.ACTIVE,
					isDeleted: true,
				});

			let deletedErr: unknown;
			await new Promise<void>((resolve) => {
				auth(Role.PATIENT)(
					{
						cookies: {},
						headers: { authorization: `Bearer ${token}` },
					} as Request,
					{} as Response,
					((err?: unknown) => {
						deletedErr = err;
						resolve();
					}) as NextFunction,
				);
			});
			assert.ok(deletedErr instanceof AppError);
			assert.equal(deletedErr.statusCode, 401);

			// Active user with updated name must succeed with fresh name from DB
			(prisma.user as unknown as { findUnique: unknown }).findUnique =
				async () => ({
					id: "user-1",
					email: "a@b.com",
					name: "New Name",
					role: Role.PATIENT,
					status: UserStatus.ACTIVE,
					isDeleted: false,
				});

			const req = {
				cookies: {},
				headers: { authorization: `Bearer ${token}` },
			} as Request;
			let okErr: unknown;
			await new Promise<void>((resolve) => {
				auth(Role.PATIENT)(req, {} as Response, ((err?: unknown) => {
					okErr = err;
					resolve();
				}) as NextFunction);
			});
			assert.equal(okErr, undefined);
			assert.equal(req.user?.name, "New Name");

			// Role mismatch based on fresh DB role must return 403
			let roleErr: unknown;
			await new Promise<void>((resolve) => {
				auth(Role.DOCTOR)(req, {} as Response, ((err?: unknown) => {
					roleErr = err;
					resolve();
				}) as NextFunction);
			});
			assert.ok(roleErr instanceof AppError);
			assert.equal(roleErr.statusCode, 403);
		} finally {
			config.jwt_access_secret = prevSecret;
			(prisma.user as unknown as { findUnique: unknown }).findUnique =
				origFindUnique;
		}
	});
});
