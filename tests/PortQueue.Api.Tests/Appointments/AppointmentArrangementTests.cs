// 验证预约办理与后续安排的衔接，防止重审后沿用过期的安排条件。
using Dapper;
using Microsoft.Data.SqlClient;

namespace PortQueue.Api.Tests.Appointments;

[Trait("Category", "Database")]
public sealed class AppointmentArrangementTests(AppointmentDatabaseFixture fixture) : IClassFixture<AppointmentDatabaseFixture>
{
    [Theory]
    [InlineData("REAPPROVE")]
    [InlineData("RESUBMIT")]
    public async Task ChangedArrivalCannotBeBackdatedEvenOnAnActualAnchorageStay(string action)
    {
        await using var db = new SqlConnection(fixture.ConnectionString);
        var failure = await Assert.ThrowsAsync<SqlException>(() => db.ExecuteAsync("""
            DECLARE @id bigint=(SELECT appointment_id FROM dbo.arrival_appointment WHERE appointment_no='PQ-DEMO-003'),
                @actor bigint=(SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher'),
                @key uniqueidentifier=NEWID(),@version bigint,@payload nvarchar(max);
            SELECT @version=OperationVersion FROM dbo.fn_appointment_lifecycle_impact(@id);
            SET @payload=(SELECT CONVERT(varchar(20),ship_id) shipId,'2026-11-01T00:00:00Z' plannedArrivalAt,
                '2026-11-01T02:00:00Z' requestedArrivalAt,'2026-11-02T08:00:00Z' requestedDepartureAt,
                2 estimatedOperationHours,8 declaredDraftM,3 priorityLevel,CONVERT(bit,0) dangerousGoodsFlag
                FROM dbo.port_call pc JOIN dbo.arrival_appointment a ON a.port_call_id=pc.port_call_id WHERE a.appointment_id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
            IF @action='REAPPROVE'
                EXEC dbo.usp_operate_appointment_lifecycle 'REAPPROVE',@actor,@id,@version,@key,'Backdate',@payload;
            ELSE
            BEGIN
                BEGIN TRANSACTION;
                UPDATE dbo.arrival_appointment SET appointment_status_code='REJECTED',review_comment='Correct declaration' WHERE appointment_id=@id;
                SELECT @version=COALESCE(MAX(audit_id),0) FROM dbo.audit_log
                WHERE (table_name='arrival_appointment' AND record_id=CONVERT(varchar(100),@id))
                   OR (table_name='port_call' AND record_id=CONVERT(varchar(100),(SELECT port_call_id FROM dbo.arrival_appointment WHERE appointment_id=@id)));
                EXEC dbo.usp_save_appointment 'RESUBMIT',@actor,@payload,@key,@id,@version;
                ROLLBACK TRANSACTION;
            END;
            """, new { action }));
        Assert.Equal(52106, failure.Number);
    }

    [Fact]
    public async Task BackdatedBerthingCannotExecuteAnOldConfirmationBeforeTheReplacementConfirmation()
    {
        await using var db = new SqlConnection(fixture.ConnectionString);
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        var failure = await Assert.ThrowsAsync<SqlException>(() => db.ExecuteAsync("""
            DECLARE @id bigint=(SELECT appointment_id FROM dbo.arrival_appointment WHERE appointment_no='PQ-DEMO-003'),
                @actor bigint=(SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher'),
                @berth bigint=(SELECT berth_id FROM dbo.berth WHERE berth_code='PQ-DEMO-B'),
                @anchor bigint,@queue bigint,@plan bigint,@old bigint,@port datetime2(0)='2026-11-01T12:00:00';
            SELECT @anchor=anchorage_id,@queue=queue_entry_id FROM dbo.v_anchorage_queue WHERE appointment_id=@id;
            EXEC dbo.usp_record_anchorage_event @id,@anchor,'ANCHORAGE_LEAVE',@port,@actor,@queue_entry_id=@queue;
            EXEC dbo.usp_record_port_entry @id,@port,@actor;
            INSERT dbo.berth_plan(appointment_id,plan_status_code) VALUES(@id,'CONFIRMED');
            SET @plan=SCOPE_IDENTITY();
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,confirmed_by,confirmed_at,is_current)
            VALUES(@plan,1,@berth,@port,'2026-11-02','Original',@actor,@actor,'2026-10-31',0);
            SET @old=SCOPE_IDENTITY();
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,confirmed_by,confirmed_at,is_current)
            VALUES(@plan,2,@berth,@port,'2026-11-02','Replacement',@actor,@actor,'2026-11-01T14:00:00',1);
            EXEC dbo.usp_record_berth_event @id,'BERTHING','2026-11-01T13:00:00',@old,@actor;
            """, transaction: transaction));
        Assert.Equal(52037, failure.Number);
    }

