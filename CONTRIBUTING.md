# 新增插件时要同步的位置

> 加第 8 个插件时照着这张表逐条过。写这份是因为加 `guard` 时漏了 **12 处**——
> 全都不会报错、不会让 CI 失败，只能靠人工通读发现。

---

## 一、必改（不改会出功能问题）

| # | 文件 | 改什么 | 漏了会怎样 |
|---|---|---|---|
| 1 | `.github/workflows/check.yml` | `matrix.plugin` 数组加插件短名 | **CI 不跑这个插件的测试**，坏了也没人知道 |
| 2 | `install-all.sh` | `PLUGINS=(...)` 数组加插件短名 | 一键安装漏掉这个插件 |
| 3 | `README.md` 插件一览表 | 加一行：链接 / 短名 / 一句话 / 痛点 | 别人在仓库首页看不到它 |

## 二、文字里的数量（最容易漏，且不会报错）

仓库里「六个插件」这种表述散落在多处。加插件后**必须全局搜一遍**：

```bash
# 排除本文件自身（它举的例子里有「六个」）和插件内的历史文档
grep -rn "六个\|六处\|六条\|6 个" --include="*.md" --include="*.sh" --include="*.yml" . \
  | grep -v node_modules \
  | grep -v "CONTRIBUTING.md" \
  | grep -v "/docs/"
```

> 只该命中「面向用户的当前说明」。`docs/` 下的历史审计/基准文档是当时的快照，
> 不该跟着改；`CONTRIBUTING.md` 里的「六个」是举例，也不该命中。
>
> 实测后仍会剩几条「误报」，都是插件自身的技术描述（比如 modeguide 的
> 「最多 6 个词」「六条降级分支」），与插件数量无关，**人工扫一眼确认即可**。

| # | 位置 | 典型表述 |
|---|---|---|
| 4 | 根 `README.md` 开头 | 「六个小而专的插件，分别修补宿主的六处缺口」 |
| 5 | 根 `README.md` 痛点列表 | 新插件的痛点要加进去 |
| 6 | 根 `README.md` 目录结构 | 补一行，注意**字母序**，别忘 `LICENSE` / `README.md` 本身 |
| 7 | 根 `README.md` 安装注释 | 「一键六个」 |
| 8 | 根 `README.md` 安装说明 | 「对六个插件各执行一次」 |
| 9 | 根 `README.md` FAQ | 「执行的就是六条单装命令」 |
| 10 | **各子插件 README** | 每个都写着「一键装齐六个插件」，**这是最隐蔽的一处** |

## 三、安装清单

| # | 位置 | 改什么 |
|---|---|---|
| 11 | 根 `README.md` 安装说明 | 「把 `dsh-npie-fold` 换成 A / B / C…」的列举里加新插件 |
| 12 | 根 `README.md` 环境要求 | 「N 个插件均已在 0.2.3-alpha.4 实测通过」 |

## 四、插件目录自身

| # | 文件 | 要求 |
|---|---|---|
| 13 | `package.json` | 无 `@deepseek-ai/dsh-*` peer；`dsh.bundle.patch` 指向正确 |
| 14 | `icon.svg` | `viewBox="0 0 1000 1000"`、`width/height="36"`、`rx="217.21"`、`#1D1D1D` 底、`role="img"` + `aria-label` |
| 15 | `locale/{zh,en}.json` | `meta.title` / `meta.description` 都非空，**两版内容不同**（防机翻） |
| 16 | `README.md` + `README.en.md` | 各写一遍，不是互译 |
| 17 | `test/` | 至少覆盖：核心行为、边界、manifest 护栏 |

---

## 五、改完的自检命令

```bash
# 1. 三处插件清单必须一致（三个数字应相同，实测：7 / 7 / 7）
echo "README:      $(grep -c 'dsh-npie-.*/README.md' README.md)"
echo "install-all: $(grep '^PLUGINS=' install-all.sh | sed 's/PLUGINS=(//;s/)//' | wc -w | tr -d ' ')"
echo "CI matrix:   $(grep 'plugin:' .github/workflows/check.yml | sed 's/.*\[//;s/\].*//' | tr ',' '\n' | wc -l | tr -d ' ')"

# 注意：别用 grep -oE '[a-z]+' | tail -n +2 统计，会多切一个元素，数出来少 1。

# 2. 目录结构与实际一致
ls -d dsh-npie-*/ | sed 's|/||' | sort
sed -n '/^```text$/,/^```$/p' README.md | grep -E "├──|└──"

# 3. 数量表述无残留
grep -rn "六个\|六处\|六条" --include="*.md" . | grep -v node_modules

# 4. 每个插件单独能跑
for p in dsh-npie-*; do
  echo "--- $p ---"
  (cd "$p" && npm install --ignore-scripts --silent && npm test 2>&1 | grep -E "^ℹ (pass|fail)")
done

# 5. 无本机路径 / 密钥
grep -rn "/Users/\|sk-[a-zA-Z0-9]\{10,\}\|gho_" --include="*.md" --include="*.js" --include="*.json" . | grep -v node_modules
```

---

## 六、为什么会有这张表

加 `guard` 那次，我改了「会报错的」三处（CI、安装脚本、表格），但漏了「不会报错的」十二处：
开头、痛点列表、目录结构、安装注释、安装说明、FAQ、五个子插件 README 的「六个插件」。

**这些错一个都不会让任何东西失败**——CI 全绿、测试全过、插件能用。只有人打开 README 看才会发现不对。

所以只能靠这张表 + 自检命令。**机械能查的已经写成命令，别靠记性。**
