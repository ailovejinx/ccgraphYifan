import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const configPath = resolve(process.env.CCGRAPH_CONFIG ?? join(homedir(), '.config/ccgraph/servers.json'));
const cachePath = join(homedir(), '.cache/ccgraph/servers');
const fields = ['inputTokens', 'outputTokens', 'cacheCreationTokens', 'cacheReadTokens', 'totalTokens', 'totalCost'];
const sshOptions = ['-T', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ConnectionAttempts=1',
  '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=2', '-o', 'ForwardX11=no',
  '-o', 'ForwardAgent=no', '-o', 'ClearAllForwardings=yes', '-o', 'RemoteCommand=none'];

function validateServer(server) {
  if (!server || typeof server !== 'object' || typeof server.host !== 'string'
      || !/^[a-zA-Z0-9][a-zA-Z0-9._@-]*$/.test(server.host)) {
    throw new Error('服务器 host 必须是 SSH 别名或主机名（可包含 user@，不能包含空格或 SSH 选项）。');
  }
  if (server.enabled !== undefined && typeof server.enabled !== 'boolean') {
    throw new Error(`${server.host}: enabled 必须是 true 或 false。`);
  }
  for (const key of ['codexHome', 'claudeConfigDir']) {
    if (server[key] !== undefined && (typeof server[key] !== 'string'
        || !/^(?:~\/|\/)?[a-zA-Z0-9_.\/-]+$/.test(server[key])
        || server[key].split('/').includes('..'))) {
      throw new Error(`${server.host}: ${key} 必须是绝对路径或 HOME 相对路径，不支持空格、.. 或 shell 特殊字符。`);
    }
  }
  const unknown = Object.keys(server).filter(key => !['host', 'enabled', 'codexHome', 'claudeConfigDir'].includes(key));
  if (unknown.length) throw new Error(`${server.host}: 未知配置项 ${unknown.join(', ')}。`);
  return server;
}

export function loadConfig(path = configPath) {
  let config;
  try {
    config = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return { servers: [] };
    throw new Error(`无法读取 ${path}: ${error.message}`);
  }
  if (!config || !Array.isArray(config.servers) || Object.keys(config).some(key => key !== 'servers')) {
    throw new Error(`${path}: 配置格式应为 { "servers": [...] }。`);
  }
  const hosts = new Set();
  config.servers.forEach(server => {
    validateServer(server);
    if (hosts.has(server.host)) throw new Error(`服务器重复：${server.host}`);
    hosts.add(server.host);
  });
  return config;
}

