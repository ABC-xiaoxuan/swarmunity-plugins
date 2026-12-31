# Swarmunity Plugins

精选自研与社区增强的 [Swarmunity](https://github.com/swfly/Swarmunity) 独立插件合集（零构建原生 ESM 前端 + 隔离 FastAPI 后端，安装即热重载生效，绝不干扰底层 `3722` Daemon）。

## 插件一览

| 插件目录 | 名称 | 版本 | 核心亮点 |
| --- | --- | --- | --- |
| [`plugins/newyear-spark`](./plugins/newyear-spark) | 🎆 元旦跨年彩蛋 | `v1.1.1` | 零后端纯前端、极致省内存的元旦跨年彩蛋：顶栏动态年份新岁印章与悬停速览卡、零常驻显存/零 GC 环形缓冲多形态东方礼花（星瀑/垂柳/朱砂双环）、沉浸式 5 秒零点跨年仪式、Agent 完工角落微烟花联动、31 支新岁代码上上签（含 3 支典藏金箔签 + 心愿署名 + 2x 离线 `smucloud.com` 二维码明信片导出），待机 0% CPU / 0MB 画布显存，卧底模式 100% 隐身 |
| [`plugins/coding-journal`](./plugins/coding-journal) | 📓 AI 编程漫游手帐 | `v1.3.0` | 本地零隐私上传的全引擎（`agy` / `Codex` / `Claude Code` / `OpenCode` / `Kiro` / `Pi` / `Gemini CLI` / `Cursor` / `Copilot`）AI 编程漫游手帐：4 套手帐画风 × 白昼/暗夜双主题、7 页可视化纪念卡片、已删会话本地增量账本、实时脱敏（含助理名）、全页离线二维码与 2x 高清 PNG / 竖版长图 / 离线 HTML 纪念册导出 |
| [`plugins/dafeiyu-pet`](./plugins/dafeiyu-pet) | 🐟 大肥鱼动态灵宠 | `v1.8.0` | 基于 100% MIT 现成开源大肥鱼素材的动态交互灵宠：支持干饭/喝水/小憩/全域漫游/爬任务卡/番茄钟/久坐提醒、6 套公历+农历自动换装节日主题、免费实时天气卡片与 7 种全页气象背景、独立开关满屏飘落特效，内置 2 分钟无操作静止省电态与零毛玻璃低耗渲染 |
| [`plugins/work-heatmap`](./plugins/work-heatmap) | 🟩 工作热力图 | `v1.4.3` | GitHub 经典 5 档绿格子工作热力图：汇总本地 Git 提交、历史对话记录（含流式 `.jsonl.zst` 与归档会话）与 Notion 工程流水，支持 16 周 / 半年 / 全年 52 周无滚动条视图、悬停速览、点击查看当天明细与代码变动统计、离线快照秒开与闲置自动释放内存 |
| [`plugins/token-receipt`](./plugins/token-receipt) | 🧾 Token 小票与额度监控 | `v1.3.3` | 本地零耗多引擎（`agy` / `Codex` / `OpenCode` / `Kiro` 等，支持流式 `.jsonl.zst` 与 `archived_sessions`）热敏纸与暗夜风格用量小票，支持多引擎实时剩余额度监控与离线兜底统计 |
| [`plugins/wallpaper-studio`](./plugins/wallpaper-studio) | 🖼️ 背景壁纸工坊 | `v1.0.0` | 自由更换 Swarmunity 页面背景壁纸，内置 6 套零外网依赖氛围预设、本地壁纸上传（含动图）、网络 URL、遮罩与亮度微调及卧底模式自动隐藏 |
| [`plugins/git-branch-badge`](./plugins/git-branch-badge) | 🌿 Git 分支徽标 | `v1.0.0` | 零子进程纯文件 I/O 实时解析会话目录的 Git 分支（支持普通仓库、斜杠分支、worktree、submodule 与 detached HEAD），支持 5 秒内存缓存、桌面端/手机端卡片与抽屉分级配色展示及一键复制 |

## 安装方式

### 方式一：直接复制到 Swarmunity 插件目录（推荐）

将 `plugins/<插件名>` 整个文件夹复制到你的 Swarmunity 根目录下的 `data/plugins/`，然后在 Swarmunity 顶栏点击 **⚙️ 设置 → 插件 → 重新加载插件**（或调用 `POST /api/plugins/reload`）即可生效：

```bash
# 示例：安装全部插件
cp -R plugins/* /path/to/Swarmunity/data/plugins/
```

### 方式二：打包成 `.swarmplugin.zip` 在界面一键导入

仓库内置了零依赖打包脚本 `scripts/pack.py`，可直接生成 Swarmunity 标准的 `.swarmplugin.zip` 插件包：

```bash
# 打包单个插件
python3 scripts/pack.py dafeiyu-pet

# 打包全部插件（输出到 dist/ 目录）
python3 scripts/pack.py --all
```

在 Swarmunity 界面打开 **⚙️ 设置 → 插件 → 导入插件包**，选择生成的 `.swarmplugin.zip` 即可一键安装。

## 开源素材与协议致谢

- 本仓库插件代码采用 **MIT License** 开源（见 [LICENSE](./LICENSE)）。
- `dafeiyu-pet` 所使用的全部大肥鱼角色动图、精灵图与徽标均 100% 源自 GitHub 现成 MIT 开源仓库，详见 [`plugins/dafeiyu-pet/THIRD_PARTY_LICENSES.md`](./plugins/dafeiyu-pet/THIRD_PARTY_LICENSES.md)：
  - [PC2005-cloud/dsh-pet](https://github.com/PC2005-cloud/dsh-pet) (MIT)
  - [vlln/whale-girl](https://github.com/vlln/whale-girl) (MIT)
  - [Sutera-Diffusus/dsh-whale-musume](https://github.com/Sutera-Diffusus/dsh-whale-musume) (MIT)