    [Theory]
    [InlineData(false, true, 52040)]
    [InlineData(true, true, 52043)]
    [InlineData(true, false, 0)]
    public async Task PortEntryRequiresAnApprovalValidAtTheRecordedTime(bool approved, bool earlier, int expectedError)
    {
        await using var db = new SqlConnection(fixture.ConnectionString);
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        const string command = """
            DECLARE @actor bigint=(SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher'),
                @id bigint=(SELECT appointment_id FROM dbo.arrival_appointment WHERE appointment_no='PQ-DEMO-005'),
                @review datetime2(0)='2026-11-02T09:00:00',@event datetime2(0);
            INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
                VALUES('arrival_appointment',CONVERT(varchar(100),@id),'UPDATE','{"lifecycle_action":"REAPPROVE"}',@actor);
            IF @approved=1 UPDATE dbo.arrival_appointment SET appointment_status_code='APPROVED',reviewed_by=@actor,reviewed_at=@review WHERE appointment_id=@id;
            SET @event=DATEADD(second,CASE WHEN @earlier=1 THEN -1 ELSE 1 END,@review);
            EXEC dbo.usp_record_port_entry @id,@event,@actor;
            """;
        if (expectedError==0)
        {
            await db.ExecuteAsync(command, new { approved, earlier }, transaction);
            await transaction.RollbackAsync();
        }
        else
        {
            var error = await Assert.ThrowsAsync<SqlException>(() => db.ExecuteAsync(command, new { approved, earlier }, transaction));
            Assert.Equal(expectedError, error.Number);
        }
    }

