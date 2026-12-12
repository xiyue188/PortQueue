// 串行创建独立测试库，避免争用 LocalDB 的 model 锁。
using Xunit;

// 各类集成测试虽使用独立库，但同一LocalDB的CREATE DATABASE共享model锁。
// 串行运行集合，避免高核心数机器同时建库造成登录超时和伪失败。
[assembly: CollectionBehavior(DisableTestParallelization = true)]
