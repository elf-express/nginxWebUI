# nginxWebUI 每單開發沙盒的基礎映像（docker/dev-sandbox.compose.yml 的 dev 服務用）。
# 用途：每張單的沙盒容器以此映像起，帶 Playwright 瀏覽器（Node/Chromium）、JDK 17 與 jq；
#       該單的程式碼以 bind mount 掛入容器，不打包進映像。
# Maven 是從 maven:3.9-eclipse-temurin-17 補進來的（既有 nwui-e2e:1.58.2 映像只複製 JDK、沒有 mvn），
# 沙盒內可直接 mvn package 打包；版本仍是同一組合（playwright 1.58.2-noble、temurin 17、maven 3.9）。
# 注意：maven 映像的 /usr/bin/mvn 是 symlink，COPY 會拷成純檔案、mvn 會推導錯 M2_HOME 而壞掉；
#       所以不拷 /usr/bin/mvn，改把 /usr/share/maven/bin 掛進 PATH（與 maven 映像自身布局等效）。
# 建置（在 docker/ 目錄執行）：
#   docker build -t nginxwebui-dev:1.58.2 -f dev.Dockerfile .
# 版本原則：基底 Playwright tag 與專案 package.json 的 @playwright/test ^1.58.2 對齊，
#           依賴升級一律走基礎映像版本升級（改 tag → 重建映像 → 同步 dev-sandbox.compose.yml 與 docs）。
FROM mcr.microsoft.com/playwright:v1.58.2-noble
RUN apt-get update && apt-get install -y --no-install-recommends jq && rm -rf /var/lib/apt/lists/*
COPY --from=maven:3.9-eclipse-temurin-17 /opt/java/openjdk /opt/java/openjdk
COPY --from=maven:3.9-eclipse-temurin-17 /usr/share/maven /usr/share/maven
ENV MAVEN_HOME=/usr/share/maven PATH=/usr/share/maven/bin:/opt/java/openjdk/bin:$PATH