export function manageServers(args) {
  const [action = 'list', host] = args;
  if (!['list', 'add', 'remove', 'enable', 'disable'].includes(action)
      || (action === 'list' ? args.length > 1 : args.length !== 2)) {
    throw new Error('用法：ccgraph servers [list | add HOST | remove HOST | enable HOST | disable HOST]');
  }
  const config = loadConfig();
  if (action === 'list') {
    console.log(`服务器配置：${configPath}`);
    for (const server of config.servers) {
      console.log(`  ${server.enabled === false ? '停用' : '启用'}  ${server.host}`);
    }
    if (!config.servers.length) console.log('  暂无远端服务器，仅统计本地。');
    return;
  }
  validateServer({ host });
  const existing = config.servers.find(server => server.host === host);
  if (action === 'add') {
    if (existing) throw new Error(`${host} 已存在；需要恢复统计请用 servers enable。`);
    config.servers.push({ host, enabled: true });
  } else {
    if (!existing) throw new Error(`未配置服务器：${host}`);
    if (action === 'remove') config.servers = config.servers.filter(server => server.host !== host);
    else existing.enabled = action === 'enable';
  }
  mkdirSync(dirname(configPath), { recursive: true, mode: 0o700 });
  const temporary = `${configPath}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, configPath);
  } finally {
    rmSync(temporary, { force: true });
  }
  console.log(`已更新 ${host}：${action}（下次统计生效）`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8', timeout: 30_000, killSignal: 'SIGKILL',
    maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...options,
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.code === 'ETIMEDOUT' ? '操作超时'
      : result.error?.message ?? result.stderr?.trim().slice(-1200) ?? `退出状态 ${result.status}`;
    throw new Error(`${command}: ${detail || `退出状态 ${result.status}`}`);
  }
  if (result.stderr) process.stderr.write(result.stderr);
  return result.stdout;
}

function zeroTotals() {
  return Object.fromEntries(fields.map(field => [field, 0]));
}

function addFields(target, source, keys) {
  for (const key of keys) {
    const value = source[key] ?? 0;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`ccusage 返回无效的 ${key}`);
    }
    target[key] = (target[key] ?? 0) + value;
  }
}

export function mergeReports(reports) {
  const days = new Map();
  for (const report of reports) {
    if (!Array.isArray(report.daily)) throw new Error('ccusage 返回的数据缺少 daily 数组。');
    for (const entry of report.daily) {
      const period = entry.period ?? entry.date;
      if (typeof period !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(period)
          || !Array.isArray(entry.modelBreakdowns)) throw new Error('ccusage 返回的日期或模型明细格式不兼容。');
      if (!days.has(period)) days.set(period, { period, ...zeroTotals(), models: new Map() });
      const day = days.get(period);
      addFields(day, entry, fields);
      for (const model of entry.modelBreakdowns) {
        if (typeof model.modelName !== 'string' || !model.modelName) throw new Error('ccusage 返回无效的模型名。');
        if (!day.models.has(model.modelName)) day.models.set(model.modelName, { modelName: model.modelName });
        addFields(day.models.get(model.modelName), model, [...fields.filter(field => field !== 'totalCost'), 'cost']);
      }
    }
  }
  const totals = zeroTotals();
  const daily = [...days.values()].sort((left, right) => left.period.localeCompare(right.period)).map(day => {
    const { models, ...entry } = day;
    addFields(totals, entry, fields);
    return { ...entry, modelsUsed: [...models.keys()].sort(), modelBreakdowns: [...models.values()] };
  });
  return { daily, totals };
}

function readReport(ccusagePath, since, options = {}) {
  return mergeReports([JSON.parse(run(process.execPath, [ccusagePath, 'daily', '--json', '--offline', '-s', since], options))]);
}

function quote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function remotePathExpression(path) {
  return path.startsWith('/') ? quote(path) : `"$HOME"/${quote(path.replace(/^~\//, ''))}`;
}

function syncServer(server, root) {
  const codex = remotePathExpression(server.codexHome ?? '.codex');
  const claude = server.claudeConfigDir
    ? remotePathExpression(server.claudeConfigDir)
    : '"$HOME/.claude"; if [ ! -d "$claude/projects" ]; then claude="$HOME/.config/claude"; fi';
  const script = `codex=${codex}; claude=${claude}; `
    + 'for item in "$codex/sessions" "$codex/archived_sessions" "$claude/projects"; do '
    + 'if [ -d "$item" ]; then printf "%s\\n" "$item"; else printf "%s\\n" "-"; fi; done';
  const output = run('ssh', [...sshOptions, server.host, `env LC_ALL=C sh -c ${quote(script)}`], { timeout: 20_000 });
  const paths = output.trim().split('\n');
  if (paths.length !== 3 || paths.some(path => path !== '-' && !/^\/[a-zA-Z0-9_.\/-]+$/.test(path))) {
    throw new Error('远端目录探测结果不兼容，请检查 SSH 启动输出和日志路径。');
  }
  if (paths.every(path => path === '-')) throw new Error('未找到 Codex / Claude Code 日志目录。');
  const destinations = [join(root, '.codex/sessions'), join(root, '.codex/archived_sessions'), join(root, '.claude/projects')];
  paths.forEach((path, index) => {
    const destination = destinations[index];
    if (path === '-') {
      rmSync(destination, { recursive: true, force: true });
      return;
    }
    mkdirSync(destination, { recursive: true, mode: 0o700 });
    run('rsync', ['-rt', '--delete', '--timeout=20', '-e', ['ssh', ...sshOptions].join(' '),
      '--include=*/', '--include=*.jsonl', '--exclude=*',
      `${server.host}:${path}/`, `${destination}/`], { timeout: 60_000 });
  });
}

export function collectReports(ccusagePath, since, localOnly = false) {
  const config = localOnly ? { servers: [] } : loadConfig();
  const local = readReport(ccusagePath, since);
  const sources = [{ name: '本地', tokens: local.totals.totalTokens }];
  const reports = [local];
  const skipped = [];
  for (const server of config.servers.filter(server => server.enabled !== false)) {
    const identity = createHash('sha256').update(JSON.stringify([server.host, server.codexHome, server.claudeConfigDir])).digest('hex');
    const root = join(cachePath, identity);
    const lock = `${root}.lock`;
    let locked = false;
    try {
      mkdirSync(cachePath, { recursive: true, mode: 0o700 });
      chmodSync(cachePath, 0o700);
      try {
        mkdirSync(lock, { mode: 0o700 });
        locked = true;
      } catch (error) {
        if (error.code === 'EEXIST') throw new Error(`缓存正被使用；若上次异常中断，确认无 ccgraph 运行后删除 ${lock}`);
        throw error;
      }
      mkdirSync(root, { recursive: true, mode: 0o700 });
      console.error(`ccgraph: 正在同步 ${server.host}…`);
      syncServer(server, root);
      const env = { PATH: process.env.PATH, HOME: root, CODEX_HOME: join(root, '.codex'),
        XDG_CONFIG_HOME: join(root, '.config'), XDG_DATA_HOME: join(root, '.local/share'),
        XDG_CACHE_HOME: join(root, '.cache'), LANG: process.env.LANG ?? 'en_US.UTF-8' };
      if (process.env.TZ) env.TZ = process.env.TZ;
      const report = readReport(ccusagePath, since, { env, cwd: root });
      reports.push(report);
      sources.push({ name: server.host, tokens: report.totals.totalTokens });
    } catch (error) {
      skipped.push(server.host);
      console.error(`ccgraph: ${server.host} 未计入本次统计（不使用旧缓存）：${error.message}`);
    } finally {
      if (locked) rmSync(lock, { recursive: true, force: true });
    }
  }
  return { report: mergeReports(reports), sources, skipped };
}
