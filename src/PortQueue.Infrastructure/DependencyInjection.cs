// 将应用层的业务接口绑定到 SQL 实现，集中管理数据库依赖的注册。
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using PortQueue.Infrastructure.Database;
using PortQueue.Application.Appointments;
using PortQueue.Infrastructure.Appointments;
using PortQueue.Application.Overview;
using PortQueue.Infrastructure.Overview;

namespace PortQueue.Infrastructure;

/// <summary>
/// 基础设施层的依赖注入入口；业务服务不在这里编排。
/// </summary>
public static class DependencyInjection
{
    public static IServiceCollection AddPortQueueInfrastructure(
        this IServiceCollection services,
        IConfiguration configuration)
    {
        services.AddOptions<DatabaseOptions>()
            .Bind(configuration.GetSection(DatabaseOptions.SectionName));
        services.AddSingleton<ISqlConnectionFactory, SqlConnectionFactory>();
        services.AddScoped<PortQueue.Application.Accounts.IAccountStore, PortQueue.Infrastructure.Accounts.SqlAccountStore>();
        services.AddScoped<IAppointmentQueries, SqlAppointmentQueries>();
        services.AddScoped<IAppointmentReviews, SqlAppointmentReviews>();
        services.AddScoped<IOverviewQueries, SqlOverviewQueries>();
        services.AddScoped<IAppointmentRegistration, SqlAppointmentRegistration>();
        services.AddScoped<IAppointmentLifecycle, SqlAppointmentLifecycle>();
        services.AddScoped<IRegistrationOptions, SqlRegistrationOptions>();
        services.AddScoped<PortQueue.Application.Anchorages.IAnchorageQueries, PortQueue.Infrastructure.Anchorages.SqlAnchorageQueries>();
        services.AddScoped<PortQueue.Application.Anchorages.IAnchorageOperations, PortQueue.Infrastructure.Anchorages.SqlAnchorageOperations>();
        services.AddScoped<PortQueue.Application.Berths.IBerthQueries, PortQueue.Infrastructure.Berths.SqlBerthQueries>();
        services.AddScoped<PortQueue.Application.Berths.IBerthOperations, PortQueue.Infrastructure.Berths.SqlBerthOperations>();
        services.AddScoped<PortQueue.Application.Operations.IPortOperations, PortQueue.Infrastructure.Operations.SqlPortOperations>();
        services.AddScoped<PortQueue.Application.Statistics.IStatisticsQueries, PortQueue.Infrastructure.Statistics.SqlStatisticsQueries>();
        services.AddScoped<PortQueue.Application.ReferenceData.IReferenceData, PortQueue.Infrastructure.ReferenceData.SqlReferenceData>();
        return services;
    }
}
