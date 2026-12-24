export interface ICreateSchedulePayload {
	startDateTime: Date;
	endDateTime: Date;
	meetingLink: string;
	doctorId?: string;
}
export interface IUpdateSchedulePayload {
	startDateTime?: Date;
	endDateTime?: Date;
	meetingLink?: string;
}
