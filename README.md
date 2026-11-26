# ccgraph

在终端查看本地及多台 SSH 服务器上的编码助手用量，按日期、模型汇总 Token 与成本，并输出字符图表。

远端只负责提供日志；同步、解析、计价和绘图都在本地完成，无需在远端安装 Node.js、ccusage 或 ccgraph。

## 环境要求

- 本地：Node.js 22 或以上、npm。多服务器统计还需要 OpenSSH 客户端和 rsync。
- 远端：可通过 SSH 非交互登录，安装 rsync，并对目标日志目录具有读取权限。
- 面向 macOS / Linux；当前在 macOS 本地 + Linux 远端场景实测。
- 项目依赖固定为 ccusage 20.0.18，由 npm 安装，无需预装全局 ccusage。安装时不要省略 optional dependencies，其中包含平台原生可执行文件。

## 安装与运行

在克隆后的项目根目录执行：

```sh
npm ci
node bin/ccgraph help
node bin/ccgraph --local
```

也可通过 npm 运行：

```sh
npm start -- --local
npm start -- 20261001
```

可选：安装为命令行工具，然后使用下文的 `ccgraph` 命令：

```sh
npm install -g .
ccgraph help
```

若已有同名命令，先用 `command -v ccgraph` 检查路径，确认旧安装处理方式；不要直接强制覆盖。只运行项目目录中的 `node bin/ccgraph` 不会替换原来的命令。

> 服务器配置仍使用当前用户的 `~/.config/ccgraph/servers.json`。已有配置会被读取，不会被项目安装覆盖；若不存在，则仅统计本地。可用 `--local` 避免联网，或通过 `CCGRAPH_CONFIG` 指向独立列表。

## 常用命令

```sh
ccgraph                          # 今天：本地 + 所有启用的服务器
ccgraph 20261001                  # 从 2026-10-01 至今
ccgraph 2026-10-01                # 同上，另一种日期格式
ccgraph --local                  # 本次只统计本地，不读取远端缓存
ccgraph 20261001 --local          # 指定日期范围，只统计本地
ccgraph help                     # 完整中文帮助，也支持 --help / -h
```

尚未安装为全局命令时，将示例中的 `ccgraph` 替换为 `node bin/ccgraph`。

## 服务器管理

推荐使用已经配置在 `~/.ssh/config` 中的 SSH 主机别名；使用别名时无需在 ccgraph 配置中填写 IP，也无需保存密码或私钥。

```sh
ccgraph servers                  # 查看列表（等同于 servers list）
ccgraph servers add dev-server   # 添加并启用，下次统计生效
ccgraph servers disable dev-server
ccgraph servers enable dev-server
ccgraph servers remove dev-server
```

只需维护列表，不用修改代码。删除和停用只影响后续连接与统计，不清除缓存。

默认配置文件为 `~/.config/ccgraph/servers.json`，也可直接编辑：

```json
{
  "servers": [
    { "host": "dev-server", "enabled": true },
    {
      "host": "build-server",
      "enabled": false,
      "codexHome": "/srv/user/.codex",
      "claudeConfigDir": "/srv/user/.claude"
    }
  ]
}
```

| 字段 | 说明 |
| --- | --- |
| `host` | SSH 别名或主机名，可包含 `user@`；不可包含空格、选项或冒号。特殊端口等参数放在 SSH 配置中。 |
| `enabled` | 可选，默认 `true`；设为 `false` 后跳过该服务器。 |
| `codexHome` | 可选，默认远端 `~/.codex`，读取 `sessions` 和 `archived_sessions`。 |
| `claudeConfigDir` | 可选，默认远端 `~/.claude`，读取 `projects`；未显式配置且默认 projects 不存在时尝试 `~/.config/claude`。 |

日志路径支持绝对路径、`~/` 和 HOME 相对路径；不支持空格、`..` 或 shell 特殊字符。

通过环境变量切换列表：

```sh
CCGRAPH_CONFIG=/path/to/servers.json ccgraph
CCGRAPH_CONFIG=/path/to/servers.json ccgraph servers add dev-server
```

`examples/servers.json` 是通用示例，所有服务器默认停用；不包含个人真实配置。可以复制到自行选择的位置使用，不要覆盖已有配置。

## 同步、缓存与失败处理

