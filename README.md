# 临时图床

## 使用

点击「选择图片」，也可以拖入文件或粘贴截图。选好后点击「上传并生成链接」。上传完成后，可逐张复制直链，也可以复制全部链接或 Markdown。

支持 JPG、PNG、GIF 和 WebP。每批最多 10 张，合计最多 5 MiB。超出时可确认在浏览器内压缩，被压缩的动图保留首帧。图片最多存放 1 小时，持有直链的人可以查看。

## 目录

```text
pages/public/       页面、样式、上传交互和共享上传限制
pages/functions/    上传与图片访问路由
pages/lib/          KV 存储、容量清理、上传请求解析和图片格式校验
scripts/deploy.mjs   从 NAMESPACE_ID 生成 Pages 部署配置
```

每张图片的原始字节存为一条 KV 记录，由 KV 在 1 小时后自动清理。图片总量以 900 MB 为清理阈值，超出时按收到上传请求的时间清理最早的图片。KV 在各地的更新有传播延迟，并发上传时用量可能短暂超过阈值，后续上传会继续清理。

## 本地运行

使用 Node.js 22.12 或更新版本。运行以下命令并打开终端输出的地址。图片会写入本地 KV。

```sh
npm ci
npm run dev
```

## 部署

KV 命名空间的显示名称可自定。迁移已有部署时，沿用原来的命名空间即可继续访问未过期的图片。

### Cloudflare 控制台

1. 在 Cloudflare 控制台的 **存储和数据库 → Workers KV** 准备一个命名空间。新建时可取名 `imgh`。
2. 创建 Pages 项目并连接仓库。生产分支选 `main`，根目录填 `pages`，构建输出目录填 `public`，构建命令留空。
3. 在 Pages 项目的 **设置 → 绑定 → 添加 → KV 命名空间** 中，变量名填 `KV`，从下拉框选择图床使用的命名空间。
4. 重新部署，让绑定生效。

### GitHub Actions 或 Wrangler 手动发布

在目标 Cloudflare 账号准备名为 `imgh` 的 Pages 项目和图床使用的 KV 命名空间。

| 配置 | GitHub 仓库设置 | 用途 |
| --- | --- | --- |
| `NAMESPACE_ID` | Actions Secret | 图床的 KV 命名空间 ID，可在 Workers KV 列表查看 |
| `CLOUDFLARE_API_TOKEN` | Actions Secret | 具备目标账号 Pages 编辑权限的 API Token |
| `CLOUDFLARE_ACCOUNT_ID` | Actions Variable | Pages 项目所在账号 |

在 **Actions → Deploy IMGH** 中选择 `main` 运行工作流。也可以在本地把这些值设为环境变量，或写入被 Git 忽略的 `.env`，然后运行 `npm ci` 和 `npm run deploy`。部署脚本会用 `NAMESPACE_ID` 将对应命名空间绑定为 `KV`，可跳过控制台里的绑定步骤。

## 上传接口

向 `POST /api/images` 发送 `multipart/form-data`，每张文件使用同一个 `images` 字段。成功返回 `201`，其中 `paths` 按上传顺序列出直链。直接发送单张图片的原始字节时，响应使用 `path`。两种响应均返回 Unix 毫秒时间戳 `expiresAt`。

图片路径形如 `/i/a1b2c3d4e5f6g7h8.png`，支持 `GET` 和 `HEAD`。
