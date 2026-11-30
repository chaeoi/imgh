# 临时图床

## 使用

点击「选择图片」，也可以拖入文件或粘贴截图。选好后点击「上传并生成链接」。上传完成后，可逐张复制直链，也可以复制全部链接或 Markdown。

支持 JPG、PNG、GIF 和 WebP。每批最多 10 张，合计最多 5 MiB。超出时可确认在浏览器内压缩，被压缩的动图保留首帧。图片最多存放 1 小时，持有直链的人可以查看。

## 目录

```text
pages/public/       页面、样式、上传交互和共享上传限制
pages/functions/    上传与图片访问路由
pages/lib/          Pages Functions 到存储 Worker 的请求转发
worker/index.js     SQLite 存储、到期清理与容量管理
worker/upload.js    上传请求解析和图片格式校验
```

Pages Functions 通过 `IMAGES` 绑定访问 `imgh-storage` Worker 中的 SQLite Durable Object。图片容量上限为 900 MB。上传时优先清理过期图片，再按上传顺序淘汰最早的图片。批量写入和容量淘汰在同一事务内完成。

## 本地运行

使用 Node.js 22.12 或更新版本。安装依赖后，分别在两个终端运行存储 Worker 和 Pages 本地服务。打开 Pages 输出的地址，图片会写入本地 SQLite。

```sh
npm ci
npm run dev:storage
```

```sh
npm run dev
```

## 部署

Pages 和存储 Worker 部署在同一个 Cloudflare 账号。先执行 `npx wrangler login`，或通过环境变量提供目标账号的 `CLOUDFLARE_API_TOKEN` 和 `CLOUDFLARE_ACCOUNT_ID`。API Token 需要 Workers Scripts 和 Cloudflare Pages 编辑权限。

```sh
npm ci
npm run deploy:storage
```

使用 Wrangler 直接上传时，首次创建 Pages 项目并执行部署。已有 `imgh` 项目可直接发布。

```sh
npx wrangler pages project create imgh --production-branch main --force
npm run deploy
```

通过 Cloudflare 控制台连接 GitHub 自动部署时，创建 Git 集成的 Pages 项目，选择该仓库和 `main`，根目录填 `pages`，构建输出目录填 `public`，构建命令留空。Pages 部署会读取 `pages/wrangler.jsonc`，将 `IMAGES` 绑定到已部署的 `imgh-storage` Worker。若 Pages 项目用了其他名称，将该配置中的 `name` 改成实际项目名。后端有改动时执行 `npm run deploy:storage`。

## 上传接口

向 `POST /api/images` 发送 `multipart/form-data`，每张文件使用同一个 `images` 字段。成功返回 `201`，其中 `paths` 按上传顺序列出直链。直接发送单张图片的原始字节时，响应使用 `path`。两种响应均返回 Unix 毫秒时间戳 `expiresAt`。

图片路径形如 `/i/a1b2c3d4e5f6g7h8.png`，支持 `GET` 和 `HEAD`。
