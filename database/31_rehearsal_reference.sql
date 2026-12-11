/* 仅追加两艘可从页面新登记到访的合成船舶；不生成预约、计划或实际事件。
   来源标记存在时只读返回，绝不恢复用户已经修改的资料或业务。
   在选定的独立答辩库执行；已有标识碰撞则整批拒绝。 */
USE [PortQueue];
GO
SET NOCOUNT ON;
SET XACT_ABORT ON;
IF DB_NAME() NOT LIKE 'PortQueueDefense[_]%' THROW 53980,N'仅可在独立答辩库追加练习船舶。',1;
IF NOT EXISTS(SELECT 1 FROM dbo.audit_log WHERE table_name='defense_dataset' AND operation_type='INSERT')
    THROW 53980,N'缺少答辩场景来源。',1;
BEGIN TRY
    BEGIN TRANSACTION;
    DECLARE @lock int,@source varchar(40)='rehearsal-20261211-v1',@admin bigint;
    EXEC @lock=sys.sp_getapplock @Resource=N'PortQueue.Schedule',@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=10000;
    IF @lock<0 THROW 53980,N'业务正在办理，请稍后重试。',1;
    IF NOT EXISTS(SELECT 1 FROM dbo.audit_log WHERE table_name='rehearsal_setup' AND record_id=@source)
    BEGIN
        SELECT @admin=user_id FROM dbo.user_account WHERE username='pq.admin' AND role_code='ADMIN' AND status_code='ENABLED';
        IF @admin IS NULL THROW 53980,N'缺少启用的管理员。',1;
        IF EXISTS(SELECT 1 FROM dbo.ship WHERE imo_no IN ('9891000','9891012') OR mmsi IN ('990910001','990910002')
            OR ship_name IN (N'海岚启明',N'江海启航')) THROW 53980,N'新船标识已存在且没有本批来源，已停止追加。',1;
        DECLARE @n int=1,@company bigint,@type bigint,@data nvarchar(max),@imo varchar(7),@mmsi varchar(9),@name nvarchar(100),@request uniqueidentifier;
        WHILE @n<=2
        BEGIN
            SET @imo=CASE @n WHEN 1 THEN '9891000' ELSE '9891012' END;
            SET @mmsi=CASE @n WHEN 1 THEN '990910001' ELSE '990910002' END;
            SET @name=CASE @n WHEN 1 THEN N'海岚启明' ELSE N'江海启航' END;
            SET @company=NULL; SET @type=NULL;
            SELECT @company=company_id FROM dbo.shipping_company WHERE company_code=CASE @n WHEN 1 THEN 'DEMO-SC' ELSE 'PQ-JH' END AND status_code='ACTIVE';
            SELECT @type=dictionary_item_id FROM dbo.dictionary_item WHERE dictionary_type='SHIP_TYPE'
                AND item_code=CASE @n WHEN 1 THEN 'CONTAINER' ELSE 'BULK' END AND is_enabled=1;
            IF @company IS NULL OR @type IS NULL THROW 53980,N'船舶所需公司或船型未启用。',1;
            SET @data=(SELECT @imo code,@name name,'ACTIVE' status,
                JSON_QUERY((SELECT @imo imoNo,@mmsi mmsi,CONVERT(varchar(20),@type) shipTypeItemId,
                    CONVERT(varchar(20),@company) shippingCompanyId,'220' lengthM,'32' breadthM,'12' maxDraftM,
                    '38000' grossTonnage,'60000' deadweightT FOR JSON PATH,WITHOUT_ARRAY_WRAPPER)) fields
                FOR JSON PATH,WITHOUT_ARRAY_WRAPPER);
            SET @request=NEWID();
            EXEC dbo.usp_operate_reference_data @kind='ships',@action='CREATE',@operator_id=@admin,@request_key=@request,
                @data=@data,@reason=N'登记后续到访船舶资料';
            SET @n+=1;
        END;
        INSERT dbo.audit_log(table_name,record_id,operation_type,new_data_json,operator_id)
            SELECT 'rehearsal_setup',@source,'INSERT',
                (SELECT @source source,JSON_QUERY((SELECT ship_id,ship_name,imo_no FROM dbo.ship
                    WHERE imo_no IN ('9891000','9891012') ORDER BY ship_id FOR JSON PATH)) ships
                    FOR JSON PATH,WITHOUT_ARRAY_WRAPPER),@admin;
    END;
    COMMIT TRANSACTION;
    SELECT s.ship_id,s.ship_name,s.imo_no,s.status_code FROM dbo.ship s
        JOIN dbo.audit_log a ON a.table_name='rehearsal_setup' AND a.record_id=@source
        CROSS APPLY OPENJSON(a.new_data_json,'$.ships') WITH(ship_id bigint '$.ship_id') x
        WHERE s.ship_id=x.ship_id ORDER BY s.ship_id;
END TRY
BEGIN CATCH
    IF XACT_STATE()<>0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;
GO