    [Theory]
    [InlineData("CANCEL", false)]
    [InlineData("REAPPROVE", false)]
    [InlineData("REAPPROVE", true)]
    public async Task ActualStayAndPlanRemainTraceableWhileQueueAndWindowAreReleased(string action, bool leaveBeforeReview)
    {
        await using var db = new SqlConnection(fixture.ConnectionString);
        await db.OpenAsync();
        await using var transaction = await db.BeginTransactionAsync();
        await db.ExecuteAsync("""
            SET XACT_ABORT ON;
            INSERT dbo.user_account(username,display_name,role_code,password_hash,status_code) VALUES('arrangement.reviewer','Reviewer','REVIEWER',CRYPT_GEN_RANDOM(32),'ENABLED');
            DECLARE @id bigint=(SELECT appointment_id FROM dbo.arrival_appointment WHERE appointment_no='PQ-DEMO-003'),
                @operator bigint=(SELECT user_id FROM dbo.user_account WHERE username='demo.dispatcher'),
                @reviewer bigint=(SELECT MIN(user_id) FROM dbo.user_account WHERE role_code IN ('ADMIN','REVIEWER')),
                @berth bigint=(SELECT berth_id FROM dbo.berth WHERE berth_code='PQ-DEMO-B'),
                @plan bigint,@rev bigint,@version bigint,@key uniqueidentifier=NEWID(),@payload nvarchar(max),
                @queue bigint,@anchor bigint,@other bigint,@now datetime2(0)=SYSUTCDATETIME();
            SELECT @queue=queue_entry_id,@anchor=anchorage_id FROM dbo.v_anchorage_queue WHERE appointment_id=@id AND queue_position=1;
            SELECT @other=queue_entry_id FROM dbo.anchorage_queue_entry WHERE anchorage_id=@anchor AND queue_position=2;
            IF @queue IS NULL OR @other IS NULL THROW 52701,'Expected two active stays.',1;
            INSERT dbo.berth_plan(appointment_id,plan_status_code) VALUES(@id,'CONFIRMED');
            SET @plan=SCOPE_IDENTITY();
            INSERT dbo.berth_plan_revision(berth_plan_id,version_no,berth_id,planned_berthing_at,planned_unberthing_at,revision_reason,revised_by,confirmed_by,confirmed_at,is_current)
            VALUES(@plan,1,@berth,'2032-01-01T08:00:00','2032-01-01T12:00:00','Original',@operator,@reviewer,@now,1);
            SET @rev=SCOPE_IDENTITY();
            IF @action='REAPPROVE'
                SET @payload=(SELECT CONVERT(varchar(20),pc.ship_id) shipId,'2032-01-01T08:00:00Z' plannedArrivalAt,
                    '2032-01-02T08:00:00Z' requestedDepartureAt,'2026-11-01T00:00:00Z' requestedArrivalAt,
                    3 estimatedOperationHours,8 declaredDraftM,4 priorityLevel,CONVERT(bit,0) dangerousGoodsFlag
                    FROM dbo.port_call pc JOIN dbo.arrival_appointment a ON a.port_call_id=pc.port_call_id WHERE a.appointment_id=@id FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
            SELECT @version=OperationVersion FROM dbo.fn_appointment_lifecycle_impact(@id);
            EXEC dbo.usp_operate_appointment_lifecycle @action,@operator,@id,@version,@key,'Test reason',@payload;
            IF NOT EXISTS(SELECT 1 FROM dbo.v_anchorage_queue WHERE queue_entry_id=@queue AND entered_anchorage_at IS NOT NULL
                AND left_anchorage_at IS NULL AND queue_status_code='CANCELLED' AND queue_position IS NULL) THROW 52702,'Open stay lost.',1;
            IF NOT EXISTS(SELECT 1 FROM dbo.anchorage_queue_entry WHERE queue_entry_id=@other AND queue_position=1) THROW 52703,'Queue not compacted.',1;
            IF @action='CANCEL'
            BEGIN
                IF NOT EXISTS(SELECT 1 FROM dbo.berth_plan WHERE berth_plan_id=@plan AND plan_status_code='CANCELLED' AND cancel_reason='Test reason' AND cancelled_at IS NOT NULL)
                    THROW 52704,'Plan cancellation missing.',1;
                EXEC dbo.usp_record_anchorage_event @id,@anchor,'ANCHORAGE_LEAVE',@now,@operator,@queue_entry_id=@queue;
            END
            ELSE
            BEGIN
                IF NOT EXISTS(SELECT 1 FROM dbo.berth_plan_revision WHERE revision_id=@rev AND confirmed_at IS NOT NULL AND is_current=0)
                    OR NOT EXISTS(SELECT 1 FROM dbo.v_current_berth_plan WHERE berth_plan_id=@plan AND plan_status_code='DRAFT' AND version_no=2)
                    THROW 52705,'New draft or historical version missing.',1;
                IF @leave=1 EXEC dbo.usp_record_anchorage_event @id,@anchor,'ANCHORAGE_LEAVE',@now,@operator,@queue_entry_id=@queue;
                SELECT @version=MAX(audit_id) FROM dbo.audit_log WHERE table_name='arrival_appointment' AND record_id=CONVERT(varchar(100),@id);
                EXEC dbo.usp_review_appointment @id,@reviewer,'REJECTED','More information',@version;
                SELECT @version=MAX(audit_id) FROM dbo.audit_log WHERE table_name='arrival_appointment' AND record_id=CONVERT(varchar(100),@id);
                SET @key=NEWID(); SET @payload=JSON_MODIFY(@payload,'$.priorityLevel',5);
                EXEC dbo.usp_save_appointment 'RESUBMIT',@operator,@payload,@key,@id,@version;
                SELECT @version=MAX(audit_id) FROM dbo.audit_log WHERE table_name='arrival_appointment' AND record_id=CONVERT(varchar(100),@id);
                EXEC dbo.usp_review_appointment @id,@reviewer,'APPROVED',NULL,@version;
                IF @leave=0 AND NOT EXISTS(SELECT 1 FROM dbo.v_anchorage_queue WHERE queue_entry_id=@queue AND queue_position=2 AND priority_level=5 AND queue_status_code='WAITING')
                    THROW 52706,'Continuing stay failed to rejoin at tail.',1;
                IF @leave=1 AND NOT EXISTS(SELECT 1 FROM dbo.v_anchorage_queue WHERE queue_entry_id=@queue AND queue_position IS NULL AND queue_status_code='LEFT')
                    THROW 52707,'Closed stay resurrected.',1;
            END;
            """, new { action, leave = leaveBeforeReview }, transaction);
        await transaction.RollbackAsync();
    }
}
