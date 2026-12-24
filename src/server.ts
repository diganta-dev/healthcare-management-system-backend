import http from "node:http";
import "dotenv/config";
import app from "./app";
import config from "./app/config";
import {
	deleteUnverifiedDoctor,
	startAppointmentReminderCron,
} from "./app/lib/cron";
import { transporter } from "./app/lib/nodemailer";
import { prisma } from "./app/lib/prisma";
import redisClient from "./app/lib/redis";
import { initSocketServer } from "./app/lib/socket";
import {
	seedSuperAdmin,
	seedTesterAdmin,
	seedTesterDoctor,
} from "./app/utils/seed";

const PORT = config.port || 5000;

const main = async () => {
	try {
		await prisma.$connect();
		console.log("Connected to the database successfully.");
		console.log(
			`Connecting to Redis at: ${config.redis_url ? config.redis_url : `${config.redis_host}:${config.redis_port}`}`,
		);
		await redisClient.connect();
		console.log("Connected to Redis successfully.");
		await transporter.verify();
		console.log("Node Mailer connected successfully");
		await seedSuperAdmin();
		await seedTesterAdmin();
		await seedTesterDoctor();
		await deleteUnverifiedDoctor();
		await startAppointmentReminderCron();

		const httpServer = http.createServer(app);
		initSocketServer(httpServer);

		httpServer.listen(PORT, () => {
			console.log(`Server is running on port ${PORT} (Socket.IO enabled)`);
		});
	} catch (error) {
		console.error("Error starting the server:", error);
		await prisma.$disconnect();
		process.exit(1);
	}
};

main();
