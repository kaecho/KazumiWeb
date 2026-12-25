# 部署示例（KazumiWeb + Cloudflare Tunnel）

本目录是部署到 `https://kazumi.818999.xyz` 所用的参考配置（不含任何密钥）。

## 1. 构建镜像

```sh
# 在仓库根目录构建 KazumiWeb 镜像（凭证走运行时环境变量，构建无需 secrets）
docker build -t kazumiweb:local .

# 构建 cloudflared 的 scratch 镜像
cd deploy
curl -fL -o cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64
cp /etc/ssl/certs/ca-certificates.crt .
docker build -f cloudflared.Dockerfile -t kazumiweb-cloudflared:local .
```

## 2. 创建 Tunnel 与 DNS

```sh
cf tunnels create --name kazumiweb --config-src cloudflare
# 记下返回的 id
cf tunnels config update <tunnel-id> --body '{"config":{"ingress":[{"hostname":"kazumi.818999.xyz","service":"http://127.0.0.1:8333"},{"service":"http_status:404"}]}}'
cf tunnels token get <tunnel-id>            # 填进 .env 的 TUNNEL_TOKEN
cf dns records create --zone 818999.xyz --body '{"type":"CNAME","name":"kazumi.818999.xyz","content":"<tunnel-id>.cfargotunnel.com","proxied":true,"ttl":1}'
```

## 3. 上传并启动

```sh
# 本地把镜像传到服务器（或推送到自己的 registry 后 pull）
docker save kazumiweb:local kazumiweb-cloudflared:local | zstd -3 -T0 | ssh <server> 'zstd -d | docker load'

# 服务器
sudo mkdir -p /opt/kazumiweb/data
cd /opt/kazumiweb
cp /path/to/docker-compose.yml .
cp /path/to/.env.example .env && chmod 600 .env && vi .env
docker-compose up -d
docker-compose ps
```

## 说明

- `kazumi-web` 只把 8333 绑在 `127.0.0.1`；公网只能经 Cloudflare Tunnel 访问。
- `cloudflared` 使用 host 网络，回源到 `http://127.0.0.1:8333`。
- 更新代码后只需重建 `kazumiweb:local`、重新 `docker load` 并 `docker-compose up -d --force-recreate kazumi-web`。
- 只更新前端：把仓库 `web/` 放到 `/opt/kazumiweb/web`，在 compose 的 `kazumi-web.volumes` 增加 `./web:/app/web:ro`（见 `docker-compose.yml` 注释），然后 recreate；`player.js` / `app.js` / `styles.css` 为 `no-cache`，刷新浏览器即可。
- 凭证（`DANDANAPI_*` / `KAZUMI_*`）在 `.env` 中，更新后重启 `kazumi-web` 即可，无需重建镜像。
- `/play` 播放页已按 Kazumi 官方 App 播放页 1:1 复刻（自绘控制层/弹幕/选集侧栏/评论/手势/快捷键）；Web 内核为 HTML5 video + hls.js，限制见 `FORK_NOTES.md` §5。
- 详细改动与排错见根目录 `FORK_NOTES.md`。
