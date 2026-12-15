# 在独立项目开发 Agentic UI 应用

一个业务项目发布一个 npm 包，对应一个 Application。应用内可以有多个 Capability，共用同一份服务端依赖和技能声明。以工单回访为例，包名为 `dsh-ticket-followup`，应用为 `aftercare`，能力为 `followup`，模型工具为 `followup_open`。

使用 Codex 时可直接调用 `$agentic-ui-plugin-development`。在 Agentic UI 仓库执行 `npm run pack:skill` 可以生成包含 SDK 的[开发 Skill](../skills/agentic-ui-plugin-development/SKILL.md) 分发包。

## 生成 SDK 和示例

使用 Node.js 22.18 以上版本。在 Agentic UI 仓库根目录执行以下命令。

```sh
pnpm install
pnpm --dir examples/dsh-tickets install
npm run pack:example
```

只需要 SDK 时，运行根目录的 `pnpm install` 和 `npm run pack:sdk` 即可。

| 产物 | 交给谁 |
| --- | --- |
| `dist/agentic-ui-sdk-0.1.0.tgz` | 业务项目开发者，作为开发依赖安装 |
| `dist/dsh-ticket-followup-0.1.0.tgz` | Agentic UI 或 DSH 的使用者，任选下文一种加载方式 |

## 把示例移到独立仓库

复制 [示例](../examples/dsh-tickets/) 的源文件和配置，将开发依赖中的本地 SDK 链接换成压缩包。下面的命令从 Agentic UI 仓库根目录开始，使用一个新目录。

```sh
app_dir="$(mktemp -d)/ticket-followup"
mkdir -p "$app_dir"
cp -R examples/dsh-tickets/src examples/dsh-tickets/package.json examples/dsh-tickets/tsconfig.json "$app_dir/"
cp dist/agentic-ui-sdk-0.1.0.tgz "$app_dir/"
cd "$app_dir"
npm pkg set 'devDependencies.@agentic-ui/sdk=file:./agentic-ui-sdk-0.1.0.tgz'
pnpm install
npm pack
```

`npm pack` 通过 `prepack` 执行类型检查和 `agentic-ui-build`，产出 `dsh-ticket-followup-0.1.0.tgz`。在有内部 npm 仓库的团队中，SDK 和业务包也能使用已发布的包名和版本。每次分发新内容时更新版本号。

### 业务项目维护的文件

| 文件 | 约定 |
| --- | --- |
| [package.json](../examples/dsh-tickets/package.json) | 更换包名和版本，保留 ESM、`files`、`exports`、`dsh` 和构建命令。 |
| [src/application.ts](../examples/dsh-tickets/src/application.ts) | 默认导出同步工厂。通过 `@agentic-ui/sdk` 定义应用、能力、工具和动作。工厂在构建和启动时都会运行，ID 必须稳定。 |
| [src/schema.ts](../examples/dsh-tickets/src/schema.ts) | 从 `@agentic-ui/sdk/schema` 导入数据契约定义，服务端和组件复用。 |
| [src/form.ts](../examples/dsh-tickets/src/form.ts) | 可编辑表单的适配器：声明 `descriptor`，实现 `getValues()`、`validate()`、`applyChanges()`，并以 `bindingId + requestId` 保证幂等。 |
| [src/renderers.tsx](../examples/dsh-tickets/src/renderers.tsx) | 从 `@agentic-ui/sdk/client` 导入 `defineRenderer` 和 `formActions`。可编辑表单在挂载时调用 `formMount.register()` 绑定本地输入。默认导出按能力 ID 分组的视图数组，例如 `{ followup: [editor] }`。纯查询应用可导出空对象。 |

应用工厂可通过闭包让多个能力共享一个服务客户端。把读取凭据、发起请求等操作推迟到服务端实际调用时，避免构建要求真实账户。不要把令牌放进清单、共享 schema、组件、工具结果或包内。当前 `skills` 用于提示词中的技能名，宿主负责实际技能加载。

[构建器](build.mjs) 校验应用目录、视图归属、数据契约和示例参数，生成以下入口。业务代码不依赖 DSH 的内部 API。

| 入口 | 用途 |
| --- | --- |
| `./application` 和 `./renderers` | 开发页分别加载服务端工厂与浏览器组件。 |
| `.` 和 `./client` | DSH 分别激活服务端和浏览器插件，向 `ctx.agenticUI` 登记应用和视图。 |
| `./cordis.patch.yml` | 随业务包安装到 DSH profile 的 Cordis 配置。 |

