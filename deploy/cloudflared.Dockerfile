# 构建 cloudflared 的 scratch 镜像（静态二进制 + CA 证书）
# 用法：在 deploy/ 目录下：
#   curl -fL -o cloudflared https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64
#   cp /etc/ssl/certs/ca-certificates.crt .
#   docker build -f cloudflared.Dockerfile -t kazumiweb-cloudflared:local .
FROM scratch
COPY ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
COPY cloudflared /usr/local/bin/cloudflared
ENTRYPOINT ["/usr/local/bin/cloudflared"]
