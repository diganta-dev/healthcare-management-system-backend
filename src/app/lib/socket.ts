import type { Server as HttpServer } from "node:http";
import type { JwtPayload } from "jsonwebtoken";
import { Server, type Socket } from "socket.io";
import { type Role, UserStatus } from "../../generated/prisma/enums";
import config from "../config";
import { jwtUtils } from "../utils/jwt";
import { prisma } from "./prisma";

interface SocketUserData {
	userId: string;
	email: string;
	name: string;
	role: Role;
}

let ioInstance: Server | null = null;

const getAllowedOrigins = (): string[] => {
	const configuredOrigins = (config.frontend_url || "")
		.split(",")
		.map((origin) => origin.trim())
		.filter(Boolean);
	const devOrigins =
		config.node_env !== "production"
			? ["http://localhost:3000", "http://127.0.0.1:3000"]
			: [];

	return Array.from(
		new Set([
			...configuredOrigins,
			"https://health-care-frontend-inky.vercel.app",
			...devOrigins,
		]),
	);
};

const parseCookieToken = (cookieHeader?: string): string | null => {
	if (!cookieHeader) {
		return null;
	}
	for (const part of cookieHeader.split(";")) {
		const [rawKey, ...rest] = part.trim().split("=");
		if (rawKey === "accessToken") {
			return decodeURIComponent(rest.join("="));
		}
	}
	return null;
};

const extractSocketToken = (socket: Socket): string | null => {
	const authToken = socket.handshake.auth?.token;
	if (typeof authToken === "string" && authToken.trim()) {
		return authToken.startsWith("Bearer ")
			? authToken.slice(7).trim()
			: authToken.trim();
	}
	const headerAuth = socket.handshake.headers.authorization;
	if (typeof headerAuth === "string" && headerAuth.trim()) {
		return headerAuth.startsWith("Bearer ")
			? headerAuth.slice(7).trim()
			: headerAuth.trim();
	}
	return parseCookieToken(socket.handshake.headers.cookie);
};

export const initSocketServer = (httpServer: HttpServer): Server => {
	const io = new Server(httpServer, {
		cors: {
			origin: (origin, callback) => {
				if (!origin || getAllowedOrigins().includes(origin)) {
					callback(null, true);
				} else {
					callback(new Error(`Socket CORS: Origin '${origin}' is not allowed`));
				}
			},
			credentials: true,
		},
	});

	io.use(async (socket, next) => {
		try {
			const token = extractSocketToken(socket);
			if (!token) {
				return next(new Error("Authentication required"));
			}
			const verified = jwtUtils.verifyToken(token, config.jwt_access_secret);
			if (!verified.success || !verified.data) {
				return next(new Error("Invalid or expired token"));
			}
			const { userId } = verified.data as JwtPayload;
			if (!userId || typeof userId !== "string") {
				return next(new Error("Invalid token payload"));
			}

			const user = await prisma.user.findUnique({
				where: { id: userId },
				select: {
					id: true,
					email: true,
					name: true,
					role: true,
					status: true,
					isDeleted: true,
				},
			});
			if (!user || user.isDeleted || user.status !== UserStatus.ACTIVE) {
				return next(new Error("User is inactive or not found"));
			}

			socket.data.user = {
				userId: user.id,
				email: user.email,
				name: user.name,
				role: user.role,
			} satisfies SocketUserData;
			next();
		} catch (error) {
			next(
				error instanceof Error ? error : new Error("Socket authentication error"),
			);
		}
	});

	io.on("connection", (socket) => {
		const user = socket.data.user as SocketUserData;
		socket.join(`user:${user.userId}`);
		socket.join(`role:${user.role}`);

		socket.on("schedule:subscribe", (doctorId: unknown) => {
			if (typeof doctorId === "string" && doctorId.trim().length > 0) {
				socket.join(`schedule:${doctorId.trim()}`);
			}
		});

		socket.on("schedule:unsubscribe", (doctorId: unknown) => {
			if (typeof doctorId === "string" && doctorId.trim().length > 0) {
				socket.leave(`schedule:${doctorId.trim()}`);
			}
		});
	});

	ioInstance = io;
	return io;
};

export const getSocketServer = (): Server | null => ioInstance;

export const closeSocketServer = async (): Promise<void> => {
	if (!ioInstance) {
		return;
	}
	await new Promise<void>((resolve) => {
		ioInstance?.close(() => resolve());
	});
	ioInstance = null;
};

export const emitToUser = (
	userId: string,
	event: string,
	payload: unknown,
): void => {
	ioInstance?.to(`user:${userId}`).emit(event, payload);
};

export const emitToRole = (
	role: Role,
	event: string,
	payload: unknown,
): void => {
	ioInstance?.to(`role:${role}`).emit(event, payload);
};

export const emitToScheduleRoom = (
	doctorId: string,
	event: string,
	payload: unknown,
): void => {
	ioInstance?.to(`schedule:${doctorId}`).emit(event, payload);
};