- **统计范围**：本地保留 ccusage 自动检出的所有工具；远端暂只同步 Codex / Claude Code 的 `.jsonl` 日志。
- **按来源隔离**：缓存位于 `~/.cache/ccgraph/servers/`，按 SSH 别名及日志路径生成独立目录，不混入本机原始会话目录。解析远端缓存时使用隔离 HOME，避免再次读取本机日志。
- **首次与增量**：首次下载历史日志，后续由 rsync 增量同步。日期参数只过滤统计，不限制首次同步的历史范围。
- **只读远端**：不修改远端配置和日志。rsync 的删除同步仅作用于该来源的本地缓存。
- **故障降级**：远端连接、同步或解析失败时跳过该服务器，明确提示汇总不完整，不使用旧缓存。本地读取失败或配置有误会报错退出；`--local` 可绕过服务器配置。
- **超时与并发**：服务器按配置顺序同步，连接、传输、解析有超时。缓存锁避免两个进程同时读写同一来源；被强制终止后若遗留锁，确认没有 ccgraph 运行，再按错误提示删除对应 `.lock` 目录。
- **不完整汇总**：远端失败但本地成功时，命令仍正常输出并返回 0；不要仅靠退出码判断所有服务器均已统计，需查看来源和警告。
- **重复会话**：不同来源独立相加。同一会话复制到多台机器或同一机器配置多个别名时，可能重复统计；请只保留一个来源。

## 计价配置

项目使用 `config/pricing.json`，所有来源统一按该配置计价。`ccgraph help` 会显示当前实际文件路径；全局安装后该路径位于安装包中，不是旧版的 `~/.local/lib/ccgraph/pricing.json`。

内置配置包含用户提供的历史价格，以及 2026-11-25 核对的 JoyMaaS 价目。单位为人民币元 / 百万 Token。历史价格如下：

| 模型或版本 | 输入 | 输出 | 缓存写入 | 缓存命中 |
| --- | ---: | ---: | ---: | ---: |
| GPT-6-Astra-joybuilder | 70 | 350 | 87.5 | 7 |
| 6.1 | 14 | 70 | 17.5 | 0.7 |
| 6.0 | 14 | 70 | 17.5 | 1.4 |

- Gemini 4 Argon、Seed 2.1 Lite、Qwen 3.8 Omni Flash、GPT 6.2 Sol / Astra、DeepSeek V4 Pro 0813 按 [JoyMaaS 价目表](https://joyspace.jd.com/sheets/QTwdCS2v14hHRdQ53lbj) 的完整调用名匹配。
- 汇总只含各类 Token 总量，估算采用标准输入/输出档、GPT 6.2 短输入与 30 分钟缓存写入、DeepSeek 低峰价。Seed 音频、批量和 Fast 的精确金额需要更细的计费记录。
- 优先匹配完整模型名，忽略大小写；随后按 GPT-6.1、GPT-6.0、GPT-6 及连字符延伸的别名匹配。
- 按模型名匹配，不判断实际网关；同名官方调用也会按此配置估算。
- 成本为各类 Token 数乘对应单价后相加，再除以 1,000,000；使用 ccusage 输出的 Token 分类，不重复计入缓存命中。
- 人民币成本只包括匹配的模型，其他模型保留 ccusage 离线美元估算并单列，不混加币种；Token 总量包含全部模型。
- 修改后下次运行生效，历史日期也按当前配置重算。更新或重新安装前，请保留自行调整的价格配置。

## 项目结构

```text
bin/ccgraph             命令行入口及中文帮助
lib/sources.mjs         服务器配置、SSH/rsync、隔离统计与汇总
lib/pricing.mjs         JD 计价及其他模型成本分离
lib/graph.js            终端图表
config/pricing.json     可维护的价格配置
examples/servers.json   通用服务器列表示例
package.json            命令注册、运行要求、固定依赖
package-lock.json       可复现安装的依赖锁文件
CHANGELOG.md            本地版本改动整理
```

## 检查与 Git

```sh
npm ci
npm run check
node bin/ccgraph help
node bin/ccgraph --local
npm pack --dry-run
```

提交源码、文档、通用配置示例、价格配置和 `package-lock.json`；不要提交 `node_modules`、真实服务器列表、日志缓存或凭据。`.gitignore` 已覆盖常见本地文件，仍请在提交前检查实际暂存内容。

项目设为 `private: true`，防止误发布到 npm，不影响推送 Git 仓库。暂未指定开源许可证；若计划公开分发，请先确认现有绘图脚本等代码的来源和授权，再选择合适的许可证。

## 安全说明

SSH 使用本机密钥和已有主机信任配置，不自动接受未知指纹、不交互输入密码。请先在终端验证目标服务器可正常登录。

同步仅选择日志文件，不复制配置和密钥；但**会话日志本身可能含提示词、代码和其他敏感内容**。缓存目录仅当前用户可访问，不应上传到 Git、共享网盘或公开存储。导出项目不包含现有 SSH 配置、真实服务器列表或日志缓存。
