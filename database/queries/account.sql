/* 认证列只交给可信API；审计版本由同所有者过程读取，不向应用扩大审计表权限。 */
EXEC dbo.usp_read_account @Username=@Username,@UserId=@UserId;
