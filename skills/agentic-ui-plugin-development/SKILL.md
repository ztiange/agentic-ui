---
name: agentic-ui-plugin-development
description: 在独立业务仓库中开发、改造、打包或验证基于 @agentic-ui/sdk 的 Agentic UI 应用插件。适用于把业务 API 接入工作台、添加 Capability、工具、视图或两阶段表单，以及将同一 npm 包装入 DSH 会话。普通 DSH 插件和通用 React 页面不在此范围。
---

# Agentic UI 应用插件开发

面向业务项目完成用户指定的接入。先确认目标是开发页、DSH 工作台还是两者，沿用项目的包管理器、服务封装、测试和命名方式。这里只描述 SDK 0.1 的契约，已有包以实际安装的类型和构建器为准。

## 确定边界

- 一个 npm 包对应一个 Application，`./application` 入口默认导出工厂。按业务应用划分包，例如 `rmb-edl` 下的订单查询和发票办理可作为两个 Capability，共用服务客户端和技能声明。每个 Capability 持有一组 Tool。
- 先找已有的 `@agentic-ui/sdk` 依赖、`agentic-ui-build` 命令、入口、调用业务 API 的代码和权限模型。已有应用就扩展对应的能力。新应用放在符合当前仓库习惯的独立包目录，保留原项目入口和构建脚本。
- 纯查询工具省略 `surface`，`toAgent` 返回精简数据。展示详情用 `kind: 'view'`。要求用户填写、确认或执行业务动作时用 `kind: 'form'`，先读 [表单与提交](references/forms.md)。DSH 工作台的文字会话只拿查询工具。
- SDK 会生成 DSH 的 host 和 client 入口。业务包通过工作台的 `agenticUI` 服务注册应用和组件。沿用宿主的会话鉴权、工具过滤、导航和回执，避免另行注册全局工具或自建工作台。

## 新建包

已有包跳过此节。使用 Node.js 22.18 或更新版本。将 `SKILL_DIR` 设为当前 SKILL.md 的实际所在目录，在目标项目根目录执行[创建脚本](scripts/create-plugin.mjs)。替换示例目录和名称。

```sh
node "$SKILL_DIR/scripts/create-plugin.mjs" ./packages/orders-ui --id orders --name @acme/dsh-orders
cd ./packages/orders-ui
pnpm install
npm run build
```

脚本仅创建新目录，生成一对共享 Resolver 的文字查询和详情视图。模板的 `--id` 使用小写字母开头的英文、数字或下划线，`--name` 可省略。示例数据仅用于跑通流程。随后把应用显示名、工具描述、数据和示例替换为业务实现。

脚本优先使用 `--sdk /path/to/agentic-ui-sdk-0.1.0.tgz`，其次是分发包内的 SDK，最后查找 `AGENTIC_UI_ROOT` 或本 Skill 所在 Agentic UI 仓库的 `dist/`。若只有源码，在 Agentic UI 根目录安装依赖后运行 `npm run pack:sdk`。SDK 复制到业务包的 `vendor/`，仅用作开发依赖。确保其他开发者和 CI 能取得这个文件，或切换到团队已发布的 SDK 版本。

## 实现业务

| 文件 | 要维护的契约 |
| --- | --- |
| `src/schema.ts` | 从 `@agentic-ui/sdk/schema` 导入 `object`、字段和 `Infer`。同一份输出契约用于 Resolver 的 `output`、Surface 的 `dataSchema`、Renderer 的 `schema`。字段默认可选，必要时调用 `.required()`。 |
| `src/application.ts` | 默认导出无参同步工厂，通过 `@agentic-ui/sdk` 的 `defineApplication`、`defineCapability` 和 `defineTool` 组装应用。工厂会在构建期间执行，将业务取数放进 `resolver.resolve(input, ctx)`，返回 `{ data }` 或 `{ data, binding }`。 |
| `src/renderers.tsx` | 用 `@agentic-ui/sdk/client` 的 `defineRenderer` 声明 React 组件。默认导出按 **Capability ID** 分组的数组，如 `{ orders_records: [card] }`。纯查询包也提供此文件并导出 `{}`。 |
| `package.json` | 保留 ESM、六个导出路径、`files`、`dsh.bundle.patch`、`dsh.client` 和构建脚本。升级时比对生成脚本和已安装 SDK 的 `build.mjs`。 |

应用、能力、工具和界面 ID 在各自类别内全局唯一。视图 ID 要与 `surface.rendererId` 完全对应，同一视图只能属于一个能力。工具 ID 直接暴露给模型，避开工作台保留的 `open_pending_tasks`。为详情页加 `examples` 时，`surfaceId` 指向本能力的界面，`args` 通过 Resolver 输入校验。可选的 `queryTool` 必须指向同能力内共享**同一个 Resolver 对象**的无界面工具。

通过工厂闭包共享服务。使用服务端上下文的 `actorId`、`entryRef` 做身份和对象校验，按身份隔离令牌。凭据只在服务端取用。浏览器组件只依赖共享契约和浏览器代码。应用的 `skills` 是提示词中的技能名，真实技能加载由宿主提供。

## 验证与交付

1. 用业务桩验证输入、可见数据、权限拒绝和失败路径。模拟数据要明确标注。检查组件既能渲染真实契约的数据，也不会把服务端实现或凭据打进浏览器。
2. 从业务包目录运行项目已有的测试和 `npm pack`。生成的 `prepack` 会执行类型检查和构建。用 `tar -tf` 检查实际产物含 `package.json`、`cordis.patch.yml` 以及 `lib/` 下的 `application.js`、`renderers.js`、`host.js`、`client.js`。
3. 需要验证宿主加载时按 [安装与验收](references/hosts.md) 选择路径。同一宿主内每个应用只登记一次。报告改动、包路径、可复现的调用示例、实际验证结果与未验证项。打包和本地验证不包含发布到远端或改变用户的常用 profile。