## 方式一 · 在 Agentic UI 清单中加载

在 Agentic UI 根目录安装业务包。其他仓库生成的包使用对应文件路径。

```sh
pnpm add ./dist/dsh-ticket-followup-0.1.0.tgz
```

在 [workspace/enabled.json](../workspace/enabled.json) 的数组末尾追加以下对象，保留原有应用。

```json
{ "package": "dsh-ticket-followup" }
```

执行 `npm run demo`。开发页会重新生成视图注册表。选择「打开工单回访记录」或调用 `followup_open`。本地联调时也可用 `pnpm add "link:/绝对路径/业务项目"`，先在业务项目运行 `npm run build`。

清单也用于构建 DSH 基础插件。如果希望 DSH 使用这套静态组合，需重新执行 `npm --prefix workspace/dsh run build` 并重启，跳过下面的业务包安装步骤。

## 方式二 · 作为 DSH 插件安装

保留默认清单。在 Agentic UI 仓库根目录准备工作台基础插件和一个独立的 web profile。已有基础插件时，只需执行添加业务包和重启的步骤。

```sh
pnpm --dir workspace/dsh install
npm --prefix workspace/dsh run build
dsh --profile agentic-packages --from-default-profile web --dump-config > /dev/null
dsh plugin --profile agentic-packages add "link:$PWD/workspace/dsh"
dsh plugin --profile agentic-packages add "$PWD/dist/dsh-ticket-followup-0.1.0.tgz"
dsh --profile agentic-packages --host 127.0.0.1 --port 3083
```

开发时添加业务包也可以使用 `dsh plugin --profile agentic-packages add "link:$PWD/examples/dsh-tickets"`。修改后重建业务包并重启 DSH。先使用启动时给出的完整地址登录，再在同一浏览器打开[工作台](http://127.0.0.1:3083/?agentic=1)。

在「A · 交互视图」中先要求“打开工单回访记录”，表单打开后点击「引用当前表单」，再发送“把回访备注改成已收到电子发票”。模型从提示词快照或 `form_get_values` 取得当前值，再调用 `form_propose`。也可以在开发页点击「发送消息并捕获表单」，直接运行 `form_propose` 传入相同参数。

```json
{ "changes": { "note": "已收到电子发票" } }
```

`defineRenderer` 会自动追加共享建议面板，展示原值、当前值和建议值。「采用」只更新提交确认的字段并保留无关输入，「忽略」保持原值。采用和忽略都不写入业务数据，示例没有业务提交动作。

可编辑表单在服务端 `surface` 中声明 `readable`、`suggestible` 和 `dependencies`，开启可选能力 `formEditing: 1`。浏览器组件用本地状态管理输入，在 `formMount.register()` 中提供适配器：

- `describe()` 返回字段、Schema、可读/可建议路径和依赖。
- `getValues()` 在读取时返回包含未提交输入的完整授权 JSON。
- `validate(changes)` 在副本上校验增量及联动，不修改界面或产生业务写入。
- `applyChanges(request)` 在同一次同步更新中核对 `expected`、应用增量并返回 `applied / unchanged / conflict / stale / rejected`。

迁移后的表单拒绝旧 `draft` 参数和 `settle()`；业务提交仍由用户点击 `formActions(...).submit()` 发起，二次确认继续走 `confirm()`。未声明 `readable` 的旧插件继续沿用 v4 草稿路径。DSH 0.2.0-rc.2 原生发送尚不能在入队前自动读取，当前用「引用当前表单」把快照绑定到下一条消息；普通消息不猜测关联。普通 DSH 会话和「B · 仅文字」不会获得这些表单工具。

## 加载边界

- 每个应用在同一宿主只选一种来源。应用、能力、工具、界面和跨能力的视图 ID 冲突会被拒绝。工作台保留工具名 `open_pending_tasks`。
- 只安装可信包。应用工厂和客户端声明会在构建期间执行，DSH 服务端插件拥有宿主进程权限。
- DSH 业务插件依赖 `dsh-agenticui-workspace`。基础插件在首次通过认证的请求到来时固定工具清单，新增、移除或升级应用后重启 DSH。运行中卸载已登记的应用会停用当前工作台会话，直到重启。
- DSH 动态注册的组件在工作台面板内展示。独立页面使用清单构建的静态组件包。如需两边都显示，请选择方式一。
