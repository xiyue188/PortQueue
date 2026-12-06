-- Only the new December 9 classroom instance; approvals are real controlled operations.
SET NOCOUNT ON; SET XACT_ABORT ON; SET QUOTED_IDENTIFIER ON;
IF DB_NAME()<>N'PortQueueMobileDefense20261209PM' THROW 52580,'Defense instance required.',1;
IF EXISTS(SELECT 1 FROM dbo.mobile_report) THROW 52581,'Never reseed report history.',1;
BEGIN TRANSACTION;
DECLARE @reviewer bigint=(SELECT user_id FROM dbo.user_account WHERE username='scenario.reviewer'),@a bigint;
SELECT @a=appointment_id FROM dbo.arrival_appointment WHERE appointment_no='PQ202611-1008';
EXEC dbo.usp_review_appointment @a,@reviewer,'APPROVED',N'进港资料已核验，靠泊窗口待调度确认。';
SELECT @a=appointment_id FROM dbo.arrival_appointment WHERE appointment_no='PQ202611-1014';
EXEC dbo.usp_review_appointment @a,@reviewer,'APPROVED',N'进港资料已核验，现场联络信息可按任务反馈。';
COMMIT;
IF (SELECT COUNT(*) FROM dbo.arrival_appointment)<>48 THROW 52582,'Expected 48 tasks.',1;
IF EXISTS(SELECT 1 FROM dbo.port_event WHERE event_time>SYSUTCDATETIME()) THROW 52583,'Future actual event.',1;
