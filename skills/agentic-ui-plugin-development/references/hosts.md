# 安装和验收

将 `PLUGIN_TGZ` 设为 `npm pack` 生成的压缩包绝对路径。下文 `AGENTIC_UI_ROOT` 指向宿主源码根目录。独立业务工程只需要 SDK 就能构建。没有宿主时完成本地包验证，并说明尚未做运行时验收。

## 在业务项目验证打包结果

在插件目录执行。示例使用创建脚本的 `--id orders`，改造后换成业务的工具和测试输入。仅对可信、无真实写入的实现运行。

```sh
npm pack
# 按本次打包输出替换文件名
export PLUGIN_TGZ="$PWD/acme-dsh-orders-0.1.0.tgz"
tar -tf "$PLUGIN_TGZ"
node --input-type=module <<'JS'
import assert from 'node:assert/strict'
import createApplication from './lib/application.js'
import groups from './lib/renderers.js'
const app = createApplication()
const capability = app.capabilities.find(c => c.id === 'orders_records')
const tool = capability.tools.find(t => t.id === 'orders_open')
const renderer = groups[capability.id].find(r => r.id === tool.surface.rendererId)
const args = tool.resolver.input.parse({ recordId: 'R-1001' })
const { data } = await tool.resolver.resolve(args, { actorId: 'test' })
assert.equal(renderer.schema.parse(data).recordId, 'R-1001')
assert.equal(tool.toAgent(data).recordId, 'R-1001')
JS
```

同一宿主内一个应用只选下列一种来源。分别验收两条路径时使用隔离目录，避免 DSH 基础插件又从清单加载相同应用。

## Agentic UI 开发页

1. 在宿主根目录执行 `pnpm add "$PLUGIN_TGZ"`。开发时也可用 `pnpm add "link:$PLUGIN_DIR"` 链接已构建的业务包。
2. 在 `workspace/enabled.json` 数组末尾追加单独的对象，如 `{ "package": "@acme/dsh-orders" }`，保留已有条目。这里使用 npm 包名。不要把包路径、应用 ID 或业务凭据填进去。
3. 运行 `npm run demo`，打开终端打印的开发页。调用 `orders_open` 并传 `{"recordId":"R-1001"}`，核对显示内容和导航回执。切到纯文字会话，`orders_query` 应返回摘要，`orders_open` 不应出现。表单按 [表单验收](forms.md) 另测。

清单也参与 DSH 基础插件构建。选择静态组合时，在宿主重新执行 `npm --prefix workspace/dsh run build` 并重启 DSH。独立页面只包含这类静态注册的组件。

## DSH 插件

业务包依赖基础插件 `dsh-agenticui-workspace` 提供的 `agenticUI` 服务。已有可用基础插件时只需在指定 profile 添加业务包并重启。默认用一次性 web profile 验证，以下命令在同一子 shell 里执行。先确认宿主已有根目录与 `workspace/dsh` 的依赖，且清单没有同一业务包。

```sh
(
  set -e
  cd "$AGENTIC_UI_ROOT"
  npm --prefix workspace/dsh run build
  export DSH_HOME="$(mktemp -d)"
  dsh --profile plugin-check --from-default-profile web --dump-config >/dev/null
  dsh plugin --profile plugin-check add "link:$PWD/workspace/dsh" "$PLUGIN_TGZ"
  dsh --profile plugin-check --dump-config | grep -F -e dsh-agenticui-workspace -e @acme/dsh-orders
  dsh --profile plugin-check --host 127.0.0.1 --port 0 --no-open
)
```

- 确认配置中出现两个包。用启动链接在本机认证，再访问同一地址的 `/?agentic=1`。不要复制登录令牌到报告。检查交互会话中的界面清单、浏览器组件和工具调用。只看到配置或 HTTP 200 不能证明组件正常渲染。
- 交互会话可用打开工具，纯文字会话仅有查询工具，普通 DSH 会话不应被安装工作台工具。若测试环境没有模型，使用会话级测试工具或开发页验证，明确区分模拟与真实模型调用。
- DSH 动态插件的视图出现在工作台面板。新增、移除或升级应用后重启 DSH。用完后停止自己启动的临时实例。

## 常见问题

| 现象 | 检查 |
| --- | --- |
| 插件没有激活 | 查看包内实际的 patch、`exports`、`dsh.bundle.patch` 和基础插件。客户端元数据与运行时 `inject` 都由构建器生成。 |
| 应用或视图重名 | 对照 `enabled.json` 与 profile，检查重复来源，以及不同包之间的 ID 冲突。 |
| 显示“视图不可用” | 检查 `./client`、`./renderers`、分组键、`rendererId` 和浏览器错误。React 由宿主提供。 |
| 构建时报契约错误 | 对照共享 schema、示例的 `surfaceId`、`args` 和 `queryTool`。从业务源码修正后重建，保留生成器对入口和配置的管理。 |
