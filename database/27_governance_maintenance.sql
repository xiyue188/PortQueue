/* 7D3：仅SHIP_TYPE字典及既有单角色账号。凭据不进入资料快照、差异或审计。 */
USE [PortQueue];
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO
CREATE OR ALTER PROCEDURE dbo.usp_write_reference_governance @kind varchar(20),@action varchar(20),@operator_id bigint,@id bigint OUTPUT,
    @data nvarchar(max),@password_hash varbinary(256)
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @code nvarchar(150)=JSON_VALUE(@data,'$.code'),@name nvarchar(150)=JSON_VALUE(@data,'$.name'),@status varchar(30)=JSON_VALUE(@data,'$.status');
    IF @kind='ship-types'
    BEGIN
        DECLARE @sort int=TRY_CONVERT(int,JSON_VALUE(@data,'$.fields.sortNo')),@description nvarchar(4000)=JSON_VALUE(@data,'$.fields.description');
        IF @action='RESET_PASSWORD' OR @password_hash IS NOT NULL OR @status IS NULL OR @status COLLATE Latin1_General_100_BIN2 NOT IN ('ENABLED','DISABLED') OR LEN(@code)>30 OR LEN(@name)>100
            OR @code COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%' OR @sort IS NULL OR @sort<0 OR LEN(@description)>300
            OR EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') WHERE [key] NOT IN ('sortNo','description')) THROW 52703,N'船型字典字段无效。',1;
        IF @action<>'CREATE' AND EXISTS(SELECT 1 FROM dbo.dictionary_item WHERE dictionary_item_id=@id AND (dictionary_type<>'SHIP_TYPE' OR item_code<>@code)) THROW 52709,N'船型类别和代码创建后不可重解释。',1;
        IF @status='DISABLED' AND (EXISTS(SELECT 1 FROM dbo.ship WHERE ship_type_item_id=@id AND status_code='ACTIVE') OR EXISTS(SELECT 1 FROM dbo.berth_ship_type WHERE ship_type_item_id=@id AND relation_status='ENABLED'))
            THROW 52706,N'船型仍被启用船舶或有效泊位支持关系引用，请先处理引用。',1;
        IF @action='CREATE'
        BEGIN
            INSERT dbo.dictionary_item(dictionary_type,item_code,item_name,sort_no,description,is_enabled) VALUES('SHIP_TYPE',@code,@name,@sort,@description,CASE @status WHEN 'ENABLED' THEN 1 ELSE 0 END);
            SET @id=SCOPE_IDENTITY();
        END
        ELSE UPDATE dbo.dictionary_item SET item_name=@name,sort_no=@sort,description=@description,is_enabled=CASE @status WHEN 'ENABLED' THEN 1 ELSE 0 END,updated_at=SYSUTCDATETIME() WHERE dictionary_item_id=@id AND dictionary_type='SHIP_TYPE';
    END
    ELSE IF @kind='accounts'
    BEGIN
        IF @action='RESET_PASSWORD'
        BEGIN
            IF @data IS NOT NULL OR @password_hash IS NULL OR DATALENGTH(@password_hash)=0 THROW 52703,N'重置密码需要后端生成的密码哈希，不能混入资料更正。',1;
            UPDATE dbo.user_account SET password_hash=@password_hash WHERE user_id=@id;
            RETURN;
        END;
        DECLARE @role nvarchar(4000)=JSON_VALUE(@data,'$.fields.roleCode'),@phone nvarchar(4000)=JSON_VALUE(@data,'$.fields.phone');
        IF @status IS NULL OR @status COLLATE Latin1_General_100_BIN2 NOT IN ('ENABLED','LOCKED','DISABLED') OR LEN(@code)>50 OR LEN(@name)>50 OR LEN(@phone)>30
            OR @code COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%' OR @phone COLLATE Latin1_General_100_BIN2 LIKE N'%[^ -~]%'
            OR @role IS NULL OR @role COLLATE Latin1_General_100_BIN2 NOT IN ('ADMIN','DISPATCHER','REVIEWER','RECORDER')
            OR EXISTS(SELECT 1 FROM OPENJSON(@data,'$.fields') WHERE [key] NOT IN ('roleCode','phone'))
            OR (@action='CREATE' AND (@password_hash IS NULL OR DATALENGTH(@password_hash)=0)) OR (@action<>'CREATE' AND @password_hash IS NOT NULL)
            THROW 52703,N'账号资料、角色或密码动作无效。',1;
        IF NOT EXISTS(SELECT 1 FROM dbo.role WHERE role_code=@role AND status_code='ENABLED') THROW 52706,N'所选角色未启用。',1;
        IF @action<>'CREATE' AND @code<>(SELECT username FROM dbo.user_account WHERE user_id=@id) THROW 52709,N'账号登录名创建后不可改变。',1;
        IF @id=@operator_id AND (@status<>'ENABLED' OR @role<>'ADMIN') THROW 52709,N'不能停用、锁定或降低当前管理员自己的权限。',1;
        IF EXISTS(SELECT 1 FROM dbo.user_account WHERE user_id=@id AND role_code='ADMIN' AND status_code='ENABLED') AND (@status<>'ENABLED' OR @role<>'ADMIN')
            AND (SELECT COUNT(*) FROM dbo.user_account u JOIN dbo.role r ON r.role_code=u.role_code WHERE u.role_code='ADMIN' AND u.status_code='ENABLED' AND r.status_code='ENABLED')<=1
            THROW 52709,N'必须保留至少一个启用的管理员。',1;
        IF @action='CREATE'
        BEGIN
            INSERT dbo.user_account(username,display_name,role_code,phone,password_hash,status_code) VALUES(@code,@name,@role,@phone,@password_hash,@status);
            SET @id=SCOPE_IDENTITY();
        END
        ELSE UPDATE dbo.user_account SET display_name=@name,role_code=@role,phone=@phone,status_code=@status WHERE user_id=@id;
        -- 创建/角色/启停与25的审计INSERT同一事务；认证过程把最新审计ID纳入会话版本。
    END
    ELSE THROW 52703,N'不支持的治理资料类别。',1;
END;
GO
